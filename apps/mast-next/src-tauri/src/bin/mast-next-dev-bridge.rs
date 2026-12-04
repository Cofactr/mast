use std::{convert::Infallible, sync::Arc};
use axum::{extract::{Path,State}, http::{header,HeaderMap,StatusCode}, response::{sse::{Event,KeepAlive,Sse},IntoResponse}, routing::get, Json, Router};
use futures::{stream,StreamExt};
use mast_next_shell::bridge::{self,Bridge};

fn origin(headers:&HeaderMap) -> Option<axum::http::HeaderValue> {
    headers.get(header::ORIGIN).filter(|v|*v == "http://127.0.0.1:5180" || *v == "http://127.0.0.1:5182").cloned()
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
async fn transcript(State(bridge):State<Arc<Bridge>>,Path(id):Path<String>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    match bridge.transcript(&id).await {Ok(value)=>response(&headers,value),Err(_)=>StatusCode::BAD_GATEWAY.into_response()}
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
async fn events(State(bridge):State<Arc<Bridge>>,headers:HeaderMap) -> axum::response::Response {
    if !allowed(&headers) {return StatusCode::FORBIDDEN.into_response()}
    let rx = bridge.updates();
    let stream = stream::unfold((rx,bridge,true), |(mut rx,bridge,first)| async move {
        let value = if first {serde_json::json!({"snapshot":bridge.snapshot().await})} else {loop {match rx.recv().await {Ok(value)=>break value,Err(tokio::sync::broadcast::error::RecvError::Lagged(_))=>break serde_json::json!({"snapshot":bridge.snapshot().await}),Err(_)=>return None}}};
        Some((Ok::<_,Infallible>(Event::default().data(value.to_string())),(rx,bridge,false)))
    });
    let mut response = Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin(&headers).unwrap());
    response.headers_mut().insert(header::VARY,"Origin".parse().unwrap());
    response
}
#[tokio::main]
async fn main() -> Result<(),Box<dyn std::error::Error>> {
    let bridge = Bridge::start(bridge::connect().await?).await?;
    let app = Router::new().route("/snapshot",get(snapshot)).route("/vitals",get(vitals)).route("/transcript/{id}",get(transcript)).route("/transcript/{id}/events",get(transcript_events)).route("/events",get(events)).with_state(bridge);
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
        for value in ["http://127.0.0.1:5180", "http://127.0.0.1:5182"] {
            headers.insert(header::ORIGIN, value.parse().unwrap());
            assert!(allowed(&headers));
            let response = response(&headers,serde_json::json!({}));
            assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],value);
        }
        headers.insert(header::ORIGIN, "http://127.0.0.1:5183".parse().unwrap());
        assert!(!allowed(&headers));
    }
}
