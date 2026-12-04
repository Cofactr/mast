//! Search requests sent to the embedded engine for a resolved checkout.
use mast_rpc::{methods, RpcClient};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use std::sync::Arc;
use crate::runtime::RuntimeError;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag="kind", rename_all="camelCase", rename_all_fields="camelCase")]
pub enum SearchKind {
    Files { query: String },
    Content { query: String, #[serde(default)] case_sensitive: bool, #[serde(default)] whole_word: bool, #[serde(default)] regex: bool, #[serde(default)] include: Vec<String>, #[serde(default)] exclude: Vec<String>, changed_files: Option<Vec<String>> },
    Symbols { query: String },
    History { query: String, #[serde(default)] cursor: usize },
}

pub async fn search(client: Arc<RpcClient>, space_id: &str, checkout: &str, kind: SearchKind) -> Result<mpsc::Receiver<Value>, RuntimeError> {
    let query = match &kind { SearchKind::Files {query} | SearchKind::Content {query,..} | SearchKind::Symbols {query} | SearchKind::History {query,..} => query.trim() };
    if query.chars().count() > 256 { return Err(RuntimeError::Engine("Query must not exceed 256 characters".into())); }
    if let SearchKind::Content {include,exclude,..} = &kind { if include.len()+exclude.len()>100 { return Err(RuntimeError::Engine("Too many search globs".into())); } }
    let mut params=json!({"spaceId":space_id});
    let (method, streaming)=match kind {
        SearchKind::Files {query} => {params["query"]=json!(query.trim());params["includeIgnored"]=json!(false);params["limit"]=json!(200);(methods::SEARCH_WORKSPACE_FILES,false)},
        SearchKind::Symbols {query} => {params["query"]=json!(query.trim());params["limit"]=json!(200);params["exactName"]=json!(false);params["kinds"]=json!(["function","method","type","constant","test"]);params["sourcePath"]=Value::Null;(methods::QUERY_WORKSPACE_SYMBOLS,false)},
        SearchKind::History {query,cursor} => {params=json!({"cwd":checkout,"query":query.trim(),"cursor":cursor,"limit":100});(methods::SEARCH_GIT_HISTORY,false)},
        SearchKind::Content {query,case_sensitive,whole_word,regex,include,exclude,changed_files} => {params["query"]=json!(query.trim());params["caseSensitive"]=json!(case_sensitive);params["wholeWord"]=json!(whole_word);params["regex"]=json!(regex);params["include"]=json!(include);params["exclude"]=json!(exclude);params["changedFiles"]=json!(changed_files);(methods::SEARCH_WORKSPACE_CONTENT,true)},
    };
    if streaming {
        let (sender,receiver)=mpsc::channel(16);
        tokio::spawn(async move {
            let mut subscription=tokio::select! {_=sender.closed()=>return, result=client.subscribe_checked(method,params)=>match result {Ok(subscription)=>subscription,Err(error)=>{let _=sender.send(json!({"type":"error","message":error.to_string()})).await;return}}};
            loop {tokio::select! {_=sender.closed()=>break, frame=subscription.recv()=>match frame {Some(frame)=>if sender.send(frame).await.is_err(){break},None=>break}}}
        });
        Ok(receiver)
    }
    else { let frame=client.call(method,params).await.map_err(|e|RuntimeError::Engine(e.to_string()))?;let (tx,rx)=mpsc::channel(1);let _=tx.send(frame).await;Ok(rx) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use futures::{stream, StreamExt};
    use mast_rpc::{RpcError, RpcReply, RpcService};
    use std::sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}};
    struct Guard(Arc<AtomicBool>);
    impl Drop for Guard { fn drop(&mut self) {self.0.store(true,Ordering::SeqCst);} }
    struct Engine { calls:Mutex<Vec<(String,Value)>>, cancelled:Arc<AtomicBool> }
    #[async_trait]
    impl RpcService for Engine {
        async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
            self.calls.lock().unwrap().push((method.into(),params));
            if method==methods::SEARCH_WORKSPACE_CONTENT {
                let guard=Guard(self.cancelled.clone());
                Ok(RpcReply::Stream(stream::unfold((Some(json!({"type":"progress"})),guard),|(frame,guard)|async move {match frame {Some(frame)=>Some((frame,(None,guard))),None=>std::future::pending().await}}).boxed()))
            } else {Ok(RpcReply::Value(json!([])))}
        }
    }
    #[tokio::test]
    async fn searches_use_checkout_and_limits() {
        let engine=Arc::new(Engine {calls:Mutex::new(vec![]),cancelled:Arc::new(AtomicBool::new(false))});
        let client=Arc::new(mast_rpc::memory_client(engine.clone()));
        for kind in [SearchKind::Files {query:" x ".into()},SearchKind::Symbols {query:"x".into()},SearchKind::History {query:"x".into(),cursor:0}] {search(client.clone(),"search-space","/feature",kind).await.unwrap();}
        let calls=engine.calls.lock().unwrap();
        assert_eq!(calls[0].1["spaceId"],"search-space");assert_eq!(calls[0].1["limit"],200);
        assert_eq!(calls[1].1["spaceId"],"search-space");assert_eq!(calls[1].1["limit"],200);
        assert_eq!(calls[2].1["cwd"],"/feature");assert_eq!(calls[2].1["limit"],100);
    }
    #[tokio::test]
    async fn dropping_content_receiver_cancels_subscription() {
        let engine=Arc::new(Engine {calls:Mutex::new(vec![]),cancelled:Arc::new(AtomicBool::new(false))});
        let client=Arc::new(mast_rpc::memory_client(engine.clone()));
        let mut receiver=search(client.clone(),"search-space","/feature",SearchKind::Content {query:"x".into(),case_sensitive:false,whole_word:false,regex:false,include:vec![],exclude:vec![],changed_files:None}).await.unwrap();
        assert!(receiver.recv().await.is_some());
        drop(receiver);
        tokio::time::timeout(std::time::Duration::from_secs(2),async {while !engine.cancelled.load(Ordering::SeqCst) {tokio::task::yield_now().await}}).await.unwrap();
    }
}
