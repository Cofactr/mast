use std::sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}};
use async_trait::async_trait;
use futures::StreamExt;
use mast_next_shell::bridge::{Bridge,actions};
use mast_rpc::{methods,RpcError,RpcReply,RpcService};
use serde_json::{json,Value};

struct FakeEngine { outline:Mutex<Value>, writes:Mutex<Vec<(String,Value)>>, capabilities:Vec<String>, conflict:AtomicBool, fail_resolve:AtomicBool, fail_queue:AtomicBool, pause_reply:AtomicBool, reply_started:tokio::sync::Notify, reply_release:tokio::sync::Notify, busy:bool }
impl FakeEngine {
    fn new(busy:bool)->Self {Self {outline:Mutex::new(json!({"spaceId":"s","available":true,"items":[{"id":"i","spaceId":"s","title":"Item"}],"userActionRequests":[{"id":"r","spaceId":"s","workItemId":"i","chatId":"c","text":"Ship?","kind":"approve","state":"open"}]})),writes:Mutex::new(vec![]),capabilities:vec![],conflict:AtomicBool::new(false),fail_resolve:AtomicBool::new(false),fail_queue:AtomicBool::new(false),pause_reply:AtomicBool::new(false),reply_started:tokio::sync::Notify::new(),reply_release:tokio::sync::Notify::new(),busy}}
    fn revision(&self)->String {
        let snapshot:mast_proto::WorkOutlineSnapshot=serde_json::from_value(self.outline.lock().unwrap().clone()).unwrap();
        actions::request_revision(&snapshot.user_action_requests[0]).unwrap()
    }
}
#[async_trait]
impl RpcService for FakeEngine {
    async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
        let frame=match method {
            methods::ENGINE_INFO=>return Ok(RpcReply::Value(if self.capabilities.is_empty() {json!({"deviceId":"device","workspaceScope":"local"})} else {json!({"deviceId":"device","workspaceScope":"local","capabilities":self.capabilities})})),
            methods::LIST_AGENT_ACCOUNTS=>return Ok(RpcReply::Value(json!({"accounts":[],"warnings":[]}))),
            methods::WATCH_SPACES=>json!([{"id":"s","deviceId":"device","path":"/example","createdAt":"2026-01-01T00:00:00Z"}]),
            methods::WATCH_CHATS=>json!([{"id":"c","deviceId":"device","spaceId":"s","title":"Chat","archived":false,"cwd":null,"branch":null,"checkoutId":null,"config":null,"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z"}]),
            methods::WATCH_SESSIONS=>if self.busy {json!([{"chatId":"c","deviceId":"device","status":"working","startedAt":null,"updatedAt":"2026-01-01T00:00:00Z"}])} else {json!([])},
            methods::WATCH_WORK_OUTLINE=>self.outline.lock().unwrap().clone(),
            methods::CONTINUE_CHAT_FOR_WORK_ITEM=>{self.writes.lock().unwrap().push((method.into(),params));if self.pause_reply.load(Ordering::SeqCst){self.reply_started.notify_one();self.reply_release.notified().await;}return Ok(RpcReply::Value(json!({"state":"started"})))},
            methods::QUEUE_MESSAGE=>{let id=params["messageId"].clone();self.writes.lock().unwrap().push((method.into(),params));if self.fail_queue.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("simulated lost acknowledgement".into()))}return Ok(RpcReply::Value(json!({"id":id})))},
            methods::WORK_OUTLINE_MUTATE=>{self.writes.lock().unwrap().push((method.into(),params));if self.conflict.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("work-outline/revisionConflict: request changed".into()))}if self.fail_resolve.swap(false,Ordering::SeqCst){return Err(RpcError::Failed("simulated failure".into()))} return Ok(RpcReply::Value(json!({})))},
            _=>return Err(RpcError::UnknownMethod(method.into())),
        };
        Ok(RpcReply::Stream(futures::stream::iter(vec![frame]).chain(futures::stream::pending()).boxed()))
    }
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
