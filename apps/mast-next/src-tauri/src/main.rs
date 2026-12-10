use std::{collections::HashMap,sync::{Arc,atomic::{AtomicU64,Ordering}}};
use mast_next_core::Change;
use mast_next_shell::next_bridge::{Command,CommandError,NextBridge};
use serde_json::Value;
use tauri::{Emitter,Manager,State};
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


struct BridgeState {bridge:Arc<NextBridge>,next_watch:AtomicU64,watches:tokio::sync::Mutex<HashMap<u64,tauri::async_runtime::JoinHandle<()>>>}
struct StartupState {error:std::sync::Mutex<Option<String>>,retry:tokio::sync::Mutex<()>}
fn log_startup_error(error:&str) {
    use std::io::Write;
    let directory=mast_next_core::data_dir().ok().or_else(||std::env::var_os("HOME").map(|home|std::path::PathBuf::from(home).join(".mast-next")));
    if let Some(directory)=directory {let logs=directory.join("logs");if std::fs::create_dir_all(&logs).is_ok() {if let Ok(mut file)=std::fs::OpenOptions::new().create(true).append(true).open(logs.join("shell.log")){let _=writeln!(file,"Mast Next couldn't start: {error}");return}}}
    eprintln!("Mast Next couldn't start: {error}");
}
fn install_bridge<R:tauri::Runtime>(app:&tauri::AppHandle<R>,bridge:NextBridge) {
    let bridge=Arc::new(bridge);app.manage(bridge.clone());app.manage(BridgeState {bridge,next_watch:AtomicU64::new(1),watches:Default::default()});
}
#[tauri::command]
fn next_startup_error(state:State<'_,StartupState>)->Option<String>{state.error.lock().unwrap_or_else(|e|e.into_inner()).clone()}
#[tauri::command]
fn next_log_startup_error(error:String){log_startup_error(&error)}
#[tauri::command]
async fn next_retry_startup<R:tauri::Runtime>(app:tauri::AppHandle<R>,state:State<'_,StartupState>)->Result<(),String>{
    use futures::FutureExt;
    let _retry=state.retry.lock().await;
    if app.try_state::<Arc<NextBridge>>().is_some(){return Ok(())}
    let result=std::panic::AssertUnwindSafe(NextBridge::open_default()).catch_unwind().await.unwrap_or_else(|_|Err("Unexpected startup failure".into()));
    match result {Ok(bridge)=>{install_bridge(&app,bridge);*state.error.lock().unwrap_or_else(|e|e.into_inner())=None;Ok(())},Err(error)=>{log_startup_error(&error);*state.error.lock().unwrap_or_else(|e|e.into_inner())=Some(error.clone());Err(error)}}
}
#[tauri::command]
fn next_global(state:State<'_,BridgeState>)->Result<mast_next_core::GlobalSnapshot,String>{state.bridge.global()}
#[tauri::command]
fn next_recovery(state:State<'_,BridgeState>)->Result<mast_next_core::RecoverySnapshot,String>{state.bridge.recovery()}
#[tauri::command]
fn next_project(state:State<'_,BridgeState>,project_id:String)->Result<mast_next_core::ProjectSnapshot,String>{state.bridge.project(&project_id)}
#[tauri::command]
async fn next_list_harnesses(state:State<'_,BridgeState>)->Result<Vec<mast_next_shell::next_bridge::HarnessCatalogEntry>,String>{state.bridge.list_harnesses().await}
#[tauri::command]
async fn next_list_models(state:State<'_,BridgeState>,harness:String)->Result<Vec<mast_next_shell::next_bridge::ModelCatalogEntry>,String>{state.bridge.list_models(&harness).await}
#[tauri::command]
async fn next_interrupted_runs(state:State<'_,BridgeState>)->Result<Vec<mast_next_shell::next_bridge::InterruptedRun>,String>{state.bridge.interrupted_runs().await}
#[tauri::command]
async fn next_watch_queue<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:State<'_,BridgeState>,chat_id:String)->Result<u64,String>{
    let mut receiver=state.bridge.watch_queue(chat_id).await?;let id=state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task=tauri::async_runtime::spawn(async move {while let Some(snapshot)=receiver.recv().await {if window.emit("mast-next-queue",serde_json::json!({"watchId":id,"snapshot":snapshot})).is_err(){break}}});
    state.watches.lock().await.insert(id,task);Ok(id)
}
#[tauri::command]
async fn next_command(state:State<'_,BridgeState>,command:Command)->Result<Value,CommandError>{state.bridge.execute(command).await}
#[tauri::command]
async fn next_watch<R:tauri::Runtime>(window:tauri::WebviewWindow<R>,state:State<'_,BridgeState>,project_id:Option<String>)->Result<u64,String>{
    let receiver=match project_id {Some(id)=>state.bridge.watch_project(&id)?,None=>state.bridge.watch_global()?};
    let id=state.next_watch.fetch_add(1,Ordering::Relaxed);
    let task=tauri::async_runtime::spawn(async move {loop {match receiver.try_recv() {
        Ok(change)=>{let snapshot=match change {Change::Global(value)=>serde_json::to_value(value),Change::Project(value)=>serde_json::to_value(value)};match snapshot {Ok(snapshot)=>{if window.emit("mast-next-snapshot",serde_json::json!({"watchId":id,"snapshot":snapshot})).is_err(){break}},Err(_)=>break}},
        Err(std::sync::mpsc::TryRecvError::Empty)=>tokio::time::sleep(std::time::Duration::from_millis(100)).await,
        Err(std::sync::mpsc::TryRecvError::Disconnected)=>break,
    }}});
    state.watches.lock().await.insert(id,task);Ok(id)
}
#[tauri::command]
async fn next_stop_watch(state:State<'_,BridgeState>,watch_id:u64)->Result<(),String>{if let Some(task)=state.watches.lock().await.remove(&watch_id){task.abort();}Ok(())}
#[tauri::command]
async fn next_vitals(state:State<'_,BridgeState>)->Result<Value,String> {Ok(state.bridge.vitals().await)}
fn main() {
    #[cfg(unix)]
    if std::env::args_os().nth(1).as_deref()==Some(std::ffi::OsStr::new("--next-engine-host")) {
        let Some(profile)=std::env::args_os().nth(2) else {eprintln!("Engine profile is required");std::process::exit(2)};
        if let Err(error)=tauri::async_runtime::block_on(mast_next_runtime::process::run_host(profile.into())) {eprintln!("Mast Next engine: {error}");std::process::exit(1)}
        return;
    }
    if std::env::args_os().nth(1).as_deref()==Some(std::ffi::OsStr::new("--next-startup-check")) {
        if let Err(error)=tauri::async_runtime::block_on(NextBridge::open_default()) {eprintln!("Mast Next startup: {error}");std::process::exit(1)}
        return;
    }
    let extensions=mast_next_shell::extensions::commands::<tauri::Wry>();let core:Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>)->bool+Send+Sync>=Box::new(tauri::generate_handler![next_startup_error,next_log_startup_error,next_retry_startup,next_global,next_recovery,next_project,next_list_harnesses,next_list_models,next_interrupted_runs,next_watch_queue,next_command,next_watch,next_stop_watch,next_vitals]);
    let result=tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app,_,_| {if let Some(window)=app.get_webview_window("main") {let _=window.unminimize();let _=window.show();let _=window.set_focus();}}))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let result=std::panic::catch_unwind(||tauri::async_runtime::block_on(NextBridge::open_default())).unwrap_or_else(|_|Err("Unexpected startup failure".into()));
            let error=match result {Ok(bridge)=>{install_bridge(app.handle(),bridge);None},Err(error)=>{log_startup_error(&error);Some(error)}};
            app.manage(StartupState {error:std::sync::Mutex::new(error),retry:tokio::sync::Mutex::new(())});app.manage(std::sync::Mutex::new(1.0_f64));
            match app_menu(app).and_then(|menu|app.set_menu(menu).map(|_|())) {Ok(())=>{},Err(error)=>log_startup_error(&error.to_string())};Ok(())
        })
        .on_menu_event(|app,event| {let Some(window)=app.get_webview_window("main") else {return};match event.id().as_ref(){"reload"=>{let _=window.eval("location.reload()");},id @ ("actual-size"|"zoom-in"|"zoom-out")=>{if let Some(state)=app.try_state::<std::sync::Mutex<f64>>(){if let Ok(mut zoom)=state.lock(){*zoom=match id {"actual-size"=>1.0,"zoom-in"=>(*zoom+0.1).min(3.0),_=>(*zoom-0.1).max(0.5)};let _=window.set_zoom(*zoom);}}},_=>{}}})
        .invoke_handler(move |invoke| if extensions.contains(invoke.message.command()) {extensions.invoke(invoke)} else {core(invoke)})
        .run(tauri::generate_context!());
    if let Err(error)=result {log_startup_error(&error.to_string());}
}
