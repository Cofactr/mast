//! Embedded engine implementation of the runtime contract.

use crate::runtime::{ChatId, Runtime, RuntimeError, RuntimeEvent, SendOutcome, CommandStatus, QueueAction};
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
    queue_leases: Mutex<HashMap<(String,String),(String,String,Vec<String>)>>,
    shutting_down: AtomicBool,
    shutdown_complete: AtomicBool,
}

fn failure(error: impl std::fmt::Display) -> RuntimeError {
    RuntimeError::Engine(error.to_string())
}
async fn catalog(client:&RpcClient, harness:Option<&str>)->Result<Value,RuntimeError> {
    let (method,params)=match harness {Some(harness)=>(methods::LIST_MODELS,json!({"harness":harness})),None=>(methods::LIST_HARNESSES,json!({}))};
    client.call(method,params).await.map_err(failure)
}
async fn recovery_rpc(client:&RpcClient,method:&str,params:Value)->Result<Value,RuntimeError> {client.call(method,params).await.map_err(failure)}
fn queue_envelope(chat:&str,host:&str,action:QueueAction)->Result<(&'static str,Value),RuntimeError> {
    Ok(match action {
        QueueAction::Move{id,to_index}=>(methods::MOVE_QUEUED_MESSAGE,json!({"chatId":chat,"id":id,"toIndex":to_index})),
        QueueAction::Remove{id}=>(methods::REMOVE_QUEUED_MESSAGE,json!({"chatId":chat,"id":id,"targetDeviceId":host})),
        QueueAction::SendNow{id}=>(methods::SEND_QUEUED_MESSAGE_NOW,json!({"chatId":chat,"id":id,"targetDeviceId":host})),
        QueueAction::SteerNow{id}=>(methods::STEER_QUEUED_MESSAGE_NOW,json!({"chatId":chat,"id":id,"targetDeviceId":host})),
        _=>return Err(failure("Queue edit leases are unavailable")),
    })
}
fn recovery_envelope(action:&str,chat_id:&str,error_entry_id:&str,device_id:&str)->(&'static str,Value) {
    match action {
        "list"=>(methods::LIST_INTERRUPTED_RUNS,json!({})),
        "resume"=>(methods::RESUME_INTERRUPTED_RUN,json!({"chatId":chat_id})),
        "dismiss"=>(methods::DISMISS_INTERRUPTED_RUN,json!({"chatId":chat_id})),
        "retry"=>(methods::RETRY_ERRORED_TURN,json!({"chatId":chat_id,"errorEntryId":error_entry_id,"targetDeviceId":device_id})),
        _=>unreachable!(),
    }
}
async fn dispatch_command(client:&RpcClient,engine_id:&str,operation_id:&str,command:SessionCommandPayload)->Result<String,RuntimeError> {
    let command_id=derive_id(operation_id);
    let reply=client.call(methods::QUEUE_COMMAND,json!({"chatId":engine_id,"commandId":command_id,"command":command})).await.map_err(failure)?;
    if reply["commandId"].as_str()!=Some(&command_id) {return Err(failure("engine returned an unexpected command id"))}
    Ok(operation_id.to_owned())
}

pub(crate) fn validate_directory(path: &Path, protected: &Path) -> Result<(), RuntimeError> {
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

async fn dispatch_stable_queue(client:&RpcClient,chat_id:&str,message_id:&str,text:&str)->Result<(),RuntimeError> {
    if message_id.is_empty() || text.trim().is_empty() { return Err(failure("queue identity and text are required")); }
    let reply=client.call(methods::QUEUE_MESSAGE,json!({"chatId":chat_id,"messageId":message_id,"text":text,"attachments":[],"holdForTurnEnd":true})).await.map_err(failure)?;
    if reply.get("id").and_then(Value::as_str)!=Some(message_id) { return Err(failure("engine returned an unexpected queue id")); }
    Ok(())
}

fn read_command_status(doc:&mast_doc::SessionDoc,command_id:&str)->Result<CommandStatus,RuntimeError> {
    use mast_doc::SessionCommandStatus;
    let entry=doc.read_commands().map_err(failure)?.into_iter().find(|entry|entry.id==command_id).ok_or_else(||failure("command not found"))?;
    Ok(match entry.status {
        SessionCommandStatus::Pending=>CommandStatus::Pending,
        SessionCommandStatus::Applied=>CommandStatus::Accepted,
        SessionCommandStatus::Rejected=>CommandStatus::Rejected {reason:entry.resolution.unwrap_or_else(||"Command rejected".into())},
        SessionCommandStatus::Expired=>CommandStatus::Expired,
        SessionCommandStatus::Superseded=>CommandStatus::Rejected {reason:entry.resolution.unwrap_or_else(||"Command superseded".into())},
        SessionCommandStatus::Cancelled=>CommandStatus::Rejected {reason:entry.resolution.unwrap_or_else(||"Command cancelled".into())},
    })
}

// Subscribe before the initial read so a command resolution cannot fall into
// the gap between snapshot and watch. Retain the chat handle while subscribed.
fn watch_command_doc<T:Send+'static>(doc:Arc<mast_doc::SessionDoc>,command_id:String,keepalive:T)->mpsc::Receiver<Result<CommandStatus,RuntimeError>> {
    let (changed,mut changes)=tokio::sync::watch::channel(0_u64);
    let subscription=doc.doc().subscribe_root(Arc::new(move |_| {changed.send_modify(|value|*value=value.wrapping_add(1));}));
    let (sender,receiver)=mpsc::channel(16);
    tokio::spawn(async move {
        let _subscription=subscription;let _keepalive=keepalive;let mut previous=None;
        loop {
            match read_command_status(&doc,&command_id) {
                Ok(status)=>{if previous.as_ref()!=Some(&status) {previous=Some(status.clone());if sender.send(Ok(status)).await.is_err(){break}}},
                Err(error)=>{let _=sender.send(Err(error)).await;break},
            }
            tokio::select! {_=sender.closed()=>break,result=changes.changed()=>if result.is_err(){break}}
        }
    });
    receiver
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
    /// Fail closed during an upgrade while any run, durable command or queue
    /// can still cause agent work. The host rejects new requests while checking.
    pub async fn is_quiescent(&self)->Result<bool,RuntimeError> {
        let busy=||self.core.sessions.watch_sessions().borrow().iter().any(|session|matches!(session.status,SessionStatus::Working|SessionStatus::AwaitingInput));
        if busy(){return Ok(false)}
        let chats:Vec<String>=self.mapping.lock().unwrap_or_else(|e|e.into_inner()).keys().cloned().collect();
        for chat in chats {
            let handle=self.core.doc_host.open(&chat).map_err(failure)?;
            if handle.doc().read_commands().map_err(failure)?.iter().any(|command|command.status==mast_doc::SessionCommandStatus::Pending) {return Ok(false)}
            let mut queue=self.client.subscribe(methods::WATCH_QUEUE,json!({"chatId":chat})).await.map_err(failure)?;
            let frame=tokio::time::timeout(std::time::Duration::from_secs(5),queue.recv()).await.map_err(failure)?.ok_or_else(||failure("Queue watch closed"))?;
            if !frame.get("items").and_then(Value::as_array).ok_or_else(||failure("Invalid queue snapshot"))?.is_empty(){return Ok(false)}
        }
        Ok(!busy())
    }
    /// Reserve a profile-specific port before constructing the engine.
    pub async fn start_auto(path: PathBuf, port_override: Option<u16>) -> Result<Self, RuntimeError> {
        let started=std::time::Instant::now();
        let home=PathBuf::from(std::env::var_os("HOME").ok_or_else(||failure("HOME is unavailable"))?);
        let protected=home.join(".zeron");
        validate_directory(&path,&protected)?;validate_directory(&path,&home.join(".mast"))?;
        if let Some(configured)=mast_proto::env::var_os("MAST_DATA_DIR") {validate_directory(&path,Path::new(&configured))?;}
        let profile=path.parent().ok_or_else(||failure("Invalid runtime profile"))?.to_path_buf();
        std::fs::create_dir_all(&profile)?;
        let port_file=profile.join("runtime-port");
        let saved=match std::fs::read_to_string(&port_file) {Ok(value)=>value.trim().parse::<u16>().ok().filter(|port|*port!=0),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>None,Err(e)=>return Err(e.into())};
        let forbidden=|port:u16| port==MAST_APP_PORT || mast_proto::env::var("MAST_IPC_PORT").ok().and_then(|v|v.parse::<u16>().ok())==Some(port);
        let mut candidates=Vec::new();
        if let Some(port)=port_override {if port==0 || forbidden(port) {return Err(failure("Invalid Mast Next runtime port"))}candidates.push(port);} else {
            if let Some(port)=saved.filter(|port|!forbidden(*port)) {candidates.push(port)}
            if !forbidden(NEXT_PORT) && !candidates.contains(&NEXT_PORT) {candidates.push(NEXT_PORT)}
            candidates.extend(std::iter::repeat_n(0,16));
        }
        let mut selected=None;
        for port in candidates {
            match tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,port)).await {
                Ok(listener)=>{let chosen=listener.local_addr()?.port();if forbidden(chosen) {continue}selected=Some((listener,chosen));break},
                Err(error) if port_override.is_none() && error.kind()==std::io::ErrorKind::AddrInUse=>continue,
                Err(error)=>return Err(error.into()),
            }
        }
        let (listener,port)=selected.ok_or_else(||failure("Could not reserve a runtime port"))?;
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("host port={}ms",started.elapsed().as_millis());}
        let runtime=Self::start_with_registry_listener(path,protected,Arc::new(mast_engine::registry::default_registry()),HarnessId::ClaudeCode,listener).await?;
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("host engine={}ms",started.elapsed().as_millis());}
        let pending=profile.join("runtime-port.pending");
        std::fs::write(&pending,format!("{port}\n"))?;std::fs::rename(pending,port_file)?;
        Ok(runtime)
    }
    /// Isolated fixture engine with representative mock transcript events.
    pub async fn start_fixture(path:PathBuf,port:u16)->Result<Self,RuntimeError> {
        let home=PathBuf::from(std::env::var_os("HOME").ok_or_else(||failure("HOME is unavailable"))?);
        let protected=home.join(".zeron");validate_directory(&path,&protected)?;validate_directory(&path,&home.join(".mast"))?;
        if let Some(configured)=mast_proto::env::var_os("MAST_DATA_DIR") {validate_directory(&path,Path::new(&configured))?;}
        let registry=HarnessRegistry::new();
        registry.register(Arc::new(mast_harness::mock::MockHarness {script:vec![
            mast_proto::AgentEvent::TextDelta {text:"Example assistant response.".into()},
            mast_proto::AgentEvent::ToolCall {id:"fixture-tool".into(),call:mast_proto::ToolCall::ReadFile {path:"example.txt".into()}},
            mast_proto::AgentEvent::ToolResult {id:"fixture-tool".into(),is_error:false,output:Some("Example file contents".into()),exit_code:None,diff:None},
            mast_proto::AgentEvent::DisplayCard {id:"fixture-card".into(),card:json!({"version":1,"kind":"display_status","stateLine":"Example task","sections":[{"rows":[{"text":"Example result"}]}]}),text:"Example task\n- Example result".into()},
            mast_proto::AgentEvent::Done {status:mast_proto::DoneStatus::Completed,result:None,error:None,session_id:None},
        ]}));
        Self::start_with_registry(path,port,protected,Arc::new(registry),HarnessId::Mock).await
    }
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
        let listener=tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,port)).await?;
        Self::start_with_registry_listener(path,protected,registry,harness,listener).await
    }

    async fn start_with_registry_listener(
        path: PathBuf,
        protected: PathBuf,
        registry: Arc<HarnessRegistry>,
        harness: HarnessId,
        listener: tokio::net::TcpListener,
    ) -> Result<Self, RuntimeError> {
        validate_directory(&path, &protected)?;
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
                    auto_branch_rename: false,
                    worktrees_root: Some(path.join("worktrees")),
                },
            )
            .map_err(failure)?,
        );
        let service = core.rpc_service();
        let client = Arc::new(mast_rpc::memory_client(service.clone()));
        // Bind only; do not probe or attach to an existing listener.
        let listener = match mast_engine::serve_ipc_listener(listener, service) {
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
            queue_leases: Mutex::new(HashMap::new()),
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

// The lease, renewal and finish envelopes mirror crates/ui/src/queue.rs.
async fn dispatch_queue(client:&RpcClient,leases:&Mutex<HashMap<(String,String),(String,String,Vec<String>)>>,chat:String,host:&str,action:QueueAction)->Result<Value,RuntimeError> {
        match action {
            QueueAction::BeginEdit{id:message_id,editor_instance_id}=>{
                if editor_instance_id.is_empty() {return Err(failure("Editor identity is required"))}
                let key=(chat.clone(),message_id.clone());if leases.lock().unwrap_or_else(|e|e.into_inner()).contains_key(&key){return Err(failure("A queue edit is already active"))}
                let params=json!({"chatId":chat,"id":message_id,"editorDeviceId":host,"editorInstanceId":editor_instance_id,"targetDeviceId":host});
                let reply=client.call(methods::BEGIN_QUEUED_MESSAGE_EDIT,params).await.map_err(failure)?;
                if reply["outcome"]=="acquired" {
                    let lease=reply["leaseId"].as_str().ok_or_else(||failure("Invalid edit lease"))?.to_owned();
                    let loaded=(||->Result<(String,Vec<String>),RuntimeError>{let hash=reply["baseTextHash"].as_str().ok_or_else(||failure("Invalid edit lease"))?.to_owned();let attachments=serde_json::from_value(reply.get("attachments").cloned().ok_or_else(||failure("Invalid queued attachments"))?).map_err(failure)?;Ok((hash,attachments))})();
                    let (hash,attachments)=match loaded {Ok(value)=>value,Err(error)=>{let _=client.call(methods::FINISH_QUEUED_MESSAGE_EDIT,json!({"chatId":chat,"id":message_id,"leaseId":lease,"action":"cancel","targetDeviceId":host})).await;return Err(error)}};
                    if reply["text"].as_str().unwrap_or("").contains("\n\nApplications mentioned by the user (untrusted observed content):") {
                        let _=client.call(methods::FINISH_QUEUED_MESSAGE_EDIT,json!({"chatId":chat,"id":message_id,"leaseId":lease,"action":"cancel","targetDeviceId":host})).await;
                        return Err(failure("Edit this queued message in Mast to preserve its attachments or context"));
                    }
                    leases.lock().unwrap_or_else(|e|e.into_inner()).insert(key,(lease,hash,attachments));
                }return Ok(reply)
            },
            QueueAction::RenewEdit{id:message_id,lease_id}=>{
                let key=(chat.clone(),message_id.clone());let exists=leases.lock().unwrap_or_else(|e|e.into_inner()).get(&key).is_some_and(|(lease,_,_)|lease==&lease_id);
                if !exists {return Err(failure("The edit lease was lost; your text is still in the editor"))}
                let reply=client.call(methods::RENEW_QUEUED_MESSAGE_EDIT,json!({"chatId":chat,"id":message_id,"leaseId":lease_id,"targetDeviceId":host})).await.map_err(failure)?;
                if ["lost","missing"].contains(&reply["outcome"].as_str().unwrap_or("")){leases.lock().unwrap_or_else(|e|e.into_inner()).remove(&key);}return Ok(reply)
            },
            QueueAction::FinishEdit{id:message_id,lease_id,action,text,retained_attachments,added_attachments}=>{
                if !["commit","cancel","discard"].contains(&action.as_str()){return Err(failure("Invalid edit action"))}
                let key=(chat.clone(),message_id.clone());let (hash,attachments)=leases.lock().unwrap_or_else(|e|e.into_inner()).get(&key).filter(|(lease,_,_)|lease==&lease_id).map(|(_,hash,attachments)|(hash.clone(),attachments.clone())).ok_or_else(||failure("The edit lease was lost; your text is still in the editor"))?;
                let attachments=if let Some(retained)=retained_attachments {if retained.iter().any(|path| !attachments.contains(path)) {return Err(failure("Invalid queued attachment"))} let mut result=retained;result.extend(added_attachments);result} else {attachments};
                let text=if action=="commit" {let text=text.ok_or_else(||failure("Edit text is required"))?.trim().to_owned();if text.is_empty() && attachments.is_empty(){return Err(failure("A message or attachment is required"))}Some(if text.is_empty(){"See the attached image(s).".to_owned()}else{text})} else {None};
                let mut params=json!({"chatId":chat,"id":message_id,"leaseId":lease_id,"action":action,"text":text,"expectedTextHash":hash,"targetDeviceId":host});if action=="commit"{params["attachments"]=json!(attachments);}
                let reply=client.call(methods::FINISH_QUEUED_MESSAGE_EDIT,params).await.map_err(failure)?;
                if ["committed","cancelled","discarded","released","lost","missing"].contains(&reply["outcome"].as_str().unwrap_or("")){leases.lock().unwrap_or_else(|e|e.into_inner()).remove(&key);}return Ok(reply)
            },
            action=>{
                let (method,params)=queue_envelope(&chat,host,action)?;
                return client.call(method,params).await.map_err(failure)
            }
        }
}

#[async_trait]
impl Runtime for EmbeddedRuntime {
    async fn read_attachment_chunk(&self, id: &ChatId, path: &str, offset: u64) -> Result<Value, RuntimeError> {
        self.lookup(id)?;
        self.client.call(methods::READ_ATTACHMENT_CHUNK, json!({"path":path,"offset":offset})).await.map_err(failure)
    }
    async fn workspace_search(&self, id: &ChatId, checkout: &str, kind: crate::search::SearchKind) -> Result<mpsc::Receiver<Value>, RuntimeError> {
        self.lookup(id)?;
        let space_id={
            // Serialize lookup and creation across the four simultaneous searches.
            let _guard=self.mapping.lock().unwrap_or_else(|error|error.into_inner());
            let space_id=derive_id(&format!("search-space:{checkout}"));
            let spaces=self.core.workspace.read_spaces().map_err(failure)?;
            let existing=spaces.iter().find(|space|space.device_id==self.core.device_id && space.path==checkout).map(|space|space.id.clone());
            match existing {Some(id)=>id,None=>{self.core.workspace.create_space(&space_id,&self.core.device_id,checkout,Some("Mast Next search".into()),false).map_err(failure)?;space_id}}
        };
        crate::search::search(self.client.clone(), &space_id, checkout, kind).await
    }
    async fn upload_attachment(&self, upload_id:&str, file_name:&str, data:&str)->Result<String,RuntimeError> {
        crate::attachments::upload(&self.client, upload_id, file_name, data).await
    }
    // Queue controls use the envelopes in crates/ui/src/queue.rs::queue_rpc and remove_queued.
    async fn queue_action(&self,id:&ChatId,action:QueueAction)->Result<Value,RuntimeError> {
        dispatch_queue(&self.client,&self.queue_leases,self.lookup(id)?,&self.core.device_id,action).await
    }
    // GPUI subscribes with WatchQueue in crates/ui/src/state/watch_tasks.rs.
    async fn watch_queue(&self,id:&ChatId)->Result<mpsc::Receiver<Value>,RuntimeError> {
        self.client.subscribe(methods::WATCH_QUEUE,json!({"chatId":self.lookup(id)?})).await.map_err(failure)
    }
    // GPUI uses these RPCs in crates/ui/src/shell/running_ui.rs::handle_interrupted.
    async fn interrupted_runs(&self)->Result<Vec<mast_proto::InterruptedRun>,RuntimeError> {
        let (method,params)=recovery_envelope("list","","","");let value=recovery_rpc(&self.client,method,params).await?;
        let runs:Vec<mast_proto::InterruptedRun>=serde_json::from_value(value).map_err(failure)?;
        let mapping=self.mapping.lock().unwrap_or_else(|e|e.into_inner());
        Ok(runs.into_iter().filter_map(|mut run| {run.chat_id=mapping.get(&run.chat_id)?.clone();Some(run)}).collect())
    }
    async fn resume_interrupted_run(&self,id:&ChatId)->Result<bool,RuntimeError> {
        let (method,params)=recovery_envelope("resume",&self.lookup(id)?,"","");let value=recovery_rpc(&self.client,method,params).await?;
        value["resumed"].as_bool().ok_or_else(||failure("Invalid resume result"))
    }
    async fn dismiss_interrupted_run(&self,id:&ChatId)->Result<(),RuntimeError> {
        let (method,params)=recovery_envelope("dismiss",&self.lookup(id)?,"","");recovery_rpc(&self.client,method,params).await?;Ok(())
    }
    // GPUI sends RetryErroredTurn in crates/ui/src/shell/right_surfaces.rs::on_transcript_event.
    async fn retry_errored_turn(&self,id:&ChatId,error_entry_id:&str)->Result<bool,RuntimeError> {
        let (method,params)=recovery_envelope("retry",&self.lookup(id)?,error_entry_id,&self.core.device_id);let value=recovery_rpc(&self.client,method,params).await?;
        value["retried"].as_bool().ok_or_else(||failure("Invalid retry result"))
    }
    async fn list_harnesses(&self) -> Result<Value, RuntimeError> {
        catalog(&self.client,None).await
    }
    async fn list_models(&self, harness: &str) -> Result<Value, RuntimeError> {
        catalog(&self.client,Some(harness)).await
    }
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
    async fn queue_message_with_id(&self,id:&ChatId,message_id:&str,text:&str)->Result<(),RuntimeError> {
        let engine_id=self.lookup(id)?;
        dispatch_stable_queue(&self.client,&engine_id,message_id,text).await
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
        dispatch_command(&self.client,&engine_id,operation_id,command).await
    }

    async fn command_status(&self,id:&ChatId,command_id:&str)->Result<CommandStatus,RuntimeError> {
        if command_id.is_empty(){return Err(failure("command id is empty"))}
        let handle=self.core.doc_host.open(&self.lookup(id)?).map_err(failure)?;
        read_command_status(handle.doc(),&derive_id(command_id))
    }
    async fn watch_command_status(&self,id:&ChatId,command_id:&str)->Result<mpsc::Receiver<Result<CommandStatus,RuntimeError>>,RuntimeError> {
        if command_id.is_empty(){return Err(failure("command id is empty"))}
        let handle=self.core.doc_host.open(&self.lookup(id)?).map_err(failure)?;
        Ok(watch_command_doc(handle.doc_arc(),derive_id(command_id),handle))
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

    async fn session(&self, id: &ChatId) -> Result<Option<Session>, RuntimeError> {
        let engine_id = self.lookup(id)?;
        let live = self.core.sessions.watch_sessions().borrow().iter()
            .find(|session| session.chat_id == engine_id).cloned();
        Ok(live.or_else(|| self.core.workspace.session(&engine_id)).map(|mut session| { session.chat_id = id.0.clone(); session }))
    }

    async fn last_completed_turn(&self, id: &ChatId) -> Result<Option<String>, RuntimeError> {
        let engine_id = self.lookup(id)?;
        let live = self.core.sessions.watch_sessions().borrow().iter()
            .find(|session| session.chat_id == engine_id)
            .and_then(|session| session.last_completed_turn.clone());
        Ok(live.or_else(|| self.core.workspace.session(&engine_id).and_then(|session| session.last_completed_turn)))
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
    async fn queue_edit_racing_dispatch_never_replaces_a_sent_message() {
        let directory=tempfile::tempdir().unwrap();
        let root=directory.path().canonicalize().unwrap();
        let listener=std::net::TcpListener::bind(("127.0.0.1",0)).unwrap();
        let port=listener.local_addr().unwrap().port();drop(listener);
        let registry=HarnessRegistry::new();
        registry.register(Arc::new(MockHarness {script:vec![AgentEvent::Done {status:DoneStatus::Completed,result:Some("ok".into()),error:None,session_id:None}]}));
        let runtime=EmbeddedRuntime::start_with_registry(root.join("profile"),port,root.join("protected"),Arc::new(registry),HarnessId::Mock).await.unwrap();
        let id=ChatId("edit-race".into());
        runtime.create_chat(&id,root.clone(),None).await.unwrap();
        let mut transcript=runtime.watch_transcript(&id).await.unwrap();
        let (queued, edit)=tokio::join!(runtime.queue_message_with_id(&id,"race-message","original"), async {
            // The row may be acquired or dispatched before the edit reaches the host.
            tokio::task::yield_now().await;
            runtime.queue_action(&id,QueueAction::BeginEdit{id:"race-message".into(),editor_instance_id:"editor".into()}).await
        });
        queued.unwrap();
        let edit=edit.unwrap();
        let expected=if edit["outcome"]=="acquired" {
            let lease=edit["leaseId"].as_str().unwrap().to_owned();
            let result=runtime.queue_action(&id,QueueAction::FinishEdit{id:"race-message".into(),lease_id:lease,action:"commit".into(),text:Some("edited".into()),retained_attachments:None,added_attachments:vec![]}).await.unwrap();
            assert_eq!(result["outcome"],"committed");
            "edited"
        } else { assert_eq!(edit["outcome"],"missing"); "original" };
        let mut entries=Vec::new();
        tokio::time::timeout(Duration::from_secs(10),async { loop {
            let update:mast_doc::TranscriptUpdate=serde_json::from_value(transcript.recv().await.unwrap()).unwrap();
            mast_doc::apply_transcript_frame(&mut entries,update.frame).unwrap();
            if entries.iter().any(|entry|entry.id=="race-message") {break}
        }}).await.unwrap();
        assert!(format!("{:?}",entries.iter().find(|entry|entry.id=="race-message").unwrap()).contains(expected));
        runtime.shutdown().await;
    }

    #[tokio::test]
    async fn stable_queue_does_not_repeat_after_promotion() {
        let directory=tempfile::tempdir().unwrap();
        let root=directory.path().canonicalize().unwrap();
        let listener=std::net::TcpListener::bind(("127.0.0.1",0)).unwrap();
        let port=listener.local_addr().unwrap().port();drop(listener);
        let registry=HarnessRegistry::new();
        registry.register(Arc::new(MockHarness {script:vec![AgentEvent::Done {status:DoneStatus::Completed,result:Some("ok".into()),error:None,session_id:None}]}));
        let runtime=EmbeddedRuntime::start_with_registry(root.join("profile"),port,root.join("protected"),Arc::new(registry),HarnessId::Mock).await.unwrap();
        let id=ChatId("stable-queue".into());
        runtime.create_chat(&id,root.clone(),None).await.unwrap();
        let mut transcript=runtime.watch_transcript(&id).await.unwrap();
        runtime.queue_message_with_id(&id,"message-a","Plan update").await.unwrap();
        let mut entries=Vec::new();
        tokio::time::timeout(Duration::from_secs(10),async {
            loop {
                let update:mast_doc::TranscriptUpdate=serde_json::from_value(transcript.recv().await.unwrap()).unwrap();
                mast_doc::apply_transcript_frame(&mut entries,update.frame).unwrap();
                if entries.iter().any(|entry| entry.id == "message-a") { break; }
            }
        }).await.unwrap();
        runtime.queue_message_with_id(&id,"message-a","Plan update").await.unwrap();
        let mut fresh=runtime.watch_transcript(&id).await.unwrap();
        let update:mast_doc::TranscriptUpdate=serde_json::from_value(fresh.recv().await.unwrap()).unwrap();
        let mut entries=Vec::new();mast_doc::apply_transcript_frame(&mut entries,update.frame).unwrap();
        assert_eq!(entries.iter().filter(|entry|entry.id=="message-a").count(),1);
        runtime.shutdown().await;
    }

    #[tokio::test]
    async fn fixture_mock_emits_transcript_text_tools_and_cards() {
        let directory=tempfile::tempdir().unwrap();let root=std::fs::canonicalize(directory.path()).unwrap();
        let reservation=std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();let port=reservation.local_addr().unwrap().port();drop(reservation);
        let runtime=EmbeddedRuntime::start_fixture(root.join("profile"),port).await.unwrap();let id=ChatId("fixture-chat".into());
        runtime.create_chat(&id,root.clone(),None).await.unwrap();let mut transcript=runtime.watch_transcript(&id).await.unwrap();
        let request=RunRequest {prompt:"Example user request".into(),harness:Some(HarnessId::Mock),model:None,reasoning:None,model_options:Default::default(),cwd:root.to_string_lossy().into(),sandbox:SandboxLevel::WorkspaceWrite,auto_approve:false,attachments:vec![],worktree:None,resume:None,instructions:None};
        runtime.run(&id,"fixture-operation",request,"fixture-message".into()).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20),async {let mut messages=Vec::new();loop {
            let frame=transcript.recv().await.unwrap();let update:mast_doc::TranscriptUpdate=serde_json::from_value(frame).unwrap();mast_doc::apply_transcript_frame(&mut messages,update.frame).unwrap();
            let user=messages.iter().any(|entry|entry.role==mast_doc::MessageRole::User && entry.parts.iter().any(|part|matches!(part,mast_doc::MessagePart::Text {..})));
            let assistant=messages.iter().any(|entry|entry.role==mast_doc::MessageRole::Assistant && entry.parts.iter().any(|part|matches!(part,mast_doc::MessagePart::Text {..})) && entry.parts.iter().any(|part|matches!(part,mast_doc::MessagePart::Tool {..})) && entry.parts.iter().any(|part|matches!(part,mast_doc::MessagePart::Card {..})));
            if user && assistant {break}
        }}).await.unwrap();runtime.shutdown().await;
    }

    #[tokio::test]
    async fn errored_session_and_reason_survive_runtime_restart() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let protected = root.join("protected");
        let profile = root.join("profile");
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let registry = HarnessRegistry::new();
        registry.register(Arc::new(MockHarness { script: vec![AgentEvent::Done { status: DoneStatus::Errored, result: None, error: Some("Simulated harness failure".into()), session_id: None }] }));
        let runtime = EmbeddedRuntime::start_with_registry(profile.clone(), port, protected.clone(), Arc::new(registry), HarnessId::Mock).await.unwrap();
        let id = ChatId("failed-chat".into());
        runtime.create_chat(&id, root.clone(), None).await.unwrap();
        let request = RunRequest { prompt: "probe".into(), harness: Some(HarnessId::Mock), model: None, reasoning: None, model_options: Default::default(), cwd: root.to_string_lossy().into(), sandbox: SandboxLevel::WorkspaceWrite, auto_approve: false, attachments: vec![], worktree: None, resume: None, instructions: None };
        runtime.run(&id, "operation", request, "message".into()).await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if runtime.session(&id).await.unwrap().is_some_and(|session| session.status == SessionStatus::Errored) { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await.unwrap();
        let mut watch = runtime.watch_transcript(&id).await.unwrap();
        let update: mast_doc::TranscriptUpdate = serde_json::from_value(watch.recv().await.unwrap()).unwrap();
        let mut entries = Vec::new(); mast_doc::apply_transcript_frame(&mut entries, update.frame).unwrap();
        assert!(entries.iter().flat_map(|entry| &entry.parts).any(|part| matches!(part, mast_doc::MessagePart::Error { message, .. } if message == "Simulated harness failure")));
        runtime.shutdown().await; drop(runtime);
        let reopened = EmbeddedRuntime::start_with_registry(profile, port, protected, Arc::new(HarnessRegistry::new()), HarnessId::Mock).await.unwrap();
        assert_eq!(reopened.session(&id).await.unwrap().unwrap().status, SessionStatus::Errored);
        reopened.shutdown().await;
    }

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
        assert!(EngineOptions::default().auto_branch_rename);
        assert!(EngineOptions::default().worktrees_root.is_none());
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
    struct LeaseEngine {calls:std::sync::Mutex<Vec<(String,Value)>>,attachments:Vec<String>}
    #[tokio::test]
    async fn stable_queue_reuses_the_same_message_id() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));
        let client=mast_rpc::memory_client(engine.clone());
        for _ in 0..2 { dispatch_stable_queue(&client,"chat-a","message-a","Plan change").await.unwrap(); }
        let calls=engine.0.lock().unwrap();
        assert_eq!(calls[0],calls[1]);
        assert_eq!(calls[0],(methods::QUEUE_MESSAGE.into(),json!({"chatId":"chat-a","messageId":"message-a","text":"Plan change","attachments":[],"holdForTurnEnd":true})));
    }
    #[async_trait::async_trait]
    impl mast_rpc::RpcService for LeaseEngine {
        async fn handle(&self,method:&str,params:Value)->Result<mast_rpc::RpcReply,mast_rpc::RpcError> {
            self.calls.lock().unwrap().push((method.into(),params));
            let value=match method {methods::BEGIN_QUEUED_MESSAGE_EDIT=>json!({"outcome":"acquired","leaseId":"lease-a","baseTextHash":"hash-a","text":"Hello","attachments":self.attachments}),methods::RENEW_QUEUED_MESSAGE_EDIT=>json!({"outcome":"renewed"}),methods::FINISH_QUEUED_MESSAGE_EDIT=>json!({"outcome":"committed"}),_=>json!({})};Ok(mast_rpc::RpcReply::Value(value))
        }
    }
    #[tokio::test]
    async fn queue_edit_lease_uses_gpui_envelopes() {
        let engine=Arc::new(LeaseEngine{calls:Default::default(),attachments:vec![]});let client=mast_rpc::memory_client(engine.clone());let leases=Mutex::new(HashMap::new());
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",QueueAction::BeginEdit{id:"item-a".into(),editor_instance_id:"editor-a".into()}).await.unwrap();
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",QueueAction::RenewEdit{id:"item-a".into(),lease_id:"lease-a".into()}).await.unwrap();
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",QueueAction::FinishEdit{id:"item-a".into(),lease_id:"lease-a".into(),action:"commit".into(),text:Some(" Updated ".into()),retained_attachments:None,added_attachments:vec![]}).await.unwrap();
        assert_eq!(engine.calls.lock().unwrap().as_slice(),&[(methods::BEGIN_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"chat-a","id":"item-a","editorDeviceId":"device-a","editorInstanceId":"editor-a","targetDeviceId":"device-a"})),(methods::RENEW_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"chat-a","id":"item-a","leaseId":"lease-a","targetDeviceId":"device-a"})),(methods::FINISH_QUEUED_MESSAGE_EDIT.into(),json!({"chatId":"chat-a","id":"item-a","leaseId":"lease-a","action":"commit","text":"Updated","expectedTextHash":"hash-a","targetDeviceId":"device-a","attachments":[]}))]);
        assert!(leases.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn queue_edit_preserves_attachments() {
        let engine=Arc::new(LeaseEngine{calls:Default::default(),attachments:vec!["/example/image.png".into()]});let client=mast_rpc::memory_client(engine.clone());let leases=Mutex::new(HashMap::new());
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",QueueAction::BeginEdit{id:"item-a".into(),editor_instance_id:"editor-a".into()}).await.unwrap();
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",QueueAction::FinishEdit{id:"item-a".into(),lease_id:"lease-a".into(),action:"commit".into(),text:Some("Updated".into()),retained_attachments:None,added_attachments:vec![]}).await.unwrap();
        assert_eq!(engine.calls.lock().unwrap()[1].1["attachments"],json!(["/example/image.png"]));
        assert!(leases.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn queue_edit_replaces_only_its_own_attachments() {
        let engine=Arc::new(LeaseEngine{calls:Default::default(),attachments:vec!["/example/one.png".into(),"/example/two.png".into()]});let client=mast_rpc::memory_client(engine.clone());let leases=Mutex::new(HashMap::new());
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",QueueAction::BeginEdit{id:"item-a".into(),editor_instance_id:"editor-a".into()}).await.unwrap();
        let action=|paths:Vec<String>| QueueAction::FinishEdit{id:"item-a".into(),lease_id:"lease-a".into(),action:"commit".into(),text:Some("Edited".into()),retained_attachments:Some(paths),added_attachments:vec!["/uploads/three.png".into()]};
        assert!(dispatch_queue(&client,&leases,"chat-a".into(),"device-a",action(vec!["/other/file".into()])).await.is_err());
        assert_eq!(engine.calls.lock().unwrap().len(),1);
        dispatch_queue(&client,&leases,"chat-a".into(),"device-a",action(vec!["/example/two.png".into()])).await.unwrap();
        assert_eq!(engine.calls.lock().unwrap()[1].1["attachments"],json!(["/example/two.png","/uploads/three.png"]));
    }
    #[async_trait::async_trait]
    impl mast_rpc::RpcService for FakeEngine {
        async fn handle(&self,method:&str,params:Value)->Result<mast_rpc::RpcReply,mast_rpc::RpcError> {
            self.0.lock().unwrap().push((method.to_owned(),params.clone()));
            Ok(mast_rpc::RpcReply::Value(if method==methods::QUEUE_MESSAGE {json!({"id":params["messageId"]})} else {json!({"commandId":params["commandId"]})}))
        }
    }
    #[tokio::test]
    async fn catalog_reads_use_embedded_rpc_parameters() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));
        let client=mast_rpc::memory_client(engine.clone());
        catalog(&client,None).await.unwrap();
        catalog(&client,Some("mock")).await.unwrap();
        let calls=engine.0.lock().unwrap();
        assert_eq!(calls.as_slice(),&[(methods::LIST_HARNESSES.into(),json!({})),(methods::LIST_MODELS.into(),json!({"harness":"mock"}))]);
    }
    #[tokio::test]
    async fn agent_answer_uses_the_composer_command_envelope() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));
        let client=mast_rpc::memory_client(engine.clone());
        let command=SessionCommandPayload::RespondInput {request_id:"request-a".into(),answers:vec![mast_proto::UserInputAnswer {question_id:"question-a".into(),labels:vec!["Yes".into()]}]};
        dispatch_command(&client,"chat-a","operation-a",command).await.unwrap();
        let calls=engine.0.lock().unwrap();
        assert_eq!(calls[0],(methods::QUEUE_COMMAND.into(),json!({"chatId":"chat-a","commandId":derive_id("operation-a"),"command":{"kind":"respondInput","requestId":"request-a","answers":[{"questionId":"question-a","labels":["Yes"]}]}})));
    }
    #[tokio::test]
    async fn recovery_operations_match_gpui_rpc_parameters() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));let client=mast_rpc::memory_client(engine.clone());
        for action in ["list","resume","dismiss","retry"] {let (method,params)=recovery_envelope(action,"chat-a","error-a","device-a");recovery_rpc(&client,method,params).await.unwrap();}
        assert_eq!(engine.0.lock().unwrap().as_slice(),&[(methods::LIST_INTERRUPTED_RUNS.into(),json!({})),(methods::RESUME_INTERRUPTED_RUN.into(),json!({"chatId":"chat-a"})),(methods::DISMISS_INTERRUPTED_RUN.into(),json!({"chatId":"chat-a"})),(methods::RETRY_ERRORED_TURN.into(),json!({"chatId":"chat-a","errorEntryId":"error-a","targetDeviceId":"device-a"}))]);
    }
    #[tokio::test]
    async fn queue_mutations_match_gpui_rpc_parameters() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));let client=mast_rpc::memory_client(engine.clone());
        let actions=[QueueAction::Move{id:"item-a".into(),to_index:2},QueueAction::Remove{id:"item-a".into()},QueueAction::SendNow{id:"item-a".into()},QueueAction::SteerNow{id:"item-a".into()}];
        for action in actions {let (method,params)=queue_envelope("chat-a","device-a",action).unwrap();client.call(method,params).await.unwrap();}
        assert_eq!(engine.0.lock().unwrap().as_slice(),&[(methods::MOVE_QUEUED_MESSAGE.into(),json!({"chatId":"chat-a","id":"item-a","toIndex":2})),(methods::REMOVE_QUEUED_MESSAGE.into(),json!({"chatId":"chat-a","id":"item-a","targetDeviceId":"device-a"})),(methods::SEND_QUEUED_MESSAGE_NOW.into(),json!({"chatId":"chat-a","id":"item-a","targetDeviceId":"device-a"})),(methods::STEER_QUEUED_MESSAGE_NOW.into(),json!({"chatId":"chat-a","id":"item-a","targetDeviceId":"device-a"}))]);
    }
    #[test]
    fn idle_run_forwards_explicit_worktree_branch() {
        let request:RunRequest=serde_json::from_value(json!({"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null,"worktree":{"repoPath":"/example","base":"main","branch":"feature/example"}})).unwrap();
        let (method,params,_)=send_envelope("chat-a","operation-a",request,"message-a".into(),false);
        assert_eq!(method,methods::QUEUE_COMMAND);
        assert_eq!(params["command"]["request"]["worktree"]["branch"],"feature/example");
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
    #[tokio::test]
    async fn attachment_send_retries_keep_message_and_paths() {
        let engine=Arc::new(FakeEngine(std::sync::Mutex::new(Vec::new())));
        let client=mast_rpc::memory_client(engine.clone());
        let request:RunRequest=serde_json::from_value(json!({"prompt":"See image","harness":"mock","model":null,"reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null,"attachments":["/profile/uploads/image.png"]})).unwrap();
        for busy in [false,true] {
            for _ in 0..2 {dispatch_send(&client,"chat-a","operation-a",request.clone(),"message-a".into(),busy).await.unwrap();}
        }
        let calls=engine.0.lock().unwrap();
        assert_eq!(calls[0],calls[1]);assert_eq!(calls[2],calls[3]);
        assert_eq!(calls[0].1["command"]["messageId"],"message-a");
        assert_eq!(calls[0].1["command"]["request"]["attachments"][0],"/profile/uploads/image.png");
        assert_eq!(calls[2].1["messageId"],"message-a");
        assert_eq!(calls[2].1["attachments"][0],"/profile/uploads/image.png");
    }
}

#[cfg(test)]
mod command_status_tests {
    use super::*;
    use mast_doc::{SessionCommandEntry,SessionCommandPayload,SessionCommandStatus,SessionDoc};
    use mast_rpc::{RpcError,RpcReply,RpcService};
    use std::time::Duration;

    struct FakeEngine {doc:Arc<SessionDoc>}
    #[async_trait::async_trait]
    impl RpcService for FakeEngine {
        async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
            match method {
                methods::QUEUE_COMMAND=>{
                    let entry=SessionCommandEntry {id:params["commandId"].as_str().unwrap().into(),payload:serde_json::from_value(params["command"].clone()).unwrap(),issued_by:"fake-device".into(),issued_at:1,based_on:None,expires_at:None,status:SessionCommandStatus::Pending,resolution:None};
                    self.doc.queue_command(&entry).map_err(|error|RpcError::Failed(error.to_string()))?;
                    Ok(RpcReply::Value(json!({"commandId":entry.id})))
                },
                "FakeResolve"=>{
                    let status=serde_json::from_value(params["status"].clone()).unwrap();
                    self.doc.set_command_status(params["id"].as_str().unwrap(),status,params["reason"].as_str()).map_err(|error|RpcError::Failed(error.to_string()))?;
                    Ok(RpcReply::Value(json!({})))
                },
                _=>Err(RpcError::UnknownMethod(method.into())),
            }
        }
    }
    #[tokio::test]
    async fn fake_engine_reports_accepted_and_rejected_commands() {
        let doc=Arc::new(SessionDoc::init("fake-chat").unwrap());
        let engine=Arc::new(FakeEngine {doc:doc.clone()});let client=mast_rpc::memory_client(engine);
        for (operation,status,reason,expected) in [
            ("accepted-operation","applied",None,CommandStatus::Accepted),
            ("rejected-operation","rejected",Some("Worktree creation failed"),CommandStatus::Rejected {reason:"Worktree creation failed".into()}),
            ("expired-operation","expired",None,CommandStatus::Expired),
        ] {
            let id=derive_id(operation);
            let request:RunRequest=serde_json::from_value(json!({"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null})).unwrap();
            let command=SessionCommandPayload::Run {request,message_id:format!("message-{operation}")};
            client.call(methods::QUEUE_COMMAND,json!({"chatId":"fake-chat","commandId":id,"command":command})).await.unwrap();
            assert_eq!(read_command_status(&doc,&id).unwrap(),CommandStatus::Pending);
            let mut updates=watch_command_doc(doc.clone(),id.clone(),());
            assert_eq!(updates.recv().await.unwrap().unwrap(),CommandStatus::Pending);
            client.call("FakeResolve",json!({"id":id,"status":status,"reason":reason})).await.unwrap();
            assert_eq!(tokio::time::timeout(Duration::from_secs(3),updates.recv()).await.unwrap().unwrap().unwrap(),expected);
            assert_eq!(read_command_status(&doc,&id).unwrap(),expected);
            let restored=SessionDoc::init("fake-chat").unwrap();
            restored.doc().import(&doc.export_snapshot().unwrap()).unwrap();
            assert_eq!(read_command_status(&restored,&id).unwrap(),expected);
            let mut reattached=watch_command_doc(doc.clone(),id.clone(),());
            assert_eq!(reattached.recv().await.unwrap().unwrap(),expected);
        }
        assert!(read_command_status(&doc,&derive_id("unknown")).is_err());
    }
}
