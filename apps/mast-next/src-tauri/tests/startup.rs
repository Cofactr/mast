use std::{net::{Ipv4Addr,TcpListener},sync::Mutex};
use futures::FutureExt;
use mast_next_shell::next_bridge::NextBridge;

// These tests exercise the same environment-based entry point as Tauri setup.
static ENVIRONMENT:Mutex<()>=Mutex::new(());

#[tokio::test]
async fn occupied_default_selects_and_persists_another_port() {
    let _guard=ENVIRONMENT.lock().unwrap();
    let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();
    unsafe {std::env::set_var("MAST_NEXT_DATA_DIR",&path);std::env::remove_var("MAST_NEXT_RUNTIME_PORT");}
    let occupied=match TcpListener::bind((Ipv4Addr::LOCALHOST,27655)) {Ok(listener)=>Some(listener),Err(error) if error.kind()==std::io::ErrorKind::AddrInUse=>None,Err(error)=>panic!("Cannot reserve default port: {error}")};
    let bridge=NextBridge::open_default().await.expect("startup should select a free port");
    let port=std::fs::read_to_string(path.join("runtime-port")).unwrap().trim().parse::<u16>().unwrap();
    assert_ne!(port,27655);assert_ne!(port,0);
    assert_eq!(TcpListener::bind((Ipv4Addr::LOCALHOST,port)).unwrap_err().kind(),std::io::ErrorKind::AddrInUse);
    drop(bridge);drop(occupied);
}

#[tokio::test]
async fn invalid_override_returns_an_error_without_panicking() {
    let _guard=ENVIRONMENT.lock().unwrap();
    let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();
    unsafe {std::env::set_var("MAST_NEXT_DATA_DIR",&path);std::env::set_var("MAST_NEXT_RUNTIME_PORT","invalid");}
    let result=std::panic::AssertUnwindSafe(NextBridge::open_default()).catch_unwind().await;
    assert!(result.is_ok());assert!(result.unwrap().is_err());
}

#[tokio::test]
async fn persisted_port_is_preferred_and_busy_override_is_refused() {
    let _guard=ENVIRONMENT.lock().unwrap();
    let directory=tempfile::tempdir().unwrap();let path=directory.path().canonicalize().unwrap();
    let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).unwrap();let port=listener.local_addr().unwrap().port();
    std::fs::write(path.join("runtime-port"),port.to_string()).unwrap();
    unsafe {std::env::set_var("MAST_NEXT_DATA_DIR",&path);std::env::set_var("MAST_NEXT_RUNTIME_PORT",port.to_string());}
    assert!(NextBridge::open_default().await.is_err());
    drop(listener);unsafe {std::env::remove_var("MAST_NEXT_RUNTIME_PORT");}
    let bridge=NextBridge::open_default().await.unwrap();
    assert_eq!(std::fs::read_to_string(path.join("runtime-port")).unwrap().trim(),port.to_string());
    assert_eq!(TcpListener::bind((Ipv4Addr::LOCALHOST,port)).unwrap_err().kind(),std::io::ErrorKind::AddrInUse);
    drop(bridge);
}
