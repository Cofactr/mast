use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
use async_trait::async_trait;
use futures::{SinkExt, StreamExt};
use mast_rpc::{methods, RpcError, RpcReply, RpcService};
use mast_next_shell::bridge::{Bridge, mapping::map_snapshot};
use serde_json::{json, Value};

fn outline() -> mast_proto::WorkOutlineSnapshot {
    serde_json::from_value(json!({"spaceId":"space-a","available":true,"items":[
        {"id":"project-a","spaceId":"space-a","title":"Harbor","isProject":true},
        {"id":"item-a","spaceId":"space-a","title":"Review","parentWorkItemId":"project-a","chatIds":["chat-a"],"depth":1,"createdAt":1000,"effectiveStatus":"userActionRequired"}],
        "userActionRequests":[{"id":"decision-a","spaceId":"space-a","workItemId":"item-a","chatId":"chat-a","text":"Review the change","state":"open","createdAt":2000}]})).unwrap()
}

#[test]
fn maps_projects_items_and_open_requests() {
    let snapshot = map_snapshot(&[], &[outline()], &[], &[], &Default::default(), &Default::default(), None);
    assert_eq!(snapshot["projects"][0]["id"], "project-a");
    assert!(snapshot["projects"][0].get("workflow").is_none());
    assert!(snapshot["items"][0].get("workflowStep").is_none());
    assert_eq!(snapshot["items"][1]["projectId"], "project-a");
    assert_eq!(snapshot["items"][1]["itemRef"], "mast-item:space-a/item-a");
    assert!(snapshot["items"][1]["itemUrl"].is_null());
    assert_eq!(snapshot["decisions"][0]["chatId"], "chat-a");
    assert_eq!(snapshot["decisions"][0]["itemTitle"], "Review");
    assert_eq!(snapshot["decisions"][0]["createdAt"], 2000);
    assert_eq!(snapshot["items"][1]["statusLabel"], "Needs you");
    assert_eq!(snapshot["items"][1]["depth"], 1);
    assert_eq!(snapshot["items"][1]["createdAt"], 1000);
    assert!(snapshot["items"][1]["completedAt"].is_null());
    assert_eq!(snapshot["items"][0]["isProject"], true);
    for key in ["spaces","projects","items","decisions","chats","accounts"] { assert!(snapshot[key].is_array(), "{key}"); }
    let contract = include_str!("../../src/api/contract.ts");
    for (collection, expected) in [
        ("projects", &["id","spaceId","name"][..]),
        ("items", &["id","spaceId","projectId","parentId","depth","isProject","completedAt","createdAt","title","status","statusLabel","externalReferences","chatIds","itemUrl","itemRef"][..]),
        ("decisions", &["id","itemId","itemTitle","createdAt","chatId","kind","text","info","links","facts","revision","options","deepLink"][..]),
    ] {
        let object = snapshot[collection][0].as_object().unwrap();
        assert_eq!(object.len(), expected.len());
        for key in expected { assert!(object.contains_key(*key), "missing {collection}.{key}"); assert!(contract.contains(&format!("{key}:")), "contract missing {key}"); }
    }
}

#[test]
fn maps_managed_account_usage_without_history() {
    let managed: mast_proto::ManagedAccountsSnapshot = serde_json::from_value(json!({"accounts":[{"id":"account-a","harness":"codex","label":"Team","signedIn":true,"usageWindows":[{"label":"Weekly","usedFraction":0.5,"resetsAt":null}]},{"id":"account-b","harness":"codex","label":"Other","signedIn":false,"usageNote":"Not signed in"}],"projectDefaults":[],"chatPins":[]})).unwrap();
    let snapshot = map_snapshot(&[], &[], &[], &[], &Default::default(), &managed, None);
    assert_eq!(snapshot["accounts"][0]["name"], "Team");
    assert_eq!(snapshot["accounts"][0]["usagePercent"], 50.0);
    assert_eq!(snapshot["accounts"][0]["usage"], 50.0);
    assert!(snapshot["accounts"][0]["usageUnavailableReason"].is_null());
    assert!(snapshot["accounts"][0]["usageHistory"].is_null());
    assert!(snapshot["accounts"][1]["usage"].is_null());
    assert_eq!(snapshot["accounts"][1]["usageUnavailableReason"], "Not signed in");
}

#[test]
fn maps_chat_activity_and_timestamp() {
    let chat: mast_proto::Chat = serde_json::from_value(json!({"id":"chat-a","deviceId":"device-a","title":"Review","archived":false,"cwd":null,"branch":null,"checkoutId":null,"config":null,"lastMessagePreview":null,"lastMessageAt":"2026-01-01T00:00:00Z","createdAt":"2026-01-01T00:00:00Z"})).unwrap();
    let session: mast_proto::Session = serde_json::from_value(json!({"chatId":"chat-a","deviceId":"device-a","status":"working","startedAt":null,"updatedAt":"2026-01-01T00:01:00Z"})).unwrap();
    let snapshot = map_snapshot(&[], &[], &[chat], &[session], &Default::default(), &Default::default(), None);
    assert_eq!(snapshot["chats"][0]["isActive"], true);
    assert_eq!(snapshot["chats"][0]["lastActivityAt"], 1767225660000_i64);
}

#[test]
fn maps_all_effective_status_labels() {
    let mut outline = outline();
    for (status, expected) in [("active","In progress"),("pending","Not started"),("completed","Done"),("userActionRequired","Needs you")] {
        outline.items[1].effective_status = serde_json::from_value(json!(status)).unwrap();
        let snapshot = map_snapshot(&[], &[outline.clone()], &[], &[], &Default::default(), &Default::default(), None);
        assert_eq!(snapshot["items"][1]["status"], status);
        assert_eq!(snapshot["items"][1]["statusLabel"], expected);
    }
}

fn fixture_chat(id:&str, parent:Option<&str>) -> mast_proto::Chat {
    serde_json::from_value(json!({"id":id,"deviceId":"device-a","spaceId":"space-a","title":"Chat","archived":false,"cwd":null,"branch":null,"checkoutId":null,"config":null,"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z","parentChatId":parent})).unwrap()
}
struct TitleEngine {reads:AtomicUsize}
#[async_trait]
impl RpcService for TitleEngine {
    async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
        if method==methods::WATCH_CHATS {
            let named=fixture_chat("named",None);let mut untitled=fixture_chat("untitled",None);untitled.title=None;
            return Ok(RpcReply::Stream(futures::stream::iter(vec![json!([named,untitled])]).chain(futures::stream::pending()).boxed()));
        }
        if method==methods::WATCH_DOC_MESSAGES {
            self.reads.fetch_add(1,Ordering::SeqCst);
            let value=json!({"reset":[{"id":"message","role":"user","parts":[{"kind":"text","id":"text","text":"[Message from Mast chat Harbor] # Verify the release"}],"createdAt":1,"deviceId":"device"}]});
            return Ok(RpcReply::Stream(futures::stream::iter(vec![value]).chain(futures::stream::pending()).boxed()));
        }
        FakeEngine.handle(method,params).await
    }
}
#[tokio::test]
async fn display_title_uses_engine_title_and_fetches_untitled_first_prompt() {
    let engine=Arc::new(TitleEngine {reads:AtomicUsize::new(0)});
    let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(engine.clone()))).await.unwrap();
    let mut updates=bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {
        let snapshot=bridge.snapshot().await;
        let chats=snapshot["chats"].as_array().unwrap();
        if let Some(chat)=chats.iter().find(|c|c["id"]=="untitled") && chat["displayTitle"]=="Verify the release" {
            assert_eq!(chats.iter().find(|c|c["id"]=="named").unwrap()["displayTitle"],"Chat");break;
        }
        updates.recv().await.unwrap();
    }}).await.unwrap();
    assert_eq!(engine.reads.load(Ordering::SeqCst),1);
}
#[test]
fn chooses_decision_chat_in_fallback_order() {
    let mut tree = outline();
    tree.items[0].chat_ids = vec!["worker".into(),"coordinator".into()];
    tree.items[1].chat_ids = vec!["ancestor".into()];
    let chats = vec![fixture_chat("chat-a",None),fixture_chat("ancestor",None),fixture_chat("worker",Some("coordinator")),fixture_chat("coordinator",None)];
    let mapped = |tree:&mast_proto::WorkOutlineSnapshot,chats:&[mast_proto::Chat],locator|map_snapshot(&[], &[tree.clone()],chats,&[],&Default::default(),&Default::default(),locator);
    let value = mapped(&tree,&chats,Some("fixture"));
    assert_eq!(value["decisions"][0]["deepLink"]["kind"],"originChat");
    assert_eq!(value["decisions"][0]["deepLink"]["url"],"mast://open/chat/chat-a?workspace=fixture");
    tree.user_action_requests[0].chat_id.clear();
    assert_eq!(mapped(&tree,&chats,Some("fixture"))["decisions"][0]["deepLink"]["kind"],"ancestorChat");
    tree.items[1].chat_ids.clear();
    let link = mapped(&tree,&chats,Some("fixture"))["decisions"][0]["deepLink"].clone();
    assert_eq!(link["kind"],"projectCoordinator"); assert_eq!(link["chatId"],"coordinator");
    assert_eq!(mapped(&tree,&chats,None)["decisions"][0]["deepLink"]["kind"],"unavailable");
    tree.items[0].chat_ids.clear();
    assert_eq!(mapped(&tree,&chats,Some("fixture"))["decisions"][0]["deepLink"]["kind"],"unavailable");
}

struct FakeEngine;

struct RecentEngine {change:Arc<tokio::sync::Notify>}
#[async_trait]
impl RpcService for RecentEngine {
    async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
        if method==methods::WATCH_WORK_OUTLINE {
            let initial=serde_json::to_value(outline()).unwrap();let mut changed=initial.clone();
            changed["items"][1]["effectiveStatus"]=json!("completed");
            changed["userActionRequests"][0]["state"]=json!("resolved");
            changed["userActionRequests"][0]["resolution"]=json!({"at":mast_next_shell::bridge::recent::now(),"outcome":"approved","via":"card"});
            let change=self.change.clone();let next=futures::stream::once(async move {change.notified().await;changed});
            return Ok(RpcReply::Stream(futures::stream::iter(vec![initial]).chain(next).chain(futures::stream::pending()).boxed()));
        }
        FakeEngine.handle(method,params).await
    }
}
#[tokio::test]
async fn recent_feed_updates_in_snapshot_and_patches() {
    let change=Arc::new(tokio::sync::Notify::new());
    let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(Arc::new(RecentEngine {change:change.clone()})))).await.unwrap();
    let mut updates=bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {if bridge.snapshot().await["ready"]==true {break}updates.recv().await.unwrap();}}).await.unwrap();
    let mut patches=mast_next_shell::bridge::deltas::UpdateStream::new(bridge.clone(),true).await;
    assert_eq!(patches.next().await.unwrap()["type"],"snapshot");
    change.notify_one();
    let event=tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {
        let event=patches.next().await.unwrap();
        if event["upserts"]["recent"].as_array().is_some_and(|entries|entries.len()==2) {break event}
    }}).await.unwrap();
    let recent=event["upserts"]["recent"].as_array().unwrap();
    assert!(recent.iter().any(|entry|entry["kind"]=="decisionResolved" && entry["outcome"]=="approved" && entry["via"]=="card"));
    assert!(recent.iter().any(|entry|entry["kind"]=="itemStatusChanged" && entry["projectId"]=="project-a"));
    assert_eq!(bridge.snapshot().await["recent"],event["upserts"]["recent"]);
}

struct ScaleEngine { outline:Value, chats:Value, change:Arc<tokio::sync::Notify> }
#[async_trait]
impl RpcService for ScaleEngine {
    async fn handle(&self, method:&str, params:Value) -> Result<RpcReply,RpcError> {
        if method==methods::WATCH_CHATS {
            return Ok(RpcReply::Stream(futures::stream::iter(vec![self.chats.clone()]).chain(futures::stream::pending()).boxed()));
        }
        if method==methods::WATCH_WORK_OUTLINE {
            let first=self.outline.clone();
            let mut changed=first.clone();
            changed["userActionRequests"][0]["text"]=json!("Review the updated change");
            let change=self.change.clone();
            let next=futures::stream::once(async move {change.notified().await;changed});
            return Ok(RpcReply::Stream(futures::stream::iter(vec![first]).chain(next).chain(futures::stream::pending()).boxed()));
        }
        FakeEngine.handle(method,params).await
    }
}

#[tokio::test]
async fn measures_snapshot_and_update_at_real_scale() {
    let mut items=Vec::new();
    let mut requests=Vec::new();
    for project in 0..25 {
        let project_id=format!("project-{project}");
        items.push(json!({"id":project_id,"spaceId":"space-a","title":format!("Project {project}"),"isProject":true}));
        for item in 0..19 {
            let item_id=format!("item-{project}-{item}");
            items.push(json!({"id":item_id,"spaceId":"space-a","title":format!("Item {project} {item}"),"parentWorkItemId":project_id,"depth":1,"effectiveStatus":"active"}));
            if item<6 { requests.push(json!({"id":format!("request-{project}-{item}"),"spaceId":"space-a","workItemId":item_id,"chatId":format!("chat-{}",project*12+item),"text":"Review the proposed change","state":"open"})); }
        }
    }
    let chats=(0..300).map(|i|fixture_chat(&format!("chat-{i}"),None)).collect::<Vec<_>>();
    let change=Arc::new(tokio::sync::Notify::new());
    let engine=ScaleEngine {outline:json!({"spaceId":"space-a","available":true,"items":items,"userActionRequests":requests}),chats:json!(chats),change:change.clone()};
    let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(Arc::new(engine)))).await.unwrap();
    let mut updates=bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(10),async {loop {
        let snapshot=bridge.snapshot().await;
        if snapshot["ready"]==true && snapshot["chats"].as_array().unwrap().len()==300 {break}
        updates.recv().await.unwrap();
    }}).await.unwrap();
    let start=std::time::Instant::now();
    let snapshot=bridge.snapshot().await;
    let elapsed=start.elapsed();
    let size=serde_json::to_vec(&snapshot).unwrap().len();
    assert_eq!(snapshot["projects"].as_array().unwrap().len(),25);
    assert_eq!(snapshot["items"].as_array().unwrap().len(),500);
    assert_eq!(snapshot["decisions"].as_array().unwrap().len(),150);
    let mut patches=mast_next_shell::bridge::deltas::UpdateStream::new(bridge.clone(),true).await;
    let initial=patches.next().await.unwrap();
    assert_eq!(initial["type"],"snapshot");
    let initial_seq=initial["seq"].as_u64().unwrap();
    while updates.try_recv().is_ok() {}
    change.notify_one();
    let event=tokio::time::timeout(std::time::Duration::from_secs(10),async {loop {
        let event=patches.next().await.unwrap();
        if event["type"]=="patch" && event["upserts"]["decisions"].as_array().unwrap().iter().any(|d|d["text"]=="Review the updated change") {break event}
    }}).await.unwrap();
    let delta_size=serde_json::to_vec(&event).unwrap().len();
    assert!(event["seq"].as_u64().unwrap()>initial_seq);
    assert_eq!(event["upserts"]["decisions"].as_array().unwrap().len(),1);
    println!("snapshot_build_ms={:.2} snapshot_bytes={size} update_bytes={delta_size}",elapsed.as_secs_f64()*1000.0);
    assert!(size<2_000_000 && delta_size<5_000);
}
#[async_trait]
impl RpcService for FakeEngine {
    async fn handle(&self, method:&str, _:Value) -> Result<RpcReply,RpcError> {
        match method {
            methods::LIST_AGENT_ACCOUNTS => Ok(RpcReply::Value(json!({"accounts":[],"warnings":[]}))),
            methods::WATCH_SPACES => Ok(RpcReply::Stream(futures::stream::iter(vec![json!([{"id":"space-a","deviceId":"device-a","path":"/example/harbor","createdAt":"2026-01-01T00:00:00Z"}])]).chain(futures::stream::pending()).boxed())),
            methods::WATCH_CHATS | methods::WATCH_SESSIONS => Ok(RpcReply::Stream(futures::stream::iter(vec![json!([])]).chain(futures::stream::pending()).boxed())),
            methods::WATCH_WORK_OUTLINE => Ok(RpcReply::Stream(futures::stream::iter(vec![serde_json::to_value(outline()).unwrap()]).chain(futures::stream::pending()).boxed())),
            _ => Err(RpcError::UnknownMethod(method.into())),
        }
    }
}

struct DelayedOutline { release:Arc<tokio::sync::Notify> }
#[async_trait]
impl RpcService for DelayedOutline {
    async fn handle(&self, method:&str, params:Value) -> Result<RpcReply,RpcError> {
        if method == methods::WATCH_WORK_OUTLINE {
            let release = self.release.clone();
            let first = futures::stream::once(async move {release.notified().await;serde_json::to_value(outline()).unwrap()});
            return Ok(RpcReply::Stream(first.chain(futures::stream::pending()).boxed()));
        }
        FakeEngine.handle(method,params).await
    }
}
#[tokio::test]
async fn snapshot_is_partial_until_every_initial_watch_arrives() {
    let release=Arc::new(tokio::sync::Notify::new());
    let client=Arc::new(mast_rpc::memory_client(Arc::new(DelayedOutline {release:release.clone()})));
    let bridge=Bridge::start(client).await.unwrap();
    let mut updates=bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(3),async {
        loop {
            let snapshot=bridge.snapshot().await;
            if snapshot["loading"].as_array().unwrap().iter().any(|v|v=="outline:space-a") && snapshot["loading"].as_array().unwrap().len()==1 {
                assert_eq!(snapshot["ready"],false);
                assert_eq!(snapshot["spaces"].as_array().unwrap().len(),1);
                break;
            }
            updates.recv().await.unwrap();
        }
    }).await.unwrap();
    release.notify_one();
    tokio::time::timeout(std::time::Duration::from_secs(3),async {
        loop {
            let snapshot=bridge.snapshot().await;
            if snapshot["ready"] == true {assert!(snapshot["loading"].as_array().unwrap().is_empty());assert_eq!(snapshot["projects"].as_array().unwrap().len(),1);break;}
            updates.recv().await.unwrap();
        }
    }).await.unwrap();
}

struct RestartingEngine { sessions: AtomicUsize }
#[async_trait]
impl RpcService for RestartingEngine {
    async fn handle(&self, method:&str, params:Value) -> Result<RpcReply,RpcError> {
        if method == methods::WATCH_SESSIONS {
            let attempts = self.sessions.fetch_add(1, Ordering::SeqCst);
            let frames = futures::stream::iter(vec![json!([])]);
            return if attempts == 0 { Ok(RpcReply::Stream(frames.boxed())) } else { Ok(RpcReply::Stream(frames.chain(futures::stream::pending()).boxed())) };
        }
        FakeEngine.handle(method,params).await
    }
}

#[tokio::test]
async fn reconnects_ended_watch_and_reports_connection() {
    let engine = Arc::new(RestartingEngine { sessions: AtomicUsize::new(0) });
    let client = Arc::new(mast_rpc::memory_client(engine.clone()));
    let bridge = Bridge::start(client).await.unwrap();
    let mut updates = bridge.updates();
    let mut saw_reconnecting = bridge.snapshot().await["connection"] == "reconnecting";
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let value = updates.recv().await.unwrap();
            let status = &value["snapshot"]["connection"];
            saw_reconnecting |= status == "reconnecting";
            if saw_reconnecting && status == "connected" && engine.sessions.load(Ordering::SeqCst) >= 2 { break; }
        }
    }).await.unwrap();
}

fn fake_socket_server(listener: tokio::net::TcpListener) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tasks = tokio::task::JoinSet::new();
        loop {
            let Ok((socket,_)) = listener.accept().await else {break};
            tasks.spawn(async move {
                let Ok(mut socket) = tokio_tungstenite::accept_async(socket).await else {return};
                while let Some(Ok(message)) = socket.next().await {
                    let Ok(text) = message.into_text() else {continue};
                    let Ok(frame) = serde_json::from_str::<mast_rpc::ClientFrame>(&text) else {continue};
                    let Some(method) = frame.method.as_deref() else {continue};
                    let value = match method {
                        methods::ENGINE_INFO => json!({"deviceId":"device-a","workspaceScope":"local"}),
                        methods::ENGINE_READY => json!({}),
                        methods::LIST_AGENT_ACCOUNTS => json!({"accounts":[],"warnings":[]}),
                        methods::WATCH_SPACES => json!([{"id":"space-a","deviceId":"device-a","path":"/example/harbor","createdAt":"2026-01-01T00:00:00Z"}]),
                        methods::WATCH_CHATS | methods::WATCH_SESSIONS => json!([]),
                        methods::WATCH_WORK_OUTLINE => serde_json::to_value(outline()).unwrap(),
                        _ => json!({}),
                    };
                    let result = if method.starts_with("Watch") {mast_rpc::ServerFrame {id:frame.id,item:Some(value),..Default::default()}} else {mast_rpc::ServerFrame {id:frame.id,ok:Some(value),..Default::default()}};
                    if socket.send(tokio_tungstenite::tungstenite::Message::Text(serde_json::to_string(&result).unwrap())).await.is_err() {break;}
                }
            });
        }
    })
}

#[tokio::test]
async fn reconnects_after_engine_socket_restart() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = fake_socket_server(listener);
    let url = format!("ws://{addr}");
    let client = mast_next_shell::bridge::connect_url(&url).await.unwrap();
    let bridge = Bridge::start_with_url(client,url).await.unwrap();
    let mut updates = bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(3), async { loop { if bridge.snapshot().await["projects"].as_array().unwrap().len()==1 {break} updates.recv().await.unwrap(); } }).await.unwrap();
    server.abort(); let _ = server.await;
    tokio::time::timeout(std::time::Duration::from_secs(5), async { loop { if bridge.snapshot().await["connection"] != "connected" {break} updates.recv().await.unwrap(); } }).await.unwrap();
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
    let server = fake_socket_server(listener);
    tokio::time::timeout(std::time::Duration::from_secs(12), async {loop {let snapshot=bridge.snapshot().await; if snapshot["connection"] == "connected" && snapshot["projects"].as_array().unwrap().len()==1 {break} updates.recv().await.unwrap();}}).await.unwrap();
    server.abort();
}

struct TranscriptEngine { dropped: Arc<std::sync::atomic::AtomicBool> }
struct DropSignal(Arc<std::sync::atomic::AtomicBool>);
impl Drop for DropSignal { fn drop(&mut self) { self.0.store(true,Ordering::SeqCst); } }
#[async_trait]
impl RpcService for TranscriptEngine {
    async fn handle(&self, method:&str, params:Value) -> Result<RpcReply,RpcError> {
        if method == methods::WATCH_DOC_MESSAGES {
            let guard = DropSignal(self.dropped.clone());
            let stream = futures::stream::unfold((0,guard), |(index,guard)| async move {
                if index >= 2 {std::future::pending::<()>().await;}
                Some((json!({"reset":[],"historyPending":index==0}),(index+1,guard)))
            });
            return Ok(RpcReply::Stream(stream.boxed()));
        }
        FakeEngine.handle(method,params).await
    }
}
#[tokio::test]
async fn transcript_stream_updates_and_cancels() {
    let dropped = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let client = Arc::new(mast_rpc::memory_client(Arc::new(TranscriptEngine {dropped:dropped.clone()})));
    let bridge = Bridge::start(client).await.unwrap();
    let mut stream = bridge.watch_transcript("chat-a".into()).await.unwrap();
    assert_eq!(stream.next().await.unwrap()["historyPending"], true);
    assert_eq!(stream.next().await.unwrap()["historyPending"], false);
    drop(stream);
    tokio::time::timeout(std::time::Duration::from_secs(2),async {while !dropped.load(Ordering::SeqCst) {tokio::task::yield_now().await}}).await.unwrap();
}

#[tokio::test]
async fn fake_engine_publishes_snapshot_delta() {
    let client = Arc::new(mast_rpc::memory_client(Arc::new(FakeEngine)));
    let bridge = Bridge::start(client).await.unwrap();
    let mut updates = bridge.updates();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            if bridge.snapshot().await["projects"].as_array().unwrap().len() == 1 { break; }
            updates.recv().await.unwrap();
        }
    }).await.unwrap();
    assert_eq!(bridge.snapshot().await["decisions"].as_array().unwrap().len(), 1);
    let vitals = bridge.vitals().await;
    for key in ["working","waiting","idle","cpuPercent","memoryUsedBytes","memoryTotalBytes","diskFreeBytes","accounts"] { assert!(!vitals.get(key).is_none(), "{key}"); }
}

struct WorkflowEngine;
#[async_trait]
impl RpcService for WorkflowEngine {
    async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
        if method==methods::WATCH_WORK_OUTLINE {
            let mut first=serde_json::to_value(outline()).unwrap();
            first["items"].as_array_mut().unwrap().push(json!({"id":"project-b","spaceId":"space-a","title":"Other","isProject":true,"workflowStep":null}));
            first["workflowDefinitions"]=json!([{ "id":"flow", "spaceId":"space-a", "name":"Release", "version":1, "definition":{}, "layout":{"positions":{}}, "updatedAt":1, "createdBy":{"kind":"user","deviceId":"device"} }]);
            first["items"][0]["workflow"]=json!({"definitionId":"flow","version":1,"overrides":{"title":"Custom"}});
            first["items"][0]["effectiveWorkflowDefinition"]=json!({"title":"Custom"});
            first["items"][0]["workflowValidationProblems"]=json!([{"code":"missing","node":null,"message":"Missing step"}]);
            first["items"][1]["workflowStep"]=json!({"nodeId":"review","updatedAt":123,"setBy":{"kind":"agent","deviceId":"device","chatId":"chat","messageId":"message"}});
            let mut next=first.clone(); next["workflowDefinitions"].as_array_mut().unwrap().push(json!({"id":"flow","spaceId":"space-a","name":"Release","version":2,"definition":{},"updatedAt":2,"createdBy":{"kind":"user","deviceId":"device"}}));
            let stream=futures::stream::iter(vec![first]).chain(futures::stream::once(async move {tokio::time::sleep(std::time::Duration::from_millis(100)).await;next})).chain(futures::stream::pending());
            return Ok(RpcReply::Stream(stream.boxed()));
        }
        FakeEngine.handle(method,params).await
    }
}
#[tokio::test]
async fn workflow_frames_map_and_version_bumps_emit_project_patches() {
    let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(Arc::new(WorkflowEngine)))).await.unwrap();
    let mut updates=bridge.updates();
    let mut previous=None;
    tokio::time::timeout(std::time::Duration::from_secs(3),async {loop {
        let s=bridge.snapshot().await;
        if s["projects"].as_array().is_some_and(|p|!p.is_empty()) {
            let w=&s["projects"][0]["workflow"];
            assert_eq!(w["name"],"Release"); assert_eq!(w["definitionId"],"flow"); assert_eq!(w["version"],1);
            assert_eq!(w["hasOverrides"],true); assert_eq!(w["definition"]["title"],"Custom");
            assert_eq!(w["problems"][0]["code"],"missing"); assert!(w["layout"].is_object());
            assert_eq!(s["items"][1]["workflowStep"],json!({"nodeId":"review","updatedAt":123,"setBy":{"kind":"agent","deviceId":"device","chatId":"chat","messageId":"message"}}));
            assert_eq!(w["problems"][0],json!({"code":"missing","node":null,"message":"Missing step"}));
            assert!(s["projects"][1].get("workflow").is_none());
            assert!(s["items"][2]["workflowStep"].is_null());
            if w["latestVersion"]==2 {
                let patch=mast_next_shell::bridge::deltas::patch(1,previous.as_ref().unwrap(),&s);
                assert_eq!(patch["upserts"]["projects"][0]["workflow"]["latestVersion"],2);
                break;
            }
            previous=Some(s.clone());
        }
        updates.recv().await.unwrap();
    }}).await.unwrap();
}
