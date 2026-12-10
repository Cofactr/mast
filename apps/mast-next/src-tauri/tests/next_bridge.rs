use std::{sync::{Arc,Mutex},future::Future,pin::Pin};
use mast_next_core::{Ask,AskResolution,Change,Project,Workflow,WorkflowVersion};
use mast_next_shell::next_bridge::{AnswerAsk,Command,Interrupt,NextBridge,Runtime,SendMessage,SideChatOpen,StartSideChat};
use serde_json::json;

#[derive(Default)]
struct FakeRuntime {calls:Mutex<Vec<String>>}
impl Runtime for FakeRuntime {
    fn queue_edit<'a>(&'a self,v:&'a mast_next_shell::next_bridge::QueueEdit)->Pin<Box<dyn Future<Output=Result<serde_json::Value,String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("edit:{:?}:{}",v.action,v.id));Ok(json!({"outcome":"discarded"}))})}
    fn queue_action<'a>(&'a self,v:&'a mast_next_shell::next_bridge::QueueMutation)->Pin<Box<dyn Future<Output=Result<serde_json::Value,String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("queue:{:?}:{}",v.action,v.id));Ok(json!({"changed":true,"removed":true,"sent":true}))})}
    fn watch_queue<'a>(&'a self,_chat_id:&'a str)->Pin<Box<dyn Future<Output=Result<tokio::sync::mpsc::Receiver<serde_json::Value>,String>>+Send+'a>> {Box::pin(async {let (sender,receiver)=tokio::sync::mpsc::channel(1);sender.send(json!({"items":[{"id":"message-a","text":"Hello","issuedBy":"device-a","issuedAt":100}],"rejectedSends":[]})).await.unwrap();Ok(receiver)})}
    fn retry_errored_turn<'a>(&'a self,v:&'a mast_next_shell::next_bridge::RetryErroredTurn)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("retry:{}:{}",v.chat_id,v.error_entry_id));Ok(())})}
    fn interrupted_run_action<'a>(&'a self,v:&'a mast_next_shell::next_bridge::InterruptedRunAction,resume:bool)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("recovery:{}:{resume}",v.chat_id));Ok(())})}
    fn respond_to_input<'a>(&'a self,v:&'a mast_next_shell::next_bridge::RespondToInput)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(serde_json::to_string(v).unwrap());Ok(())})}
    fn send_message<'a>(&'a self,v:&'a SendMessage)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("send:{}:{}",v.chat_id,v.text));Ok(())})}
    fn interrupt<'a>(&'a self,v:&'a Interrupt)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("interrupt:{}",v.chat_id));Ok(())})}
    fn start_side_chat<'a>(&'a self,chat_id:&'a str,cwd:&'a str,open:&'a SideChatOpen)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.calls.lock().unwrap().push(format!("side:{chat_id}:{cwd}:{}:{}",open.harness,open.prompt));Ok(())})}
}
#[tokio::test]
async fn queue_edit_discard_requires_two_presses() {
    let dir=tempfile::tempdir().unwrap();let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    let command:Command=serde_json::from_value(json!({"type":"queueEdit","input":{"chatId":"chat-a","id":"item-a","action":"discard","leaseId":"lease-a","operationId":"discard-a"}})).unwrap();
    assert_eq!(bridge.execute(command.clone()).await.unwrap()["status"],"confirmationRequired");assert!(runtime.calls.lock().unwrap().is_empty());
    assert_eq!(bridge.execute(command).await.unwrap()["outcome"],"discarded");assert_eq!(runtime.calls.lock().unwrap().len(),1);
}
#[tokio::test]
async fn queue_mutations_require_confirmation() {
    let dir=tempfile::tempdir().unwrap();let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    let make=||serde_json::from_value::<Command>(json!({"type":"queueMutation","input":{"chatId":"chat-a","id":"item-a","action":"remove","operationId":"remove-a"}})).unwrap();
    assert_eq!(bridge.execute(make()).await.unwrap()["status"],"confirmationRequired");assert!(runtime.calls.lock().unwrap().is_empty());
    let result=bridge.execute(make()).await.unwrap();assert_eq!(result["applied"],true);assert_eq!(runtime.calls.lock().unwrap().len(),1);
}
#[tokio::test]
async fn queue_watch_translates_frames_to_domain_chat_ids() {
    let dir=tempfile::tempdir().unwrap();let bridge=NextBridge::open(dir.path(),Arc::new(FakeRuntime::default())).unwrap();
    let mut stream=bridge.watch_queue("chat-a".into()).await.unwrap();let frame=stream.recv().await.unwrap();
    assert_eq!(frame.chat_id,"chat-a");assert_eq!(frame.items[0].id,"message-a");assert!(!frame.items[0].hold_for_turn_end);
}
#[tokio::test]
async fn recovery_commands_are_idempotent() {
    let dir=tempfile::tempdir().unwrap();let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    let inputs=[json!({"type":"retryErroredTurn","input":{"chatId":"chat-a","errorEntryId":"error-a","operationId":"retry-a"}}),json!({"type":"resumeInterruptedRun","input":{"chatId":"chat-a","operationId":"resume-a"}}),json!({"type":"dismissInterruptedRun","input":{"chatId":"chat-a","operationId":"dismiss-a"}})];
    let commands:Vec<Command>=inputs.into_iter().map(|value|serde_json::from_value(value).unwrap()).collect();
    assert!(runtime.calls.lock().unwrap().is_empty());
    for command in &commands {bridge.execute(command.clone()).await.unwrap();bridge.execute(command.clone()).await.unwrap();}
    assert_eq!(*runtime.calls.lock().unwrap(),vec!["retry:chat-a:error-a","recovery:chat-a:true","recovery:chat-a:false"]);
    drop(bridge);
    let reopened=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    for command in commands {reopened.execute(command).await.unwrap();}
    assert_eq!(runtime.calls.lock().unwrap().len(),3);
}
#[tokio::test]
async fn agent_input_uses_the_guard_and_forwards_answers() {
    let dir=tempfile::tempdir().unwrap();let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    let input=json!({"chatId":"chat-a","requestId":"request-a","answers":[{"questionId":"question-a","labels":["Yes"]}],"operationId":"answer-a"});
    let command:Command=serde_json::from_value(json!({"type":"respondToInput","input":input})).unwrap();
    assert!(runtime.calls.lock().unwrap().is_empty());
    bridge.execute(command).await.unwrap();
    let calls=runtime.calls.lock().unwrap();assert_eq!(serde_json::from_str::<serde_json::Value>(&calls[0]).unwrap(),input);
}
fn seed(path:&std::path::Path) {
    let mut store=mast_next_core::Store::open(path).unwrap();
    let definition=serde_json::from_value(json!({"version":1,"name":"sample","title":"Sample","trigger":{"kind":"manual"},"start":"work","nodes":{"work":{"kind":"end","title":"Work"}},"edges":[]})).unwrap();
    store.create_project("project",serde_json::from_value::<Project>(json!({"id":"project-a","name":"Example","workflowId":"workflow-a"})).unwrap(),Workflow{id:"workflow-a".into(),name:"Sample".into()},WorkflowVersion{id:"version-a".into(),workflow_id:"workflow-a".into(),definition,layout:None}).unwrap();
    store.raise_ask("ask",serde_json::from_value::<Ask>(json!({"id":"ask-a","projectId":"project-a","ticketId":null,"runId":null,"nodeId":null,"kind":"choose","title":"Proceed?","detail":"Choose","options":[{"key":"yes","label":"Yes","danger":false,"primary":true},{"key":"stop","label":"Stop","danger":true,"primary":false}],"resolution":null})).unwrap()).unwrap();
}
#[tokio::test]
async fn plan_approval_uses_guard_and_audit() {
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path());
    let mut store = mast_next_core::Store::open(dir.path()).unwrap();
    let run = serde_json::from_value(json!({"id":"plan-run","projectId":"project-a","ticketId":null,"workflowVersionId":"version-a","title":"Plan","state":"waiting","currentNode":"gate"})).unwrap();
    store.start_run("start-plan", run).unwrap();
    let proposal = json!([{"key":"a","title":"A","description":"Details","dependsOn":[]}]);
    let ask = serde_json::from_value::<Ask>(json!({"id":"plan-ask","projectId":"project-a","ticketId":null,"runId":"plan-run","nodeId":"gate","kind":"approval","title":"Approve","detail":"Approve","proposedTickets":proposal,"options":[{"key":"approved","label":"Approve","danger":true,"primary":true}],"resolution":null})).unwrap();
    store.raise_ask("raise-plan", ask).unwrap();
    drop(store);
    let bridge = NextBridge::open(dir.path(), Arc::new(FakeRuntime::default())).unwrap();
    let input = json!({"type":"approvePlan","input":{"askId":"plan-ask","expected":proposal,"tickets":proposal,"resolution":{"key":"approved","label":"Approve","by":"you"},"operationId":"approve-plan"}});
    let command: Command = serde_json::from_value(input.clone()).unwrap();
    assert_eq!(bridge.execute(command.clone()).await.unwrap()["status"], "confirmationRequired");
    let mut changed = input;
    changed["input"]["tickets"][0]["title"] = json!("Changed");
    assert_eq!(bridge.execute(serde_json::from_value(changed).unwrap()).await.unwrap()["status"], "confirmationRequired");
    assert_eq!(bridge.execute(command.clone()).await.unwrap()["status"], "confirmationRequired");
    assert_eq!(bridge.execute(command.clone()).await.unwrap()["status"], "done");
    assert_eq!(bridge.execute(command).await.unwrap()["status"], "done");
    assert_eq!(bridge.project("project-a").unwrap().tickets.len(), 1);
    let audit = std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap();
    assert!(audit.contains("approvePlan") && audit.contains("commandCompleted"));
}
#[tokio::test]
async fn snapshots_and_guarded_commands_use_the_independent_store() {
    let dir=tempfile::tempdir().unwrap();seed(dir.path());
    let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    let global=bridge.watch_global().unwrap();let project=bridge.watch_project("project-a").unwrap();
    assert!(matches!(global.recv().unwrap(),Change::Global(_)));assert!(matches!(project.recv().unwrap(),Change::Project(_)));
    let answer=||Command::AnswerAsk(AnswerAsk{ask_id:"ask-a".into(),operation_id:"answer-a".into(),resolution:AskResolution{key:"yes".into(),label:"Yes".into(),by:"user".into()}});
    
    bridge.execute(answer()).await.unwrap();bridge.execute(answer()).await.unwrap();
    assert!(matches!(global.try_recv().unwrap(),Change::Global(_)));assert!(matches!(project.try_recv().unwrap(),Change::Project(_)));assert!(global.try_recv().is_err());
    assert!(bridge.project("project-a").unwrap().asks[0].resolution.is_some());
    bridge.execute(Command::SendMessage(SendMessage{chat_id:"chat-a".into(),text:"Hello".into(),operation_id:"send-a".into(),attachments:vec![]})).await.unwrap();
    let stop=||Command::Interrupt(Interrupt{chat_id:"chat-a".into(),operation_id:"stop-a".into()});
    assert_eq!(bridge.execute(stop()).await.unwrap()["status"],"confirmationRequired");bridge.execute(stop()).await.unwrap();
    assert_eq!(*runtime.calls.lock().unwrap(),vec!["send:chat-a:Hello","interrupt:chat-a"]);
    assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("commandCompleted"));
}

#[test]
fn real_fixture_populates_empty_store_without_overwriting_existing_data() {
    let directory=tempfile::tempdir().unwrap();
    mast_next_shell::next_bridge::seed_fixture(directory.path()).unwrap();
    let store=mast_next_core::Store::open(directory.path()).unwrap();
    let snapshot=store.global_snapshot().unwrap();
    assert_eq!(snapshot.map.projects.len(),8);
    assert!(snapshot.map.projects.iter().map(|project|project.ticket_count).sum::<usize>()>0);
    drop(store);
    mast_next_shell::next_bridge::seed_fixture(directory.path()).unwrap();
    assert_eq!(mast_next_core::Store::open(directory.path()).unwrap().global_snapshot().unwrap().revision,snapshot.revision);
}

#[tokio::test]
async fn every_write_command_obeys_the_guard() {
    let directory=tempfile::tempdir().unwrap();seed(directory.path());
    let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(directory.path(),runtime.clone()).unwrap();
    let run=serde_json::from_value(json!({"id":"run-a","projectId":"project-a","ticketId":null,"workflowVersionId":"version-a","title":"Run","state":"queued","currentNode":null})).unwrap();
    let commands=vec![
        Command::AnswerAsk(AnswerAsk{ask_id:"ask-a".into(),operation_id:"answer-a".into(),resolution:AskResolution{key:"yes".into(),label:"Yes".into(),by:"user".into()}}),
        Command::StartRun(mast_next_shell::next_bridge::StartRun{run,operation_id:"run-a".into(),config:None}),
        Command::SendMessage(SendMessage{chat_id:"chat-a".into(),text:"Hello".into(),operation_id:"send-a".into(),attachments:vec![]}),
        Command::Interrupt(Interrupt{chat_id:"chat-a".into(),operation_id:"stop-a".into()}),
    ];
    assert!(runtime.calls.lock().unwrap().is_empty());
    assert!(bridge.project("project-a").unwrap().runs.is_empty());
    
    assert!(bridge.execute(commands[1].clone()).await.unwrap_err().message.contains("execution directory"));
    assert!(bridge.project("project-a").unwrap().runs.is_empty());
    assert!(serde_json::from_value::<Command>(json!({"type":"arbitraryRpc","input":{"method":"danger"}})).is_err());
}

#[tokio::test]
async fn dangerous_ask_option_requires_the_same_intent_twice() {
    let dir=tempfile::tempdir().unwrap();seed(dir.path());let bridge=NextBridge::open(dir.path(),Arc::new(FakeRuntime::default())).unwrap();
    let answer=||Command::AnswerAsk(AnswerAsk{ask_id:"ask-a".into(),operation_id:"answer-danger".into(),resolution:AskResolution{key:"stop".into(),label:"Stop".into(),by:"user".into()}});
    assert_eq!(bridge.execute(answer()).await.unwrap()["status"],"confirmationRequired");
    assert!(bridge.project("project-a").unwrap().asks[0].resolution.is_none());
    assert_eq!(bridge.execute(answer()).await.unwrap()["status"],"done");
}

#[test]
fn fixture_does_not_modify_space_only_store() {
    let directory=tempfile::tempdir().unwrap();
    let mut store=mast_next_core::Store::open(directory.path()).unwrap();
    store.put_space("space-a",mast_next_core::Space{id:"space-a".into(),name:"Example".into()}).unwrap();
    let revision=store.global_snapshot().unwrap().revision;drop(store);
    mast_next_shell::next_bridge::seed_fixture(directory.path()).unwrap();
    let snapshot=mast_next_core::Store::open(directory.path()).unwrap().global_snapshot().unwrap();
    assert_eq!(snapshot.revision,revision);assert!(snapshot.map.projects.is_empty());assert_eq!(snapshot.spaces.len(),1);
}

#[tokio::test]
async fn destructive_ask_requires_confirmation_even_for_an_unmarked_option() {
    let dir=tempfile::tempdir().unwrap();seed(dir.path());
    let mut store=mast_next_core::Store::open(dir.path()).unwrap();
    let ask:Ask=serde_json::from_value(json!({"id":"ask-destructive","projectId":"project-a","ticketId":null,"runId":null,"nodeId":null,"kind":"approval","title":"Stop?","detail":"Confirm","destructive":true,"options":[{"key":"yes","label":"Yes","danger":false,"primary":true}],"resolution":null})).unwrap();
    store.raise_ask("raise-destructive",ask).unwrap();drop(store);
    let bridge=NextBridge::open(dir.path(),Arc::new(FakeRuntime::default())).unwrap();
    let command=||Command::AnswerAsk(AnswerAsk{ask_id:"ask-destructive".into(),operation_id:"answer-destructive".into(),resolution:AskResolution{key:"yes".into(),label:"Yes".into(),by:"user".into()}});
    assert_eq!(bridge.execute(command()).await.unwrap()["status"],"confirmationRequired");
    assert_eq!(bridge.execute(command()).await.unwrap()["status"],"done");
}

#[derive(Default)]
struct FakeRunner {resumes:Mutex<usize>,starts:Mutex<Vec<(String,mast_next_core::Run)>>}
impl mast_next_shell::next_bridge::RunExecutor for FakeRunner {
    fn start_run<'a>(&'a self,id:&'a str,run:mast_next_core::Run)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'a>> {Box::pin(async move {self.starts.lock().unwrap().push((id.into(),run));Ok(())})}
    fn resume_all(&self)->Pin<Box<dyn Future<Output=Result<(),String>>+Send+'_>> {Box::pin(async move {*self.resumes.lock().unwrap()+=1;Ok(())})}
}
#[tokio::test]
async fn startup_recovers_and_guarded_start_dispatches_pinned_run() {
    let directory=tempfile::tempdir().unwrap();let mut store=mast_next_core::Store::open(directory.path()).unwrap();
    let root=directory.path().to_string_lossy().to_string();
    let project=serde_json::from_value(json!({"id":"project-a","name":"Example","workflowId":"workflow-a","executionRoot":root})).unwrap();
    let workflow=Workflow{id:"workflow-a".into(),name:"Example".into()};
    let version:WorkflowVersion=serde_json::from_value(json!({"id":"version-a","workflowId":"workflow-a","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"finish","nodes":{"finish":{"kind":"end","title":"Finish"}},"edges":[]},"layout":null})).unwrap();
    store.create_project("create",project,workflow,version).unwrap();drop(store);
    let runner=Arc::new(FakeRunner::default());let bridge=NextBridge::open_with_recovery(directory.path(),Arc::new(FakeRuntime::default()),runner.clone()).await.unwrap();
    assert_eq!(*runner.resumes.lock().unwrap(),1);
    let run:mast_next_core::Run=serde_json::from_value(json!({"id":"run-a","projectId":"project-a","ticketId":null,"workflowVersionId":"version-a","title":"Example","state":"queued","currentNode":"wrong","cwd":"/wrong"})).unwrap();
    let config:mast_next_core::ChatConfig=serde_json::from_value(json!({"harness":"mock","model":"model-a","reasoning":"high","modelOptions":{"mode":"example"}})).unwrap();
    let command=||Command::StartRun(mast_next_shell::next_bridge::StartRun{run:run.clone(),operation_id:"operation-a".into(),config:Some(config.clone())});
    assert_eq!(bridge.execute(command()).await.unwrap()["status"],"done");
    let calls=runner.starts.lock().unwrap();assert_eq!(calls.len(),1);assert_eq!(calls[0].0,"operation-a");assert_eq!(calls[0].1.current_node.as_deref(),Some("finish"));assert_eq!(calls[0].1.cwd.as_deref(),Some(root.as_str()));assert_eq!(calls[0].1.state,mast_next_core::RunState::Running);assert_eq!(calls[0].1.default_chat_config,Some(config));
}
#[tokio::test]
async fn a_side_chat_on_the_plan_is_a_session_on_the_planners_run_and_leaves_the_planner_alone() {
    let dir=tempfile::tempdir().unwrap();
    {
        let mut store=mast_next_core::Store::open(dir.path()).unwrap();
        let definition=serde_json::from_value(json!({"version":1,"name":"sample","title":"Sample","trigger":{"kind":"manual"},"start":"work","nodes":{"work":{"kind":"end","title":"Work"}},"edges":[]})).unwrap();
        store.create_project("project",serde_json::from_value::<Project>(json!({"id":"project-a","name":"Example","workflowId":"workflow-a","executionRoot":"/work/example"})).unwrap(),Workflow{id:"workflow-a".into(),name:"Sample".into()},WorkflowVersion{id:"version-a".into(),workflow_id:"workflow-a".into(),definition,layout:None}).unwrap();
        store.start_run("run",serde_json::from_value(json!({"id":"run-a","projectId":"project-a","ticketId":null,"workflowVersionId":"version-a","title":"Plan","state":"running","currentNode":"work","cwd":"/work/example","parentRunId":null,"parentExecutionId":null,"generation":0,"loopCounts":{},"startedAt":null,"elapsedMs":null,"panels":[]})).unwrap()).unwrap();
        store.put_chat("planner-chat",serde_json::from_value(json!({"id":"chat-planner","projectId":"project-a","ticketId":null,"role":"agent","name":"Planner","harness":"mock","model":null,"state":"idle","startedAt":null,"waitingOnAskId":null})).unwrap()).unwrap();
        store.put_chat_session("planner-session",mast_next_core::ChatSession{run_id:"run-a".into(),chat_key:"planner".into(),chat_id:"chat-planner".into(),ended:false}).unwrap();
    }
    let runtime=Arc::new(FakeRuntime::default());let bridge=NextBridge::open(dir.path(),runtime.clone()).unwrap();
    let before=bridge.project("project-a").unwrap();
    let command=||Command::StartSideChat(StartSideChat{project_id:"project-a".into(),planner_chat_id:"chat-planner".into(),prompt:"Rethink the cases column".into(),harness:"mock".into(),model:None,operation_id:"side-a".into()});
    let first=bridge.execute(command()).await.unwrap();
    let again=bridge.execute(command()).await.unwrap();
    // one operation id is one chat, on the same key
    assert_eq!(first["chatId"],again["chatId"]);
    let after=bridge.project("project-a").unwrap();
    let sessions:Vec<_>=after.chat_sessions.iter().map(|s|(s.run_id.as_str(),s.chat_key.as_str(),s.chat_id.as_str())).collect();
    assert_eq!(sessions.len(),2);
    assert!(sessions.contains(&("run-a","planner","chat-planner")));
    let side=first["chatId"].as_str().unwrap();
    assert!(sessions.contains(&("run-a","plan-side-1",side)));
    // the planner's session and run are untouched, and the side chat is in the chat list
    assert_eq!(before.chat_sessions.iter().find(|s|s.chat_key=="planner"),after.chat_sessions.iter().find(|s|s.chat_key=="planner"));
    assert_eq!(before.runs,after.runs);
    assert!(bridge.global().unwrap().chats.iter().any(|c|c.id==side && c.project_id.as_deref()==Some("project-a")));
    // the first message has the prompt and a pointer to the planner chat and the project; the planner gets nothing
    let calls=runtime.calls.lock().unwrap();
    assert!(calls.iter().all(|c|c.starts_with("side:")&&!c.starts_with("send:")));
    let call=&calls[0];
    for needle in ["Rethink the cases column","chat-planner","\"Planner\"","project-a","Example","/work/example"] {assert!(call.contains(needle),"{needle} missing in {call}");}
    drop(calls);
    // a different operation id is a second side chat
    let second=bridge.execute(Command::StartSideChat(StartSideChat{project_id:"project-a".into(),planner_chat_id:"chat-planner".into(),prompt:"Another".into(),harness:"mock".into(),model:None,operation_id:"side-b".into()})).await.unwrap();
    assert_ne!(second["chatId"],first["chatId"]);
    assert!(bridge.project("project-a").unwrap().chat_sessions.iter().any(|s|s.chat_key=="plan-side-2"));
    // a chat that is not the project's planner is refused
    let refused=bridge.execute(Command::StartSideChat(StartSideChat{project_id:"project-a".into(),planner_chat_id:"nope".into(),prompt:"x".into(),harness:"mock".into(),model:None,operation_id:"side-c".into()})).await;
    assert!(refused.is_err());
}
