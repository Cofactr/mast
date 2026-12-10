#![cfg(all(unix, debug_assertions))]
use std::{net::{Ipv4Addr,TcpListener},sync::Mutex,time::Duration};
use futures::FutureExt;
use mast_next_runtime::{process::ProcessRuntime,runtime::{ChatId,Runtime}};
use mast_next_shell::next_bridge::NextBridge;
use mast_proto::{AgentEvent,HarnessId,RunRequest,SandboxLevel,SessionStatus};

// These tests exercise the same environment-based entry point as Tauri setup.
static ENVIRONMENT:Mutex<()>=Mutex::new(());
struct TestHost(std::path::PathBuf);
impl Drop for TestHost {fn drop(&mut self){let _=mast_next_runtime::process::stop_temporary_host_for_test(&self.0);}}
fn configure(path:&std::path::Path) {
    unsafe {std::env::set_var("MAST_NEXT_DATA_DIR",path);std::env::set_var("MAST_NEXT_ENGINE_EXECUTABLE",env!("CARGO_BIN_EXE_mast-next-shell"));std::env::remove_var("MAST_NEXT_RUNTIME_PORT");std::env::remove_var("MAST_NEXT_TEST_ENGINE_REVISION");}
}
async fn stop(path:&std::path::Path) {
    let runtime=ProcessRuntime::connect_or_start(path.to_path_buf()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5),async {loop {if runtime.stop_if_idle().await.is_ok(){break}tokio::time::sleep(Duration::from_millis(25)).await}}).await.unwrap();
    for _ in 0..400 {if !mast_next_runtime::process::temporary_host_is_running(path){return}tokio::time::sleep(Duration::from_millis(25)).await}
    panic!("temporary engine did not stop");
}
#[tokio::test]
async fn occupied_default_selects_and_persists_another_port() {
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    let occupied=match TcpListener::bind((Ipv4Addr::LOCALHOST,27655)) {Ok(listener)=>Some(listener),Err(error) if error.kind()==std::io::ErrorKind::AddrInUse=>None,Err(error)=>panic!("Cannot reserve default port: {error}")};
    let bridge=NextBridge::open_default().await.expect("startup should select a free port");
    let port=std::fs::read_to_string(path.join("runtime-port")).unwrap().trim().parse::<u16>().unwrap();
    assert_ne!(port,27655);assert_ne!(port,0);assert_eq!(TcpListener::bind((Ipv4Addr::LOCALHOST,port)).unwrap_err().kind(),std::io::ErrorKind::AddrInUse);
    drop(bridge);stop(&path).await;drop(occupied);
}
#[tokio::test]
async fn invalid_override_returns_an_error_without_panicking() {
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    unsafe {std::env::set_var("MAST_NEXT_RUNTIME_PORT","invalid");}
    let result=std::panic::AssertUnwindSafe(NextBridge::open_default()).catch_unwind().await;
    assert!(result.is_ok());assert!(result.unwrap().is_err());
}
#[tokio::test]
async fn unresponsive_engine_reports_startup_timeout() {
    use std::os::unix::fs::PermissionsExt;
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    let executable=path.join("unresponsive-engine");
    std::fs::write(&executable,"#!/bin/sh\nexec /bin/sleep 30\n").unwrap();
    std::fs::set_permissions(&executable,std::fs::Permissions::from_mode(0o700)).unwrap();
    unsafe {std::env::set_var("MAST_NEXT_ENGINE_EXECUTABLE",&executable);}
    let failure=tokio::time::timeout(Duration::from_secs(25),NextBridge::open_default()).await.expect("startup should have its own timeout").err().expect("unresponsive engine must fail");
    assert!(failure.contains("startup timed out after 20 seconds"),"{failure}");
}
#[tokio::test]
async fn concurrent_starts_share_one_engine_lock() {
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    unsafe {std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-before-upgrade");}
    let (first,second)=tokio::join!(ProcessRuntime::connect_or_start(path.clone()),ProcessRuntime::connect_or_start(path.clone()));
    let first=first.unwrap();let second=second.unwrap();let pid=std::fs::read_to_string(path.join("runtime/engine.lock")).unwrap();
    assert_eq!(first.watch_chats().await.unwrap().recv().await.unwrap().len(),0);
    assert_eq!(second.watch_chats().await.unwrap().recv().await.unwrap().len(),0);
    assert_eq!(std::fs::read_to_string(path.join("runtime/engine.lock")).unwrap(),pid);
    unsafe {std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-after-upgrade");}
    assert!(ProcessRuntime::connect_or_start(path.clone()).await.err().unwrap().to_string().contains("Close the other"));
    unsafe {std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-before-upgrade");}
    drop(first);drop(second);stop(&path).await;
}
#[tokio::test]
async fn persisted_port_is_preferred_and_busy_override_is_refused() {
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).unwrap();let port=listener.local_addr().unwrap().port();
    std::fs::write(path.join("runtime-port"),port.to_string()).unwrap();unsafe {std::env::set_var("MAST_NEXT_RUNTIME_PORT",port.to_string());}
    let failure=NextBridge::open_default().await.err().expect("occupied port must fail startup");
    assert!(failure.contains("exited before startup"),"{failure}");
    drop(listener);unsafe {std::env::remove_var("MAST_NEXT_RUNTIME_PORT");}
    let bridge=NextBridge::open_default().await.unwrap();
    assert_eq!(std::fs::read_to_string(path.join("runtime-port")).unwrap().trim(),port.to_string());
    assert_eq!(TcpListener::bind((Ipv4Addr::LOCALHOST,port)).unwrap_err().kind(),std::io::ErrorKind::AddrInUse);
    drop(bridge);stop(&path).await;
}
#[tokio::test]
async fn running_chat_survives_shell_restart_and_refuses_upgrade_until_idle() {
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    unsafe {std::env::set_var("MAST_MOCK_DELAY_MS","1500");std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-before-upgrade");}
    let shell=||std::process::Command::new(env!("CARGO_BIN_EXE_mast-next-shell")).arg("--next-startup-check").status().unwrap();
    assert!(shell().success());
    let bridge=NextBridge::open_default().await.unwrap();
    let runtime=ProcessRuntime::connect_or_start(path.clone()).await.unwrap();
    let pid=std::fs::read_to_string(path.join("runtime/engine.lock")).unwrap();
    let id=ChatId("example-chat".into());runtime.create_chat(&id,path.clone(),None).await.unwrap();
    let request=RunRequest {prompt:"Example task".into(),harness:Some(HarnessId::Mock),model:None,reasoning:None,model_options:Default::default(),cwd:path.to_string_lossy().into(),sandbox:SandboxLevel::WorkspaceWrite,auto_approve:false,attachments:vec![],worktree:None,resume:None,instructions:None};
    runtime.run(&id,"example-operation",request,"example-message".into()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20),async {loop {if runtime.session(&id).await.unwrap().is_some_and(|s|s.status==SessionStatus::Working){break}tokio::time::sleep(Duration::from_millis(30)).await}}).await.unwrap();
    let chats=runtime.watch_chats().await.unwrap().recv().await.unwrap();assert!(chats.iter().any(|chat|chat.id==id.0));
    let transcript=runtime.watch_transcript(&id).await.unwrap().recv().await.unwrap();assert!(transcript.get("reset").is_some());
    let queue=runtime.watch_queue(&id).await.unwrap().recv().await.unwrap();assert!(queue.get("items").is_some());
    let status=runtime.watch_command_status(&id,"example-operation").await.unwrap().recv().await.unwrap().unwrap();
    assert!(matches!(status,mast_next_runtime::runtime::CommandStatus::Pending|mast_next_runtime::runtime::CommandStatus::Accepted));
    drop(bridge);
    tokio::time::timeout(Duration::from_secs(5),async {loop {let error=runtime.stop_if_idle().await.unwrap_err().to_string();if error.contains("running or queued") {break}tokio::time::sleep(Duration::from_millis(25)).await}}).await.unwrap();
    drop(runtime);
    unsafe {std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-after-upgrade");}
    tokio::time::timeout(Duration::from_secs(5),async {loop {let result=ProcessRuntime::connect_or_start(path.clone()).await;match result {Err(error) if error.to_string().contains("running or queued")=>break,Err(_)=>tokio::time::sleep(Duration::from_millis(25)).await,Ok(_)=>panic!("upgrade replaced a running engine")}}}).await.unwrap();
    assert_eq!(std::fs::read_to_string(path.join("runtime/engine.lock")).unwrap(),pid);
    unsafe {std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-before-upgrade");}
    assert!(shell().success());
    let reopened=NextBridge::open_default().await.unwrap();let runtime=ProcessRuntime::connect_or_start(path.clone()).await.unwrap();
    assert_eq!(std::fs::read_to_string(path.join("runtime/engine.lock")).unwrap(),pid);
    assert_eq!(runtime.session(&id).await.unwrap().unwrap().status,SessionStatus::Working);
    let mut events=runtime.watch_events(&id,0).await.unwrap();
    tokio::time::timeout(Duration::from_secs(90),async {loop {if matches!(events.recv().await.unwrap().unwrap().event,AgentEvent::Done{..}){break}}}).await.unwrap();
    drop(reopened);drop(runtime);unsafe {std::env::remove_var("MAST_MOCK_DELAY_MS");std::env::set_var("MAST_NEXT_TEST_ENGINE_REVISION","revision-after-upgrade");}
    let upgraded=tokio::time::timeout(Duration::from_secs(20),async {loop {match ProcessRuntime::connect_or_start(path.clone()).await {Ok(runtime)=>break runtime,Err(_)=>tokio::time::sleep(Duration::from_millis(100)).await}}}).await.unwrap();
    assert_ne!(std::fs::read_to_string(path.join("runtime/engine.lock")).unwrap(),pid);
    upgraded.stop_if_idle().await.unwrap();
    tokio::time::timeout(Duration::from_secs(10),async {while mast_next_runtime::process::temporary_host_is_running(&path) {tokio::time::sleep(Duration::from_millis(25)).await}}).await.unwrap();
    unsafe {std::env::remove_var("MAST_NEXT_TEST_ENGINE_REVISION");}
}
#[tokio::test]
async fn side_chat_starts_through_process_runtime() {
    use mast_next_shell::next_bridge::{EmbeddedAdapter,Runtime as BridgeRuntime,SideChatOpen};
    let _guard=ENVIRONMENT.lock().unwrap_or_else(|error|error.into_inner());let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();let _host=TestHost(path.clone());configure(&path);
    let runtime=std::sync::Arc::new(ProcessRuntime::connect_or_start(path.clone()).await.unwrap());
    let adapter=EmbeddedAdapter(runtime.clone());
    let open=SideChatOpen {harness:"mock".into(),model:None,prompt:"Example side chat".into(),operation_id:"side-operation".into(),message_id:"side-message".into()};
    adapter.start_side_chat("side-chat",path.to_str().unwrap(),&open).await.unwrap();
    let mut events=runtime.watch_events(&ChatId("side-chat".into()),0).await.unwrap();
    tokio::time::timeout(Duration::from_secs(45),async {loop {if matches!(events.recv().await.unwrap().unwrap().event,AgentEvent::Done{..}){break}}}).await.unwrap();
    drop(adapter);drop(runtime);stop(&path).await;
}

#[tokio::test]
#[ignore = "manual startup timing on an idle host"]
async fn measure_native_startup() {
    let _guard = ENVIRONMENT.lock().unwrap_or_else(|error| error.into_inner());
    let samples=std::env::var("MAST_NEXT_STARTUP_SAMPLES").ok().and_then(|value|value.parse().ok()).unwrap_or(10);
    for sample in 1..=samples {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().canonicalize().unwrap();
        let _host = TestHost(path.clone());
        configure(&path);
        if let Some(executable)=std::env::var_os("MAST_NEXT_SAMPLE_EXECUTABLE") {unsafe {std::env::set_var("MAST_NEXT_ENGINE_EXECUTABLE",executable);}}
        unsafe { std::env::set_var("MAST_NEXT_RUNTIME_PORT", "27670"); }
        unsafe { std::env::set_var("MAST_NEXT_STARTUP_TRACE", "1"); }
        let start = std::time::Instant::now();
        let bridge = NextBridge::open_default().await.unwrap();
        let opened = start.elapsed();
        let _ = bridge.vitals().await;
        let vitals = start.elapsed();
        let _ = bridge.global().unwrap();
        let global = start.elapsed();
        eprintln!("native sample {sample}: load={:.2} open={}ms vitals={}ms global={}ms", sysinfo::System::load_average().one, opened.as_millis(), (vitals - opened).as_millis(), (global - vitals).as_millis());
        eprintln!("{}", std::fs::read_to_string(path.join("runtime/engine-host.log")).unwrap_or_default());
        drop(bridge);
        stop(&path).await;
    }
    unsafe { std::env::remove_var("MAST_NEXT_STARTUP_TRACE"); }
}
