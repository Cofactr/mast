use std::{convert::Infallible,sync::Arc,time::Duration};
use axum::{extract::{Path,State,Query},http::{header,HeaderMap,StatusCode},response::{sse::{Event,KeepAlive,Sse},IntoResponse},routing::{get,post},Json,Router};
use futures::{stream, StreamExt};
use mast_next_core::Change;
use mast_next_shell::next_bridge::{self,Command,NextBridge};

fn origin(headers:&HeaderMap)->Option<axum::http::HeaderValue>{headers.get(header::ORIGIN).filter(|v|*v=="http://127.0.0.1:5180" || *v=="http://127.0.0.1:5182" || *v=="http://127.0.0.1:5184").cloned()}
fn response(headers:&HeaderMap,value:serde_json::Value)->axum::response::Response {let Some(origin)=origin(headers) else{return StatusCode::FORBIDDEN.into_response()};let mut response=Json(value).into_response();response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);response.headers_mut().insert(header::VARY,"Origin".parse().unwrap());response}
fn failure(headers:&HeaderMap,error:impl ToString)->axum::response::Response {let mut response=response(headers,serde_json::json!({"code":"failed","message":error.to_string()}));*response.status_mut()=StatusCode::CONFLICT;response}
async fn preflight(headers:HeaderMap)->axum::response::Response {let Some(origin)=origin(&headers) else{return StatusCode::FORBIDDEN.into_response()};let mut reply=StatusCode::NO_CONTENT.into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_METHODS,"POST, OPTIONS".parse().unwrap());reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS,"content-type".parse().unwrap());reply}
async fn global(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.global(){Ok(snapshot)=>response(&headers,serde_json::json!(snapshot)),Err(error)=>failure(&headers,error)}}
async fn project(State(bridge):State<Arc<NextBridge>>,Path(id):Path<String>,headers:HeaderMap)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.project(&id){Ok(snapshot)=>response(&headers,serde_json::json!(snapshot)),Err(error)=>failure(&headers,error)}}
async fn harnesses(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.list_harnesses().await{Ok(items)=>response(&headers,serde_json::json!(items)),Err(error)=>failure(&headers,error)}}
async fn models(State(bridge):State<Arc<NextBridge>>,Path(harness):Path<String>,headers:HeaderMap)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.list_models(&harness).await{Ok(items)=>response(&headers,serde_json::json!(items)),Err(error)=>failure(&headers,error)}}
async fn interrupted_runs(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.interrupted_runs().await{Ok(items)=>response(&headers,serde_json::json!(items)),Err(error)=>failure(&headers,error)}}
async fn queue_events(State(bridge):State<Arc<NextBridge>>,Path(chat_id):Path<String>,headers:HeaderMap)->axum::response::Response{
    let Some(origin)=origin(&headers) else{return StatusCode::FORBIDDEN.into_response()};
    let receiver=match bridge.watch_queue(chat_id).await {Ok(receiver)=>receiver,Err(error)=>return failure(&headers,error)};
    let values=stream::unfold(receiver,|mut receiver|async move {let value=receiver.recv().await?;let data=serde_json::to_string(&value).ok()?;Some((Ok::<_,Infallible>(Event::default().data(data)),receiver))});
    let mut reply=Sse::new(values).keep_alive(KeepAlive::default()).into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply
}
async fn search_events(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap,Query(input):Query<std::collections::HashMap<String,String>>)->axum::response::Response {
    let Some(origin)=origin(&headers) else{return StatusCode::FORBIDDEN.into_response()};
    let request=match input.get("request").and_then(|value|serde_json::from_str(value).ok()) {Some(request)=>request,None=>return failure(&headers,"Invalid search request")};
    let receiver=match bridge.workspace_search(request).await {Ok(receiver)=>receiver,Err(error)=>return failure(&headers,error)};
    let values=stream::unfold(receiver,|mut receiver|async move {let value=receiver.recv().await?;Some((Ok::<_,Infallible>(Event::default().data(value.to_string())),receiver))}).chain(stream::once(async {Ok::<_,Infallible>(Event::default().event("complete").data(""))}));
    let mut reply=Sse::new(values).into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply
}
async fn command(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap,Json(command):Json<Command>)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.execute(command).await{Ok(value)=>response(&headers,value),Err(error)=>{let mut reply=response(&headers,serde_json::json!(error));*reply.status_mut()=StatusCode::CONFLICT;reply}}}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ReadOnly {read_only:bool}
async fn set_read_only(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap,Json(input):Json<ReadOnly>)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.set_read_only(input.read_only).await{Ok(())=>response(&headers,serde_json::json!({"readOnly":input.read_only})),Err(error)=>failure(&headers,error)}}
async fn read_only(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap)->axum::response::Response {response(&headers,serde_json::json!({"readOnly":bridge.read_only().await}))}
async fn vitals(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap)->axum::response::Response{if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}response(&headers,bridge.vitals().await)}
fn events(headers:&HeaderMap,receiver:std::sync::mpsc::Receiver<Change>)->axum::response::Response {
    let Some(origin)=origin(headers) else{return StatusCode::FORBIDDEN.into_response()};
    let values=stream::unfold(receiver,|receiver|async move {loop {match receiver.try_recv(){Ok(change)=>{let value=match change{Change::Global(value)=>serde_json::to_string(&value),Change::Project(value)=>serde_json::to_string(&value)}.ok()?;return Some((Ok::<_,Infallible>(Event::default().data(value)),receiver));},Err(std::sync::mpsc::TryRecvError::Empty)=>tokio::time::sleep(Duration::from_millis(100)).await,Err(std::sync::mpsc::TryRecvError::Disconnected)=>return None}}});
    let mut reply=Sse::new(values).keep_alive(KeepAlive::default()).into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply
}
async fn global_events(State(bridge):State<Arc<NextBridge>>,headers:HeaderMap)->axum::response::Response {if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.watch_global(){Ok(receiver)=>events(&headers,receiver),Err(error)=>failure(&headers,error)}}
async fn project_events(State(bridge):State<Arc<NextBridge>>,Path(id):Path<String>,headers:HeaderMap)->axum::response::Response {if origin(&headers).is_none(){return StatusCode::FORBIDDEN.into_response()}match bridge.watch_project(&id){Ok(receiver)=>events(&headers,receiver),Err(error)=>failure(&headers,error)}}
fn bridge_port(value:Option<&str>)->Result<u16,String> {
    let port=value.map(|value|value.parse::<u16>().map_err(|_|"Invalid Mast Next bridge port".to_owned())).transpose()?.unwrap_or(5181);
    if port==0 {return Err("Mast Next bridge port must not be zero".into())}Ok(port)
}
#[tokio::main]
async fn main()->Result<(),Box<dyn std::error::Error>> {
    let directory=match std::env::var_os("MAST_NEXT_DATA_DIR"){Some(path)=>std::path::PathBuf::from(path),None=>mast_next_core::data_dir()?.join("dev-fixture")};
    let scenario=std::env::var("MAST_NEXT_FIXTURE_SCENARIO").ok();
    let run_scenario=match scenario.as_deref() {
        None|Some("")=>false,
        Some("cofactr") if std::env::var_os("MAST_NEXT_DATA_DIR").is_some()=>mast_next_shell::fixture_scenario::prepare(&directory)?,
        Some("cofactr")=>return Err("Fixture scenario requires an explicit MAST_NEXT_DATA_DIR".into()),
        Some(_)=>return Err("Unknown fixture scenario".into()),
    };
    next_bridge::seed_fixture(&directory)?;
    let bridge=Arc::new(NextBridge::start_embedded(directory).await?);
    if run_scenario {let summary=bridge.run_fixture_scenario().await?;eprintln!("fixture scenario: {}",serde_json::to_string(&summary)?);}
    let app=Router::new().route("/next/search/events",get(search_events)).route("/next/global",get(global)).route("/next/projects/{id}",get(project)).route("/next/harnesses",get(harnesses)).route("/next/harnesses/{harness}/models",get(models)).route("/next/interrupted-runs",get(interrupted_runs)).route("/next/chats/{chat_id}/queue/events",get(queue_events)).route("/next/global/events",get(global_events)).route("/next/projects/{id}/events",get(project_events)).route("/next/command",post(command).options(preflight)).route("/next/read-only",get(read_only).post(set_read_only).options(preflight)).route("/vitals",get(vitals)).with_state(bridge);
    let port=bridge_port(std::env::var("MAST_NEXT_BRIDGE_PORT").ok().as_deref())?;
    let listener=tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,port)).await?;axum::serve(listener,app).await?;Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn port_override_is_checked() {
        assert_eq!(bridge_port(None).unwrap(),5181);assert_eq!(bridge_port(Some("5185")).unwrap(),5185);
        assert!(bridge_port(Some("0")).is_err());assert!(bridge_port(Some("invalid")).is_err());
    }
    #[test]
    fn browser_origins_are_restricted() {
        let mut headers=HeaderMap::new();
        assert!(origin(&headers).is_none());
        headers.insert(header::ORIGIN,"http://localhost:5180".parse().unwrap());
        assert!(origin(&headers).is_none());
        headers.insert(header::ORIGIN,"http://127.0.0.1:5180".parse().unwrap());
        assert!(origin(&headers).is_some());
    }
}
