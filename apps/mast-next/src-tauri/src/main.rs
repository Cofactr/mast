use std::{collections::HashMap, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc}};
use futures::StreamExt;
use mast_next_shell::bridge::{self, Bridge};
use serde_json::Value;
use tauri::{Emitter, Manager, State};
use tokio::sync::OnceCell;

#[derive(Default)]
struct BridgeState { bridge: OnceCell<Arc<Bridge>>, forwarding: AtomicBool, next_watch: AtomicU64, transcripts: tokio::sync::Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>> }
impl BridgeState {
    async fn bridge(&self) -> Result<Arc<Bridge>, String> {
        self.bridge.get_or_try_init(|| async {
            let client = bridge::connect().await.map_err(|e|e.to_string())?;
            Bridge::start(client).await.map_err(|e|e.to_string())
        }).await.cloned()
    }
}
#[tauri::command]
async fn get_snapshot(state: State<'_, BridgeState>) -> Result<Value,String> { Ok(state.bridge().await?.snapshot().await) }
#[tauri::command]
async fn get_transcript(state: State<'_, BridgeState>, chat_id: String) -> Result<Value,String> { state.bridge().await?.transcript(&chat_id).await.map_err(|e|e.to_string()) }
#[tauri::command]
async fn get_vitals(state: State<'_, BridgeState>) -> Result<Value,String> { Ok(state.bridge().await?.vitals().await) }
#[tauri::command]
async fn watch_transcript(window: tauri::WebviewWindow, state: State<'_, BridgeState>, chat_id: String) -> Result<u64,String> {
    let mut stream = state.bridge().await?.watch_transcript(chat_id).await.map_err(|e|e.to_string())?;
    let id = state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task = tauri::async_runtime::spawn(async move {while let Some(value) = stream.next().await {if window.emit("mast-transcript",serde_json::json!({"watchId":id,"transcript":value})).is_err(){break}}});
    state.transcripts.lock().await.insert(id,task);
    Ok(id)
}
#[tauri::command]
async fn stop_transcript(state: State<'_, BridgeState>, watch_id:u64) -> Result<(),String> {
    if let Some(task) = state.transcripts.lock().await.remove(&watch_id) {task.abort();}
    Ok(())
}
#[tauri::command]
async fn subscribe(app: tauri::AppHandle, state: State<'_, BridgeState>) -> Result<(),String> {
    let bridge = state.bridge().await?;
    if !state.forwarding.swap(true, Ordering::SeqCst) {
        let mut rx = bridge.updates();
        tauri::async_runtime::spawn(async move {
            let _ = app.emit("mast-snapshot", serde_json::json!({"snapshot":bridge.snapshot().await}));
            loop { match rx.recv().await {
                Ok(value) => { let _ = app.emit("mast-snapshot", value); },
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => { let _ = app.emit("mast-snapshot", serde_json::json!({"snapshot":bridge.snapshot().await})); },
                Err(_) => break,
            }}
        });
    }
    Ok(())
}
fn main() {
    tauri::Builder::default().setup(|app| { app.manage(BridgeState::default()); Ok(()) })
        .invoke_handler(tauri::generate_handler![get_snapshot,subscribe,get_transcript,get_vitals,watch_transcript,stop_transcript])
        .run(tauri::generate_context!()).expect("failed to run Mast Next");
}
