use std::{convert::Infallible, sync::Arc};
use axum::{extract::{Path,State}, http::{header,HeaderMap,StatusCode}, response::{sse::{Event,KeepAlive,Sse},IntoResponse}, routing::{get,post}, Json, Router};
use futures::{stream,StreamExt};
use mast_next_shell::bridge::{self,Bridge};

fn origin(headers:&HeaderMap) -> Option<axum::http::HeaderValue> {
    headers.get(header::ORIGIN).filter(|v|*v == "http://127.0.0.1:5180" || *v == "http://127.0.0.1:5182" || *v == "http://127.0.0.1:5184").cloned()
}
fn allowed(headers:&HeaderMap) -> bool { origin(headers).is_some() }
fn response(headers:&HeaderMap, value:serde_json::Value) -> axum::response::Response {
    let Some(origin) = origin(headers) else {return StatusCode::FORBIDDEN.into_response()};
    let mut response = Json(value).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);
    response.headers_mut().insert(header::VARY,"Origin".parse().unwrap());
    response
}
async fn snapshot(State(bridge):State<Arc<Bridge>>,headers:HeaderMap) -> axum::response::Response { response(&headers,bridge.snapshot().await) }
async fn vitals(State(bridge):State<Arc<Bridge>>,headers:HeaderMap) -> axum::response::Response { if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()} response(&headers,bridge.vitals().await) }
async fn artifact_content(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.artifact_content(&id).await {Ok(value)=>response(&headers,value),Err(_)=>StatusCode::BAD_GATEWAY.into_response()}
}
async fn parsed_artifact_content(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.parsed_artifact_content(&id).await {Ok(value)=>response(&headers,value),Err(_)=>StatusCode::BAD_GATEWAY.into_response()}
}
async fn artifact_drift(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.artifact_drift(&id,None).await {Ok(value)=>response(&headers,value),Err(_)=>StatusCode::BAD_GATEWAY.into_response()}
}
async fn artifact_events(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.watch_artifacts(id).await {
        Ok(stream)=>{let stream=stream.map(|value|Ok::<_,Infallible>(Event::default().data(value.to_string())));let mut reply=Sse::new(stream).keep_alive(KeepAlive::default()).into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply},
        Err(_)=>StatusCode::BAD_GATEWAY.into_response(),
    }
}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct CheckoutRequest {chat_id:String}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct WorkspacePlanRequest {chat_id:String,message:String}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct CloseCheckoutRequest {chat_id:String,operation_id:String}
async fn list_chat_checkouts(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<CheckoutRequest>)->axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()} match bridge.list_chat_checkouts(&input.chat_id).await {Ok(value)=>response(&headers,value),Err(e)=>checkout_error(&headers,serde_json::json!({"error":e.to_string()}))}
}
async fn plan_chat_workspace(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<WorkspacePlanRequest>)->axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()} match bridge.plan_chat_workspace(&input.chat_id,&input.message).await {Ok(value)=>response(&headers,value),Err(e)=>checkout_error(&headers,serde_json::json!({"error":e.to_string()}))}
}
async fn plan_chat_closeout(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<CheckoutRequest>)->axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()} match bridge.plan_chat_closeout(&input.chat_id).await {Ok(value)=>response(&headers,value),Err(e)=>checkout_error(&headers,serde_json::json!({"error":e.to_string()}))}
}
async fn set_chat_checkout(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<bridge::checkouts::SelectCheckout>)->axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()} match bridge.set_chat_checkout(input).await {Ok(value)=>response(&headers,value),Err(error)=>checkout_error(&headers,error)}
}
async fn close_chat_checkout(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<CloseCheckoutRequest>)->axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()} match bridge.close_chat_checkout(&input.chat_id,&input.operation_id).await {Ok(value)=>response(&headers,value),Err(error)=>checkout_error(&headers,error)}
}
fn checkout_error(headers:&HeaderMap,value:serde_json::Value)->axum::response::Response {let mut reply=response(headers,value);*reply.status_mut()=StatusCode::CONFLICT;reply}
async fn checkout_events(State(bridge):State<Arc<Bridge>>,Path((chat_id,kind)):Path<(String,bridge::checkouts::CheckoutWatch)>,headers:HeaderMap)->axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.watch_checkout(chat_id,kind).await {
        Ok(stream)=>{let stream=stream.map(|event|Ok::<_,Infallible>(Event::default().data(event.to_string())));let mut reply=Sse::new(stream).keep_alive(KeepAlive::default()).into_response();reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply},
        Err(_)=>StatusCode::BAD_GATEWAY.into_response(),
    }
}
async fn workspace_search(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(request):Json<bridge::search::SearchRequest>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    let stream=stream::once(async move {bridge.workspace_search(request).await}).flat_map(|result| -> futures::stream::BoxStream<'static,Result<Event,Infallible>> {
        match result {Ok(stream)=>stream.map(|event|Ok(Event::default().data(event.to_string()))).boxed(),Err(error)=>stream::once(async move {Ok(Event::default().event("error").data(error.to_string()))}).boxed()}
    });
    let mut reply=Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply
}
async fn artifact_action(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(action):Json<bridge::artifacts::ArtifactAction>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.artifact_action(action).await {Ok(value)=>response(&headers,value),Err(error)=>{let mut reply=response(&headers,error);*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ReviewRequest { chat_id:String, reference:String, since:bool }
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ReviewFileRequest { chat_id:String, reference:String, path:String, checksum:String }
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ReviewDraftRequest { chat_id:String, reference:String, path:String, checksum:String, line:u32, side:String, body:String }
async fn review(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<ReviewRequest>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.review(&input.chat_id,&input.reference,input.since).await {Ok(value)=>response(&headers,value),Err(error)=>{let mut reply=response(&headers,serde_json::json!({"error":error.to_string()}));*reply.status_mut()=StatusCode::BAD_GATEWAY;reply}}
}
async fn review_file(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<ReviewFileRequest>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.review_file(&input.chat_id,&input.reference,&input.path,&input.checksum).await {Ok(value)=>response(&headers,value),Err(error)=>{let mut reply=response(&headers,serde_json::json!({"error":error.to_string()}));*reply.status_mut()=StatusCode::BAD_GATEWAY;reply}}
}
async fn add_review_draft(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<ReviewDraftRequest>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.add_review_draft(&input.chat_id,&input.reference,&input.path,&input.checksum,input.line,&input.side,&input.body).await {Ok(value)=>response(&headers,value),Err(error)=>{let mut reply=response(&headers,serde_json::json!({"error":error}));*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
async fn transcript(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.transcript(&id).await {Ok(value)=>response(&headers,value),Err(_)=>StatusCode::BAD_GATEWAY.into_response()}
}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ReadOnlySetting {read_only:bool}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ResolveDecision { decision_id:String, option_id:String, note:Option<String>, revision:String }
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct SendMessage { chat_id:String, text:String, message_id:String, #[serde(default)] attachments:Vec<bridge::actions::ComposerAttachment> }
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct InterruptChat { chat_id:String }
async fn list_interrupted_runs(State(bridge):State<Arc<Bridge>>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.interrupted_runs().await {Ok(value)=>response(&headers,serde_json::json!(value)),Err(_)=>StatusCode::BAD_GATEWAY.into_response()}
}
async fn interrupted_action(bridge:Arc<Bridge>,headers:HeaderMap,input:InterruptChat,resume:bool) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.interrupted_run_action(&input.chat_id,resume).await {Ok(value)=>response(&headers,value),Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
async fn resume_interrupted_run(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<InterruptChat>) -> axum::response::Response {interrupted_action(bridge,headers,input,true).await}
async fn dismiss_interrupted_run(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<InterruptChat>) -> axum::response::Response {interrupted_action(bridge,headers,input,false).await}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct RetryErroredTurn { chat_id:String, error_entry_id:String }
async fn retry_errored_turn(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<RetryErroredTurn>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.retry_errored_turn(&input.chat_id,&input.error_entry_id).await {Ok(value)=>response(&headers,value),Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct RespondToInput { chat_id:String, request_id:String, answers:Vec<mast_proto::UserInputAnswer> }
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct CatalogRequest { target_device_id:Option<String> }
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ModelRequest { harness:mast_proto::HarnessId, target_device_id:Option<String> }
async fn list_harnesses(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<CatalogRequest>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.harnesses(input.target_device_id.as_deref()).await {Ok(value)=>response(&headers,value),Err(message)=>{let mut reply=response(&headers,serde_json::json!({"error":message}));*reply.status_mut()=StatusCode::BAD_GATEWAY;reply}}
}
async fn list_models(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<ModelRequest>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.models(input.harness,input.target_device_id.as_deref()).await {Ok(value)=>response(&headers,value),Err(message)=>{let mut reply=response(&headers,serde_json::json!({"error":message}));*reply.status_mut()=StatusCode::BAD_GATEWAY;reply}}
}
async fn start_chat(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<bridge::actions::StartChatCommand>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.start_chat(&input.item_id,&input.prompt,input.config,input.worktree,&input.operation_id,input.account_id).await {Ok(value)=>response(&headers,value),Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
async fn item_action(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(command):Json<bridge::actions::ItemCommand>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.item_action(command).await {Ok(value)=>response(&headers,value),Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
async fn queue_action(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(command):Json<bridge::actions::QueueCommand>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.queue_action(command).await {Ok(value)=>response(&headers,value),Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}}
}
async fn respond_to_input(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<RespondToInput>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.respond_to_input(&input.chat_id,&input.request_id,input.answers).await {
        Ok(value)=>response(&headers,value),
        Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}
    }
}
async fn interrupt_chat(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<InterruptChat>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.interrupt_chat(&input.chat_id).await {
        Ok(value)=>response(&headers,value),
        Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}
    }
}
async fn send_message(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<SendMessage>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.send_message(&input.chat_id,&input.text,&input.message_id,input.attachments).await {
        Ok(value)=>response(&headers,value),
        Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}
    }
}
async fn set_read_only(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(setting):Json<ReadOnlySetting>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.set_read_only(setting.read_only).await {Ok(())=>response(&headers,serde_json::json!({})),Err(_)=>StatusCode::INTERNAL_SERVER_ERROR.into_response()}
}
async fn resolve_decision(State(bridge):State<Arc<Bridge>>,headers:HeaderMap,Json(input):Json<ResolveDecision>) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.resolve_decision(&input.decision_id,&input.option_id,input.note.as_deref(),&input.revision).await {
        Ok(value)=>response(&headers,value),
        Err(message)=>{let code=if message=="Mast Next is read-only." {"readOnly"} else {"failed"};let mut reply=response(&headers,serde_json::json!({"code":code,"message":message}));*reply.status_mut()=StatusCode::CONFLICT;reply}
    }
}
async fn preflight(headers:HeaderMap) -> axum::response::Response {
    let Some(origin)=origin(&headers) else{return StatusCode::FORBIDDEN.into_response()};
    let mut reply=StatusCode::NO_CONTENT.into_response();
    reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);
    reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());
    reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_METHODS,"POST, OPTIONS".parse().unwrap());
    reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS,"content-type".parse().unwrap());
    reply
}
async fn transcript_events(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.watch_transcript(id).await {
        Ok(stream) => {
            let stream = stream.map(|value|Ok::<_,Infallible>(Event::default().data(value.to_string())));
            let mut response = Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
            response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());
            response.headers_mut().insert(header::VARY,"Origin".parse().unwrap());
            response
        },
        Err(_) => StatusCode::BAD_GATEWAY.into_response(),
    }
}
async fn queue_events(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    let stream=bridge.watch_queue(id).map(|value|Ok::<_,Infallible>(Event::default().data(value.to_string())));
    let mut reply=Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());reply.headers_mut().insert(header::VARY,"Origin".parse().unwrap());reply
}
async fn events(State(bridge):State<Arc<Bridge>>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    let patches=bridge::deltas::patch_mode();
    let updates=bridge::deltas::UpdateStream::new(bridge,patches).await;
    let stream = stream::unfold(updates, |mut updates| async move {
        let value=updates.next().await?;
        Some((Ok::<_,Infallible>(Event::default().data(value.to_string())),updates))
    });
    let mut response = Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());
    response.headers_mut().insert(header::VARY,"Origin".parse().unwrap());
    response
}
#[tokio::main]
async fn main() -> Result<(),Box<dyn std::error::Error>> {
    let directory = dirs::data_dir().ok_or("Application data directory unavailable")?.join("computer.mikey.mast.next.dev");
    let bridge = Bridge::start_persistent(bridge::connect().await?,directory).await?;
    let app = Router::new().route("/checkouts/list",post(list_chat_checkouts).options(preflight)).route("/checkouts/plan-workspace",post(plan_chat_workspace).options(preflight)).route("/checkouts/plan-closeout",post(plan_chat_closeout).options(preflight)).route("/checkouts/select",post(set_chat_checkout).options(preflight)).route("/checkouts/close",post(close_chat_checkout).options(preflight)).route("/checkouts/{chat_id}/{kind}/events",get(checkout_events)).route("/workspace/search",post(workspace_search).options(preflight)).route("/snapshot",get(snapshot)).route("/vitals",get(vitals)).route("/artifacts/action",post(artifact_action).options(preflight)).route("/artifacts/{id}",get(artifact_content)).route("/artifacts/{id}/parsed",get(parsed_artifact_content)).route("/artifacts/{id}/drift",get(artifact_drift)).route("/spaces/{id}/artifacts/events",get(artifact_events)).route("/review",post(review).options(preflight)).route("/review/file",post(review_file).options(preflight)).route("/review/drafts",post(add_review_draft).options(preflight)).route("/transcript/{id}",get(transcript)).route("/transcript/{id}/events",get(transcript_events)).route("/events",get(events)).route("/read-only",post(set_read_only).options(preflight)).route("/decisions/resolve",post(resolve_decision).options(preflight)).route("/messages/send",post(send_message).options(preflight)).route("/chats/interrupt",post(interrupt_chat).options(preflight)).route("/chats/retry-errored-turn",post(retry_errored_turn).options(preflight)).route("/interrupted-runs",get(list_interrupted_runs)).route("/interrupted-runs/resume",post(resume_interrupted_run).options(preflight)).route("/interrupted-runs/dismiss",post(dismiss_interrupted_run).options(preflight)).route("/chats/respond-input",post(respond_to_input).options(preflight)).route("/harnesses",post(list_harnesses).options(preflight)).route("/models",post(list_models).options(preflight)).route("/chats/start",post(start_chat).options(preflight)).route("/items/action",post(item_action).options(preflight)).route("/queue/{id}/events",get(queue_events)).route("/queue/action",post(queue_action).options(preflight)).with_state(bridge);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:5181").await?;
    axum::serve(listener,app).await?; Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_other_and_missing_origins() {
        let mut headers = HeaderMap::new();
        assert!(!allowed(&headers));
        headers.insert(header::ORIGIN, "http://localhost:5180".parse().unwrap());
        assert!(!allowed(&headers));
        for value in ["http://127.0.0.1:5180", "http://127.0.0.1:5182", "http://127.0.0.1:5184"] {
            headers.insert(header::ORIGIN, value.parse().unwrap());
            assert!(allowed(&headers));
            let response = response(&headers,serde_json::json!({}));
            assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],value);
        }
        headers.insert(header::ORIGIN, "http://127.0.0.1:5183".parse().unwrap());
        assert!(!allowed(&headers));
    }
}
