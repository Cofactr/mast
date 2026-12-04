//! Embedded engine implementation of the runtime contract.

use crate::runtime::{ChatId, Runtime, RuntimeError, RuntimeEvent, SendOutcome};
use async_trait::async_trait;
use mast_doc::SessionCommandPayload;
use mast_engine::{EngineCore, EngineOptions, EngineProfile, HarnessRegistry, InstanceLock};
use mast_proto::{Chat, ChatConfig, HarnessId, RunRequest, Session, SessionStatus};
use mast_rpc::{RpcClient, methods};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::mpsc;

/// The default IPC port of Mast.app; never probe or attach to it.
pub const MAST_APP_PORT: u16 = 27654;
pub const NEXT_PORT: u16 = 27655;

/// Owns the engine, its exclusive profile lock and its local IPC listener.
pub struct EmbeddedRuntime {
    core: Arc<EngineCore>,
    client: Arc<RpcClient>,
    listener: tokio::task::JoinHandle<()>,
    mapping: Arc<Mutex<HashMap<String, String>>>,
    mapping_path: PathBuf,
    shutting_down: AtomicBool,
    shutdown_complete: AtomicBool,
}

fn failure(error: impl std::fmt::Display) -> RuntimeError {
    RuntimeError::Engine(error.to_string())
}

fn validate_directory(path: &Path, protected: &Path) -> Result<(), RuntimeError> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(failure(
            "runtime data directory must be an absolute path without parent components",
        ));
    }
    if path.starts_with(protected) || protected.starts_with(path) {
        return Err(failure(
            "runtime data directory overlaps Mast.app's data directory",
        ));
    }
    // Reject symlinks in the path before creating or opening any profile files.
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(failure("runtime data directory contains a symbolic link"));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

fn derive_id(id: &str) -> String {
    let digest = Sha256::digest(id.as_bytes());
    let mut result = String::from("next-");
    for byte in &digest[..24] {
        use std::fmt::Write;
        let _ = write!(result, "{byte:02x}");
    }
    result
}

// GPUI composer `dispatch_send`, crates/ui/src/composer/send.rs.
fn send_envelope(chat_id:&str,operation_id:&str,request:RunRequest,message_id:String,busy:bool)->(&'static str,Value,SendOutcome) {
    if busy {
        (methods::QUEUE_MESSAGE,json!({"chatId":chat_id,"messageId":message_id,"text":request.prompt,"attachments":request.attachments,"holdForTurnEnd":true}),SendOutcome::Queued)
    } else {
        let command=SessionCommandPayload::Run {request,message_id};
        (methods::QUEUE_COMMAND,json!({"chatId":chat_id,"commandId":derive_id(operation_id),"command":command}),SendOutcome::Started)
    }
}

async fn dispatch_send(client:&RpcClient,chat_id:&str,operation_id:&str,request:RunRequest,message_id:String,busy:bool)->Result<SendOutcome,RuntimeError> {
    let (method,params,outcome)=send_envelope(chat_id,operation_id,request,message_id,busy);
    let reply=client.call(method,params).await.map_err(failure)?;
    if busy && reply.get("id").and_then(Value::as_str).is_none_or(str::is_empty) {return Err(failure("Send failed: queue did not return an id"))}
    if !busy && reply.get("commandId").and_then(Value::as_str)!=Some(derive_id(operation_id).as_str()) {return Err(failure("engine returned an unexpected command id"))}
    Ok(outcome)
}

fn engine_id(id: &ChatId) -> String {
    derive_id(&id.0)
}

fn domain_event(mut event: mast_proto::AgentEvent, id: &ChatId) -> mast_proto::AgentEvent {
    if let mast_proto::AgentEvent::SessionStarted { chat_id, .. } = &mut event {
        if chat_id.is_some() {
            *chat_id = Some(id.0.clone());
        }
    }
    event
}

impl EmbeddedRuntime {
    pub async fn start(path: PathBuf, port: u16) -> Result<Self, RuntimeError> {
        let home = std::env::var_os("HOME").ok_or_else(|| failure("HOME is unavailable"))?;
        let home = PathBuf::from(home);
        let protected = home.join(".zeron");
        validate_directory(&path, &protected)?;
        validate_directory(&path, &home.join(".mast"))?;
        if let Some(configured) = mast_proto::env::var_os("MAST_DATA_DIR") {
            validate_directory(&path, Path::new(&configured))?;
        }
        Self::start_with_registry(
            path,
            port,
            protected,
            Arc::new(mast_engine::registry::default_registry()),
            HarnessId::ClaudeCode,
        )
        .await
    }

    async fn start_with_registry(
        path: PathBuf,
        port: u16,
        protected: PathBuf,
        registry: Arc<HarnessRegistry>,
        harness: HarnessId,
    ) -> Result<Self, RuntimeError> {
        validate_directory(&path, &protected)?;
        if port == 0
            || port == MAST_APP_PORT
            || mast_proto::env::var("MAST_IPC_PORT")
                .ok()
                .and_then(|v| v.parse::<u16>().ok())
                == Some(port)
        {
            return Err(failure(
                "runtime IPC port must be distinct from Mast.app's port",
            ));
        }
        std::fs::create_dir_all(&path)?;
        let lock = InstanceLock::acquire(&path).map_err(failure)?;
        let mapping_path = path.join("next-chat-mapping.json");
        let mapping = match std::fs::read(&mapping_path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(failure)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
            Err(error) => return Err(error.into()),
        };
        let profile = EngineProfile::local(&path).map_err(failure)?;
        let core = Arc::new(
            EngineCore::assemble_with_profile_locked_options(
                profile,
                registry,
                harness,
                None,
                lock,
                EngineOptions {
                    external_session_import: false,
                },
            )
            .map_err(failure)?,
        );
        let service = core.rpc_service();
        let client = Arc::new(mast_rpc::memory_client(service.clone()));
        // Bind only; do not probe or attach to an existing listener.
        let listener = match mast_engine::serve_ipc(port, service).await {
            Ok(listener) => listener,
            Err(error) => {
                core.shutdown().await;
                return Err(error.into());
            }
        };
        Ok(Self {
            core,
            client,
            listener,
            mapping: Arc::new(Mutex::new(mapping)),
            mapping_path,
            shutting_down: AtomicBool::new(false),
            shutdown_complete: AtomicBool::new(false),
        })
    }

    fn lookup(&self, id: &ChatId) -> Result<String, RuntimeError> {
        self.ensure_running()?;
        let engine_id = engine_id(id);
        let mapping = self.mapping.lock().unwrap_or_else(|e| e.into_inner());
        match mapping.get(&engine_id) {
            Some(domain_id) if domain_id == &id.0 => Ok(engine_id),
            _ => Err(failure("unknown chat")),
        }
    }

    fn ensure_running(&self) -> Result<(), RuntimeError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            Err(failure("runtime is shutting down"))
        } else {
            Ok(())
        }
    }
}

impl Drop for EmbeddedRuntime {
    fn drop(&mut self) {
        self.listener.abort();
        self.shutting_down.store(true, Ordering::SeqCst);
        if !self.shutdown_complete.load(Ordering::SeqCst) {
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                let core = self.core.clone();
                runtime.spawn(async move {
                    core.shutdown().await;
                });
            }
        }
    }
}

#[async_trait]
impl Runtime for EmbeddedRuntime {
    async fn shutdown(&self) {
        if !self.shutting_down.swap(true, Ordering::SeqCst) {
            self.listener.abort();
            self.core.shutdown().await;
            self.shutdown_complete.store(true, Ordering::SeqCst);
        }
    }
    async fn send_message(&self,id:&ChatId,operation_id:&str,request:RunRequest,message_id:String)->Result<SendOutcome,RuntimeError> {
        if operation_id.is_empty() || message_id.is_empty() {return Err(failure("send identity is empty"))}
        let engine_id=self.lookup(id)?;
        let busy=self.core.sessions.watch_sessions().borrow().iter().any(|session|session.chat_id==engine_id && matches!(session.status,SessionStatus::Working|SessionStatus::AwaitingInput));
        dispatch_send(&self.client,&engine_id,operation_id,request,message_id,busy).await
    }
    async fn create_chat(
        &self,
        id: &ChatId,
        cwd: PathBuf,
        config: Option<ChatConfig>,
    ) -> Result<(), RuntimeError> {
        self.ensure_running()?;
        if id.0.is_empty() {
            return Err(failure("chat id is empty"));
        }
        let cwd = cwd
            .into_os_string()
            .into_string()
            .map_err(|_| failure("chat working directory is not UTF-8"))?;
        let engine_id = engine_id(id);
        {
            let mut mapping = self.mapping.lock().unwrap_or_else(|e| e.into_inner());
            if mapping
                .get(&engine_id)
                .is_some_and(|existing| existing != &id.0)
            {
                return Err(failure("chat id collision"));
            }
            mapping.insert(engine_id.clone(), id.0.clone());
            let bytes = serde_json::to_vec(&*mapping).map_err(failure)?;
            let temporary = self.mapping_path.with_extension("json.tmp");
            std::fs::write(&temporary, bytes)?;
            std::fs::rename(temporary, &self.mapping_path)?;
        }
        self.core
            .workspace
            .create_chat(
                &engine_id,
                None,
                Some(&self.core.device_id),
                config,
                Some(cwd),
            )
            .map_err(failure)
    }

    async fn command(
        &self,
        id: &ChatId,
        operation_id: &str,
        command: SessionCommandPayload,
    ) -> Result<String, RuntimeError> {
        if operation_id.is_empty() {
            return Err(failure("operation id is empty"));
        }
        let engine_id = self.lookup(id)?;
        let command_id = derive_id(operation_id);
        let reply = self
            .client
            .call(
                methods::QUEUE_COMMAND,
                json!({"chatId": engine_id, "commandId": command_id, "command": command}),
            )
            .await
            .map_err(failure)?;
        if reply["commandId"].as_str() != Some(&command_id) {
            return Err(failure("engine returned an unexpected command id"));
        }
        Ok(operation_id.to_owned())
    }

    async fn watch_chats(&self) -> Result<mpsc::Receiver<Vec<Chat>>, RuntimeError> {
        self.ensure_running()?;
        let mut source = self.core.workspace.watch_chats();
        let mapping = self.mapping.clone();
        let (tx, rx) = mpsc::channel(16);
        tokio::spawn(async move {
            loop {
                let chats = {
                    let mapping = mapping.lock().unwrap_or_else(|e| e.into_inner());
                    source
                        .borrow_and_update()
                        .iter()
                        .filter_map(|chat| {
                            mapping.get(&chat.id).map(|id| {
                                let mut chat = chat.clone();
                                chat.id = id.clone();
                                chat
                            })
                        })
                        .collect()
                };
                if tx.send(chats).await.is_err() {
                    break;
                }
                tokio::select! { _ = tx.closed() => break, result = source.changed() => if result.is_err() { break } }
            }
        });
        Ok(rx)
    }

    async fn watch_sessions(&self) -> Result<mpsc::Receiver<Vec<Session>>, RuntimeError> {
        self.ensure_running()?;
        let mut source = self.core.sessions.watch_sessions();
        let mapping = self.mapping.clone();
        let (tx, rx) = mpsc::channel(16);
        tokio::spawn(async move {
            loop {
                let sessions = {
                    let mapping = mapping.lock().unwrap_or_else(|e| e.into_inner());
                    source
                        .borrow_and_update()
                        .iter()
                        .filter_map(|session| {
                            mapping.get(&session.chat_id).map(|id| {
                                let mut session = session.clone();
                                session.chat_id = id.clone();
                                session
                            })
                        })
                        .collect()
                };
                if tx.send(sessions).await.is_err() {
                    break;
                }
                tokio::select! { _ = tx.closed() => break, result = source.changed() => if result.is_err() { break } }
            }
        });
        Ok(rx)
    }

    async fn watch_transcript(&self, id: &ChatId) -> Result<mpsc::Receiver<Value>, RuntimeError> {
        self.client
            .subscribe(
                methods::WATCH_DOC_MESSAGES,
                json!({"chatId": self.lookup(id)?}),
            )
            .await
            .map_err(failure)
    }

    async fn watch_events(
        &self,
        id: &ChatId,
        after_sequence: u64,
    ) -> Result<mpsc::Receiver<Result<RuntimeEvent, RuntimeError>>, RuntimeError> {
        let (replay, mut live) = self
            .core
            .sessions
            .subscribe(&self.lookup(id)?, after_sequence)
            .map_err(failure)?;
        let (tx, rx) = mpsc::channel(128);
        let domain_id = id.clone();
        tokio::spawn(async move {
            let mut last = after_sequence;
            for event in replay {
                last = event.seq;
                if tx
                    .send(Ok(RuntimeEvent {
                        sequence: event.seq,
                        event: domain_event(event.event, &domain_id),
                    }))
                    .await
                    .is_err()
                {
                    return;
                }
            }
            loop {
                tokio::select! {
                    _ = tx.closed() => break,
                    result = live.recv() => match result {
                        Ok(event) if event.seq > last => { last = event.seq; if tx.send(Ok(RuntimeEvent { sequence: event.seq, event: domain_event(event.event, &domain_id) })).await.is_err() { break; } },
                        Ok(_) => {},
                        Err(error) => { let _ = tx.send(Err(failure(error))).await; break; }
                    }
                }
            }
        });
        Ok(rx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mast_harness::mock::MockHarness;
    use mast_proto::{AgentEvent, DoneStatus, RunRequest, SandboxLevel};
    use std::time::Duration;

    #[tokio::test]
    async fn isolated_profile_runs_a_chat_without_opening_mast_profile() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let protected = root.join(".zeron");
        let profile = root.join("next");
        let reservation = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = reservation.local_addr().unwrap().port();
        drop(reservation);
        assert_ne!(port, MAST_APP_PORT);
        let installed_profile = PathBuf::from(std::env::var_os("HOME").unwrap()).join(".zeron");
        assert!(
            EmbeddedRuntime::start(installed_profile, port)
                .await
                .is_err()
        );
        assert!(
            EmbeddedRuntime::start_with_registry(
                profile.clone(),
                MAST_APP_PORT,
                protected.clone(),
                Arc::new(HarnessRegistry::new()),
                HarnessId::Mock,
            )
            .await
            .is_err()
        );
        assert!(!profile.exists());
        let registry = HarnessRegistry::new();
        registry.register(Arc::new(MockHarness {
            script: vec![AgentEvent::Done {
                status: DoneStatus::Completed,
                result: Some("ok".into()),
                error: None,
                session_id: None,
            }],
        }));
        let runtime = EmbeddedRuntime::start_with_registry(
            profile.clone(),
            port,
            protected.clone(),
            Arc::new(registry),
            HarnessId::Mock,
        )
        .await
        .unwrap();
        // Disabled at construction: both background import scheduling and the
        // explicit scan are gated by this same state, before inspecting homes.
        assert!(EngineOptions::default().external_session_import);
        assert!(!runtime.core.external_import.enabled());
        assert!(runtime.core.external_import.scan().is_err());
        assert!(profile.join("engine.lock").is_file());
        assert!(!protected.exists());
        assert!(
            EmbeddedRuntime::start_with_registry(
                protected.clone(),
                port,
                protected.clone(),
                Arc::new(HarnessRegistry::new()),
                HarnessId::Mock
            )
            .await
            .is_err()
        );
        assert!(!protected.exists());
        assert!(
            EmbeddedRuntime::start_with_registry(
                profile.clone(),
                port,
                protected.clone(),
                Arc::new(HarnessRegistry::new()),
                HarnessId::Mock
            )
            .await
            .is_err()
        );
        let id = ChatId("domain-chat".into());
        runtime.create_chat(&id, root.clone(), None).await.unwrap();
        let mut events = runtime.watch_events(&id, 0).await.unwrap();
        let request = RunRequest {
            prompt: "probe".into(),
            harness: None,
            model: None,
            reasoning: None,
            model_options: Default::default(),
            cwd: root.to_string_lossy().into(),
            sandbox: SandboxLevel::WorkspaceWrite,
            auto_approve: false,
            attachments: vec![],
            worktree: None,
            resume: None,
            instructions: None,
        };
        let command_id = runtime
            .run(&id, "operation", request.clone(), "message".into())
            .await
            .unwrap();
        assert_eq!(
            command_id,
            runtime
                .run(&id, "operation", request, "message".into())
                .await
                .unwrap()
        );
        let event = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let event = events.recv().await.unwrap().unwrap();
                if matches!(event.event, AgentEvent::Done { .. }) {
                    break event.event;
                }
            }
        })
        .await
        .unwrap();
        assert!(matches!(
            event,
            AgentEvent::Done {
                status: DoneStatus::Completed,
                ..
            }
        ));
        let mut chats = runtime.watch_chats().await.unwrap();
        assert!(
            chats
                .recv()
                .await
                .unwrap()
                .iter()
                .any(|chat| chat.id == id.0)
        );
        let mut transcript = runtime.watch_transcript(&id).await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_secs(10), transcript.recv())
                .await
                .unwrap()
                .is_some()
        );
        let mut sessions = runtime.watch_sessions().await.unwrap();
        assert!(
            sessions
                .recv()
                .await
                .unwrap()
                .iter()
                .any(|session| session.chat_id == id.0)
        );
        assert!(!protected.exists());
        drop((chats, transcript, sessions, events));
        runtime.shutdown().await;
        drop(runtime);
        let reopened = EmbeddedRuntime::start_with_registry(
            profile,
            port,
            protected.clone(),
            Arc::new(HarnessRegistry::new()),
            HarnessId::Mock,
        )
        .await
        .unwrap();
        let mut chats = reopened.watch_chats().await.unwrap();
        assert!(
            chats
                .recv()
                .await
                .unwrap()
                .iter()
                .any(|chat| chat.id == id.0)
        );
        assert!(!protected.exists());
        reopened.shutdown().await;
    }
}

#[cfg(test)]
mod send_tests {
    use super::*;
    struct FakeEngine(std::sync::Mutex<Vec<(String,Value)>>);
    #[async_trait::async_trait]
    impl mast_rpc::RpcService for FakeEngine {
        async fn handle(&self,method:&str,params:Value)->Result<mast_rpc::RpcReply,mast_rpc::RpcError> {
            self.0.lock().unwrap().push((method.to_owned(),params.clone()));
            Ok(mast_rpc::RpcReply::Value(if method==methods::QUEUE_MESSAGE {json!({"id":params["messageId"]})} else {json!({"commandId":params["commandId"]})}))
        }
    }
    #[tokio::test]
    async fn dispatch_uses_queue_for_busy_and_run_for_idle() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));
        let client=mast_rpc::memory_client(engine.clone());
        let request:RunRequest=serde_json::from_value(json!({"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null})).unwrap();
        assert_eq!(dispatch_send(&client,"chat-a","operation-a",request.clone(),"message-a".into(),true).await.unwrap(),SendOutcome::Queued);
        assert_eq!(dispatch_send(&client,"chat-a","operation-a",request,"message-a".into(),false).await.unwrap(),SendOutcome::Started);
        let calls=engine.0.lock().unwrap();assert_eq!(calls[0].0,methods::QUEUE_MESSAGE);assert_eq!(calls[1].0,methods::QUEUE_COMMAND);
        assert_eq!(calls[0].1,json!({"chatId":"chat-a","messageId":"message-a","text":"Hello","attachments":[],"holdForTurnEnd":true}));
        assert_eq!(calls[1].1["command"]["kind"],"run");assert_eq!(calls[1].1["command"]["request"]["prompt"],"Hello");
    }
    #[test]
    fn composer_send_envelopes_match_busy_and_idle_paths() {
        let request:RunRequest=serde_json::from_value(json!({"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null})).unwrap();
        let (method,params,outcome)=send_envelope("chat-a","operation-a",request.clone(),"message-a".into(),true);
        assert_eq!(method,methods::QUEUE_MESSAGE);assert_eq!(outcome,SendOutcome::Queued);
        assert_eq!(params,json!({"chatId":"chat-a","messageId":"message-a","text":"Hello","attachments":[],"holdForTurnEnd":true}));
        let (method,params,outcome)=send_envelope("chat-a","operation-a",request,"message-a".into(),false);
        assert_eq!(method,methods::QUEUE_COMMAND);assert_eq!(outcome,SendOutcome::Started);
        assert_eq!(params,json!({"chatId":"chat-a","commandId":derive_id("operation-a"),"command":{"kind":"run","messageId":"message-a","request":{"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null}}}));
    }
}
