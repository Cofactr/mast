use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
use async_trait::async_trait;
use futures::{SinkExt, StreamExt};
use mast_rpc::{methods, RpcError, RpcReply, RpcService};
use mast_next_shell::bridge::{Bridge, mapping::map_snapshot};
use serde_json::{json, Value};

fn outline() -> mast_proto::WorkOutlineSnapshot {
    serde_json::from_value(json!({"spaceId":"space-a","available":true,"items":[
        {"id":"project-a","spaceId":"space-a","title":"Harbor","isProject":true},
        {"id":"item-a","spaceId":"space-a","title":"Review","parentWorkItemId":"project-a","chatIds":["chat-a"]}],
        "userActionRequests":[{"id":"decision-a","spaceId":"space-a","workItemId":"item-a","chatId":"chat-a","text":"Review the change","state":"open"}]})).unwrap()
}

#[test]
fn maps_projects_items_and_open_requests() {
    let snapshot = map_snapshot(&[], &[outline()], &[], &[], &Default::default(), &Default::default());
    assert_eq!(snapshot["projects"][0]["id"], "project-a");
    assert_eq!(snapshot["items"][1]["projectId"], "project-a");
    assert_eq!(snapshot["items"][1]["itemUrl"], "mast-item:space-a/item-a");
    assert_eq!(snapshot["decisions"][0]["chatId"], "chat-a");
    for key in ["spaces","projects","items","decisions","chats","accounts"] { assert!(snapshot[key].is_array(), "{key}"); }
    let contract = include_str!("../../src/api/contract.ts");
    for (collection, expected) in [
        ("projects", &["id","spaceId","name"][..]),
        ("items", &["id","spaceId","projectId","parentId","title","status","externalReferences","chatIds","itemUrl"][..]),
        ("decisions", &["id","itemId","chatId","kind","text","info","links","facts"][..]),
    ] {
        let object = snapshot[collection][0].as_object().unwrap();
        assert_eq!(object.len(), expected.len());
        for key in expected { assert!(object.contains_key(*key), "missing {collection}.{key}"); assert!(contract.contains(&format!("{key}:")), "contract missing {key}"); }
    }
}

#[test]
fn maps_managed_account_usage_without_history() {
    let managed: mast_proto::ManagedAccountsSnapshot = serde_json::from_value(json!({"accounts":[{"id":"account-a","harness":"codex","label":"Team","signedIn":true,"usageWindows":[{"label":"Weekly","usedFraction":0.5,"resetsAt":null}]}],"projectDefaults":[],"chatPins":[]})).unwrap();
    let snapshot = map_snapshot(&[], &[], &[], &[], &Default::default(), &managed);
    assert_eq!(snapshot["accounts"][0]["name"], "Team");
    assert_eq!(snapshot["accounts"][0]["usagePercent"], 50.0);
    assert!(snapshot["accounts"][0]["usageHistory"].is_null());
}

struct FakeEngine;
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
