//! Read-only workspace search. Streams are dropped on cancellation; unary
//! searches may finish on the engine after the caller stops listening.
use futures::{stream, StreamExt};
use mast_rpc::{methods, RpcError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use super::{subscribe, Bridge};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all="camelCase")]
pub struct SearchRequest { pub chat_id:String, #[serde(flatten)] pub kind:SearchKind }
#[derive(Debug, Clone, Deserialize)]
#[serde(tag="kind",rename_all="camelCase",rename_all_fields="camelCase")]
pub enum SearchKind {
    Files { query:String },
    Content { query:String, #[serde(default)] case_sensitive:bool, #[serde(default)] whole_word:bool, #[serde(default)] regex:bool, #[serde(default)] include:Vec<String>, #[serde(default)] exclude:Vec<String>, changed_files:Option<Vec<String>> },
    Symbols { query:String },
    History { query:String, #[serde(default)] cursor:usize },
    FileIndex,
}
#[derive(Debug,Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct SearchSource { pub chat_id:String, pub space_id:Option<String>, pub project_ids:Vec<String>, pub checkout_id:Option<String>, pub checkout_path:String }

impl Bridge {
    /// Resolve the selected checkout the same way as GPUI's FilesRequestContext.
    async fn search_source(&self,chat_id:&str)->Result<(SearchSource,Option<String>,bool),RpcError> {
        let chat={let state=self.state.read().await; state.chats.iter().find(|c|c.id==chat_id && !c.archived).cloned().ok_or_else(||RpcError::Failed("Chat is unavailable".into()))?};
        let client=self.client.read().await.clone();
        let info: mast_proto::EngineInfo=serde_json::from_value(super::call(&client,methods::ENGINE_INFO,json!({})).await?).map_err(|e|RpcError::Failed(e.to_string()))?;
        let device=(info.device_id!=chat.device_id).then_some(chat.device_id.clone());
        let mut targets=subscribe(&client,methods::WATCH_CHAT_DIFF_TARGETS,json!({})).await?;
        let frame=tokio::time::timeout(std::time::Duration::from_secs(5),targets.recv()).await.map_err(|_|RpcError::Failed("Timed out reading checkout selection".into()))?.ok_or(RpcError::Closed)?;
        let rows:Vec<mast_proto::ChatDiffTargetsView>=serde_json::from_value(frame).map_err(|e|RpcError::Failed(e.to_string()))?;
        let selected=rows.into_iter().find(|row|row.chat_id==chat.id).and_then(|row|row.targets.into_iter().find(|target|target.selected));
        let cwd=selected.as_ref().map(|t|t.path.clone()).or(chat.cwd).ok_or_else(||RpcError::Failed("No workspace available".into()))?;
        let checkout_id=selected.as_ref().map(|t|t.checkout_id.clone()).or(chat.checkout_id);
        let mut projects=Vec::new();
        {
            let state=self.state.read().await;
            for outline in state.outlines.values() {
                let by_id:std::collections::HashMap<_,_>=outline.items.iter().map(|item|(item.id.as_str(),item)).collect();
                for item in outline.items.iter().filter(|item|item.archived_at.is_none() && item.chat_ids.iter().any(|id|id==chat_id)) {
                    let mut current=Some(item.id.as_str());let mut seen=std::collections::HashSet::new();
                    while let Some(id)=current {
                        if !seen.insert(id) {break}
                        let Some(node)=by_id.get(id) else {break};
                        if node.is_project {projects.push(node.id.clone());break}
                        current=node.parent_work_item_id.as_deref();
                    }
                }
            }
        }
        projects.sort();projects.dedup();
        Ok((SearchSource {chat_id:chat_id.into(),space_id:chat.space_id,project_ids:projects,checkout_id,checkout_path:cwd},device,selected.is_some()))
    }

    pub async fn workspace_search(&self, request:SearchRequest)->Result<futures::stream::BoxStream<'static,Value>,RpcError> {
        let query=match &request.kind {SearchKind::Files {query}|SearchKind::Content {query,..}|SearchKind::Symbols {query}=>Some(query.trim()),SearchKind::History {..}|SearchKind::FileIndex=>None};
        if query.is_some_and(|q|q.chars().count()>256) {return Err(RpcError::BadParams("Query must not exceed 256 characters".into()))}
        if let SearchKind::Content {include,exclude,..}=&request.kind && include.len()+exclude.len()>100 {return Err(RpcError::BadParams("Too many search globs".into()))}
        let (source,device,selected)=self.search_source(&request.chat_id).await?;
        let mut params=json!({"chatId":source.chat_id});
        if selected {params["checkoutPath"]=json!(source.checkout_path)}
        if let Some(device)=device {params["targetDeviceId"]=json!(device)}
        let (method,streaming)=match request.kind {
            SearchKind::Files {query}=>{params["query"]=json!(query.trim());params["includeIgnored"]=json!(false);params["limit"]=json!(200);(methods::SEARCH_WORKSPACE_FILES,false)},
            SearchKind::Symbols {query}=>{params["query"]=json!(query.trim());params["limit"]=json!(200);params["exactName"]=json!(false);params["kinds"]=json!(["function","method","type","constant","test"]);params["sourcePath"]=Value::Null;(methods::QUERY_WORKSPACE_SYMBOLS,false)},
            SearchKind::History {query,cursor}=>{params.as_object_mut().unwrap().remove("chatId");params.as_object_mut().unwrap().remove("checkoutPath");params["cwd"]=json!(source.checkout_path);params["query"]=json!(query.trim());params["cursor"]=json!(cursor);params["limit"]=json!(100);(methods::SEARCH_GIT_HISTORY,false)},
            SearchKind::Content {query,case_sensitive,whole_word,regex,include,exclude,changed_files}=>{params["query"]=json!(query.trim());params["caseSensitive"]=json!(case_sensitive);params["wholeWord"]=json!(whole_word);params["regex"]=json!(regex);params["include"]=json!(include);params["exclude"]=json!(exclude);params["changedFiles"]=json!(changed_files);(methods::SEARCH_WORKSPACE_CONTENT,true)},
            SearchKind::FileIndex=>(methods::WATCH_WORKSPACE_SEARCH_FILES,true),
        };
        let client=self.client.read().await.clone();
        if streaming {
            let subscription=subscribe(&client,method,params).await?;
            Ok(stream::unfold((subscription,source),|(mut subscription,source)|async move {subscription.recv().await.map(|frame|(json!({"source":source,"frame":frame}),(subscription,source)))}).boxed())
        } else {
            let frame=super::call(&client,method,params).await?;
            Ok(stream::once(async move {json!({"source":source,"frame":frame})}).boxed())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcReply,RpcService};
    use std::sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}};
    struct Guard(Arc<AtomicBool>);
    impl Drop for Guard {fn drop(&mut self) {self.0.store(true,Ordering::SeqCst)}}
    struct Engine {calls:Mutex<Vec<(String,Value)>>,cancelled:Arc<AtomicBool>}
    #[async_trait]
    impl RpcService for Engine {
        async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
            self.calls.lock().unwrap().push((method.into(),params));
            match method {
                methods::ENGINE_INFO=>Ok(RpcReply::Value(json!({"deviceId":"device","workspaceScope":"local","capabilities":[]}))),
                methods::WATCH_SPACES|methods::WATCH_CHATS|methods::WATCH_SESSIONS|methods::WATCH_DEVICES=>Ok(RpcReply::Stream(stream::pending().boxed())),
                methods::WATCH_CHAT_DIFF_TARGETS=>Ok(RpcReply::Stream(stream::iter(vec![json!([{"chatId":"chat","targets":[{"path":"/example/feature","checkoutId":"checkout","source":"manual","selected":true}]}])]).chain(stream::pending()).boxed())),
                methods::SEARCH_WORKSPACE_FILES=>Ok(RpcReply::Value(json!([{"path":"src/example.rs","name":"example.rs","kind":"file","score":1}]))),
                methods::QUERY_WORKSPACE_SYMBOLS=>Ok(RpcReply::Value(json!({"matches":[],"truncated":false}))),
                methods::SEARCH_GIT_HISTORY=>Ok(RpcReply::Value(json!({"commits":[],"branchTips":[],"headSha":null,"nextCursor":null,"totalCount":0,"headCommitCount":0}))),
                methods::SEARCH_WORKSPACE_CONTENT|methods::WATCH_WORKSPACE_SEARCH_FILES=>{
                    let guard=Guard(self.cancelled.clone());
                    let frame=if method==methods::SEARCH_WORKSPACE_CONTENT {json!({"type":"match","path":"src/example.rs","line":1,"preview":"example","ranges":[[0,7]]})} else {json!({"files":["src/example.rs"]})};
                    Ok(RpcReply::Stream(stream::unfold((Some(frame),guard),|(frame,guard)|async move {match frame {Some(frame)=>Some((frame,(None,guard))),None=>std::future::pending().await}}).boxed()))
                },
                _=>Err(RpcError::UnknownMethod(method.into()))
            }
        }
    }
    async fn setup()->(Arc<Bridge>,Arc<Engine>) {
        let engine=Arc::new(Engine {calls:Mutex::new(vec![]),cancelled:Arc::new(AtomicBool::new(false))});
        let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(engine.clone()))).await.unwrap();
        let chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat","deviceId":"device","spaceId":"space","title":"Example","archived":false,"cwd":"/example/main","createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        let raw=json!({"spaceId":"space","items":[{"id":"project","spaceId":"space","title":"Example project","isProject":true,"chatIds":["chat"]}]});
        let outline=serde_json::from_value(raw.clone()).unwrap();
        {let mut state=bridge.state.write().await;state.chats=vec![chat];state.set_outline("space".into(),outline,Default::default(),raw);}
        (bridge,engine)
    }
    #[tokio::test]
    async fn unary_searches_use_selected_checkout_and_gpui_limits() {
        let (bridge,engine)=setup().await;
        for kind in [SearchKind::Files {query:" example ".into()},SearchKind::Symbols {query:"example".into()},SearchKind::History {query:"example".into(),cursor:100}] {
            let event=bridge.workspace_search(SearchRequest {chat_id:"chat".into(),kind}).await.unwrap().next().await.unwrap();
            assert_eq!(event["source"]["checkoutPath"],"/example/feature");assert_eq!(event["source"]["checkoutId"],"checkout");assert_eq!(event["source"]["projectIds"],json!(["project"]));
        }
        let calls=engine.calls.lock().unwrap();
        let find=|name:&str|calls.iter().find(|(method,_)|method==name).unwrap().1.clone();
        assert_eq!(find(methods::SEARCH_WORKSPACE_FILES),json!({"chatId":"chat","checkoutPath":"/example/feature","query":"example","includeIgnored":false,"limit":200}));
        assert_eq!(find(methods::QUERY_WORKSPACE_SYMBOLS),json!({"chatId":"chat","checkoutPath":"/example/feature","query":"example","limit":200,"exactName":false,"kinds":["function","method","type","constant","test"],"sourcePath":null}));
        assert_eq!(find(methods::SEARCH_GIT_HISTORY),json!({"cwd":"/example/feature","query":"example","cursor":100,"limit":100}));
    }
    #[tokio::test]
    async fn stream_searches_cancel_engine_subscriptions() {
        for kind in [SearchKind::FileIndex,SearchKind::Content {query:"example".into(),case_sensitive:false,whole_word:false,regex:false,include:vec![],exclude:vec![],changed_files:None}] {
            let (bridge,engine)=setup().await;
            let mut results=bridge.workspace_search(SearchRequest {chat_id:"chat".into(),kind}).await.unwrap();
            assert_eq!(results.next().await.unwrap()["source"]["checkoutId"],"checkout");drop(results);
            let calls=engine.calls.lock().unwrap();
            let (_,params)=calls.iter().find(|(method,_)|method==methods::WATCH_WORKSPACE_SEARCH_FILES || method==methods::SEARCH_WORKSPACE_CONTENT).unwrap();
            assert_eq!(params["chatId"],"chat");assert_eq!(params["checkoutPath"],"/example/feature");
            if params.get("query").is_some() {assert_eq!(params["query"],"example");assert_eq!(params["caseSensitive"],false);assert_eq!(params["include"],json!([]));}
            drop(calls);
            tokio::time::timeout(std::time::Duration::from_secs(2),async {while !engine.cancelled.load(Ordering::SeqCst) {tokio::task::yield_now().await}}).await.unwrap();
        }
    }
    #[tokio::test]
    async fn rejects_oversized_queries_before_engine_search() {
        let (bridge,engine)=setup().await;
        assert!(bridge.workspace_search(SearchRequest {chat_id:"chat".into(),kind:SearchKind::Files {query:"x".repeat(257)}}).await.is_err());
        assert!(!engine.calls.lock().unwrap().iter().any(|(method,_)|method==methods::SEARCH_WORKSPACE_FILES));
    }
}
