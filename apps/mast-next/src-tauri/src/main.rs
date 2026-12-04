use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
use mast_next_shell::bridge::{self, Bridge};
use serde_json::Value;
use tauri::{Emitter, Manager, State};
use tokio::sync::OnceCell;

#[derive(Default)]
struct BridgeState { bridge: OnceCell<Arc<Bridge>>, forwarding: AtomicBool }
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
        .invoke_handler(tauri::generate_handler![get_snapshot,subscribe,get_transcript,get_vitals])
        .run(tauri::generate_context!()).expect("failed to run Mast Next");
}
