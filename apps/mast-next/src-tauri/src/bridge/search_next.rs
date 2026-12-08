//! Workspace search scoped to the selected chat's project and ticket.
use super::NextBridge;
use ts_rs::TS;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(rename_all="camelCase")]
pub struct SearchRequest { pub chat_id:String, #[serde(flatten)] pub kind:SearchKind }
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(tag="kind", rename_all="camelCase", rename_all_fields="camelCase")]
pub enum SearchKind {
    Files {query:String},
    Content {query:String, #[serde(default)] #[ts(as = "Option<_>", optional)] case_sensitive:bool, #[serde(default)] #[ts(as = "Option<_>", optional)] whole_word:bool, #[serde(default)] #[ts(as = "Option<_>", optional)] regex:bool, #[serde(default)] #[ts(as = "Option<_>", optional)] include:Vec<String>, #[serde(default)] #[ts(as = "Option<_>", optional)] exclude:Vec<String>, #[ts(optional = nullable)] changed_files:Option<Vec<String>>},
    Symbols {query:String},
    History {query:String, #[serde(default)] #[ts(as = "Option<_>", optional)] cursor:usize},
}

impl NextBridge {
    pub async fn workspace_search(&self, request:SearchRequest)->Result<mpsc::Receiver<Value>,String> {
        let global=self.global()?;
        let chat=global.chats.iter().find(|chat|chat.id==request.chat_id).ok_or("Chat is unavailable")?;
        let project_id=chat.project_id.as_deref().ok_or("Chat has no project")?;
        let snapshot=self.project(project_id)?;
        let checkout=select_checkout(&snapshot.runs,&snapshot.node_executions,&chat.id,chat.ticket_id.as_deref(),snapshot.project.execution_root.as_deref()).ok_or("No workspace available")?;
        let kind=serde_json::from_value(serde_json::to_value(request.kind).map_err(|error|error.to_string())?).map_err(|error|error.to_string())?;
        let mut source=self.runtime.workspace_search(&request.chat_id,&checkout,kind).await?;
        let (sender,receiver)=mpsc::channel(16);
        tokio::spawn(async move {loop {tokio::select! { _=sender.closed()=>break, frame=source.recv()=>match frame {Some(frame)=>if sender.send(json!({"frame":frame})).await.is_err(){break},None=>break} }}});
        Ok(receiver)
    }
}

fn select_checkout(runs:&[mast_next_core::Run], executions:&[mast_next_core::NodeExecution], chat_id:&str, ticket_id:Option<&str>, root:Option<&str>)->Option<String> {
    let run_id=executions.iter().find(|execution|execution.chat.as_ref().is_some_and(|reference|reference.chat_id==chat_id)).map(|execution|execution.run_id.as_str());
    let mut run=run_id.and_then(|id|runs.iter().find(|run|run.id==id));
    let mut visited=std::collections::HashSet::new();
    while let Some(current)=run {
        if !visited.insert(current.id.as_str()) {break}
        if let Some(value)=&current.checkout {return Some(value.path.clone())}
        run=current.parent_run_id.as_ref().and_then(|id|runs.iter().find(|run|&run.id==id));
    }
    ticket_id.and_then(|ticket|runs.iter().rev().find(|run|run.ticket_id.as_deref()==Some(ticket) && run.checkout.is_some())).and_then(|run|run.checkout.as_ref()).map(|checkout|checkout.path.clone()).or_else(||root.map(str::to_owned))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_scope_follows_chat_run_then_ticket_then_project() {
        let run: mast_next_core::Run=serde_json::from_value(json!({"id":"run","projectId":"project","ticketId":"ticket","workflowVersionId":"version","title":"run","state":"running","currentNode":null,"checkout":{"path":"/checkout","branch":"feature"}})).unwrap();
        let execution:mast_next_core::NodeExecution=serde_json::from_value(json!({"id":"execution","runId":"run","nodeId":"node","state":"running","chat":{"chatId":"chat"}})).unwrap();
        assert_eq!(select_checkout(&[run.clone()],&[execution],"chat",Some("ticket"),Some("/root")).as_deref(),Some("/checkout"));
        assert_eq!(select_checkout(&[run],&[],"other",Some("ticket"),Some("/root")).as_deref(),Some("/checkout"));
        assert_eq!(select_checkout(&[],&[],"other",None,Some("/root")).as_deref(),Some("/root"));
    }
}

use std::{collections::HashMap,convert::Infallible,sync::{Arc,OnceLock,atomic::{AtomicU64,Ordering}}};
use axum::{extract::{Query,State},http::{header,HeaderMap,StatusCode},response::{sse::{Event,Sse},IntoResponse},routing::get,Router};
use futures::{stream,StreamExt};
use tauri::Emitter;
static NEXT_SEARCH_WATCH:AtomicU64=AtomicU64::new(1);
static SEARCH_WATCHES:OnceLock<tokio::sync::Mutex<HashMap<u64,tauri::async_runtime::JoinHandle<()>>>>=OnceLock::new();
fn watches()->&'static tokio::sync::Mutex<HashMap<u64,tauri::async_runtime::JoinHandle<()>>> {SEARCH_WATCHES.get_or_init(Default::default)}
#[tauri::command]
pub async fn next_watch_workspace_search<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:tauri::State<'_,Arc<NextBridge>>,request:SearchRequest)->Result<u64,String> {
    let mut receiver=state.workspace_search(request).await?;
    let id=NEXT_SEARCH_WATCH.fetch_add(1,Ordering::Relaxed);
    let (start,ready)=tokio::sync::oneshot::channel();
    let task=tauri::async_runtime::spawn(async move {if ready.await.is_err(){return}while let Some(frame)=receiver.recv().await {if window.emit("mast-next-search",json!({"watchId":id,"frame":frame})).is_err(){break}}watches().lock().await.remove(&id);});
    watches().lock().await.insert(id,task);let _=start.send(());Ok(id)
}
#[tauri::command]
pub async fn next_stop_workspace_search(watch_id:u64)->Result<(),String> {if let Some(task)=watches().lock().await.remove(&watch_id){task.abort();}Ok(())}
pub fn register<R:tauri::Runtime>(registry:&mut crate::extensions::CommandRegistry<R>) {
    registry.register(&["next_watch_workspace_search","next_stop_workspace_search"],tauri::generate_handler![next_watch_workspace_search,next_stop_workspace_search]);
}
async fn search_events(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap,Query(input):Query<HashMap<String,String>>)->axum::response::Response {
    let Some(origin)=headers.get(header::ORIGIN).filter(|v|*v=="http://127.0.0.1:5180" || *v=="http://127.0.0.1:5182" || *v=="http://127.0.0.1:5184" || crate::extensions::is_fixture_origin(v)).cloned() else {return StatusCode::FORBIDDEN.into_response()};
    let Some(request)=input.get("request").and_then(|value|serde_json::from_str(value).ok()) else {return StatusCode::BAD_REQUEST.into_response()};
    let receiver=match bridge.workspace_search(request).await {Ok(receiver)=>receiver,Err(error)=>return (StatusCode::CONFLICT,error).into_response()};
    let values=stream::unfold(receiver,|mut receiver|async move {let value=receiver.recv().await?;Some((Ok::<_,Infallible>(Event::default().data(value.to_string())),receiver))}).chain(stream::once(async {Ok::<_,Infallible>(Event::default().event("complete").data("done"))}));
    let mut reply=Sse::new(values).into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply
}
pub fn routes()->Router<Arc<NextBridge>> {Router::new().route("/next/search/events",get(search_events))}
