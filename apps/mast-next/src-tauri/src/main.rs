use std::{collections::HashMap, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc}};
use futures::StreamExt;
use mast_next_shell::bridge::{self, Bridge};
use serde_json::Value;
use tauri::{Emitter, Manager, State};
use tokio::sync::OnceCell;

#[derive(Default)]
struct BridgeState { bridge: OnceCell<Arc<Bridge>>, data_dir: Option<std::path::PathBuf>, forwarding: AtomicBool, next_watch: AtomicU64, transcripts: tokio::sync::Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>> }
impl BridgeState {
    async fn bridge(&self) -> Result<Arc<Bridge>, String> {
        self.bridge.get_or_try_init(|| async {
            let client = bridge::connect().await.map_err(|e|e.to_string())?;
            match self.data_dir.as_ref() {Some(path)=>Bridge::start_persistent(client,path.clone()).await, None=>Bridge::start(client).await}.map_err(|e|e.to_string())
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
async fn set_read_only(state: State<'_, BridgeState>, read_only:bool) -> Result<(),String> {state.bridge().await?.set_read_only(read_only).await}
#[tauri::command]
async fn resolve_decision(state: State<'_, BridgeState>, decision_id:String, option_id:String, note:Option<String>, revision:String) -> Result<Value,String> {
    state.bridge().await?.resolve_decision(&decision_id,&option_id,note.as_deref(),&revision).await
}
#[tauri::command]
async fn watch_transcript<R: tauri::Runtime>(window: tauri::WebviewWindow<R>, state: State<'_, BridgeState>, chat_id: String) -> Result<u64,String> {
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
async fn subscribe<R: tauri::Runtime>(app: tauri::AppHandle<R>, state: State<'_, BridgeState>) -> Result<(),String> {
    let bridge = state.bridge().await?;
    if !state.forwarding.swap(true, Ordering::SeqCst) {
        tauri::async_runtime::spawn(async move {
            let patches=std::env::var("MAST_NEXT_DELTA_MODE").as_deref()==Ok("patch");
            let mut updates=bridge::deltas::UpdateStream::new(bridge,patches).await;
            while let Some(value)=updates.next().await {let _=app.emit("mast-snapshot",value);}
        });
    } else {
        let patches=std::env::var("MAST_NEXT_DELTA_MODE").as_deref()==Ok("patch");
        let mut updates=bridge::deltas::UpdateStream::new(bridge,patches).await;
        if let Some(value)=updates.next().await {let _=app.emit("mast-snapshot",value);}
    }
    Ok(())
}
fn main() {
    tauri::Builder::default().setup(|app| { app.manage(BridgeState {data_dir:Some(app.path().app_data_dir()?),..Default::default()}); Ok(()) })
        .invoke_handler(tauri::generate_handler![get_snapshot,subscribe,get_transcript,get_vitals,watch_transcript,stop_transcript,set_read_only,resolve_decision])
        .run(tauri::generate_context!()).expect("failed to run Mast Next");
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use futures::StreamExt;
    use mast_rpc::{methods, RpcError, RpcReply, RpcService};
    struct FakeEngine;
    #[async_trait]
    impl RpcService for FakeEngine {
        async fn handle(&self, method:&str, _:Value) -> Result<RpcReply,RpcError> {
            match method {
                methods::LIST_AGENT_ACCOUNTS => Ok(RpcReply::Value(serde_json::json!({"accounts":[],"warnings":[]}))),
                methods::LIST_MANAGED_ACCOUNTS => Ok(RpcReply::Value(serde_json::json!({"accounts":[],"projectDefaults":[],"chatPins":[]}))),
                methods::WATCH_SPACES | methods::WATCH_CHATS | methods::WATCH_SESSIONS => Ok(RpcReply::Stream(futures::stream::iter(vec![serde_json::json!([])]).chain(futures::stream::pending()).boxed())),
                methods::WATCH_DOC_MESSAGES => Ok(RpcReply::Stream(futures::stream::iter(vec![serde_json::json!({"reset":[]})]).chain(futures::stream::pending()).boxed())),
                _ => Err(RpcError::UnknownMethod(method.into())),
            }
        }
    }
    fn request(command:&str, body:Value) -> tauri::webview::InvokeRequest {
        tauri::webview::InvokeRequest { cmd:command.into(), callback:tauri::ipc::CallbackFn(0), error:tauri::ipc::CallbackFn(1), url:"tauri://localhost".parse().unwrap(), body:tauri::ipc::InvokeBody::Json(body), headers:Default::default(), invoke_key:tauri::test::INVOKE_KEY.into() }
    }
    #[test]
    fn commands_work_through_mock_runtime() {
        let bridge = tauri::async_runtime::block_on(async {Bridge::start(Arc::new(mast_rpc::memory_client(Arc::new(FakeEngine)))).await.unwrap()});
        let state = BridgeState {bridge:OnceCell::new_with(Some(bridge)),..Default::default()};
        let app = tauri::test::mock_builder().manage(state)
            .invoke_handler(tauri::generate_handler![get_snapshot,subscribe,get_transcript,get_vitals,watch_transcript,stop_transcript,set_read_only,resolve_decision])
            .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app,"main",Default::default()).build().unwrap();
        let invoke = |command, body|tauri::test::get_ipc_response(&window,request(command,body)).unwrap().deserialize::<Value>().unwrap();
        assert_eq!(invoke("get_snapshot",serde_json::json!({}))["connection"],"connected");
        assert_eq!(invoke("get_snapshot",serde_json::json!({}))["readOnly"],true);
        let denied=tauri::test::get_ipc_response(&window,request("resolve_decision",serde_json::json!({"decisionId":"r","optionId":"approved","note":null,"revision":"rev"})));
        assert!(denied.is_err());
        assert_eq!(invoke("get_transcript",serde_json::json!({"chatId":"chat-a"}))["chatId"],"chat-a");
        assert!(invoke("get_vitals",serde_json::json!({}))["cpuPercent"].is_number());
        invoke("subscribe",serde_json::json!({}));
        let id = invoke("watch_transcript",serde_json::json!({"chatId":"chat-a"}));
        invoke("stop_transcript",serde_json::json!({"watchId":id}));
    }
}
