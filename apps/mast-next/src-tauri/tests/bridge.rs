use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
use async_trait::async_trait;
use futures::StreamExt;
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
    let snapshot = map_snapshot(&[], &[outline()], &[], &[], &Default::default());
    assert_eq!(snapshot["projects"][0]["id"], "project-a");
    assert_eq!(snapshot["items"][1]["projectId"], "project-a");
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
