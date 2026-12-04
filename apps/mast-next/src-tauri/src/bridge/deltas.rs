use serde_json::{json, Value};
use std::collections::HashMap;
use tokio::sync::broadcast;
use super::Bridge;
use std::sync::Arc;

pub const CONTRACT_VERSION:u32=1;
const ENTITIES:[&str;6]=["projects","items","decisions","chats","accounts","recent"];

fn patch_mode_for(value:Option<&str>) -> bool { value!=Some("legacy") }
pub fn patch_mode() -> bool { patch_mode_for(std::env::var("MAST_NEXT_DELTA_MODE").ok().as_deref()) }

#[derive(Default)]
pub struct Published { pub seq:u64, pub snapshot:Option<Value> }

pub struct UpdateStream { bridge:Arc<Bridge>, receiver:broadcast::Receiver<Value>, previous:Value, seq:u64, first:bool, patches:bool }

impl UpdateStream {
    pub async fn new(bridge:Arc<Bridge>, patches:bool)->Self {
        let receiver=bridge.updates();
        let published=bridge.published.lock().await;
        let snapshot=match &published.snapshot {Some(value)=>value.clone(),None=>bridge.snapshot().await};
        let seq=published.seq;
        drop(published);
        Self {bridge,receiver,previous:snapshot,seq,first:true,patches}
    }
    fn full(&self)->Value {
        if self.patches {json!({"contractVersion":CONTRACT_VERSION,"type":"snapshot","seq":self.seq,"snapshot":self.previous})}
        else {json!({"snapshot":self.previous})}
    }
    pub async fn next(&mut self)->Option<Value> {
        if self.first {self.first=false;return Some(self.full())}
        loop {
            let frame=match self.receiver.recv().await {
                Ok(frame)=>frame,
                Err(broadcast::error::RecvError::Lagged(_))=>{
                    let published=self.bridge.published.lock().await;
                    self.seq=published.seq;
                    self.previous=published.snapshot.clone()?;
                    drop(published);
                    return Some(self.full());
                },
                Err(_)=>return None,
            };
            let seq=frame["seq"].as_u64()?;
            if seq<=self.seq {continue}
            let current=frame["snapshot"].clone();
            let reconnect=self.previous["connection"]!="connected" && current["connection"]=="connected";
            let gap=seq!=self.seq+1;
            let delta=if self.patches && !gap && !reconnect {Some(patch(self.seq+1,&self.previous,&current))}else{None};
            self.seq=seq;self.previous=current;
            return Some(delta.unwrap_or_else(||self.full()));
        }
    }
}

pub fn patch(seq:u64, previous:&Value, current:&Value)->Value {
    let mut upserts=serde_json::Map::new();let mut removes=serde_json::Map::new();
    for entity in ENTITIES {
        let old:HashMap<_,_>=previous[entity].as_array().into_iter().flatten().filter_map(|v|v["id"].as_str().map(|id|(id,v))).collect();
        let new:HashMap<_,_>=current[entity].as_array().into_iter().flatten().filter_map(|v|v["id"].as_str().map(|id|(id,v))).collect();
        let changed:Vec<_>=current[entity].as_array().into_iter().flatten().filter(|v|v["id"].as_str().is_some_and(|id|old.get(id)!=Some(v))).cloned().collect();
        let removed:Vec<_>=previous[entity].as_array().into_iter().flatten().filter_map(|v|v["id"].as_str()).filter(|id|!new.contains_key(id)).collect();
        upserts.insert(entity.into(),json!(changed));removes.insert(entity.into(),json!(removed));
    }
    json!({"contractVersion":CONTRACT_VERSION,"type":"patch","seq":seq,"upserts":upserts,"removes":removes,"metadata":{"connection":current["connection"],"ready":current["ready"],"readOnly":current["readOnly"],"loading":current["loading"],"spaces":current["spaces"]}})
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use futures::StreamExt;
    use mast_rpc::{RpcError,RpcReply,RpcService,methods};
    struct FakeEngine;
    #[test]
    fn patch_mode_is_default_with_legacy_escape_hatch() {
        assert!(patch_mode_for(None));assert!(patch_mode_for(Some("patch")));
        assert!(!patch_mode_for(Some("legacy")));
    }
    #[async_trait]
    impl RpcService for FakeEngine {
        async fn handle(&self,method:&str,_:Value)->Result<RpcReply,RpcError> {
            match method {
                methods::WATCH_SPACES|methods::WATCH_CHATS|methods::WATCH_SESSIONS=>Ok(RpcReply::Stream(futures::stream::pending().boxed())),
                _=>Err(RpcError::UnknownMethod(method.into())),
            }
        }
    }
    #[test]
    fn patches_upsert_and_remove_entities_by_id() {
        let previous=json!({"projects":[{"id":"a","name":"Old"},{"id":"b","name":"Remove"}],"items":[],"decisions":[],"chats":[],"accounts":[]});
        let current=json!({"projects":[{"id":"a","name":"New"},{"id":"c","name":"Add"}],"items":[],"decisions":[],"chats":[],"accounts":[],"connection":"connected","ready":true,"readOnly":true,"loading":[],"spaces":[]});
        let event=patch(8,&previous,&current);
        assert_eq!(event["seq"],8);assert_eq!(event["upserts"]["projects"].as_array().unwrap().len(),2);
        assert_eq!(event["removes"]["projects"],json!(["b"]));
    }
    #[tokio::test]
    async fn gap_reconnect_and_lag_resynchronize_with_full_snapshot() {
        let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(Arc::new(FakeEngine)))).await.unwrap();
        let mut stream=UpdateStream::new(bridge.clone(),true).await;
        let initial=stream.next().await.unwrap();assert_eq!(initial["type"],"snapshot");
        let mut snapshot=initial["snapshot"].clone();let first=initial["seq"].as_u64().unwrap();
        let publish=|seq:u64,snapshot:Value| {let bridge=bridge.clone();async move {
            let mut published=bridge.published.lock().await;published.seq=seq;published.snapshot=Some(snapshot.clone());
            let _=bridge.updates.send(json!({"seq":seq,"snapshot":snapshot}));
        }};
        publish(first+2,snapshot.clone()).await;
        assert_eq!(stream.next().await.unwrap()["type"],"snapshot");
        snapshot["connection"]=json!("reconnecting");publish(first+3,snapshot.clone()).await;
        assert_eq!(stream.next().await.unwrap()["type"],"patch");
        snapshot["connection"]=json!("connected");publish(first+4,snapshot.clone()).await;
        assert_eq!(stream.next().await.unwrap()["type"],"snapshot");
        for seq in first+5..first+45 {publish(seq,snapshot.clone()).await;}
        let full=stream.next().await.unwrap();assert_eq!(full["type"],"snapshot");assert_eq!(full["seq"],first+44);
        let mut legacy=UpdateStream::new(bridge,false).await;
        let full=legacy.next().await.unwrap();assert!(full.get("snapshot").is_some());assert!(full.get("contractVersion").is_none());
    }
}
