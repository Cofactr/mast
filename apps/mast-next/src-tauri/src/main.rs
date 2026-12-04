use std::{collections::HashMap, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc}};
use futures::StreamExt;
use mast_next_shell::bridge::{self, Bridge};
use serde_json::Value;
use tauri::{Emitter, Manager, State};
use tokio::sync::OnceCell;
use tauri::menu::{AboutMetadata,MenuBuilder,MenuItem,SubmenuBuilder};

fn app_menu<R:tauri::Runtime>(app:&tauri::App<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    let about=AboutMetadata {name:Some("Mast Next".into()),version:Some(format!("0.1.0 ({})",env!("MAST_NEXT_REVISION"))),..Default::default()};
    let app_menu=SubmenuBuilder::new(app,"Mast Next").about(Some(about)).separator().services().separator().hide().hide_others().show_all().separator().quit().build()?;
    let edit=SubmenuBuilder::new(app,"Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let reload=MenuItem::with_id(app,"reload","Reload",true,Some("CmdOrCtrl+R"))?;
    let actual=MenuItem::with_id(app,"actual-size","Actual Size",true,Some("CmdOrCtrl+0"))?;
    let zoom_in=MenuItem::with_id(app,"zoom-in","Zoom In",true,Some("CmdOrCtrl+="))?;
    let zoom_out=MenuItem::with_id(app,"zoom-out","Zoom Out",true,Some("CmdOrCtrl+-"))?;
    let view=SubmenuBuilder::new(app,"View").items(&[&reload,&actual,&zoom_in,&zoom_out]).separator().fullscreen().build()?;
    let window=SubmenuBuilder::new(app,"Window").minimize().maximize().separator().close_window().build()?;
    MenuBuilder::new(app).items(&[&app_menu,&edit,&view,&window]).build()
}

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
async fn get_artifact_content(state: State<'_, BridgeState>, artifact_id: String) -> Result<Value,String> { state.bridge().await?.artifact_content(&artifact_id).await.map_err(|e|e.to_string()) }
#[tauri::command]
async fn get_parsed_artifact_content(state:State<'_,BridgeState>,artifact_id:String) -> Result<Value,String> {state.bridge().await?.parsed_artifact_content(&artifact_id).await}
#[tauri::command]
async fn get_artifact_drift(state:State<'_,BridgeState>,artifact_id:String,target_device_id:Option<String>) -> Result<Value,String> {state.bridge().await?.artifact_drift(&artifact_id,target_device_id.as_deref()).await.map_err(|e|e.to_string())}
#[tauri::command]
async fn watch_artifacts<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:State<'_,BridgeState>,space_id:String) -> Result<u64,String> {
    let mut stream=state.bridge().await?.watch_artifacts(space_id).await.map_err(|e|e.to_string())?;
    let id=state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task=tauri::async_runtime::spawn(async move {while let Some(value)=stream.next().await {if window.emit("mast-artifacts",serde_json::json!({"watchId":id,"snapshot":value})).is_err(){break}}});
    state.transcripts.lock().await.insert(id,task);Ok(id)
}
#[tauri::command]
async fn artifact_action(state:State<'_,BridgeState>,action:bridge::artifacts::ArtifactAction) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.artifact_action(action).await
}
#[tauri::command]
async fn get_review(state: State<'_, BridgeState>, chat_id:String, reference:String, since:bool) -> Result<Value,String> { state.bridge().await?.review(&chat_id,&reference,since).await.map_err(|e|e.to_string()) }
#[tauri::command]
async fn get_review_file(state: State<'_, BridgeState>, chat_id:String, reference:String, path:String, checksum:String) -> Result<Value,String> { state.bridge().await?.review_file(&chat_id,&reference,&path,&checksum).await.map_err(|e|e.to_string()) }
#[tauri::command]
async fn add_review_draft(state: State<'_, BridgeState>, chat_id:String, reference:String, path:String, checksum:String, line:u32, side:String, body:String) -> Result<Value,String> { state.bridge().await?.add_review_draft(&chat_id,&reference,&path,&checksum,line,&side,&body).await }
#[tauri::command]
async fn set_read_only(state: State<'_, BridgeState>, read_only:bool) -> Result<(),String> {state.bridge().await?.set_read_only(read_only).await}
#[tauri::command]
async fn resolve_decision(state: State<'_, BridgeState>, decision_id:String, option_id:String, note:Option<String>, revision:String) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.resolve_decision(&decision_id,&option_id,note.as_deref(),&revision).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn send_message(state:State<'_,BridgeState>,chat_id:String,text:String,message_id:String,attachments:Option<Vec<bridge::actions::ComposerAttachment>>) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.send_message(&chat_id,&text,&message_id,attachments.unwrap_or_default()).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn interrupt_chat(state:State<'_,BridgeState>,chat_id:String) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.interrupt_chat(&chat_id).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn retry_errored_turn(state:State<'_,BridgeState>,chat_id:String,error_entry_id:String) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.retry_errored_turn(&chat_id,&error_entry_id).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn list_interrupted_runs(state:State<'_,BridgeState>) -> Result<Vec<mast_proto::InterruptedRun>,String> {state.bridge().await?.interrupted_runs().await}
#[tauri::command]
async fn resume_interrupted_run(state:State<'_,BridgeState>,chat_id:String) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.interrupted_run_action(&chat_id,true).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn dismiss_interrupted_run(state:State<'_,BridgeState>,chat_id:String) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.interrupted_run_action(&chat_id,false).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn respond_to_input(state:State<'_,BridgeState>,chat_id:String,request_id:String,answers:Vec<mast_proto::UserInputAnswer>) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.respond_to_input(&chat_id,&request_id,answers).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn list_harnesses(state:State<'_,BridgeState>,target_device_id:Option<String>) -> Result<Value,String> {state.bridge().await?.harnesses(target_device_id.as_deref()).await}
#[tauri::command]
async fn list_models(state:State<'_,BridgeState>,harness:mast_proto::HarnessId,target_device_id:Option<String>) -> Result<Value,String> {state.bridge().await?.models(harness,target_device_id.as_deref()).await}
#[tauri::command]
async fn start_chat(state:State<'_,BridgeState>,input:bridge::actions::StartChatCommand) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.start_chat(&input.item_id,&input.prompt,input.config,input.worktree,&input.operation_id,input.account_id).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn item_action(state:State<'_,BridgeState>,command:bridge::actions::ItemCommand) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.item_action(command).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn queue_action(state:State<'_,BridgeState>,command:bridge::actions::QueueCommand) -> Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;
    bridge.queue_action(command).await.map_err(|message|serde_json::json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message}))
}
#[tauri::command]
async fn list_chat_checkouts(state:State<'_,BridgeState>,chat_id:String)->Result<Value,String> {state.bridge().await?.list_chat_checkouts(&chat_id).await.map_err(|e|e.to_string())}
#[tauri::command]
async fn plan_chat_workspace(state:State<'_,BridgeState>,chat_id:String,message:String)->Result<Value,String> {state.bridge().await?.plan_chat_workspace(&chat_id,&message).await.map_err(|e|e.to_string())}
#[tauri::command]
async fn plan_chat_closeout(state:State<'_,BridgeState>,chat_id:String)->Result<Value,String> {state.bridge().await?.plan_chat_closeout(&chat_id).await.map_err(|e|e.to_string())}
#[tauri::command]
async fn set_chat_checkout(state:State<'_,BridgeState>,input:bridge::checkouts::SelectCheckout)->Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;bridge.set_chat_checkout(input).await
}
#[tauri::command]
async fn close_chat_checkout(state:State<'_,BridgeState>,chat_id:String,operation_id:String)->Result<Value,Value> {
    let bridge=state.bridge().await.map_err(|message|serde_json::json!({"code":"failed","message":message}))?;bridge.close_chat_checkout(&chat_id,&operation_id).await
}
#[tauri::command]
async fn watch_checkout<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:State<'_,BridgeState>,chat_id:String,kind:bridge::checkouts::CheckoutWatch)->Result<u64,String> {
    let bridge=state.bridge().await?;let id=state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task=tauri::async_runtime::spawn(async move {
        match bridge.watch_checkout(chat_id,kind).await {
            Ok(mut stream)=>{while let Some(event)=stream.next().await {if window.emit("mast-checkout",serde_json::json!({"watchId":id,"event":event})).is_err(){return}}},
            Err(error)=>{let _=window.emit("mast-checkout",serde_json::json!({"watchId":id,"error":error.to_string()}));},
        }
        let _=window.emit("mast-checkout",serde_json::json!({"watchId":id,"done":true}));
    });state.transcripts.lock().await.insert(id,task);Ok(id)
}
#[tauri::command]
async fn watch_workspace_search<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:State<'_,BridgeState>,request:bridge::search::SearchRequest)->Result<u64,String> {
    let bridge=state.bridge().await?;
    let id=state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task=tauri::async_runtime::spawn(async move {
        match bridge.workspace_search(request).await {
            Ok(mut stream)=>{while let Some(event)=stream.next().await {if window.emit("mast-workspace-search",serde_json::json!({"watchId":id,"event":event})).is_err(){return}}},
            Err(error)=>{let _=window.emit("mast-workspace-search",serde_json::json!({"watchId":id,"error":error.to_string()}));},
        }
        let _=window.emit("mast-workspace-search",serde_json::json!({"watchId":id,"done":true}));
    });
    state.transcripts.lock().await.insert(id,task);Ok(id)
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
async fn watch_queue<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:State<'_,BridgeState>,chat_id:String) -> Result<u64,String> {
    let mut stream=state.bridge().await?.watch_queue(chat_id);
    let id=state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task=tauri::async_runtime::spawn(async move {while let Some(queue)=stream.next().await {if window.emit("mast-queue",serde_json::json!({"watchId":id,"queue":queue})).is_err(){break}}});
    state.transcripts.lock().await.insert(id,task);Ok(id)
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
            let patches=bridge::deltas::patch_mode();
            let mut updates=bridge::deltas::UpdateStream::new(bridge,patches).await;
            while let Some(value)=updates.next().await {let _=app.emit("mast-snapshot",value);}
        });
    } else {
        let patches=bridge::deltas::patch_mode();
        let mut updates=bridge::deltas::UpdateStream::new(bridge,patches).await;
        if let Some(value)=updates.next().await {let _=app.emit("mast-snapshot",value);}
    }
    Ok(())
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app,_,_| {if let Some(window)=app.get_webview_window("main") {let _=window.unminimize();let _=window.show();let _=window.set_focus();}}))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| { app.manage(BridgeState {data_dir:Some(app.path().app_data_dir()?),..Default::default()});app.manage(std::sync::Mutex::new(1.0_f64));app.set_menu(app_menu(app)?)?; Ok(()) })
        .on_menu_event(|app,event| {
            let Some(window)=app.get_webview_window("main") else {return};
            match event.id().as_ref() {
                "reload"=>{let _=window.eval("location.reload()");},
                id @ ("actual-size"|"zoom-in"|"zoom-out")=>{
                    let state=app.state::<std::sync::Mutex<f64>>();
                    if let Ok(mut zoom)=state.lock() { *zoom=match id {"actual-size"=>1.0,"zoom-in"=>(*zoom+0.1).min(3.0),_=>(*zoom-0.1).max(0.5)};let _=window.set_zoom(*zoom); }
                },
                _=>{},
            }
        })
        .invoke_handler(tauri::generate_handler![get_snapshot,subscribe,get_transcript,get_vitals,get_artifact_content,get_parsed_artifact_content,get_artifact_drift,watch_artifacts,artifact_action,get_review,get_review_file,add_review_draft,list_chat_checkouts,plan_chat_workspace,plan_chat_closeout,set_chat_checkout,close_chat_checkout,watch_checkout,watch_workspace_search,watch_transcript,watch_queue,stop_transcript,set_read_only,resolve_decision,send_message,interrupt_chat,retry_errored_turn,list_interrupted_runs,resume_interrupted_run,dismiss_interrupted_run,respond_to_input,list_harnesses,list_models,start_chat,item_action,queue_action])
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
        let revision=env!("MAST_NEXT_REVISION");
        assert!(revision=="unknown" || revision.len()==7 && revision.bytes().all(|byte|byte.is_ascii_hexdigit()));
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
