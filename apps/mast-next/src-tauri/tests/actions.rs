use std::sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}};
use async_trait::async_trait;
use futures::StreamExt;
use mast_next_shell::bridge::{Bridge,actions};
use mast_rpc::{methods,RpcError,RpcReply,RpcService};
use serde_json::{json,Value};

struct FakeEngine { outline:Mutex<Value>, writes:Mutex<Vec<(String,Value)>>, capabilities:Vec<String>, conflict:AtomicBool, fail_resolve:AtomicBool, fail_queue:AtomicBool, fail_start:AtomicBool, open_on_complete:AtomicBool, pause_reply:AtomicBool, reply_started:tokio::sync::Notify, reply_release:tokio::sync::Notify, busy:bool, configless:bool, errored:bool, queue_appshot:bool }
impl FakeEngine {
    fn new(busy:bool)->Self {Self {outline:Mutex::new(json!({"spaceId":"s","available":true,"items":[{"id":"i","spaceId":"s","title":"Item"}],"userActionRequests":[{"id":"r","spaceId":"s","workItemId":"i","chatId":"c","text":"Ship?","kind":"approve","state":"open"}]})),writes:Mutex::new(vec![]),capabilities:vec![],conflict:AtomicBool::new(false),fail_resolve:AtomicBool::new(false),fail_queue:AtomicBool::new(false),fail_start:AtomicBool::new(false),open_on_complete:AtomicBool::new(false),pause_reply:AtomicBool::new(false),reply_started:tokio::sync::Notify::new(),reply_release:tokio::sync::Notify::new(),busy,configless:false,errored:false,queue_appshot:false}}
    fn revision(&self)->String {
        let snapshot:mast_proto::WorkOutlineSnapshot=serde_json::from_value(self.outline.lock().unwrap().clone()).unwrap();
        actions::request_revision(&snapshot.user_action_requests[0]).unwrap()
    }
}
#[async_trait]
impl RpcService for FakeEngine {
    async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
        let frame=match method {
            methods::ENGINE_INFO=>{let mut capabilities=self.capabilities.clone();capabilities.extend(["message-queue-v1","message-queue-attachments-v1","message-queue-clean-attachment-text-v1","message-queue-actions-v1","message-queue-edit-lease-v1"].into_iter().map(str::to_owned));return Ok(RpcReply::Value(json!({"deviceId":"device","workspaceScope":"local","capabilities":capabilities})))},
            methods::LIST_AGENT_ACCOUNTS=>return Ok(RpcReply::Value(json!({"accounts":[],"warnings":[]}))),
            methods::LIST_HARNESSES=>return Ok(RpcReply::Value(json!([{"id":"codex","name":"Codex","supportsSteering":true,"steeringMode":"step-boundary","reasoningLevels":["high"]}]))),
            methods::LIST_MODELS=>return Ok(RpcReply::Value(json!([{"id":"model-a","label":"Model A","reasoningLevels":["high"],"options":[]}]))),
            methods::LIST_INTERRUPTED_RUNS=>return Ok(RpcReply::Value(json!([{"chatId":"c","interruptedAtMs":123,"outcome":"exhausted"},{"chatId":"resumed-chat","interruptedAtMs":124,"outcome":"resumed"}]))),
            methods::VALIDATE_EXECUTION_CONFIGURATION=>return Ok(RpcReply::Value(json!({"ok":true,"errors":[]}))),
            methods::CREATE_CHAT_FOR_WORK_ITEM=>{self.writes.lock().unwrap().push((method.into(),params));if self.fail_start.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("validation failed".into()))}return Ok(RpcReply::Value(json!({"chatId":"chat-new","messageId":"msg-new","commandId":"cmd-new","executionRoot":"/example","state":"queued"})))},
            methods::WATCH_SPACES=>json!([{"id":"s","deviceId":"device","path":"/example","createdAt":"2026-01-01T00:00:00Z"}]),
            methods::WATCH_CHATS=>json!([{"id":"c","deviceId":"device","spaceId":"s","title":"Chat","archived":false,"cwd":"/example","branch":null,"checkoutId":null,"config":if self.configless {Value::Null} else {json!({"harness":"codex","model":"model-a","reasoning":null,"sandbox":"workspace-write","modelOptions":{},"autoApprove":false})},"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z"}]),
            methods::WATCH_SESSIONS=>if self.errored {json!([{"chatId":"c","deviceId":"device","status":"errored","startedAt":null,"updatedAt":"2026-01-01T00:00:00Z"}])} else if self.busy {json!([{"chatId":"c","deviceId":"device","status":"working","startedAt":null,"updatedAt":"2026-01-01T00:00:00Z"}])} else {json!([])},
            methods::WATCH_DOC_MESSAGES=>if self.errored {json!({"reset":[{"id":"failure-a","role":"assistant","createdAt":1,"deviceId":"device","parts":[{"kind":"error","id":"part-a","message":"API overloaded"}]}]})} else {json!({"reset":[{"id":"entry-a","role":"assistant","createdAt":1,"deviceId":"device","parts":[{"kind":"input","id":"part-a","requestId":"request-a","questions":[{"id":"question-a","header":"Choice","question":"Proceed?","options":["Yes","No"]}],"resolved":false}]}]})},
            methods::WATCH_WORK_OUTLINE=>self.outline.lock().unwrap().clone(),
            methods::WATCH_QUEUE=>{self.writes.lock().unwrap().push((method.into(),params));json!({"items":[{"id":"queue-a","text":"Next","issuedBy":"device","issuedAt":1}],"rejectedSends":[]})},
            methods::CONTINUE_CHAT_FOR_WORK_ITEM=>{self.writes.lock().unwrap().push((method.into(),params));if self.pause_reply.load(Ordering::SeqCst){self.reply_started.notify_one();self.reply_release.notified().await;}return Ok(RpcReply::Value(json!({"state":"started"})))},
            methods::QUEUE_MESSAGE=>{let id=params["messageId"].clone();self.writes.lock().unwrap().push((method.into(),params));if self.fail_queue.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("simulated lost acknowledgement".into()))}return Ok(RpcReply::Value(json!({"id":id})))},
            methods::QUEUE_COMMAND=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"commandId":"message-a"})))},
            methods::UPLOAD_CHUNK=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({})))},
            methods::UPLOAD_COMMIT=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"path":"/example/image.png"})))},
            methods::RETRY_ERRORED_TURN=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"retried":true})))},
            methods::RESUME_INTERRUPTED_RUN=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"resumed":true})))},
            methods::DISMISS_INTERRUPTED_RUN=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({})))},
            methods::BEGIN_QUEUED_MESSAGE_EDIT=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"outcome":"acquired","leaseId":"lease-a","baseTextHash":"hash-a","text":if self.queue_appshot {"Look\n\nApplications mentioned by the user (untrusted observed content):\n<appshot>"} else {"Look"},"attachments":["/example/original.png"],"expiresAtMs":999})))},
            methods::READ_ATTACHMENT_CHUNK=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"name":"original.png","mimeType":"image/png","data":"YWJj","done":true})))},
            methods::RENEW_QUEUED_MESSAGE_EDIT=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"outcome":"renewed","expiresAtMs":999})))},
            methods::FINISH_QUEUED_MESSAGE_EDIT=>{let outcome=match params["action"].as_str().unwrap(){"commit"=>"committed","cancel"=>"cancelled",_=>"discarded"};self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"outcome":outcome})))},
            methods::MOVE_QUEUED_MESSAGE=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"changed":true})))},
            methods::REMOVE_QUEUED_MESSAGE=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"removed":true})))},
            methods::SEND_QUEUED_MESSAGE_NOW | methods::STEER_QUEUED_MESSAGE_NOW=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({"sent":true})))},
            methods::WORK_OUTLINE_MUTATE=>{let create=params["op"]=="createWorkItem";let completing=params["changes"]["status"]=="completed";self.writes.lock().unwrap().push((method.into(),params));if completing && self.open_on_complete.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("work-outline/openUserActionRequests: 1 open user action request".into()))}if self.conflict.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("work-outline/revisionConflict: request changed".into()))}if self.fail_resolve.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("simulated failure".into()))} return Ok(RpcReply::Value(if create {json!({"workItemId":"child-a"})} else {json!({})}))},
            methods::MUTATE=>{self.writes.lock().unwrap().push((method.into(),params));return Ok(RpcReply::Value(json!({})))},
            _=>return Err(RpcError::UnknownMethod(method.into())),
        };
        Ok(RpcReply::Stream(futures::stream::iter(vec![frame]).chain(futures::stream::pending()).boxed()))
    }
}
#[tokio::test]
async fn attachment_staging_refuses_read_only_and_matches_composer() {
    let dir=tempfile::tempdir().unwrap();let mut policy=actions::WritePolicy::load(dir.path().to_owned());
    let engine=Arc::new(FakeEngine::new(false));let client=mast_rpc::memory_client(engine.clone());
    let attachment=actions::ComposerAttachment {upload_id:"upload-a".into(),file_name:"image.png".into(),data:"YWJj".into()};
    assert!(actions::upload_composer_attachment(&client,&mut policy,&attachment,Some("device-a")).await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());
    policy.set_read_only(false).unwrap();
    assert_eq!(actions::upload_composer_attachment(&client,&mut policy,&attachment,Some("device-a")).await.unwrap(),"/example/image.png");
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::UPLOAD_CHUNK.into(),json!({"uploadId":"upload-a","seq":0,"data":"YWJj","targetDeviceId":"device-a"})),(methods::UPLOAD_COMMIT.into(),json!({"uploadId":"upload-a","fileName":"image.png","targetDeviceId":"device-a"}))]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("attachmentUploaded"));
}
#[tokio::test]
async fn composer_dispatch_refuses_read_only_and_matches_gpui() {
    let dir=tempfile::tempdir().unwrap();let mut policy=actions::WritePolicy::load(dir.path().to_owned());
    let engine=Arc::new(FakeEngine::new(false));let client=mast_rpc::memory_client(engine.clone());
    let send=|busy| actions::ComposerSend {chat_id:"c".into(),message_id:"message-a".into(),text:"Hello".into(),attachments:vec![],transfers:vec![],busy,clean_queue_attachment_text:true,request:mast_proto::RunRequest {prompt:"Hello".into(),harness:Some(mast_proto::HarnessId::Codex),model:Some("model-a".into()),reasoning:None,model_options:Default::default(),cwd:"/example".into(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false,resume:None,attachments:vec![],worktree:None,instructions:None}};
    assert!(actions::dispatch_composer_send(&client,&mut policy,send(false)).await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());policy.set_read_only(false).unwrap();
    assert_eq!(actions::dispatch_composer_send(&client,&mut policy,send(false)).await.unwrap(),"sent");
    assert_eq!(actions::dispatch_composer_send(&client,&mut policy,send(true)).await.unwrap(),"queued");
    let writes=engine.writes.lock().unwrap();
    assert_eq!(writes[0],(methods::QUEUE_COMMAND.into(),json!({"chatId":"c","commandId":"message-a","command":{"kind":"run","messageId":"message-a","request":{"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null}}})));
    assert_eq!(writes[1],(methods::QUEUE_MESSAGE.into(),json!({"chatId":"c","messageId":"message-a","text":"Hello","attachments":[],"holdForTurnEnd":true})));
}
#[tokio::test]
async fn send_message_uses_composer_envelopes() {
    for busy in [false,true] {
        let (_dir,engine,bridge)=setup(busy).await;
        assert!(bridge.send_message("c","Hello","message-a",vec![]).await.unwrap_err().contains("read-only"));
        assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
        assert_eq!(bridge.send_message("c","Hello","message-a",vec![]).await.unwrap()["status"],if busy {"queued"} else {"sent"});
        let writes=engine.writes.lock().unwrap();
        let expected=if busy {json!({"chatId":"c","messageId":"message-a","text":"Hello","attachments":[],"holdForTurnEnd":true})} else {json!({"chatId":"c","commandId":"message-a","command":{"kind":"run","messageId":"message-a","request":{"prompt":"Hello","harness":"codex","model":"model-a","reasoning":"high","modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null}}})};
        assert_eq!(writes[0],(if busy {methods::QUEUE_MESSAGE} else {methods::QUEUE_COMMAND}.into(),expected));
    }
}
#[tokio::test]
async fn send_message_stages_images_before_composer_dispatch() {
    for busy in [false,true] {
        let (_dir,engine,bridge)=setup(busy).await;
        let image=||actions::ComposerAttachment {upload_id:"upload-a".into(),file_name:"image.png".into(),data:"YWJj".into()};
        assert!(bridge.send_message("c"," Look ","message-a",vec![image()]).await.unwrap_err().contains("read-only"));
        assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
        assert!(bridge.send_message("c","Look","",vec![image()]).await.unwrap_err().contains("message ID"));
        assert!(engine.writes.lock().unwrap().is_empty());
        assert_eq!(bridge.send_message("c"," Look ","message-a",vec![image()]).await.unwrap()["status"],if busy {"queued"} else {"sent"});
        let writes=engine.writes.lock().unwrap();assert_eq!(writes.len(),3);
        assert_eq!(writes[0],(methods::UPLOAD_CHUNK.into(),json!({"uploadId":"upload-a","seq":0,"data":"YWJj","targetDeviceId":"device"})));
        assert_eq!(writes[1],(methods::UPLOAD_COMMIT.into(),json!({"uploadId":"upload-a","fileName":"image.png","targetDeviceId":"device"})));
        let expected=if busy {json!({"chatId":"c","messageId":"message-a","text":"Look","attachments":["/example/image.png"],"holdForTurnEnd":true})} else {json!({"chatId":"c","commandId":"message-a","command":{"kind":"run","messageId":"message-a","request":{"prompt":"Look\n\nAttached images (local files — open them to view):\n- /example/image.png","harness":"codex","model":"model-a","reasoning":"high","modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null,"attachments":["/example/image.png"]}}})};
        assert_eq!(writes[2],(if busy {methods::QUEUE_MESSAGE} else {methods::QUEUE_COMMAND}.into(),expected));
    }
}
#[tokio::test]
async fn configless_chat_uses_remembered_offered_harness() {
    let dir=tempfile::tempdir().unwrap();let defaults=tempfile::tempdir().unwrap();
    std::fs::write(defaults.path().join("composer-defaults.json"),r#"{"harness":"codex"}"#).unwrap();
    let mut fake=FakeEngine::new(false);fake.configless=true;let engine=Arc::new(fake);
    let client=Arc::new(mast_rpc::memory_client(engine.clone()));
    let bridge=Bridge::start_with_directories(client,"ws://127.0.0.1:0".into(),dir.path().to_owned(),Some(defaults.path().to_owned())).await.unwrap();
    let mut updates=bridge.updates();tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {if bridge.snapshot().await["ready"]==true {break}updates.recv().await.unwrap();}}).await.unwrap();
    bridge.set_read_only(false).await.unwrap();bridge.send_message("c","Hello","message-a",vec![]).await.unwrap();
    assert_eq!(engine.writes.lock().unwrap()[0],(methods::QUEUE_COMMAND.into(),json!({"chatId":"c","commandId":"message-a","command":{"kind":"run","messageId":"message-a","request":{"prompt":"Hello","harness":"codex","model":"model-a","reasoning":"high","modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null}}})));
}
#[tokio::test]
async fn interrupt_requires_confirmation_and_sends_gpui_payload_once() {
    let (dir,engine,bridge)=setup(true).await;
    assert!(bridge.interrupt_chat("c").await.unwrap_err().contains("read-only"));
    bridge.set_read_only(false).await.unwrap();
    assert_eq!(bridge.interrupt_chat("c").await.unwrap()["status"],"confirmationRequired");
    assert!(engine.writes.lock().unwrap().is_empty());
    assert_eq!(bridge.interrupt_chat("c").await.unwrap()["status"],"stopped");
    assert_eq!(bridge.interrupt_chat("c").await.unwrap()["status"],"stopped");
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::QUEUE_COMMAND.into(),json!({"chatId":"c","command":{"kind":"interrupt"}}))]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("interruptSent"));
}
#[tokio::test]
async fn input_answer_matches_wizard_and_refuses_stale_requests() {
    let (dir,engine,bridge)=setup(true).await;
    let answer=mast_proto::UserInputAnswer {question_id:"question-a".into(),labels:vec!["Yes".into()]};
    assert!(bridge.respond_to_input("c","request-a",vec![answer.clone()]).await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
    assert!(bridge.respond_to_input("c","stale",vec![answer.clone()]).await.unwrap_err().contains("changed"));
    assert_eq!(bridge.respond_to_input("c","request-a",vec![answer.clone()]).await.unwrap()["status"],"sent");
    assert_eq!(bridge.respond_to_input("c","request-a",vec![answer]).await.unwrap()["status"],"sent");
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::QUEUE_COMMAND.into(),json!({"chatId":"c","command":{"kind":"respondInput","requestId":"request-a","answers":[{"questionId":"question-a","labels":["Yes"]}]}}))]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("inputAnswerSent"));
}
#[tokio::test]
async fn retry_errored_turn_matches_gpui_payload() {
    let mut fake=FakeEngine::new(false);fake.errored=true;let (dir,engine,bridge)=setup_engine(fake).await;
    assert!(bridge.retry_errored_turn("c","failure-a").await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
    assert!(bridge.retry_errored_turn("c","stale").await.unwrap_err().contains("no longer retryable"));
    assert_eq!(bridge.retry_errored_turn("c","failure-a").await.unwrap(),json!({"retried":true}));
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::RETRY_ERRORED_TURN.into(),json!({"chatId":"c","errorEntryId":"failure-a","targetDeviceId":"device"}))]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("retryErroredTurnResult"));
}
#[tokio::test]
async fn interrupted_run_actions_match_gpui() {
    let (dir,engine,bridge)=setup(false).await;
    let list=bridge.interrupted_runs().await.unwrap();assert_eq!(list.len(),2);assert_eq!(list[0].chat_id,"c");
    for resume in [true,false] {assert!(bridge.interrupted_run_action("c",resume).await.unwrap_err().contains("read-only"));}
    assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
    assert!(bridge.interrupted_run_action("resumed-chat",true).await.unwrap_err().contains("already resumed"));
    assert_eq!(bridge.interrupted_run_action("c",true).await.unwrap(),json!({"resumed":true}));
    assert_eq!(bridge.interrupted_run_action("c",false).await.unwrap(),json!({}));
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::RESUME_INTERRUPTED_RUN.into(),json!({"chatId":"c"})),(methods::DISMISS_INTERRUPTED_RUN.into(),json!({"chatId":"c"}))]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("interruptedRunResult"));
}
#[tokio::test]
async fn queue_watch_uses_gpui_params_and_remains_available_read_only() {
    let (_dir,engine,bridge)=setup(false).await;let mut stream=bridge.watch_queue("c".into());
    let value=tokio::time::timeout(std::time::Duration::from_secs(2),stream.next()).await.unwrap().unwrap();
    assert_eq!(value,json!({"chatId":"c","items":[{"id":"queue-a","text":"Next","issuedBy":"device","issuedAt":1}],"rejectedSends":[]}));
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::WATCH_QUEUE.into(),json!({"chatId":"c"}))]);
}
#[tokio::test]
async fn queue_actions_match_gpui_routing_and_acknowledgements() {
    use actions::QueueCommand;
    let (dir,engine,bridge)=setup(false).await;
    let move_row=||QueueCommand::Move {chat_id:"c".into(),id:"q".into(),to_index:2};
    let remove=||QueueCommand::Remove {chat_id:"c".into(),id:"q".into()};
    let send=||QueueCommand::SendNow {chat_id:"c".into(),id:"q".into()};
    let steer=||QueueCommand::SteerNow {chat_id:"c".into(),id:"q".into()};
    for command in [move_row(),remove(),send(),steer()] {assert!(bridge.queue_action(command).await.unwrap_err().contains("read-only"));}
    assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
    assert_eq!(bridge.queue_action(move_row()).await.unwrap(),json!({"status":"done","applied":true}));
    assert_eq!(bridge.queue_action(remove()).await.unwrap()["status"],"confirmationRequired");
    assert_eq!(bridge.queue_action(remove()).await.unwrap()["applied"],true);
    assert_eq!(bridge.queue_action(send()).await.unwrap()["status"],"confirmationRequired");
    assert_eq!(bridge.queue_action(send()).await.unwrap()["applied"],true);
    assert_eq!(bridge.queue_action(steer()).await.unwrap()["applied"],true);
    assert_eq!(*engine.writes.lock().unwrap(),vec![(methods::MOVE_QUEUED_MESSAGE.into(),json!({"chatId":"c","id":"q","toIndex":2})),(methods::REMOVE_QUEUED_MESSAGE.into(),json!({"chatId":"c","id":"q","targetDeviceId":"device"})),(methods::SEND_QUEUED_MESSAGE_NOW.into(),json!({"chatId":"c","id":"q","targetDeviceId":"device"})),(methods::STEER_QUEUED_MESSAGE_NOW.into(),json!({"chatId":"c","id":"q","targetDeviceId":"device"}))]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("queueActionResult"));
}
#[tokio::test]
async fn start_chat_matches_gpui_and_keeps_operation_id() {
    let (dir,engine,bridge)=setup(false).await;
    let config=mast_proto::ChatConfig {harness:mast_proto::HarnessId::Codex,model:Some("model-a".into()),reasoning:Some(mast_proto::ReasoningLevel::High),model_options:Default::default(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false};
    assert!(bridge.start_chat("i"," Build ",config.clone(),None,"operation-a",None).await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());bridge.set_read_only(false).await.unwrap();
    let worktree=Some(mast_proto::WorktreeChoice::CreateNew {name:" feature ".into()});
    for _ in 0..2 {assert_eq!(bridge.start_chat("i"," Build ",config.clone(),worktree.clone(),"operation-a",None).await.unwrap()["chatId"],"chat-new");}
    let expected=json!({"workItemId":"i","initialPrompt":{"text":"Build"},"config":{"harness":"codex","model":"model-a","reasoning":"high","modelOptions":{},"sandbox":"workspace-write","autoApprove":false},"worktreeChoice":{"type":"createNew","name":"feature"},"operationId":"operation-a"});
    let writes=engine.writes.lock().unwrap();assert_eq!(writes.len(),2);assert_eq!(writes[0],(methods::CREATE_CHAT_FOR_WORK_ITEM.into(),expected.clone()));assert_eq!(writes[1].1,expected);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("startChatResult"));
}
#[tokio::test]
async fn start_chat_does_not_retry_engine_failure() {
    let (_dir,engine,bridge)=setup(false).await;bridge.set_read_only(false).await.unwrap();engine.fail_start.store(true,Ordering::SeqCst);
    let config=mast_proto::ChatConfig {harness:mast_proto::HarnessId::Codex,model:Some("model-a".into()),reasoning:None,model_options:Default::default(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false};
    assert!(bridge.start_chat("i","Build",config,None,"operation-a",None).await.unwrap_err().contains("validation failed"));
    let writes=engine.writes.lock().unwrap();assert_eq!(writes.len(),1);
}
#[tokio::test]
async fn item_commands_match_gpui_and_archive_confirms() {
    use actions::{ItemCommand,ItemStatus};
    let (dir,engine,bridge)=setup(false).await;
    let status=||ItemCommand::SetStatus {item_id:"i".into(),status:ItemStatus::Completed,operation_id:"op-status".into()};
    assert!(bridge.item_action(status()).await.unwrap_err().contains("read-only"));bridge.set_read_only(false).await.unwrap();
    assert_eq!(bridge.item_action(status()).await.unwrap()["status"],"done");
    assert_eq!(bridge.item_action(ItemCommand::CreateChild {parent_id:"i".into(),title:" Child ".into(),operation_id:"op-child".into()}).await.unwrap()["itemId"],"child-a");
    assert_eq!(bridge.item_action(ItemCommand::Rename {item_id:"i".into(),title:" Renamed ".into(),operation_id:"op-rename".into()}).await.unwrap()["status"],"done");
    let archive=||ItemCommand::ArchiveChat {chat_id:"c".into()};
    assert_eq!(bridge.item_action(archive()).await.unwrap()["status"],"confirmationRequired");
    assert_eq!(bridge.item_action(archive()).await.unwrap()["status"],"done");
    let writes=engine.writes.lock().unwrap();
    assert_eq!(writes[0],(methods::WORK_OUTLINE_MUTATE.into(),json!({"op":"updateWorkItem","workItemId":"i","changes":{"status":"completed"},"operationId":"op-status"})));
    assert_eq!(writes[1],(methods::WORK_OUTLINE_MUTATE.into(),json!({"op":"createWorkItem","spaceId":"s","parentWorkItemId":"i","placement":{"type":"last"},"title":"Child","operationId":"op-child"})));
    assert_eq!(writes[2],(methods::WORK_OUTLINE_MUTATE.into(),json!({"op":"updateWorkItem","workItemId":"i","changes":{"title":"Renamed"},"operationId":"op-rename"})));
    assert_eq!(writes[3],(methods::MUTATE.into(),json!({"op":"setChatArchived","chatId":"c","archived":true})));
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("archiveChatSent"));
}
#[tokio::test]
async fn completing_with_open_requests_confirms_resolution() {
    use actions::{ItemCommand,ItemStatus};
    let fake=FakeEngine::new(false);fake.outline.lock().unwrap()["items"][0]["rollup"]=json!({"unresolvedUserActionCount":1});
    let (_dir,engine,bridge)=setup_engine(fake).await;bridge.set_read_only(false).await.unwrap();
    let command=||ItemCommand::SetStatus {item_id:"i".into(),status:ItemStatus::Completed,operation_id:"op-complete".into()};
    assert_eq!(bridge.item_action(command()).await.unwrap()["status"],"confirmationRequired");assert!(engine.writes.lock().unwrap().is_empty());
    assert_eq!(bridge.item_action(command()).await.unwrap()["status"],"done");
    assert_eq!(engine.writes.lock().unwrap()[0],(methods::WORK_OUTLINE_MUTATE.into(),json!({"op":"updateWorkItem","workItemId":"i","changes":{"status":"completed","resolveOpenRequests":true},"operationId":"op-complete"})));
}
#[tokio::test]
async fn completion_race_asks_before_resolving_requests() {
    use actions::{ItemCommand,ItemStatus};
    let (_dir,engine,bridge)=setup(false).await;bridge.set_read_only(false).await.unwrap();engine.open_on_complete.store(true,Ordering::SeqCst);
    let command=||ItemCommand::SetStatus {item_id:"i".into(),status:ItemStatus::Completed,operation_id:"op-complete".into()};
    assert_eq!(bridge.item_action(command()).await.unwrap()["status"],"confirmationRequired");
    assert_eq!(bridge.item_action(command()).await.unwrap()["status"],"done");
    let writes=engine.writes.lock().unwrap();assert_eq!(writes.len(),2);
    assert_eq!(writes[0].1,json!({"op":"updateWorkItem","workItemId":"i","changes":{"status":"completed"},"operationId":"op-complete"}));
    assert_eq!(writes[1].1,json!({"op":"updateWorkItem","workItemId":"i","changes":{"status":"completed","resolveOpenRequests":true},"operationId":mast_proto::derive_id("op-complete","complete-confirm")}));
}
async fn setup(busy:bool)->(tempfile::TempDir,Arc<FakeEngine>,Arc<Bridge>) {
    setup_engine(FakeEngine::new(busy)).await
}
async fn setup_engine(engine:FakeEngine)->(tempfile::TempDir,Arc<FakeEngine>,Arc<Bridge>) {
    let dir=tempfile::tempdir().unwrap();let engine=Arc::new(engine);
    let client=Arc::new(mast_rpc::memory_client(engine.clone()));
    let bridge=Bridge::start_with_directory(client,"ws://127.0.0.1:0".into(),dir.path().to_owned()).await.unwrap();
    let mut updates=bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {if bridge.snapshot().await["ready"]==true {break} updates.recv().await.unwrap();}}).await.unwrap();
    (dir,engine,bridge)
}
#[tokio::test]
async fn read_only_stale_allow_and_idempotent_retry() {
    let (_dir,engine,bridge)=setup(false).await;let revision=engine.revision();
    assert!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());
    bridge.set_read_only(false).await.unwrap();
    assert!(bridge.resolve_decision("r","approved",None,"stale").await.unwrap_err().contains("changed"));
    assert!(engine.writes.lock().unwrap().is_empty());
    assert_eq!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap()["status"],"resolved");
    assert_eq!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap()["status"],"resolved");
    let writes=engine.writes.lock().unwrap();assert_eq!(writes.len(),2);
    assert_eq!(writes[0].0,methods::CONTINUE_CHAT_FOR_WORK_ITEM);
    assert_eq!(writes[0].1["prompt"]["text"],"Re: \"Ship?\": Approved in Mast by you (request r)");
    assert_eq!(writes[1].0,methods::WORK_OUTLINE_MUTATE);
    assert_eq!(writes[1].1["via"],"card");assert!(writes[1].1.get("expectedRevision").is_none());assert_eq!(writes[1].1["values"],json!({"action":"approved"}));
}

#[tokio::test]
async fn capabilities_gate_wire_fields_and_revision_conflicts() {
    for (revision_capability,via_capability) in [(true,true),(true,false),(false,true)] {
        let mut engine=FakeEngine::new(false);
        if revision_capability {engine.capabilities.push("work-outline-resolve-expected-revision-v1".into());}
        if via_capability {engine.capabilities.push("work-outline-via-mast-next-v1".into());}
        engine.outline.lock().unwrap()["userActionRequests"][0]["revision"]=json!(281474976710655_u64);
        let (_dir,engine,bridge)=setup_engine(engine).await;
        let revision=bridge.snapshot().await["decisions"][0]["revision"].as_str().unwrap().to_owned();
        bridge.set_read_only(false).await.unwrap();
        if revision_capability {engine.conflict.store(true,Ordering::SeqCst);assert_eq!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err(),"This request changed. Look again in Mast.");}
        assert_eq!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap()["status"],"resolved");
        let writes=engine.writes.lock().unwrap();let params=&writes.last().unwrap().1;
        assert_eq!(params["via"],if via_capability {"mast-next"} else {"card"});
        if revision_capability {assert_eq!(params["expectedRevision"],json!(281474976710655_u64));}else{assert!(params.get("expectedRevision").is_none());}
    }
}

#[tokio::test]
async fn revision_only_change_is_refused_before_reply() {
    let mut engine=FakeEngine::new(false);
    engine.capabilities.push("work-outline-resolve-expected-revision-v1".into());
    engine.outline.lock().unwrap()["userActionRequests"][0]["revision"]=json!(7);
    let (_dir,engine,bridge)=setup_engine(engine).await;
    let revision=bridge.snapshot().await["decisions"][0]["revision"].as_str().unwrap().to_owned();
    bridge.set_read_only(false).await.unwrap();
    engine.outline.lock().unwrap()["userActionRequests"][0]["revision"]=json!(8);
    assert_eq!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err(),"This request changed. Look again in Mast.");
    assert!(engine.writes.lock().unwrap().is_empty());
}
#[tokio::test]
async fn destructive_action_requires_two_presses_and_queues_once() {
    let (_dir,engine,bridge)=setup(true).await;let revision=engine.revision();bridge.set_read_only(false).await.unwrap();
    assert_eq!(bridge.resolve_decision("r","declined",None,&revision).await.unwrap()["status"],"confirmationRequired");
    assert!(engine.writes.lock().unwrap().is_empty());
    assert_eq!(bridge.resolve_decision("r","declined",None,&revision).await.unwrap()["status"],"resolved");
    let writes=engine.writes.lock().unwrap();assert_eq!(writes[0].0,methods::QUEUE_MESSAGE);assert!(writes[0].1["messageId"].as_str().is_some());assert_eq!(writes[1].1["outcome"],"declined");
}
#[tokio::test]
async fn failed_resolution_retries_without_sending_reply_again() {
    let (_dir,engine,bridge)=setup(false).await;let revision=engine.revision();bridge.set_read_only(false).await.unwrap();engine.fail_resolve.store(true,Ordering::SeqCst);
    assert!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err().contains("could not be resolved"));
    assert!(bridge.resolve_decision("r","declined",None,&revision).await.unwrap_err().contains("previous decision"));
    assert_eq!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap()["status"],"resolved");
    let writes=engine.writes.lock().unwrap();assert_eq!(writes.iter().filter(|(method,_)|method==methods::CONTINUE_CHAT_FOR_WORK_ITEM).count(),1);assert_eq!(writes.iter().filter(|(method,_)|method==methods::WORK_OUTLINE_MUTATE).count(),2);
}
#[tokio::test]
async fn changed_request_and_invalid_option_are_refused_before_reply() {
    let (_dir,engine,bridge)=setup(false).await;let revision=engine.revision();bridge.set_read_only(false).await.unwrap();
    assert!(bridge.resolve_decision("r","invalid",None,&revision).await.is_err());
    engine.outline.lock().unwrap()["userActionRequests"][0]["text"]=json!("Different question");
    assert!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err().contains("changed"));
    assert!(engine.writes.lock().unwrap().is_empty());
}
#[tokio::test]
async fn ambiguous_queue_send_is_not_repeated() {
    let (_dir,engine,bridge)=setup(true).await;let revision=engine.revision();bridge.set_read_only(false).await.unwrap();engine.fail_queue.store(true,Ordering::SeqCst);
    assert!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err().contains("not confirmed"));
    assert!(bridge.resolve_decision("r","approved",None,&revision).await.unwrap_err().contains("previous queue send"));
    assert_eq!(engine.writes.lock().unwrap().len(),1);
}
#[tokio::test]
async fn switching_to_read_only_waits_for_other_bridges_action() {
    let (dir,engine,first)=setup(false).await;let revision=engine.revision();first.set_read_only(false).await.unwrap();
    let client=Arc::new(mast_rpc::memory_client(engine.clone()));
    let second=Bridge::start_with_directory(client,"ws://127.0.0.1:0".into(),dir.path().to_owned()).await.unwrap();
    engine.pause_reply.store(true,Ordering::SeqCst);
    let action={let bridge=first.clone();let revision=revision.clone();tokio::spawn(async move {bridge.resolve_decision("r","approved",None,&revision).await})};
    tokio::time::timeout(std::time::Duration::from_secs(2),engine.reply_started.notified()).await.unwrap();
    let mut switch={let bridge=second.clone();tokio::spawn(async move {bridge.set_read_only(true).await})};
    assert!(tokio::time::timeout(std::time::Duration::from_millis(100),&mut switch).await.is_err());
    engine.reply_release.notify_one();
    assert!(action.await.unwrap().is_ok());
    assert!(switch.await.unwrap().is_ok());
    assert!(first.resolve_decision("r","approved",None,&revision).await.unwrap_err().contains("read-only"));
}

#[tokio::test]
async fn queue_edit_uses_host_lease_and_preserves_images() {
    let (dir,engine,bridge)=setup(false).await;
    let begin=||actions::QueueCommand::BeginEdit{chat_id:"c".into(),id:"queue-a".into(),editor_instance_id:"editor-a".into()};
    assert!(bridge.queue_action(begin()).await.unwrap_err().contains("read-only"));
    assert!(engine.writes.lock().unwrap().is_empty());
    bridge.set_read_only(false).await.unwrap();
    assert_eq!(bridge.queue_action(begin()).await.unwrap(),json!({"outcome":"acquired","leaseId":"lease-a","text":"Look","expiresAtMs":999}));
    assert_eq!(bridge.queue_action(actions::QueueCommand::RenewEdit{chat_id:"c".into(),id:"queue-a".into(),lease_id:"lease-a".into()}).await.unwrap()["outcome"],"renewed");
    assert_eq!(bridge.queue_action(actions::QueueCommand::FinishEdit{chat_id:"c".into(),id:"queue-a".into(),lease_id:"lease-a".into(),action:actions::QueueEditAction::Commit,text:Some(" Revised ".into())}).await.unwrap()["outcome"],"committed");
    let writes=engine.writes.lock().unwrap();
    assert_eq!(writes[0],(methods::BEGIN_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"c","id":"queue-a","editorDeviceId":"device","editorInstanceId":"editor-a","targetDeviceId":"device"})));
    assert_eq!(writes[1],(methods::READ_ATTACHMENT_CHUNK.into(),json!({"path":"/example/original.png","offset":0,"targetDeviceId":"device"})));
    assert_eq!(writes[2],(methods::RENEW_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"c","id":"queue-a","leaseId":"lease-a","targetDeviceId":"device"})));
    assert_eq!(writes[3],(methods::UPLOAD_CHUNK.into(),json!({"uploadId":"c0dea436da68175380595f3cf14686e1a6e4f55c29e469cc6e6a18655801c9b3","seq":0,"data":"YWJj","targetDeviceId":"device"})));
    assert_eq!(writes[4],(methods::UPLOAD_COMMIT.into(),json!({"uploadId":"c0dea436da68175380595f3cf14686e1a6e4f55c29e469cc6e6a18655801c9b3","fileName":"original.png","targetDeviceId":"device"})));
    assert_eq!(writes[5],(methods::FINISH_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"c","id":"queue-a","leaseId":"lease-a","action":"commit","text":"Revised","expectedTextHash":"hash-a","targetDeviceId":"device","attachments":["/example/image.png"]})));
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("queueEditResult"));
}
#[tokio::test]
async fn queue_edit_discard_requires_confirmation() {
    let (_,engine,bridge)=setup(false).await;bridge.set_read_only(false).await.unwrap();
    bridge.queue_action(actions::QueueCommand::BeginEdit{chat_id:"c".into(),id:"queue-a".into(),editor_instance_id:"editor-a".into()}).await.unwrap();
    let discard=||actions::QueueCommand::FinishEdit{chat_id:"c".into(),id:"queue-a".into(),lease_id:"lease-a".into(),action:actions::QueueEditAction::Discard,text:None};
    assert_eq!(bridge.queue_action(discard()).await.unwrap()["outcome"],"confirmationRequired");
    assert_eq!(bridge.queue_action(discard()).await.unwrap()["outcome"],"discarded");
    assert_eq!(engine.writes.lock().unwrap().last().unwrap(),&(methods::FINISH_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"c","id":"queue-a","leaseId":"lease-a","action":"discard","text":null,"expectedTextHash":"hash-a","targetDeviceId":"device"})));
}

#[tokio::test]
async fn queue_edit_releases_unsupported_appshot_context() {
    let mut fake=FakeEngine::new(false);fake.queue_appshot=true;
    let (_,engine,bridge)=setup_engine(fake).await;bridge.set_read_only(false).await.unwrap();
    let error=bridge.queue_action(actions::QueueCommand::BeginEdit{chat_id:"c".into(),id:"queue-a".into(),editor_instance_id:"editor-a".into()}).await.unwrap_err();
    assert!(error.contains("Appshot"));
    assert_eq!(engine.writes.lock().unwrap().last().unwrap(),&(methods::FINISH_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"c","id":"queue-a","leaseId":"lease-a","action":"cancel","targetDeviceId":"device"})));
}
