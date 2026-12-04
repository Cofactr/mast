use mast_rpc::{methods, RpcClient, RpcError};
use serde_json::Value;
use std::sync::Arc;
use mast_rpc::RpcSubscription;
use mast_proto::{AgentAccountsSnapshot, ManagedAccountsSnapshot, Chat, Device, Session, Space, WorkOutlineSnapshot};
use tokio::sync::{broadcast, Mutex, RwLock, Semaphore};
use std::collections::{HashMap, HashSet};
use futures::{stream, StreamExt};

pub mod mapping;
mod workflow;
pub mod contract;
pub mod links;
pub mod actions;
pub mod chat_titles;
pub mod deltas;
pub mod recent;
mod review;
pub mod artifacts;
pub mod search;
pub mod checkouts;

// EngineReady is the startup barrier. The remaining methods supply read-only
// snapshot, transcript, PR and account data to the bridge.
const ALLOWED_METHODS: &[&str] = &[
    methods::ENGINE_INFO, methods::ENGINE_READY, methods::WATCH_SPACES,
    methods::WATCH_CHATS, methods::WATCH_DEVICES, methods::WATCH_DOC_MESSAGES, methods::WATCH_WORK_OUTLINE,
    methods::WATCH_QUEUE, methods::READ_ATTACHMENT_CHUNK,
    methods::PR_STATUS, methods::WATCH_TRACKER_PR_CACHE, methods::LIST_AGENT_ACCOUNTS,
    methods::LIST_MANAGED_ACCOUNTS,
    methods::LIST_MODELS, methods::LIST_HARNESSES,
    methods::VALIDATE_EXECUTION_CONFIGURATION,
    methods::LIST_INTERRUPTED_RUNS,
    // Session state is the authoritative live source for agent status.
    methods::WATCH_SESSIONS,
    // AuthStatus is a read-only stream used to compute the workspace locator.
    methods::AUTH_STATUS,
    // Resolve a chat's available checkouts and ref targets without changing them.
    methods::LIST_CHAT_DIFF_CHECKOUTS, methods::LIST_CHAT_REF_DIFF_CANDIDATES,
    methods::WATCH_CHAT_DIFF_TARGETS,
    // Capture a comparison and retrieve a single file's patch on demand.
    methods::GET_CHECKOUT_DIFF, methods::GET_CHECKOUT_FILE_DIFF_TEXT,
    // Read review marks, drafts, posted reviews, and GitHub review threads.
    methods::GET_DIFF_REVIEW_STATE, methods::GET_REVIEW_DRAFTS,
    methods::GET_POSTED_REVIEWS, methods::GET_REVIEW_THREADS,
    // Discover linked artifacts and read their content.
    methods::WATCH_ARTIFACTS, methods::ARTIFACT_CONTENT,
    methods::SEARCH_WORKSPACE_FILES, methods::SEARCH_WORKSPACE_CONTENT,
    methods::QUERY_WORKSPACE_SYMBOLS, methods::SEARCH_GIT_HISTORY, methods::WATCH_WORKSPACE_SEARCH_FILES,
    methods::WATCH_CHECKOUT_DIFFS, methods::WATCH_WORKSPACE_GIT_STATUS, methods::WATCH_CHECKOUT_CHANGE_REQUEST,
    methods::PLAN_CHAT_WORKSPACE, methods::PLAN_CHAT_CLOSEOUT,
];

pub fn validate_method(method: &str) -> Result<(), RpcError> {
    if ALLOWED_METHODS.contains(&method) { Ok(()) } else { Err(RpcError::Failed(format!("method not allowed: {method}"))) }
}

pub async fn call(client: &RpcClient, method: &str, params: Value) -> Result<Value, RpcError> {
    validate_method(method)?;
    validate_read_params(method, &params)?;
    client.call(method, params).await
}

/// Work Outline retries transient transport failures with the same parameters
/// (crates/ui/src/work_outline/actions.rs `call_with_retry`).
async fn call_outline(client:&RpcClient,method:&str,params:Value) -> Result<Value,RpcError> {
    call_outline_with(params,|params|client.call(method,params)).await
}
async fn call_outline_with<F,Fut>(params:Value,mut call:F) -> Result<Value,RpcError>
where F:FnMut(Value)->Fut,Fut:std::future::Future<Output=Result<Value,RpcError>> {
    for attempt in 0..4 {
        if attempt>0 {tokio::time::sleep(std::time::Duration::from_millis(250u64 << (attempt-1))).await;}
        match call(params.clone()).await {
            Err(error @ (RpcError::Transport(_) | RpcError::Closed)) if attempt<3 => {let _=error;},
            result=>return result,
        }
    }
    unreachable!()
}

fn validate_read_params(method: &str, params: &Value) -> Result<(), RpcError> {
    // Without this flag the engine may persist inherited branch marks for a PR.
    if method == methods::GET_DIFF_REVIEW_STATE && params.get("readOnly").and_then(Value::as_bool) != Some(true) {
        return Err(RpcError::Failed("GetDiffReviewState requires readOnly: true".into()));
    }
    Ok(())
}

pub async fn subscribe(client: &RpcClient, method: &str, params: Value) -> Result<RpcSubscription, RpcError> {
    validate_method(method)?;
    validate_read_params(method, &params)?;
    client.subscribe_checked(method, params).await
}

pub async fn connect() -> Result<Arc<RpcClient>, RpcError> {
    let port = std::env::var("MAST_IPC_PORT").ok().and_then(|v| v.parse::<u16>().ok()).unwrap_or(27654);
    connect_url(&format!("ws://127.0.0.1:{port}")).await
}

pub async fn connect_url(url: &str) -> Result<Arc<RpcClient>, RpcError> {
    let client = Arc::new(mast_rpc::connect_ws(url).await?);
    let info = call(&client, methods::ENGINE_INFO, serde_json::json!({})).await?;
    let info: mast_proto::EngineInfo = serde_json::from_value(info).map_err(|e|RpcError::Failed(format!("invalid engine identity: {e}")))?;
    if info.device_id.is_empty() { return Err(RpcError::Failed("empty engine identity".into())); }
    match call(&client, methods::ENGINE_READY, serde_json::json!({})).await {
        Ok(_) => {},
        Err(RpcError::UnknownMethod(method)) if method == methods::ENGINE_READY => {},
        Err(error) => return Err(error),
    }
    Ok(client)
}

#[derive(Default)]
struct State {
    spaces: Vec<Space>, chats: Vec<Chat>, devices: Vec<Device>, sessions: Vec<Session>,
    outlines: HashMap<String, WorkOutlineSnapshot>, accounts: AgentAccountsSnapshot, managed: ManagedAccountsSnapshot,
    recovering: HashSet<String>, offline: bool,
    locator: Option<String>,
    spaces_loaded: bool, chats_loaded: bool, sessions_loaded: bool,
    prompt_titles:HashMap<String,(Option<String>,Option<i64>)>, prompt_requests:HashSet<String>,
    interrupting:HashSet<String>,
    answered_inputs:HashMap<String,std::time::Instant>,
    completion_conflicts:HashMap<String,String>,
    queue_edit_leases:HashMap<String,actions::QueueEditLease>,
    request_revisions:HashMap<String,HashMap<String,u64>>,
    recent:Vec<Value>,
    workflow_frames:HashMap<String,Value>,
}
impl State {
    fn set_outline(&mut self,id:String,outline:WorkOutlineSnapshot,revisions:HashMap<String,u64>,frame:Value) {
        self.workflow_frames.insert(id.clone(),frame);
        if let Some(previous)=self.outlines.get(&id) {self.recent.extend(recent::item_transitions(previous,&outline,recent::now()));}
        self.outlines.insert(id.clone(),outline);self.request_revisions.insert(id,revisions);
        if self.recent.len()>400 {self.recent.drain(..self.recent.len()-200);}
    }
}

const EXPECTED_REVISION_CAPABILITY:&str = "work-outline-resolve-expected-revision-v1";
const MAST_NEXT_VIA_CAPABILITY:&str = "work-outline-via-mast-next-v1";
const STALE_REQUEST:&str = "This request changed. Look again in Mast.";

fn request_revisions(frame:&Value) -> HashMap<String,u64> {
    frame.get("userActionRequests").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|request|Some((request.get("id")?.as_str()?.to_owned(),request.get("revision")?.as_u64()?))).collect()
}
fn decision_revision(request:&mast_proto::UserActionRequestView, engine_revision:Option<u64>) -> Result<String,serde_json::Error> {
    let fingerprint=actions::request_revision(request)?;
    Ok(match engine_revision {Some(value)=>format!("{fingerprint}:{value}"),None=>fingerprint})
}

pub struct Bridge {
    client: RwLock<Arc<RpcClient>>, state: Arc<RwLock<State>>, updates: broadcast::Sender<Value>,
    engine_url: String,
    policy: Mutex<actions::WritePolicy>,
    title_reads: Arc<Semaphore>,
    published: Mutex<deltas::Published>,
    composer_defaults:Option<std::path::PathBuf>,
}

impl Bridge {
    pub async fn start(client: Arc<RpcClient>) -> Result<Arc<Self>, RpcError> {
        let port = std::env::var("MAST_IPC_PORT").ok().and_then(|v| v.parse::<u16>().ok()).unwrap_or(27654);
        Self::start_with_url(client, format!("ws://127.0.0.1:{port}")).await
    }

    pub async fn start_with_url(client: Arc<RpcClient>, engine_url: String) -> Result<Arc<Self>, RpcError> {
        Self::start_with_policy(client,engine_url,actions::WritePolicy::disabled(),None).await
    }

    pub async fn start_persistent(client: Arc<RpcClient>, directory: std::path::PathBuf) -> Result<Arc<Self>, RpcError> {
        let port = std::env::var("MAST_IPC_PORT").ok().and_then(|v|v.parse::<u16>().ok()).unwrap_or(27654);
        let defaults=mast_proto::env::var_os("MAST_DATA_DIR").map(std::path::PathBuf::from).or_else(||dirs::home_dir().map(|home|mast_proto::env::home_storage_dir(&home,false).0));
        Self::start_with_directories(client,format!("ws://127.0.0.1:{port}"),directory,defaults).await
    }

    pub async fn start_with_directory(client: Arc<RpcClient>, engine_url:String, directory:std::path::PathBuf) -> Result<Arc<Self>, RpcError> {
        Self::start_with_directories(client,engine_url,directory,None).await
    }

    pub async fn start_with_directories(client:Arc<RpcClient>,engine_url:String,directory:std::path::PathBuf,composer_defaults:Option<std::path::PathBuf>) -> Result<Arc<Self>,RpcError> {
        Self::start_with_policy(client,engine_url,actions::WritePolicy::load(directory),composer_defaults).await
    }

    async fn start_with_policy(client: Arc<RpcClient>, engine_url: String, policy: actions::WritePolicy,composer_defaults:Option<std::path::PathBuf>) -> Result<Arc<Self>, RpcError> {
        let info: Option<mast_proto::EngineInfo> = call(&client, methods::ENGINE_INFO, serde_json::json!({})).await.ok().and_then(|v|serde_json::from_value(v).ok());
        let locator = info.as_ref().and_then(|info|links::workspace_locator(info,None));
        let accounts = call(&client, methods::LIST_AGENT_ACCOUNTS, serde_json::json!({"forceUsage":false})).await
            .ok().and_then(|v|serde_json::from_value(v).ok()).unwrap_or_default();
        let managed = call(&client, methods::LIST_MANAGED_ACCOUNTS, serde_json::json!({"forceUsage":false})).await
            .ok().and_then(|v|serde_json::from_value(v).ok()).unwrap_or_default();
        let (updates, _) = broadcast::channel(32);
        let bridge = Arc::new(Self {client:RwLock::new(client), engine_url, policy:Mutex::new(policy),composer_defaults, title_reads:Arc::new(Semaphore::new(2)), published:Mutex::new(deltas::Published::default()), state:Arc::new(RwLock::new(State {accounts,managed,locator,..State::default()})), updates});
        for method in [methods::WATCH_SPACES, methods::WATCH_CHATS, methods::WATCH_DEVICES, methods::WATCH_SESSIONS] {
            let bridge = bridge.clone();
            tokio::spawn(async move {
                let client = bridge.client.read().await.clone();
                let stream = match subscribe(&client, method, serde_json::json!({})).await {
                    Ok(stream)=>Some(stream),
                    Err(RpcError::UnknownMethod(_))=>None,
                    Err(_)=>bridge.resubscribe(method,serde_json::json!({})).await,
                };
                if let Some(stream)=stream {bridge.watch(method,stream).await;}
            });
        }
        let auth_bridge = bridge.clone();
        tokio::spawn(async move { auth_bridge.watch_auth().await; });
        Ok(bridge)
    }

    pub async fn snapshot(&self) -> Value {
        let read_only = self.policy.lock().await.read_only();
        let state = self.state.read().await;
        let mut snapshot = mapping::map_snapshot(&state.spaces, &state.outlines.values().cloned().collect::<Vec<_>>(), &state.chats, &state.sessions, &state.accounts, &state.managed, state.locator.as_deref());
        workflow::apply_workflows(&mut snapshot, &state.workflow_frames);
        if let Some(decisions)=snapshot["decisions"].as_array_mut() {for decision in decisions {
            if let Some(id)=decision["id"].as_str() && let Some(revision)=state.request_revisions.values().find_map(|r|r.get(id)) {
                decision["revision"]=serde_json::json!(format!("{}:{revision}",decision["revision"].as_str().unwrap_or_default()));
            }
        }}
        let untitled:HashSet<_> = state.chats.iter().filter(|c|c.title.as_deref().is_none_or(|t|t.trim().is_empty())).map(|c|c.id.as_str()).collect();
        if let Some(chats)=snapshot["chats"].as_array_mut() {for chat in chats {if let Some(id)=chat["id"].as_str().map(str::to_owned) && untitled.contains(id.as_str()) && let Some((Some(title),_))=state.prompt_titles.get(&id) {chat["displayTitle"]=serde_json::json!(title);}}}
        snapshot["connection"] = serde_json::json!(if state.recovering.is_empty() {"connected"} else if state.offline {"offline"} else {"reconnecting"});
        let mut loading = Vec::new();
        if !state.spaces_loaded {loading.push("spaces".to_string());}
        if !state.chats_loaded {loading.push("chats".to_string());}
        if !state.sessions_loaded {loading.push("sessions".to_string());}
        let mut outlines:Vec<_> = state.spaces.iter().filter(|s|!state.outlines.contains_key(&s.id)).map(|s|format!("outline:{}",s.id)).collect();
        outlines.sort(); loading.extend(outlines);
        snapshot["ready"] = serde_json::json!(loading.is_empty());
        snapshot["loading"] = serde_json::json!(loading);
        snapshot["readOnly"] = serde_json::json!(read_only);
        snapshot["recent"] = serde_json::json!(recent::snapshot(&state.outlines.values().cloned().collect::<Vec<_>>(),&state.recent,recent::now(),state.locator.as_deref()));
        // Validate the wire shape at the bridge boundary.
        let typed: contract::Snapshot = serde_json::from_value(snapshot).expect("mapped snapshot matches bridge contract");
        serde_json::to_value(typed).expect("bridge snapshot is serializable")
    }

    pub fn updates(&self) -> broadcast::Receiver<Value> { self.updates.subscribe() }

    pub async fn set_read_only(&self, value:bool) -> Result<(),String> {
        let mut policy=self.policy.lock().await;
        let directory=policy.directory().map(std::path::Path::to_owned);
        let _lock=match directory {Some(directory)=>Some(tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?),None=>None};
        policy.set_read_only(value).map_err(|e|e.to_string())?;
        drop(policy);
        drop(_lock);
        self.publish().await;
        Ok(())
    }

    /// Attachment staging and dispatch mirror `stage_send_attachments` and
    /// `queue_send` in crates/ui/src/composer/send.rs.
    pub async fn send_message(&self,chat_id:&str,text:&str,message_id:&str,attachments:Vec<actions::ComposerAttachment>) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;
        policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let text=text.trim();
        if chat_id.is_empty() || message_id.is_empty() {return Err("Invalid chat or message ID.".into())}
        if text.is_empty() && attachments.is_empty() {return Err("Enter a message.".into())}
        let mut upload_ids=HashSet::new();
        for attachment in &attachments {
            if !upload_ids.insert(&attachment.upload_id) {return Err("Attachment upload IDs must be unique.".into())}
            actions::attachment_upload_payloads(&attachment.upload_id,&attachment.file_name,&attachment.data,None)?;
        }
        let (chat,devices,busy)={let state=self.state.read().await;
            if !state.chats_loaded || !state.sessions_loaded {return Err("Chat state is still loading.".into())}
            let chat=state.chats.iter().find(|c|c.id==chat_id && !c.archived).cloned().ok_or("Chat is unavailable.")?;
            let busy=state.sessions.iter().find(|s|s.chat_id==chat_id).is_some_and(|s|matches!(s.status,mast_proto::SessionStatus::Working|mast_proto::SessionStatus::AwaitingInput));
            (chat,state.devices.clone(),busy)
        };
        let client=self.client.read().await.clone();
        let info:mast_proto::EngineInfo=serde_json::from_value(call(&client,methods::ENGINE_INFO,serde_json::json!({})).await.map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        let transport=actions::composer_transport(&info,&devices,&chat,busy,!attachments.is_empty())?;
        let mut request=if busy {
            // The queued-message envelope does not carry a Run request.
            mast_proto::RunRequest {prompt:text.into(),harness:None,model:None,reasoning:None,model_options:Default::default(),cwd:String::new(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false,resume:None,attachments:vec![],worktree:None,instructions:None}
        } else {
            let mut harness_params=serde_json::json!({});
            if info.device_id!=chat.device_id {harness_params["targetDeviceId"]=serde_json::json!(chat.device_id);}
            let harnesses=tokio::time::timeout(std::time::Duration::from_secs(2),call(&client,methods::LIST_HARNESSES,harness_params)).await.ok().and_then(Result::ok).filter(Value::is_array);
            let remembered=if chat.config.is_none() {actions::read_composer_harness(self.composer_defaults.as_deref())} else {None};
            let allow_mock=mast_proto::env::var("MAST_HARNESS").ok().as_deref().map(str::trim)==Some("mock");
            let harness=chat.config.as_ref().map(|config|config.harness).or_else(||actions::composer_harness(remembered,harnesses.as_ref(),allow_mock));
            if chat.config.is_none() && harness.is_none() && harnesses.is_some() {return Err("No agents are available on this device.".into())}
            if let Some(harness)=harness {
                let mut model_params=serde_json::json!({"harness":harness,"force":false});
                if info.device_id!=chat.device_id {model_params["targetDeviceId"]=serde_json::json!(chat.device_id);}
                let models:Option<Vec<mast_proto::Model>>=tokio::time::timeout(std::time::Duration::from_secs(2),call(&client,methods::LIST_MODELS,model_params)).await.ok().and_then(Result::ok).and_then(|v|serde_json::from_value(v).ok());
                let harness_name=serde_json::to_value(harness).map_err(|e|e.to_string())?;
                let ladder:Option<Vec<mast_proto::ReasoningLevel>>=harnesses.as_ref().and_then(|value|value.as_array()?.iter().find(|row|row.get("id")==Some(&harness_name)).and_then(|row|row.get("reasoningLevels")).cloned()).and_then(|value|serde_json::from_value(value).ok());
                let mut resolved_chat=chat.clone();
                if resolved_chat.config.is_none() {resolved_chat.config=Some(mast_proto::ChatConfig {harness,model:None,reasoning:None,model_options:Default::default(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false});}
                actions::composer_run_request(text,&resolved_chat,models.as_deref(),ladder.as_deref())?
            } else {
                mast_proto::RunRequest {prompt:text.into(),harness:None,model:None,reasoning:None,model_options:Default::default(),cwd:chat.cwd.clone().unwrap_or_else(||".".into()),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false,resume:None,attachments:vec![],worktree:None,instructions:None}
            }
        };
        let mut paths=Vec::new();let mut transfers=Vec::new();
        for attachment in &attachments {
            let target=if transport.queued_attachments {None} else {transport.target_device_id.as_deref()};
            let path=actions::upload_composer_attachment(&client,&mut policy,attachment,target).await.map_err(|_|if transport.queued_attachments {"Couldn't stage the attachment locally."} else {"Couldn't upload the attachment — the device may be offline."}.to_owned())?;
            if transport.queued_attachments {
                paths.push(format!("pending://{}/{}",attachment.upload_id,attachment.file_name));
                transfers.push(actions::AttachmentTransfer {upload_id:attachment.upload_id.clone(),file_name:attachment.file_name.clone()});
            } else {paths.push(path);}
        }
        request.prompt=actions::composer_attachment_text(text,&paths);request.attachments=paths.clone();
        let send=actions::ComposerSend {chat_id:chat_id.to_owned(),message_id:message_id.to_owned(),text:text.to_owned(),attachments:paths,request,transfers,busy:transport.queue,clean_queue_attachment_text:transport.clean_queue_attachment_text};
        let status=actions::dispatch_composer_send(&client,&mut policy,send).await?;
        Ok(serde_json::json!({"status":status}))
    }

    /// GPUI's `interrupt_params` and `interrupt_chat` in
    /// crates/ui/src/composer.rs send a QueueCommand without a command ID.
    pub async fn interrupt_chat(&self,chat_id:&str) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;
        policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let intent={let state=self.state.read().await;
            if state.interrupting.contains(chat_id) {return Ok(serde_json::json!({"status":"stopped"}))}
            let session=state.sessions.iter().find(|s|s.chat_id==chat_id && matches!(s.status,mast_proto::SessionStatus::Working|mast_proto::SessionStatus::AwaitingInput)).ok_or("The chat is not running.")?;
            format!("interrupt:{}:{}",chat_id,session.started_at.unwrap_or(session.updated_at))
        };
        if !policy.confirm(chat_id,&intent,true) {return Ok(serde_json::json!({"status":"confirmationRequired"}))}
        policy.audit(&serde_json::json!({"event":"interruptAttempt","chatId":chat_id})).map_err(|e|e.to_string())?;
        let client=self.client.read().await.clone();
        client.call(actions::write_method(actions::WriteOperation::Interrupt,false),serde_json::json!({"chatId":chat_id,"command":{"kind":"interrupt"}})).await.map_err(|e|format!("Stop failed: {e}"))?;
        self.state.write().await.interrupting.insert(chat_id.into());
        policy.audit(&serde_json::json!({"event":"interruptSent","chatId":chat_id})).map_err(|e|format!("Stop was sent but audit failed: {e}"))?;
        Ok(serde_json::json!({"status":"stopped"}))
    }

    /// GPUI exposes retry for the latest eligible error and dispatches this
    /// payload in crates/ui/src/shell/right_surfaces.rs `on_transcript_event`.
    pub async fn retry_errored_turn(&self,chat_id:&str,error_entry_id:&str) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let device={let state=self.state.read().await;
            if !state.sessions.iter().any(|session|session.chat_id==chat_id && session.status==mast_proto::SessionStatus::Errored) {return Err("The chat is not in an errored state.".into())}
            state.chats.iter().find(|chat|chat.id==chat_id && !chat.archived).map(|chat|chat.device_id.clone()).ok_or("Chat is unavailable.")?
        };
        let transcript=tokio::time::timeout(std::time::Duration::from_secs(5),self.transcript(chat_id)).await.map_err(|_|"Timed out reading the chat.".to_string())?.map_err(|e|e.to_string())?;
        let messages:Vec<mast_doc::SessionMessageEntry>=serde_json::from_value(transcript["messages"].clone()).map_err(|e|e.to_string())?;
        let latest=messages.iter().rev().find(|entry|entry.role==mast_doc::MessageRole::User || entry.parts.iter().any(|part|matches!(part,mast_doc::MessagePart::Error {..})));
        let error=latest.filter(|entry|entry.id==error_entry_id && entry.role!=mast_doc::MessageRole::User).and_then(|entry|entry.parts.iter().rev().find_map(|part|match part {mast_doc::MessagePart::Error {message,..}=>Some(message),_=>None})).ok_or("The error is no longer retryable.")?;
        if !actions::retryable_turn_error(error) {return Err("This error cannot be retried here.".into())}
        policy.audit(&serde_json::json!({"event":"retryErroredTurnAttempt","chatId":chat_id,"errorEntryId":error_entry_id})).map_err(|e|e.to_string())?;
        let client=self.client.read().await.clone();
        let value=client.call(actions::write_method(actions::WriteOperation::RetryErroredTurn,false),serde_json::json!({"chatId":chat_id,"errorEntryId":error_entry_id,"targetDeviceId":device})).await.map_err(|e|format!("Retry failed: {e}"))?;
        let retried=value.get("retried").and_then(Value::as_bool).ok_or("Retry returned an invalid result.")?;
        policy.audit(&serde_json::json!({"event":"retryErroredTurnResult","chatId":chat_id,"errorEntryId":error_entry_id,"retried":retried})).map_err(|e|format!("Retry completed but audit failed: {e}"))?;
        Ok(serde_json::json!({"retried":retried}))
    }

    /// Mirrors crates/ui/src/shell/running_ui.rs `refresh_interrupted`.
    pub async fn interrupted_runs(&self) -> Result<Vec<mast_proto::InterruptedRun>,String> {
        let client=self.client.read().await.clone();
        let value=call(&client,methods::LIST_INTERRUPTED_RUNS,serde_json::json!({})).await.map_err(|e|e.to_string())?;
        serde_json::from_value(value).map_err(|e|e.to_string())
    }

    /// The running-chats controls call these one chat at a time, as in
    /// crates/ui/src/shell/running_ui.rs `handle_interrupted`.
    pub async fn interrupted_run_action(&self,chat_id:&str,resume:bool) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let runs=self.interrupted_runs().await?;
        let run=runs.iter().find(|run|run.chat_id==chat_id).ok_or("The interrupted run is unavailable.")?;
        if resume && run.outcome==mast_proto::InterruptedOutcome::Resumed {return Err("This run has already resumed.".into())}
        let operation=if resume {actions::WriteOperation::ResumeInterruptedRun} else {actions::WriteOperation::DismissInterruptedRun};
        policy.audit(&serde_json::json!({"event":"interruptedRunAttempt","chatId":chat_id,"action":if resume {"resume"} else {"dismiss"}})).map_err(|e|e.to_string())?;
        let client=self.client.read().await.clone();
        let value=client.call(actions::write_method(operation,false),serde_json::json!({"chatId":chat_id})).await.map_err(|e|e.to_string())?;
        if resume && value.get("resumed").and_then(Value::as_bool).is_none() {return Err("Resume returned an invalid result.".into())}
        policy.audit(&serde_json::json!({"event":"interruptedRunResult","chatId":chat_id,"action":if resume {"resume"} else {"dismiss"}})).map_err(|e|format!("Action completed but audit failed: {e}"))?;
        Ok(if resume {value} else {serde_json::json!({})})
    }

    /// Mirrors the last-assistant-entry selection and RespondInput command in
    /// crates/ui/src/composer/question_wizard.rs `wizard_finish`.
    pub async fn respond_to_input(&self,chat_id:&str,request_id:&str,answers:Vec<mast_proto::UserInputAnswer>) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;
        policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let key=format!("{chat_id}\0{request_id}");
        {let state=self.state.read().await;
            if !state.chats.iter().any(|c|c.id==chat_id && !c.archived) {return Err("Chat is unavailable.".into())}
            if state.answered_inputs.get(&key).is_some_and(|at|at.elapsed()<std::time::Duration::from_secs(2)) {return Ok(serde_json::json!({"status":"sent"}))}
        }
        let transcript=tokio::time::timeout(std::time::Duration::from_secs(5),self.transcript(chat_id)).await.map_err(|_|"Timed out reading the chat.".to_string())?.map_err(|e|e.to_string())?;
        let messages:Vec<mast_doc::SessionMessageEntry>=serde_json::from_value(transcript["messages"].clone()).map_err(|e|e.to_string())?;
        let pending=messages.iter().rev().find(|entry|entry.role==mast_doc::MessageRole::Assistant).and_then(|entry|entry.parts.iter().find_map(|part|match part {mast_doc::MessagePart::Input {request_id,questions,resolved:false,..}=>Some((request_id,questions)),_=>None})).ok_or("The question is no longer available.")?;
        if pending.0!=request_id {return Err("The question changed. Review it again.".into())}
        let command=mast_doc::SessionCommandPayload::RespondInput {request_id:request_id.into(),answers};
        let params=serde_json::json!({"chatId":chat_id,"command":serde_json::to_value(command).map_err(|e|e.to_string())?});
        policy.audit(&serde_json::json!({"event":"inputAnswerAttempt","chatId":chat_id,"requestId":request_id})).map_err(|e|e.to_string())?;
        let client=self.client.read().await.clone();client.call(actions::write_method(actions::WriteOperation::RespondInput,false),params).await.map_err(|e|format!("Answer failed: {e}"))?;
        {let mut state=self.state.write().await;state.answered_inputs.retain(|_,at|at.elapsed()<std::time::Duration::from_secs(2));state.answered_inputs.insert(key,std::time::Instant::now());}
        policy.audit(&serde_json::json!({"event":"inputAnswerSent","chatId":chat_id,"requestId":request_id})).map_err(|e|format!("Answer was sent but audit failed: {e}"))?;
        Ok(serde_json::json!({"status":"sent"}))
    }

    /// Catalog reads use the picker calls in crates/ui/src/pickers.rs
    /// `load_harnesses` and `ensure_models`.
    pub async fn harnesses(&self,target:Option<&str>) -> Result<Value,String> {
        let mut params=serde_json::json!({});if let Some(target)=target {params["targetDeviceId"]=serde_json::json!(target);}
        let client=self.client.read().await.clone();call(&client,methods::LIST_HARNESSES,params).await.map_err(|e|e.to_string())
    }
    pub async fn models(&self,harness:mast_proto::HarnessId,target:Option<&str>) -> Result<Value,String> {
        let mut params=serde_json::json!({"harness":harness,"force":false});if let Some(target)=target {params["targetDeviceId"]=serde_json::json!(target);}
        let client=self.client.read().await.clone();call(&client,methods::LIST_MODELS,params).await.map_err(|e|e.to_string())
    }

    /// GPUI validates, then constructs this exact launch in
    /// crates/ui/src/shell/start_chat_ui.rs `submit_start_chat`.
    pub async fn start_chat(&self,item_id:&str,prompt:&str,config:mast_proto::ChatConfig,worktree:Option<mast_proto::WorktreeChoice>,operation_id:&str,account_id:Option<String>) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let prompt=prompt.trim();if prompt.is_empty() {return Err("Write what the agent should do".into())}
        if config.sandbox!=mast_proto::SandboxLevel::WorkspaceWrite {return Err("Invalid chat sandbox.".into())}
        if operation_id.is_empty() || operation_id.len()>64 {return Err("Invalid operation ID.".into())}
        let worktree=match worktree {Some(mast_proto::WorktreeChoice::CreateNew {name})=>{let name=name.trim();if name.is_empty(){return Err("Name the new worktree".into())}Some(mast_proto::WorktreeChoice::CreateNew {name:name.into()})},other=>other};
        let client=self.client.read().await.clone();
        let validation=mast_proto::ValidateExecutionConfigurationParams {scope:Some(mast_proto::ExecutionScope::WorkItem {work_item_id:item_id.into()}),..Default::default()};
        let value=call_outline(&client,methods::VALIDATE_EXECUTION_CONFIGURATION,serde_json::to_value(validation).map_err(|e|e.to_string())?).await.map_err(|e|e.to_string())?;
        let validation:mast_proto::ValidateExecutionConfigurationReply=serde_json::from_value(value).map_err(|e|e.to_string())?;
        if !validation.ok {return Err("Fix the execution configuration first.".into())}
        let params=mast_proto::CreateChatForWorkItemParams {work_item_id:item_id.into(),initial_prompt:mast_proto::WorkItemPrompt {text:prompt.into(),attachments:vec![]},config:Some(config),execution_override:None,worktree_choice:worktree,operation_id:operation_id.into(),parent_chat_id:None,target_device_id:None,account_id};
        policy.audit(&serde_json::json!({"event":"startChatAttempt","itemId":item_id,"operationId":operation_id})).map_err(|e|e.to_string())?;
        let reply=call_outline(&client,actions::write_method(actions::WriteOperation::StartChat,false),serde_json::to_value(params).map_err(|e|e.to_string())?).await.map_err(|e|e.to_string())?;
        let decoded:mast_proto::CreateChatForWorkItemReply=serde_json::from_value(reply).map_err(|e|e.to_string())?;
        policy.audit(&serde_json::json!({"event":"startChatResult","itemId":item_id,"operationId":operation_id,"chatId":decoded.chat_id,"state":decoded.state})).map_err(|e|format!("Chat was created but audit failed: {e}"))?;
        serde_json::to_value(decoded).map_err(|e|e.to_string())
    }

    /// Item edits mirror crates/ui/src/work_outline/outline_view.rs
    /// `commit_edit`, details_user_actions.rs `send_completion`, and
    /// crates/ui/src/shell.rs `set_chat_archived`.
    pub async fn item_action(&self,command:actions::ItemCommand) -> Result<Value,String> {
        use actions::ItemCommand;
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let client=self.client.read().await.clone();
        if let ItemCommand::ArchiveChat {chat_id}=&command {
            if !self.state.read().await.chats.iter().any(|c|c.id==*chat_id && !c.archived) {return Err("Chat is unavailable.".into())}
            if !policy.confirm(&format!("archive:{chat_id}"),chat_id,true) {return Ok(serde_json::json!({"status":"confirmationRequired"}))}
            policy.audit(&serde_json::json!({"event":"archiveChatAttempt","chatId":chat_id})).map_err(|e|e.to_string())?;
            client.call(actions::write_method(actions::WriteOperation::ArchiveChat,false),serde_json::json!({"op":"setChatArchived","chatId":chat_id,"archived":true})).await.map_err(|e|e.to_string())?;
            policy.audit(&serde_json::json!({"event":"archiveChatSent","chatId":chat_id})).map_err(|e|format!("Chat was archived but audit failed: {e}"))?;
            return Ok(serde_json::json!({"status":"done"}));
        }
        let (item_id,operation_id)=match &command {ItemCommand::SetStatus {item_id,operation_id,..}|ItemCommand::Rename {item_id,operation_id,..}=>(item_id,operation_id),ItemCommand::CreateChild {parent_id,operation_id,..}=>(parent_id,operation_id),ItemCommand::ArchiveChat {..}=>unreachable!()};
        if operation_id.is_empty() || operation_id.len()>64 {return Err("Invalid operation ID.".into())}
        let item={let state=self.state.read().await;state.outlines.values().flat_map(|o|&o.items).find(|item|item.id==*item_id && item.archived_at.is_none()).cloned().ok_or("Work item is unavailable.")?};
        let operation_id=operation_id.clone();
        let conflict=self.state.read().await.completion_conflicts.get(&item.id).is_some_and(|id|id==&operation_id);
        let clean_title=|title:&str| -> Result<String,String> {let value:String=title.trim().chars().take(mast_proto::limits::MAX_TITLE_CHARS).collect();if value.is_empty(){Err("Enter a title.".into())}else{Ok(value)}};
        let mutation=match command {
            ItemCommand::SetStatus {status,operation_id,..}=>{
                let status=match status {actions::ItemStatus::Active=>mast_proto::WorkItemStatus::Active,actions::ItemStatus::Completed=>mast_proto::WorkItemStatus::Completed};
                let has_open=item.rollup.unresolved_user_action_count>0;
                if item.status==status && !((has_open || conflict) && status==mast_proto::WorkItemStatus::Completed) {return Ok(serde_json::json!({"status":"done"}))}
                let resolve_open_requests=(has_open || conflict) && status==mast_proto::WorkItemStatus::Completed;
                if resolve_open_requests && !policy.confirm(&format!("complete:{}",item.id),&operation_id,true) {return Ok(serde_json::json!({"status":"confirmationRequired"}))}
                let operation_id=if conflict {mast_proto::derive_id(&operation_id,"complete-confirm")} else {operation_id};
                mast_proto::WorkOutlineMutation::UpdateWorkItem(mast_proto::UpdateWorkItemParams {work_item_id:item.id.clone(),changes:mast_proto::WorkItemChanges {status:Some(status),resolve_open_requests,..Default::default()},operation_id})
            },
            ItemCommand::CreateChild {title,operation_id,..}=>mast_proto::WorkOutlineMutation::CreateWorkItem(mast_proto::CreateWorkItemParams {space_id:item.space_id.clone(),parent_work_item_id:Some(item.id.clone()),placement:mast_proto::WorkOutlinePlacement::Last,title:clean_title(&title)?,description:None,status:None,operation_id}),
            ItemCommand::Rename {title,operation_id,..}=>mast_proto::WorkOutlineMutation::UpdateWorkItem(mast_proto::UpdateWorkItemParams {work_item_id:item.id.clone(),changes:mast_proto::WorkItemChanges {title:Some(clean_title(&title)?),..Default::default()},operation_id}),
            ItemCommand::ArchiveChat {..}=>unreachable!(),
        };
        let params=serde_json::to_value(mutation).map_err(|e|e.to_string())?;
        policy.audit(&serde_json::json!({"event":"itemActionAttempt","itemId":item.id,"operationId":operation_id})).map_err(|e|e.to_string())?;
        let completing=params["op"]=="updateWorkItem" && params["changes"]["status"]=="completed" && params["changes"]["resolveOpenRequests"]!=true;
        let reply=match call_outline(&client,actions::write_method(actions::WriteOperation::WorkItem,false),params).await {
            Ok(reply)=>reply,
            Err(RpcError::Failed(message)) if completing && mast_proto::WorkOutlineError::from_wire_message(&message).is_some_and(|error|error.code==mast_proto::WorkOutlineErrorCode::OpenUserActionRequests)=>{
                self.state.write().await.completion_conflicts.insert(item.id.clone(),operation_id.clone());
                policy.confirm(&format!("complete:{}",item.id),&operation_id,true);
                return Ok(serde_json::json!({"status":"confirmationRequired"}));
            },
            Err(error)=>return Err(error.to_string()),
        };
        self.state.write().await.completion_conflicts.remove(&item.id);
        policy.audit(&serde_json::json!({"event":"itemActionSent","itemId":item.id,"operationId":operation_id})).map_err(|e|format!("Item was changed but audit failed: {e}"))?;
        Ok(serde_json::json!({"status":"done","itemId":reply.get("workItemId")}))
    }

    /// Two narrowly typed writes: deliver the user's decision, then resolve its request.
    pub async fn resolve_decision(&self, decision_id:&str, option_id:&str, note:Option<&str>, revision:&str) -> Result<Value,String> {
        let mut policy=self.policy.lock().await;
        policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let operation=actions::decision_operation_id(decision_id,revision,option_id,note).map_err(|e|e.to_string())?;
        if policy.has_event("decisionResolved",&operation).map_err(|e|e.to_string())? {return Ok(serde_json::json!({"status":"resolved"}))}
        if policy.pending_reply(decision_id).map_err(|e|e.to_string())?.is_some_and(|pending|pending!=operation) {return Err("A previous decision reply was sent or may have been sent. Retry that decision or check the chat in Mast.".into())}
        let (space_id,chat_status,chat_available) = {
            let state=self.state.read().await;
            let (space,request)=state.outlines.iter().find_map(|(space,outline)|outline.user_action_requests.iter().find(|r|r.id==decision_id).map(|r|(space,r))).ok_or("Request is unavailable.")?;
            let live=state.chats.iter().any(|c|c.id==request.chat_id && !c.archived);
            let status=state.sessions.iter().find(|s|s.chat_id==request.chat_id).map(|s|s.status);
            (space.clone(),status,live)
        };
        let client=self.client.read().await.clone();
        let info:Option<mast_proto::EngineInfo>=call(&client,methods::ENGINE_INFO,serde_json::json!({})).await.ok().and_then(|v|serde_json::from_value(v).ok());
        let supports_revision=info.as_ref().is_some_and(|i|i.supports(EXPECTED_REVISION_CAPABILITY));
        let supports_via=info.as_ref().is_some_and(|i|i.supports(MAST_NEXT_VIA_CAPABILITY));
        let (request,engine_revision)=self.fresh_request(&client,&space_id,decision_id).await?;
        if !request.is_unresolved() || decision_revision(&request,engine_revision).map_err(|e|e.to_string())? != revision {return Err(STALE_REQUEST.into())}
        if supports_revision && engine_revision.is_none() {return Err("The engine did not provide a request revision.".into())}
        let intent=actions::prepare_decision(&request,option_id,note,revision)?;
        actions::validate_resolve(&intent.mutation)?;
        let system=request.origin_kind==mast_proto::UserActionOriginKind::System;
        let direct=system || (!chat_available && option_id=="dismissed");
        if !direct && (!chat_available || request.chat_id.is_empty()) {return Err("The requesting chat is unavailable.".into())}
        if !policy.confirm(decision_id,&intent.operation_id,intent.destructive) {return Ok(serde_json::json!({"status":"confirmationRequired"}))}
        policy.audit(&serde_json::json!({"event":"decisionAttempt","operationId":operation,"requestId":decision_id,"optionId":option_id,"revision":revision})).map_err(|e|e.to_string())?;
        if !direct && !policy.has_event("replySent",&operation).map_err(|e|e.to_string())? {
            let busy=matches!(chat_status,Some(mast_proto::SessionStatus::Working | mast_proto::SessionStatus::AwaitingInput));
            let method=actions::write_method(actions::WriteOperation::DeliverReply,busy);
            let params=if busy {serde_json::json!({"chatId":request.chat_id,"text":intent.message,"messageId":mast_proto::derive_id(&operation,"message"),"attachments":[],"holdForTurnEnd":true})} else {serde_json::json!({"chatId":request.chat_id,"prompt":{"text":intent.message},"operationId":operation})};
            if policy.has_event("queueSending",&operation).map_err(|e|e.to_string())? {
                return Err("A previous queue send was not confirmed. Check the chat before retrying.".into());
            }
            // An older engine may ignore messageId. Persist the uncertain state before
            // sending so a lost acknowledgement cannot cause a duplicate reply.
            if busy {policy.audit(&serde_json::json!({"event":"queueSending","operationId":operation,"requestId":decision_id})).map_err(|e|e.to_string())?;}
            policy.require_writable().map_err(str::to_owned)?;
            let mut result=client.call(method,params.clone()).await.map_err(|e|format!("Reply not confirmed: {e}"))?;
            if busy {
                let expected=mast_proto::derive_id(&operation,"message");
                if result.get("id").and_then(Value::as_str)!=Some(expected.as_str()) {return Err("Reply queue did not confirm the message ID.".into())}
            } else {
                for _ in 0..6 {if result["state"]!="queued" {break} tokio::time::sleep(std::time::Duration::from_millis(500)).await;policy.require_writable().map_err(str::to_owned)?;result=client.call(method,params.clone()).await.map_err(|e|format!("Reply not confirmed: {e}"))?;}
                if result["state"]=="rejected" {return Err("The chat rejected the reply.".into())}
                if !matches!(result["state"].as_str(),Some("queued"|"started")) {return Err("The chat did not confirm the reply.".into())}
            }
            policy.audit(&serde_json::json!({"event":"replySent","source":"mast-next","operationId":operation,"requestId":decision_id})).map_err(|e|format!("Reply was sent but audit failed: {e}"))?;
            let (latest,latest_revision)=self.fresh_request(&client,&space_id,decision_id).await?;
            if !latest.is_unresolved() || decision_revision(&latest,latest_revision).map_err(|e|e.to_string())? != revision {return Err(STALE_REQUEST.into())}
        }
        let mut params=serde_json::to_value(&intent.mutation).map_err(|e|e.to_string())?;
        if supports_via {params["via"]=serde_json::json!("mast-next");}
        if supports_revision {params["expectedRevision"]=serde_json::json!(engine_revision.expect("revision checked before reply"));}
        policy.require_writable().map_err(str::to_owned)?;
        client.call(actions::write_method(actions::WriteOperation::ResolveRequest,false),params).await.map_err(|e|match &e {
            RpcError::Failed(message) if message.starts_with("work-outline/revisionConflict:")=>STALE_REQUEST.to_owned(),
            _=>format!("Reply may have been sent, but the request could not be resolved: {e}"),
        })?;
        policy.audit(&serde_json::json!({"event":"decisionResolved","source":"mast-next","operationId":operation,"requestId":decision_id})).map_err(|e|format!("Resolution succeeded but audit failed: {e}"))?;
        Ok(serde_json::json!({"status":"resolved"}))
    }

    async fn fresh_request(&self,client:&RpcClient,space_id:&str,id:&str) -> Result<(mast_proto::UserActionRequestView,Option<u64>),String> {
        let mut stream=tokio::time::timeout(std::time::Duration::from_secs(5),subscribe(client,methods::WATCH_WORK_OUTLINE,serde_json::json!({"spaceId":space_id}))).await.map_err(|_|"Timed out reading the request.")?.map_err(|e|e.to_string())?;
        let value=tokio::time::timeout(std::time::Duration::from_secs(5),stream.recv()).await.map_err(|_|"Timed out reading the request.")?.ok_or("Request watch closed.")?;
        let revision=request_revisions(&value).get(id).copied();
        let outline:mast_proto::WorkOutlineSnapshot=serde_json::from_value(value).map_err(|e|e.to_string())?;
        outline.user_action_requests.into_iter().find(|r|r.id==id).map(|r|(r,revision)).ok_or_else(||"Request is unavailable.".into())
    }

    pub async fn transcript(&self, chat_id: &str) -> Result<Value, RpcError> {
        let client = self.client.read().await.clone();
        let mut stream = subscribe(&client, methods::WATCH_DOC_MESSAGES, serde_json::json!({"chatId":chat_id})).await?;
        let first = stream.recv().await.ok_or(RpcError::Closed)?;
        let messages = first.get("reset").and_then(Value::as_array).cloned().ok_or_else(|| RpcError::Failed("transcript did not begin with a reset".into()))?;
        Ok(serde_json::json!({"chatId":chat_id,"messages":messages,"historyPending":false}))
    }

    pub async fn watch_transcript(&self, chat_id: String) -> Result<futures::stream::BoxStream<'static, Value>, RpcError> {
        let client = self.client.read().await.clone();
        let stream = subscribe(&client, methods::WATCH_DOC_MESSAGES, serde_json::json!({"chatId":chat_id,"openingTail":true})).await?;
        Ok(stream::unfold((stream,Vec::new(),chat_id), |(mut stream,mut messages,chat_id)| async move {
            loop {
                let value = stream.recv().await?;
                let pending = value.get("historyPending").and_then(Value::as_bool).unwrap_or(false);
                let update: mast_doc::TranscriptUpdate = serde_json::from_value(value).ok()?;
                mast_doc::apply_transcript_frame(&mut messages,update.frame).ok()?;
                let result = serde_json::json!({"chatId":chat_id,"messages":messages,"historyPending":pending});
                return Some((result,(stream,messages,chat_id)));
            }
        }).boxed())
    }

    /// The queue watch receives whole-list frames and backs off after a lost
    /// stream, like crates/ui/src/state/watch_tasks.rs `spawn_queue_watch`.
    pub fn watch_queue(self:&Arc<Self>,chat_id:String) -> futures::stream::BoxStream<'static,Value> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all="camelCase")]
        struct QueueFrame {#[serde(default)] items:Vec<mast_doc::QueuedMessage>,#[serde(default)] rejected_sends:Vec<mast_proto::InstructionRejectedSend>}
        let bridge=self.clone();
        stream::unfold((bridge,chat_id,None::<RpcSubscription>,std::time::Duration::from_secs(2)),|(bridge,chat_id,mut subscription,mut delay)| async move {
            loop {
                if subscription.is_none() {
                    let client=bridge.client.read().await.clone();
                    match subscribe(&client,methods::WATCH_QUEUE,serde_json::json!({"chatId":chat_id})).await {
                        Ok(stream)=>subscription=Some(stream),
                        Err(_)=>{tokio::time::sleep(delay).await;delay=(delay*2).min(std::time::Duration::from_secs(30));if let Ok(client)=connect_url(&bridge.engine_url).await {*bridge.client.write().await=client;}continue},
                    }
                }
                match subscription.as_mut().expect("queue subscription").recv().await {
                    Some(value)=>if let Ok(frame)=serde_json::from_value::<QueueFrame>(value) {
                        delay=std::time::Duration::from_secs(2);
                        let result=serde_json::json!({"chatId":chat_id,"items":frame.items,"rejectedSends":frame.rejected_sends});
                        return Some((result,(bridge,chat_id,subscription,delay)));
                    },
                    None=>{subscription=None;tokio::time::sleep(delay).await;delay=(delay*2).min(std::time::Duration::from_secs(30));},
                }
            }
        }).boxed()
    }

    pub async fn vitals(&self) -> Value {
        let snapshot = self.snapshot().await;
        let chats = snapshot["chats"].as_array().cloned().unwrap_or_default();
        let count = |status: &str| chats.iter().filter(|c|c["status"] == status).count();
        let mut system = sysinfo::System::new_all();
        system.refresh_memory(); system.refresh_cpu_usage();
        tokio::time::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL).await;
        system.refresh_cpu_usage();
        let disks = sysinfo::Disks::new_with_refreshed_list();
        let free = disks.list().iter().find(|d|d.mount_point() == std::path::Path::new("/")).map(|d|d.available_space());
        serde_json::json!({"working":count("working"),"waiting":count("waiting"),"idle":count("idle"),"cpuPercent":system.global_cpu_usage(),"memoryUsedBytes":system.used_memory(),"memoryTotalBytes":system.total_memory(),"diskFreeBytes":free,"accounts":snapshot["accounts"]})
    }

    async fn publish(&self) {
        let mut published=self.published.lock().await;
        let snapshot=self.snapshot().await;
        published.seq+=1;
        published.snapshot=Some(snapshot.clone());
        let _ = self.updates.send(serde_json::json!({"seq":published.seq,"snapshot":snapshot}));
    }

    async fn load_prompt_title(self:Arc<Self>, id:String, last_message_at:Option<i64>) {
        let Ok(_permit)=self.title_reads.acquire().await else {return};
        let client=self.client.read().await.clone();
        let result=tokio::time::timeout(std::time::Duration::from_secs(8),async {
            let mut stream=subscribe(&client,methods::WATCH_DOC_MESSAGES,serde_json::json!({"chatId":id})).await?;
            let frame=stream.recv().await.ok_or(RpcError::Closed)?;
            let entries:Vec<mast_doc::SessionMessageEntry>=serde_json::from_value(frame.get("reset").cloned().ok_or_else(||RpcError::Failed("transcript reset missing".into()))?).map_err(|e|RpcError::Failed(e.to_string()))?;
            Ok::<_,RpcError>(chat_titles::first_prompt(&entries))
        }).await;
        let changed={let mut state=self.state.write().await;state.prompt_requests.remove(&id);
            let still_untitled=state.chats.iter().any(|c|c.id==id && !c.archived && c.title.as_deref().is_none_or(|t|t.trim().is_empty()));
            if still_untitled {if let Ok(Ok(title))=result {state.prompt_titles.insert(id,(title,last_message_at));true}else{false}}else{false}
        };
        if changed {self.publish().await;}
    }

    async fn watch_auth(self: Arc<Self>) {
        let mut stream = {
            let client = self.client.read().await.clone();
            match subscribe(&client,methods::AUTH_STATUS,serde_json::json!({})).await {Ok(stream)=>stream,Err(_)=>return}
        };
        loop {
            while let Some(value) = stream.recv().await {
                let auth = mast_proto::view::parse_auth_state(&value);
                let client = self.client.read().await.clone();
                let info:Option<mast_proto::EngineInfo> = call(&client,methods::ENGINE_INFO,serde_json::json!({})).await.ok().and_then(|v|serde_json::from_value(v).ok());
                self.state.write().await.locator = info.as_ref().and_then(|i|links::workspace_locator(i,auth.as_ref()));
                self.publish().await;
            }
            self.state.write().await.locator = None;
            self.publish().await;
            let Some(next) = self.resubscribe(methods::AUTH_STATUS,serde_json::json!({})).await else {break};
            stream = next;
        }
    }

    async fn resubscribe(&self, method: &'static str, params: Value) -> Option<RpcSubscription> {
        let mut delay = std::time::Duration::from_secs(1);
        loop {
            tokio::time::sleep(delay).await;
            let client = self.client.read().await.clone();
            match subscribe(&client, method, params.clone()).await {
                Ok(stream) => return Some(stream),
                Err(RpcError::UnknownMethod(_)) => return None,
                Err(_) => match connect_url(&self.engine_url).await {
                    Ok(client) => { *self.client.write().await = client; self.state.write().await.offline = false; },
                    Err(_) => { self.state.write().await.offline = true; self.publish().await; },
                },
            }
            delay = (delay * 2).min(std::time::Duration::from_secs(30));
        }
    }

    async fn watch(self: Arc<Self>, method: &'static str, mut stream: RpcSubscription) {
        loop { while let Some(value) = stream.recv().await {
            { let mut state = self.state.write().await; state.recovering.remove(method); }
            match method {
                methods::WATCH_SPACES => if let Ok(spaces) = serde_json::from_value::<Vec<Space>>(value) {
                    let ids: Vec<_> = spaces.iter().map(|s|s.id.clone()).collect();
                    { let mut state = self.state.write().await; state.spaces = spaces; state.spaces_loaded = true; state.outlines.retain(|id,_|ids.contains(id)); state.request_revisions.retain(|id,_|ids.contains(id)); state.workflow_frames.retain(|id,_|ids.contains(id)); }
                    self.publish().await;
                    for id in ids {
                        let known = self.state.read().await.outlines.contains_key(&id);
                        if known { continue; }
                        let client = self.client.read().await.clone();
                        if let Ok(mut outline_stream) = subscribe(&client, methods::WATCH_WORK_OUTLINE, serde_json::json!({"spaceId":id})).await {
                            if let Some((first,revisions,frame)) = outline_stream.recv().await.and_then(|v|serde_json::from_value::<WorkOutlineSnapshot>(v.clone()).ok().map(|outline|(outline,request_revisions(&v),v))) {
                                self.state.write().await.set_outline(id.clone(),first,revisions,frame);
                                let bridge = self.clone();
                                tokio::spawn(async move { loop {
                                    while let Some(value) = outline_stream.recv().await { if let Ok(outline) = serde_json::from_value(value.clone()) {bridge.state.write().await.set_outline(id.clone(),outline,request_revisions(&value),value);bridge.publish().await;} }
                                    if !bridge.state.read().await.spaces.iter().any(|s|s.id==id) { break; }
                                    let Some(next) = bridge.resubscribe(methods::WATCH_WORK_OUTLINE,serde_json::json!({"spaceId":id})).await else {break};
                                    outline_stream = next;
                                } });
                            }
                        }
                    }
                },
                methods::WATCH_CHATS => if let Ok(chats) = serde_json::from_value::<Vec<Chat>>(value) {
                    let requests={let mut state=self.state.write().await;
                        let active:HashSet<_>=chats.iter().filter(|c|!c.archived).map(|c|c.id.as_str()).collect();
                        state.prompt_titles.retain(|id,_|active.contains(id.as_str()));
                        let mut requests=Vec::new();
                        for chat in chats.iter().filter(|c|!c.archived && c.title.as_deref().is_none_or(|t|t.trim().is_empty())) {
                            let last=chat.last_message_at.map(|t|t.timestamp_millis());
                            let needs=state.prompt_titles.get(&chat.id).is_none_or(|(title,seen)|title.is_none() && *seen!=last);
                            if needs && state.prompt_requests.insert(chat.id.clone()) {requests.push((chat.id.clone(),last));}
                        }
                        state.chats=chats;state.chats_loaded=true;requests
                    };
                    for (id,last) in requests {let bridge=self.clone();tokio::spawn(async move {bridge.load_prompt_title(id,last).await;});}
                },
                methods::WATCH_DEVICES => if let Ok(devices) = serde_json::from_value::<Vec<Device>>(value) {self.state.write().await.devices=devices;},
                methods::WATCH_SESSIONS => if let Ok(sessions) = serde_json::from_value::<Vec<Session>>(value) {let mut state=self.state.write().await;
                    let events=recent::chat_transitions(&state.sessions,&sessions,&state.chats,&state.outlines.values().cloned().collect::<Vec<_>>(),state.locator.as_deref());
                    state.recent.extend(events);if state.recent.len()>400 {let remove=state.recent.len()-200;state.recent.drain(..remove);}
                    state.interrupting.retain(|id|sessions.iter().any(|s|s.chat_id==*id && matches!(s.status,mast_proto::SessionStatus::Working|mast_proto::SessionStatus::AwaitingInput)));
                    state.sessions = sessions; state.sessions_loaded=true;},
                _ => {},
            }
            self.publish().await;
        }
        self.state.write().await.recovering.insert(method.to_string());
        self.publish().await;
        let Some(next) = self.resubscribe(method, serde_json::json!({})).await else {break};
        stream = next;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn outline_transport_retries_preserve_params() {
        let calls=std::sync::Mutex::new(Vec::new());
        let result=call_outline_with(serde_json::json!({"operationId":"op-a"}),|params| {
            let mut calls=calls.lock().unwrap();calls.push(params);let attempt=calls.len();
            async move {if attempt==1 {Err(RpcError::Transport("offline".into()))} else {Ok(serde_json::json!({}))}}
        }).await.unwrap();
        assert_eq!(result,serde_json::json!({}));let calls=calls.lock().unwrap();assert_eq!(calls.len(),2);assert_eq!(calls[0],calls[1]);
    }
    #[test]
    fn denies_mutation_and_unknown_methods() {
        for method in [methods::MUTATE, methods::WORK_OUTLINE_MUTATE, methods::STOP_ENGINE, "Unknown"] {
            assert!(validate_method(method).is_err());
        }
        assert!(validate_method(methods::WATCH_CHATS).is_ok());
    }

    #[test]
    fn review_state_requires_read_only() {
        assert!(validate_read_params(methods::GET_DIFF_REVIEW_STATE, &serde_json::json!({"target":"pr:example/repo#1"})).is_err());
        assert!(validate_read_params(methods::GET_DIFF_REVIEW_STATE, &serde_json::json!({"target":"pr:example/repo#1", "readOnly":true})).is_ok());
    }
}
