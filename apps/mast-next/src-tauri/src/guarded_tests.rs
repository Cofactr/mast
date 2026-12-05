use std::sync::{Arc,atomic::{AtomicUsize,Ordering}};
use crate::next_bridge::{NextBridge,UnavailableRuntime,GuardError};
use serde_json::json;
async fn run(bridge:&NextBridge,calls:&AtomicUsize)->Result<serde_json::Value,crate::next_bridge::CommandError> {
    bridge.guarded("example:input-a","operation-a",true,|_|Box::pin(async {calls.fetch_add(1,Ordering::SeqCst);Ok(json!({"status":"done","value":1}))})).await
}

#[tokio::test]
async fn extension_commands_are_guarded_and_deduplicated_across_restarts() {
    let directory=tempfile::tempdir().unwrap();let calls=Arc::new(AtomicUsize::new(0));
    let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
    assert_eq!(run(&bridge,&calls).await.unwrap_err().code,"readOnly");bridge.set_read_only(false).await.unwrap();
    assert_eq!(run(&bridge,&calls).await.unwrap()["status"],"confirmationRequired");assert_eq!(calls.load(Ordering::SeqCst),0);
    assert_eq!(run(&bridge,&calls).await.unwrap()["value"],1);assert_eq!(run(&bridge,&calls).await.unwrap()["value"],1);
    drop(bridge);let reopened=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
    assert_eq!(run(&reopened,&calls).await.unwrap()["value"],1);assert_eq!(calls.load(Ordering::SeqCst),1);
    let error=reopened.guarded("example:different","operation-a",false,|_|Box::pin(async {Ok(json!({}))})).await.unwrap_err();assert_eq!(error.code,"failed");
    assert!(reopened.guarded("example:null","operation-b",false,|_|Box::pin(async {Ok(serde_json::Value::Null)})).await.unwrap().is_null());
    assert!(reopened.guarded("example:null","operation-b",false,|_|Box::pin(async {panic!("replayed null dispatched twice")})).await.unwrap().is_null());
    let first=reopened.guarded("example:error","operation-c",false,|_|Box::pin(async {Err("Example failure".into())})).await.unwrap_err();
    let replay=reopened.guarded("example:error","operation-c",false,|_|Box::pin(async {panic!("failed command dispatched twice")})).await.unwrap_err();
    assert_eq!(first.message,replay.message);
    let uncertain=reopened.guarded("example:unknown","operation-d",false,|_|Box::pin(async {Err(GuardError::OutcomeUnknown("No acknowledgement".into()))})).await.unwrap_err();
    assert_eq!(uncertain.message,"No acknowledgement");
    let replay=reopened.guarded("example:unknown","operation-d",false,|_|Box::pin(async {panic!("unknown operation dispatched twice")})).await.unwrap_err();
    assert!(replay.message.contains("unknown outcome"));
}

#[tokio::test]
async fn store_commands_delegate_replay_to_store() {
    let directory=tempfile::tempdir().unwrap();let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();bridge.set_read_only(false).await.unwrap();
    let calls=AtomicUsize::new(0);
    for _ in 0..2 {
        bridge.guarded_store("space:create","space-op",false,|context|Box::pin(async {
            calls.fetch_add(1,Ordering::SeqCst);
            context.store.lock().unwrap().put_space("space-op",mast_next_core::Space{id:"space-a".into(),name:"Example".into()}).map_err(|e|GuardError::Definite(e.to_string()))?;
            Ok(json!({"status":"done"}))
        })).await.unwrap();
    }
    assert_eq!(calls.load(Ordering::SeqCst),2);
    assert!(!directory.path().join("extension-operations.json").exists());
}

#[tokio::test]
async fn concurrent_store_confirmations_do_not_replace_each_other() {
    let directory=tempfile::tempdir().unwrap();let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();bridge.set_read_only(false).await.unwrap();
    for (operation,expected) in [("undo-a","confirmationRequired"),("undo-b","confirmationRequired"),("undo-a","done"),("undo-b","done")] {
        let reply=bridge.guarded_store("undoProjectImport",operation,true,|_|Box::pin(async {Ok(json!({"status":"done"}))})).await.unwrap();
        assert_eq!(reply["status"],expected);
    }
}
