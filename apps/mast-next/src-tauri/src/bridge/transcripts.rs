//! Read-only streams of the engine's transcript frames.
use std::{collections::HashMap, convert::Infallible, sync::{Arc, Mutex, OnceLock, atomic::{AtomicU64, Ordering}}};
use axum::{extract::{Path, State}, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response, sse::{Event, KeepAlive, Sse}}, routing::{get,post}, Json, Router};
use futures::stream;
use serde_json::Value;
use tauri::Emitter;
use ts_rs::TS;
use crate::next_bridge::NextBridge;

// These declarations mirror mast_doc::TranscriptUpdate. Frames themselves
// are forwarded untouched, retaining every part and any future additive fields.
#[derive(TS)]
#[ts(rename_all = "camelCase")]
pub struct TranscriptMessage {
    pub id: String,
    pub role: String,
    #[ts(type = "Array<{ id: string; kind: string; text?: string; call?: unknown; card?: unknown; [key: string]: unknown }>")]
    pub parts: Vec<Value>,
    #[ts(type = "number")]
    pub created_at: i64,
    pub device_id: String,
    #[ts(optional = nullable)] pub status: Option<String>,
    #[ts(optional = nullable)] pub continuation_of: Option<String>,
}
#[derive(TS)]
pub struct TranscriptUpsert { pub after: Option<String>, pub entry: TranscriptMessage }
#[derive(TS)]
pub struct TranscriptAppend { pub entry: String, pub part: String, pub text: String, pub len: usize }
#[derive(TS)]
#[ts(rename_all = "camelCase")]
pub struct TranscriptReset { pub reset: Vec<TranscriptMessage>, #[ts(type = "unknown")] pub context_usage: Option<Value>, #[ts(optional = nullable, type = "{ entries: Record<string, Record<string, number>> } | null")] pub replay_baseline: Option<Value> }
#[derive(TS)]
#[ts(rename_all = "camelCase")]
pub struct TranscriptDelta { pub upsert: Vec<TranscriptUpsert>, pub append: Vec<TranscriptAppend>, pub remove: Vec<String>, pub count: usize, #[ts(type = "unknown")] pub context_usage: Option<Value>, #[ts(optional = nullable, type = "{ entries: Record<string, Record<string, number>> } | null")] pub replay_baseline: Option<Value> }

static NEXT_WATCH: AtomicU64 = AtomicU64::new(1);
static WATCHES: OnceLock<Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>>> = OnceLock::new();
fn watches() -> &'static Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>> { WATCHES.get_or_init(|| Mutex::new(HashMap::new())) }

#[tauri::command]
pub async fn next_watch_transcript<R: tauri::Runtime>(window: tauri::WebviewWindow<R>, state: tauri::State<'_, Arc<NextBridge>>, chat_id: String) -> Result<u64, String> {
    let mut source = state.runtime.watch_transcript(&chat_id).await?;
    let id = NEXT_WATCH.fetch_add(1, Ordering::Relaxed);
    let task = tauri::async_runtime::spawn(async move {
        while let Some(frame) = source.recv().await {
            if window.emit("mast-next-transcript", serde_json::json!({"watchId":id,"frame":frame})).is_err() { return; }
        }
        let _ = window.emit("mast-next-transcript", serde_json::json!({"watchId":id,"error":"Transcript stream ended."}));
    });
    watches().lock().map_err(|error| error.to_string())?.insert(id, task);
    Ok(id)
}

#[tauri::command]
pub fn next_stop_transcript(watch_id: u64) -> Result<(), String> {
    if let Some(task) = watches().lock().map_err(|error| error.to_string())?.remove(&watch_id) { task.abort(); }
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase")]
pub struct AttachmentRead { chat_id:String, path:String, offset:u64 }
#[tauri::command]
pub async fn next_read_attachment(state: tauri::State<'_, Arc<NextBridge>>, input: AttachmentRead) -> Result<Value,String> {
    state.runtime.read_attachment_chunk(&input.chat_id,&input.path,input.offset).await
}
async fn read_attachment(State(bridge): State<Arc<NextBridge>>, headers: HeaderMap, Json(input): Json<AttachmentRead>) -> Response {
    let Some(origin) = headers.get(header::ORIGIN).filter(|v| *v == "http://127.0.0.1:5180" || *v == "http://127.0.0.1:5182" || *v == "http://127.0.0.1:5184" || crate::extensions::is_fixture_origin(v)).cloned() else { return StatusCode::FORBIDDEN.into_response() };
    let mut response = match bridge.runtime.read_attachment_chunk(&input.chat_id,&input.path,input.offset).await { Ok(value) => Json(value).into_response(), Err(_) => StatusCode::NOT_FOUND.into_response() };
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);
    response
}
async fn attachment_preflight(headers: HeaderMap) -> Response {
    let Some(origin) = headers.get(header::ORIGIN).filter(|v| *v == "http://127.0.0.1:5180" || *v == "http://127.0.0.1:5182" || *v == "http://127.0.0.1:5184" || crate::extensions::is_fixture_origin(v)).cloned() else { return StatusCode::FORBIDDEN.into_response() };
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN,origin);
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_METHODS,"POST, OPTIONS".parse().unwrap());
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS,"content-type".parse().unwrap());
    response
}

async fn transcript_events(State(bridge): State<Arc<NextBridge>>, Path(chat_id): Path<String>, headers: HeaderMap) -> Response {
    let Some(origin) = headers.get(header::ORIGIN).filter(|value| *value == "http://127.0.0.1:5180" || *value == "http://127.0.0.1:5182" || *value == "http://127.0.0.1:5184" || crate::extensions::is_fixture_origin(value)).cloned() else { return StatusCode::FORBIDDEN.into_response() };
    let source = match bridge.runtime.watch_transcript(&chat_id).await { Ok(source) => source, Err(error) => {
        let mut response = (StatusCode::CONFLICT, error).into_response();
        response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        return response;
    }};
    let values = stream::unfold(source, |mut source| async move {
        let frame = source.recv().await?;
        let data = serde_json::to_string(&frame).ok()?;
        Some((Ok::<_, Infallible>(Event::default().data(data)), source))
    });
    let mut response = Sse::new(values).keep_alive(KeepAlive::default()).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response.headers_mut().insert(header::VARY, "Origin".parse().unwrap());
    response
}
pub fn routes() -> Router<Arc<NextBridge>> { Router::new().route("/next/chats/{chat_id}/transcript/events", get(transcript_events)).route("/next/attachments/read",post(read_attachment).options(attachment_preflight)) }

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use futures::{StreamExt, stream};
    use mast_rpc::{RpcClient, RpcError, RpcReply, RpcService};
    use crate::next_bridge::{Runtime, SendMessage, Interrupt};
    use std::{future::Future, pin::Pin};

    struct Engine;
    #[async_trait]
    impl RpcService for Engine {
        async fn handle(&self, method: &str, params: Value) -> Result<RpcReply, RpcError> {
            assert_eq!(method, mast_rpc::methods::WATCH_DOC_MESSAGES);
            assert_eq!(params["chatId"], "chat-a");
            let reset = serde_json::json!({"reset":[{"id":"m1","role":"assistant","createdAt":1,"deviceId":"d","parts":[{"id":"t","kind":"tool","call":{"kind":"exec","command":"pwd"}},{"id":"c","kind":"card","card":{"title":"Status"},"text":"Status"}]}],"contextUsage":null});
            let delta = serde_json::json!({"upsert":[],"append":[{"entry":"m1","part":"t","text":"more","len":4}],"remove":[],"count":1,"contextUsage":null});
            Ok(RpcReply::Stream(stream::iter(vec![reset, delta]).chain(stream::pending()).boxed()))
        }
    }
    struct Adapter(Arc<RpcClient>);
    impl Runtime for Adapter {
        fn send_message<'a>(&'a self, _: &'a SendMessage) -> Pin<Box<dyn Future<Output=Result<(),String>> + Send + 'a>> { Box::pin(async { unreachable!() }) }
        fn interrupt<'a>(&'a self, _: &'a Interrupt) -> Pin<Box<dyn Future<Output=Result<(),String>> + Send + 'a>> { Box::pin(async { unreachable!() }) }
        fn watch_transcript<'a>(&'a self, id: &'a str) -> Pin<Box<dyn Future<Output=Result<tokio::sync::mpsc::Receiver<Value>,String>> + Send + 'a>> {
            Box::pin(async move { self.0.subscribe(mast_rpc::methods::WATCH_DOC_MESSAGES, serde_json::json!({"chatId":id})).await.map_err(|error| error.to_string()) })
        }
    }
    #[tokio::test]
    async fn fake_engine_transcript_forwards_reset_and_delta_with_all_parts() {
        let directory = tempfile::tempdir().unwrap();
        let client = Arc::new(mast_rpc::memory_client(Arc::new(Engine)));
        let bridge = Arc::new(NextBridge::open(directory.path(), Arc::new(Adapter(client))).unwrap());
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "http://127.0.0.1:5180".parse().unwrap());
        let response = transcript_events(State(bridge.clone()), Path("chat-a".into()), headers).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body().into_data_stream();
        let first = tokio::time::timeout(std::time::Duration::from_secs(5), body.next()).await.unwrap().unwrap().unwrap();
        let second = tokio::time::timeout(std::time::Duration::from_secs(5), body.next()).await.unwrap().unwrap().unwrap();
        let text = format!("{}{}", String::from_utf8_lossy(&first), String::from_utf8_lossy(&second));
        assert!(text.contains(r#""kind":"card""#), "{text}");
        assert!(text.contains(r#""command":"pwd""#));
        assert!(text.contains(r#""append""#));
    }
}
