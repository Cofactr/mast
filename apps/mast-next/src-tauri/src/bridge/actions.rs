//! Local write policy. This module never exposes a generic RPC method.
use std::{collections::HashMap, fs::{self, OpenOptions}, io::{self, Write}, path::{Path,PathBuf}, time::{Duration,Instant}};
use serde_json::json;
use mast_proto::{ResolveUserActionRequestParams, UserActionRequestView, WorkOutlineMutation};
use mast_proto::work_outline_user_actions::UserActionKind;
use sha2::{Digest,Sha256};

#[derive(Debug,Clone,serde::Serialize)]
#[serde(rename_all="camelCase")]
pub struct AttachmentTransfer { pub upload_id:String, pub file_name:String }

#[derive(Debug,Clone,serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct ComposerAttachment { pub upload_id:String, pub file_name:String, pub data:String }

#[derive(Debug,Clone,serde::Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct StartChatCommand {
    pub item_id:String, pub prompt:String, pub config:mast_proto::ChatConfig,
    pub worktree:Option<mast_proto::WorktreeChoice>, pub operation_id:String, pub account_id:Option<String>,
}

#[derive(Debug,Clone,serde::Deserialize)]
#[serde(rename_all="camelCase")]
pub enum ItemStatus { Active, Completed }
#[derive(Debug,Clone,serde::Deserialize)]
#[serde(tag="type",rename_all="camelCase",deny_unknown_fields)]
pub enum ItemCommand {
    #[serde(rename_all="camelCase")]
    SetStatus { item_id:String, status:ItemStatus, operation_id:String },
    #[serde(rename_all="camelCase")]
    CreateChild { parent_id:String, title:String, operation_id:String },
    #[serde(rename_all="camelCase")]
    Rename { item_id:String, title:String, operation_id:String },
    #[serde(rename_all="camelCase")]
    ArchiveChat { chat_id:String },
}

#[derive(Debug,Clone,serde::Deserialize)]
#[serde(tag="type",rename_all="camelCase",deny_unknown_fields)]
pub enum QueueCommand {
    #[serde(rename_all="camelCase")]
    Move {chat_id:String,id:String,to_index:usize},
    #[serde(rename_all="camelCase")]
    Remove {chat_id:String,id:String},
    #[serde(rename_all="camelCase")]
    SendNow {chat_id:String,id:String},
    #[serde(rename_all="camelCase")]
    SteerNow {chat_id:String,id:String},
    #[serde(rename_all="camelCase")]
    BeginEdit {chat_id:String,id:String,editor_instance_id:String},
    #[serde(rename_all="camelCase")]
    RenewEdit {chat_id:String,id:String,lease_id:String},
    #[serde(rename_all="camelCase")]
    FinishEdit {chat_id:String,id:String,lease_id:String,action:QueueEditAction,text:Option<String>},
}

#[derive(Debug,Clone,serde::Deserialize)]
#[serde(rename_all="camelCase")]
pub enum QueueEditAction { Commit, Cancel, Discard }
#[derive(Clone)]
pub(super) struct QueueEditLease { lease_id:String, base_text_hash:String, host:String, attachments:Vec<ComposerAttachment> }

/// Uploads follow the composer's bounded, three-chunk window and retry policy
/// (crates/ui/src/attachments.rs `upload_attachment`). The caller holds the
/// policy's cross-process lock throughout staging and dispatch.
pub async fn upload_composer_attachment(client:&mast_rpc::RpcClient, policy:&mut WritePolicy, attachment:&ComposerAttachment, target:Option<&str>) -> Result<String,String> {
    use futures::{stream,TryStreamExt};
    policy.require_writable().map_err(str::to_owned)?;
    let (chunks,commit)=attachment_upload_payloads(&attachment.upload_id,&attachment.file_name,&attachment.data,target)?;
    policy.audit(&json!({"event":"attachmentUploadAttempt","uploadId":attachment.upload_id,"fileName":attachment.file_name})).map_err(|e|e.to_string())?;
    let deadline=Duration::from_secs((120+15*chunks.len() as u64).min(900));
    let upload=async {
        stream::iter(chunks.into_iter().enumerate().map(Ok::<_,String>)).try_for_each_concurrent(3,|(seq,params)| async move {
            let timeout=Duration::from_secs(if seq<3 {90} else {30});
            for attempt in 0..3_u64 {
                let result=tokio::time::timeout(timeout,client.call(write_method(WriteOperation::UploadChunk,false),params.clone())).await;
                match result {
                    Ok(Ok(_))=>return Ok(()),
                    error if attempt==2=>return Err(format!("Attachment upload failed: {error:?}")),
                    _=>tokio::time::sleep(Duration::from_millis(50*(attempt+1)*(seq as u64+1))).await,
                }
            }
            unreachable!()
        }).await?;
        let result=tokio::time::timeout(Duration::from_secs(150),client.call(write_method(WriteOperation::UploadCommit,false),commit)).await.map_err(|_|"Attachment upload commit timed out.".to_string())?.map_err(|e|e.to_string())?;
        result.get("path").and_then(serde_json::Value::as_str).map(str::to_owned).ok_or_else(||"Attachment upload commit returned no path.".to_string())
    };
    let path=tokio::time::timeout(deadline,upload).await.map_err(|_|"Attachment upload timed out.".to_string())??;
    policy.audit(&json!({"event":"attachmentUploaded","uploadId":attachment.upload_id})).map_err(|e|format!("Attachment was uploaded but audit failed: {e}"))?;
    Ok(path)
}

/// GPUI gates pending attachment refs on both participating device versions
/// (crates/ui/src/composer/send.rs `prepare_send`).
pub fn queued_attachment_version(version:Option<&str>) -> bool {
    version.and_then(mast_proto::version_triple).is_some_and(|version|version >= (0,2,12))
}

/// Existing configless chats use the remembered harness if it is offered,
/// else the first offered harness (crates/ui/src/pickers.rs `effective_harness`).
pub fn composer_harness(remembered:Option<mast_proto::HarnessId>,catalog:Option<&serde_json::Value>,allow_mock:bool) -> Option<mast_proto::HarnessId> {
    let Some(catalog)=catalog.and_then(serde_json::Value::as_array) else {return remembered};
    let offered:Vec<_>=catalog.iter().filter_map(|row| {
        let id:mast_proto::HarnessId=serde_json::from_value(row.get("id")?.clone()).ok()?;
        let installed=row.get("installed").and_then(serde_json::Value::as_bool).unwrap_or(true);
        let enabled=row.get("enabled").and_then(serde_json::Value::as_bool).unwrap_or(installed && id!=mast_proto::HarnessId::Mock);
        (installed && (enabled || (allow_mock && id==mast_proto::HarnessId::Mock)) && (allow_mock || id!=mast_proto::HarnessId::Mock)).then_some(id)
    }).collect();
    remembered.filter(|id|offered.contains(id)).or_else(||offered.first().copied())
}

pub fn read_composer_harness(directory:Option<&Path>) -> Option<mast_proto::HarnessId> {
    let path=directory?.join("composer-defaults.json");
    let bytes=fs::read(path).ok()?;
    let value:serde_json::Value=serde_json::from_slice(&bytes).ok()?;
    serde_json::from_value(value.get("harness")?.clone()).ok()
}

/// The retry link excludes authentication, capability, and policy failures
/// (crates/ui/src/transcript/row_render.rs and transcript.rs).
pub fn retryable_turn_error(message:&str) -> bool {
    let lower=message.to_lowercase();
    !["capability","policy","not supported","unsupported","refused","permission denied","authentication failed","authentication_failed","not logged in","not authenticated","unauthenticated","unauthorized","invalid api key","status 401","http 401","status code: 401","status code 401"].iter().any(|phrase|lower.contains(phrase))
}

pub struct ComposerTransport { pub queue:bool, pub clean_queue_attachment_text:bool, pub queued_attachments:bool, pub target_device_id:Option<String> }

/// Capability and version gates mirror crates/ui/src/composer/send.rs
/// `prepare_send`; unknown remote hosts fall back to the legacy upload path.
pub fn composer_transport(info:&mast_proto::EngineInfo, devices:&[mast_proto::Device], chat:&mast_proto::Chat, busy:bool, has_attachments:bool) -> Result<ComposerTransport,String> {
    use mast_proto::capabilities as c;
    let host=devices.iter().find(|device|device.id==chat.device_id);
    let host_supports=|capability:&str| if chat.device_id==info.device_id {info.supports(capability)} else {host.is_some_and(|device|device.supports(capability))};
    let queue_capability=if has_attachments {c::MESSAGE_QUEUE_ATTACHMENTS_V1} else {c::MESSAGE_QUEUE_V1};
    if busy && (!info.supports(queue_capability) || !host_supports(queue_capability)) {return Err("Update the chat's engine to queue messages during a response.".into())}
    let clean_queue_attachment_text=!has_attachments || (info.supports(c::MESSAGE_QUEUE_CLEAN_ATTACHMENT_TEXT_V1) && host_supports(c::MESSAGE_QUEUE_CLEAN_ATTACHMENT_TEXT_V1));
    let remote=chat.device_id!=info.device_id;
    let local_version=devices.iter().find(|device|device.id==info.device_id).and_then(|device|device.version.as_deref());
    let host_version=host.and_then(|device|device.version.as_deref());
    let queued_attachments=!busy && has_attachments && queued_attachment_version(local_version) && (!remote || queued_attachment_version(host_version));
    Ok(ComposerTransport {queue:busy,clean_queue_attachment_text,queued_attachments,target_device_id:Some(chat.device_id.clone())})
}

/// The composer's upload chunks and commit, before dispatch. See
/// crates/ui/src/attachments.rs `upload_attachment`.
pub fn attachment_upload_payloads(upload_id:&str, file_name:&str, encoded:&str, target_device_id:Option<&str>) -> Result<(Vec<serde_json::Value>,serde_json::Value),String> {
    const CHUNK_SIZE:usize=680_000;
    if encoded.len()>32*1024*1024 || !encoded.is_ascii() || encoded.bytes().any(|b| !b.is_ascii_alphanumeric() && !b"+/=".contains(&b)) {return Err("Invalid attachment data.".into())}
    if upload_id.is_empty() || file_name.is_empty() {return Err("Invalid attachment identity.".into())}
    let mut chunks=Vec::new();
    for (seq,chunk) in encoded.as_bytes().chunks(CHUNK_SIZE).enumerate() {
        let mut params=json!({"uploadId":upload_id,"seq":seq,"data":std::str::from_utf8(chunk).expect("ASCII checked")});
        if let Some(target)=target_device_id {params["targetDeviceId"]=json!(target);}
        chunks.push(params);
    }
    if chunks.is_empty() {
        let mut params=json!({"uploadId":upload_id,"seq":0,"data":""});
        if let Some(target)=target_device_id {params["targetDeviceId"]=json!(target);}
        chunks.push(params);
    }
    let mut commit=json!({"uploadId":upload_id,"fileName":file_name});
    if let Some(target)=target_device_id {commit["targetDeviceId"]=json!(target);}
    Ok((chunks,commit))
}

/// Mirrors `with_attachments` in crates/ui/src/attachments.rs.
pub fn composer_attachment_text(text:&str, paths:&[String]) -> String {
    if paths.is_empty() {return text.to_owned()}
    let body=if text.is_empty() {"See the attached image(s)."} else {text};
    let references=paths.iter().map(|path|format!("- {path}")).collect::<Vec<_>>().join("\n");
    format!("{body}\n\nAttached images (local files — open them to view):\n{references}")
}

/// Construct the composer's wire payload after attachments have been staged.
/// See crates/ui/src/composer/send.rs `queue_send`.
pub fn composer_payload(chat_id:&str, message_id:&str, text:&str, attachments:&[String], request:mast_proto::RunRequest, transfers:Vec<AttachmentTransfer>, busy:bool, clean_queue_attachment_text:bool) -> Result<(&'static str,serde_json::Value),serde_json::Error> {
    if busy {
        let text=if !clean_queue_attachment_text {request.prompt.as_str()} else if text.trim().is_empty() && !attachments.is_empty() {"See the attached image(s)."} else {text};
        Ok((write_method(WriteOperation::SendMessage,true),json!({"chatId":chat_id,"messageId":message_id,"text":text,"attachments":attachments,"holdForTurnEnd":true})))
    } else {
        let command=mast_doc::SessionCommandPayload::Run {request,message_id:message_id.to_owned()};
        let mut params=json!({"chatId":chat_id,"command":serde_json::to_value(command)?,"commandId":message_id});
        if !transfers.is_empty() {params["transfers"]=json!(transfers);}
        Ok((write_method(WriteOperation::SendMessage,false),params))
    }
}

/// Prepared only after the caller resolves the chat's run configuration and
/// stages attachments. The dispatch matches crates/ui/src/composer/send.rs
/// `queue_send`; callers retain `message_id` for retries.
pub struct ComposerSend {
    pub chat_id:String, pub message_id:String, pub text:String,
    pub attachments:Vec<String>, pub request:mast_proto::RunRequest,
    pub transfers:Vec<AttachmentTransfer>, pub busy:bool, pub clean_queue_attachment_text:bool,
}

/// Resolve an existing chat's picker settings (crates/ui/src/pickers.rs
/// `resolved`, `selected_catalog_model`, `trait_ladder`, `offered_options`).
/// Mirrors the option-affecting parts of `normalize_model_rows` in the same
/// file and `native_million_context` in crates/harness/src/claude/catalog.rs.
fn native_million_context(id:&str) -> bool {
    let id=id.strip_suffix("[1m]").unwrap_or(id);
    ["claude-opus-5-5","claude-opus-5","claude-opus-4-8","claude-opus-4-7","claude-opus-4-6","claude-sonnet-5-5","claude-sonnet-5","claude-sonnet-4-6","claude-fable-5","claude-fable-5-1","claude-fable-5-2","claude-haiku-5-5"].contains(&id)
}
fn normalize_composer_models(harness:mast_proto::HarnessId,models:&[mast_proto::Model]) -> Vec<mast_proto::Model> {
    let has_real=models.iter().any(|model|!model.id.eq_ignore_ascii_case("default"));
    models.iter().filter_map(|model| {
        if has_real && model.id.eq_ignore_ascii_case("default") {return None}
        let mut model=model.clone();
        if let Some(base)=model.id.strip_suffix("[1m]").or_else(||model.id.strip_suffix("-1m")).map(str::to_owned) {
            if models.iter().any(|other|other.id==base) {return None}
            model.id=base;
            if !model.options.iter().any(|option|option.id=="contextWindow") {
                model.options.push(mast_proto::ModelOption {id:"contextWindow".into(),label:"Context Window".into(),choices:vec![mast_proto::ModelOptionChoice {id:"200k".into(),label:"200K".into()},mast_proto::ModelOptionChoice {id:"1m".into(),label:"1M".into()}],default_choice:"1m".into()});
            }
        }
        if harness==mast_proto::HarnessId::ClaudeCode && native_million_context(&model.id) {model.options.retain(|option|option.id!="contextWindow");}
        Some(model)
    }).collect()
}
pub fn composer_run_request(text:&str,chat:&mast_proto::Chat,models:Option<&[mast_proto::Model]>,harness_ladder:Option<&[mast_proto::ReasoningLevel]>) -> Result<mast_proto::RunRequest,String> {
    let config=chat.config.as_ref().ok_or("Chat model configuration is unavailable.")?;
    let normalized=models.map(|models|normalize_composer_models(config.harness,models));
    let selected=normalized.as_deref().and_then(|models| match config.model.as_deref() {
        Some(id)=>models.iter().find(|m|m.id==id),
        None=>models.iter().find(|m|Some(m.id.as_str())==mast_proto::HarnessId::ClaudeCode.default_model()).or_else(||models.first()),
    });
    let model=selected.map(|m|m.id.clone()).or_else(||mast_proto::resolve_model(config.harness,config.model.as_deref()));
    let mut options=config.model_options.clone();
    if let Some(selected)=selected {
        options.retain(|id,value|selected.options.iter().any(|option|option.id==*id && value.as_str().is_some_and(|value|option.choices.iter().any(|choice|choice.id==value))));
    }
    if config.harness==mast_proto::HarnessId::ClaudeCode && config.model.as_deref().is_some_and(native_million_context) {options.remove("contextWindow");}
    let reasoning=if let Some(selected)=selected {
        let ladder=if selected.reasoning_levels.is_empty() {harness_ladder.unwrap_or(&[])} else {&selected.reasoning_levels};
        config.reasoning.filter(|level|ladder.contains(level)).or_else(||[mast_proto::ReasoningLevel::High,mast_proto::ReasoningLevel::Medium].into_iter().find(|level|ladder.contains(level))).or_else(||ladder.first().copied())
    } else {config.reasoning};
    Ok(mast_proto::RunRequest {prompt:text.to_owned(),harness:Some(config.harness),model,reasoning,model_options:options,cwd:chat.cwd.clone().unwrap_or_else(||".".into()),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:config.auto_approve,resume:None,attachments:vec![],worktree:None,instructions:None})
}

pub async fn dispatch_composer_send(client:&mast_rpc::RpcClient,policy:&mut WritePolicy,send:ComposerSend) -> Result<&'static str,String> {
    policy.require_writable().map_err(str::to_owned)?;
    if send.chat_id.is_empty() || send.message_id.is_empty() {return Err("Invalid chat or message ID.".into())}
    let (method,params)=composer_payload(&send.chat_id,&send.message_id,&send.text,&send.attachments,send.request,send.transfers,send.busy,send.clean_queue_attachment_text).map_err(|e|e.to_string())?;
    policy.audit(&json!({"event":"messageSendAttempt","chatId":send.chat_id,"messageId":send.message_id,"queued":send.busy})).map_err(|e|e.to_string())?;
    let reply=if send.busy {client.call(method,params).await.map_err(|e|e.to_string())?} else {tokio::time::timeout(Duration::from_secs(30),client.call(method,params)).await.map_err(|_|"Send timed out.".to_string())?.map_err(|e|e.to_string())?};
    if send.busy && reply.get("id").and_then(serde_json::Value::as_str).is_none_or(str::is_empty) {return Err("Send failed: queue did not return an id".into())}
    policy.audit(&json!({"event":"messageSent","chatId":send.chat_id,"messageId":send.message_id,"queued":send.busy})).map_err(|e|format!("Message was sent but audit failed: {e}"))?;
    Ok(if send.busy {"queued"} else {"sent"})
}

/// The only permitted write intents. No variant accepts an RPC name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteOperation { DeliverReply, ResolveRequest, SendMessage, UploadChunk, UploadCommit, Interrupt, RespondInput, StartChat, WorkItem, ArchiveChat, RetryErroredTurn, ResumeInterruptedRun, DismissInterruptedRun, MoveQueuedMessage, RemoveQueuedMessage, SendQueuedMessageNow, SteerQueuedMessageNow, BeginQueuedMessageEdit, RenewQueuedMessageEdit, FinishQueuedMessageEdit }

pub fn write_method(operation:WriteOperation, busy:bool) -> &'static str {
    match operation {
        WriteOperation::DeliverReply if busy => mast_rpc::methods::QUEUE_MESSAGE,
        WriteOperation::DeliverReply => mast_rpc::methods::CONTINUE_CHAT_FOR_WORK_ITEM,
        WriteOperation::ResolveRequest => mast_rpc::methods::WORK_OUTLINE_MUTATE,
        WriteOperation::SendMessage if busy => mast_rpc::methods::QUEUE_MESSAGE,
        WriteOperation::SendMessage => mast_rpc::methods::QUEUE_COMMAND,
        WriteOperation::UploadChunk => mast_rpc::methods::UPLOAD_CHUNK,
        WriteOperation::UploadCommit => mast_rpc::methods::UPLOAD_COMMIT,
        WriteOperation::Interrupt => mast_rpc::methods::QUEUE_COMMAND,
        WriteOperation::RespondInput => mast_rpc::methods::QUEUE_COMMAND,
        WriteOperation::StartChat => mast_rpc::methods::CREATE_CHAT_FOR_WORK_ITEM,
        WriteOperation::WorkItem => mast_rpc::methods::WORK_OUTLINE_MUTATE,
        WriteOperation::ArchiveChat => mast_rpc::methods::MUTATE,
        WriteOperation::RetryErroredTurn => mast_rpc::methods::RETRY_ERRORED_TURN,
        WriteOperation::ResumeInterruptedRun => mast_rpc::methods::RESUME_INTERRUPTED_RUN,
        WriteOperation::DismissInterruptedRun => mast_rpc::methods::DISMISS_INTERRUPTED_RUN,
        WriteOperation::MoveQueuedMessage => mast_rpc::methods::MOVE_QUEUED_MESSAGE,
        WriteOperation::RemoveQueuedMessage => mast_rpc::methods::REMOVE_QUEUED_MESSAGE,
        WriteOperation::SendQueuedMessageNow => mast_rpc::methods::SEND_QUEUED_MESSAGE_NOW,
        WriteOperation::SteerQueuedMessageNow => mast_rpc::methods::STEER_QUEUED_MESSAGE_NOW,
        WriteOperation::BeginQueuedMessageEdit => mast_rpc::methods::BEGIN_QUEUED_MESSAGE_EDIT,
        WriteOperation::RenewQueuedMessageEdit => mast_rpc::methods::RENEW_QUEUED_MESSAGE_EDIT,
        WriteOperation::FinishQueuedMessageEdit => mast_rpc::methods::FINISH_QUEUED_MESSAGE_EDIT,
    }
}

impl super::Bridge {
    /// Queue routing, acknowledgements and payloads mirror `queue_rpc`,
    /// `move_queued`, and `remove_queued` in crates/ui/src/queue.rs.
    pub async fn queue_action(&self,command:QueueCommand) -> Result<serde_json::Value,String> {
        if matches!(command,QueueCommand::BeginEdit {..}|QueueCommand::RenewEdit {..}|QueueCommand::FinishEdit {..}) {return self.queue_edit(command).await;}
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let (chat_id,id,operation,mut params,host_required,confirm,ack)=match command {
            QueueCommand::Move {chat_id,id,to_index}=>{let params=json!({"chatId":chat_id,"id":id,"toIndex":to_index});(chat_id,id,WriteOperation::MoveQueuedMessage,params,false,false,"changed")},
            QueueCommand::Remove {chat_id,id}=>{let params=json!({"chatId":chat_id,"id":id});(chat_id,id,WriteOperation::RemoveQueuedMessage,params,true,true,"removed")},
            QueueCommand::SendNow {chat_id,id}=>{let params=json!({"chatId":chat_id,"id":id});(chat_id,id,WriteOperation::SendQueuedMessageNow,params,true,true,"sent")},
            QueueCommand::SteerNow {chat_id,id}=>{let params=json!({"chatId":chat_id,"id":id});(chat_id,id,WriteOperation::SteerQueuedMessageNow,params,true,false,"sent")},
            _=>unreachable!(),
        };
        if id.is_empty() {return Err("Queued message is unavailable.".into())}
        let (chat,devices)={let state=self.state.read().await;(state.chats.iter().find(|chat|chat.id==chat_id && !chat.archived).cloned().ok_or("Chat is unavailable.")?,state.devices.clone())};
        let client=self.client.read().await.clone();
        if host_required {
            let info:mast_proto::EngineInfo=serde_json::from_value(super::call(&client,mast_rpc::methods::ENGINE_INFO,json!({})).await.map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
            let capability=mast_proto::capabilities::MESSAGE_QUEUE_ACTIONS_V1;
            let supported=if info.device_id==chat.device_id {info.supports(capability)} else {devices.iter().find(|device|device.id==chat.device_id).is_some_and(|device|device.supports(capability))};
            if !supported {return Err("The chat host does not support queue actions".into())}
            params["targetDeviceId"]=json!(chat.device_id);
        }
        let method=write_method(operation,false);
        if !policy.confirm(&format!("queue:{chat_id}:{id}"),method,confirm) {return Ok(json!({"status":"confirmationRequired"}))}
        policy.audit(&json!({"event":"queueActionAttempt","chatId":chat_id,"messageId":id,"method":method})).map_err(|e|e.to_string())?;
        let reply=client.call(method,params).await.map_err(|e|e.to_string())?;
        let applied=reply.get(ack).and_then(serde_json::Value::as_bool)==Some(true);
        policy.audit(&json!({"event":"queueActionResult","chatId":chat_id,"messageId":id,"method":method,"applied":applied})).map_err(|e|format!("Queue action completed but audit failed: {e}"))?;
        Ok(json!({"status":"done","applied":applied}))
    }
}

pub fn request_revision(request:&UserActionRequestView) -> Result<String,serde_json::Error> {
    let bytes=serde_json::to_vec(request)?;
    Ok(format!("{:x}",Sha256::digest(bytes)))
}

pub struct DecisionIntent {
    pub operation_id:String,
    pub message:String,
    pub mutation:WorkOutlineMutation,
    pub destructive:bool,
}

pub fn decision_operation_id(request_id:&str, revision:&str, option_id:&str, note:Option<&str>) -> Result<String,serde_json::Error> {
    let input=serde_json::to_string(&(request_id,revision,option_id,note.unwrap_or("")))?;
    Ok(mast_proto::derive_id(&input,"mast-next-decision"))
}

pub fn prepare_decision(request:&UserActionRequestView, option_id:&str, note:Option<&str>, revision:&str) -> Result<DecisionIntent,String> {
    let supplied_note=note.unwrap_or("");
    if supplied_note.chars().count()>mast_proto::work_outline_user_actions::user_action_limits::MAX_NOTE_CHARS {return Err("The note is too long.".into())}
    let (outcome,message_outcome,selected,note,destructive_option) = match (request.effective_kind(),option_id) {
        (UserActionKind::Approve,"approved") => ("approved","approved",None,supplied_note.to_owned(),false),
        (UserActionKind::Approve,"declined") => ("declined","declined",None,supplied_note.to_owned(),true),
        (UserActionKind::Review,"approved") => ("approved","approved",None,supplied_note.to_owned(),false),
        (UserActionKind::Review,"changesRequested") => ("changesRequested","changesRequested",None,supplied_note.to_owned(),true),
        (UserActionKind::Choose,id) => {
            let option=request.options.iter().find(|o|o.id==id).ok_or("The option is no longer available.")?;
            let label=option.label.to_lowercase();
            let destructive=["merge","restart","stop","delete","drop","close","revert"].iter().any(|term|label.contains(term));
            ("done","chosen",Some(id.to_owned()),option.label.clone(),destructive)
        },
        (_,"dismissed") => ("dismissed","dismissed",None,supplied_note.to_owned(),true),
        (UserActionKind::Ask | UserActionKind::Handoff,"answered") if !supplied_note.trim().is_empty() => ("answered","answered",None,supplied_note.to_owned(),false),
        _ => return Err("This action is not available for the request.".into()),
    };
    let operation_id=decision_operation_id(&request.id,revision,option_id,Some(supplied_note)).map_err(|e|e.to_string())?;
    let values=match selected {Some(id)=>json!({"action":outcome,"optionId":id}),None=>json!({"action":outcome})};
    let mutation=WorkOutlineMutation::ResolveUserActionRequest(ResolveUserActionRequestParams {
        outcome:Some(outcome.into()),values:Some(values),via:Some("card".into()),user_action_request_id:request.id.clone(),note:(!note.is_empty()).then_some(note.clone()),answer:None,expected_revision:None,operation_id:mast_proto::derive_id(&operation_id,"reply-resolve"),
    });
    let label=match message_outcome {"approved"=>"Approved","declined"=>"Declined","changesRequested"=>"Changes requested","dismissed"=>"Dismissed","chosen"=>"Chosen",_=>"Answered"};
    let decision=if note.is_empty(){format!("{label} in Mast by you (request {})",request.id)}else{format!("{label} in Mast by you (request {}): {note}",request.id)};
    let message=mast_proto::user_reply_message(&request.text,&decision);
    Ok(DecisionIntent {operation_id,message,mutation,destructive:destructive_option})
}

/// Mirror the registry's user-actor provenance and value limits before delivering a reply.
pub fn validate_resolve(mutation:&WorkOutlineMutation) -> Result<(),String> {
    let WorkOutlineMutation::ResolveUserActionRequest(params)=mutation else {return Err("Only request resolution is allowed.".into())};
    if params.via.as_deref()!=Some("card") || params.answer.is_some() {return Err("Invalid resolution provenance.".into())}
    let id=&params.user_action_request_id;
    if id.is_empty() || id.len()>256 || !id.bytes().all(|b|b.is_ascii_alphanumeric() || b"_.:@/-".contains(&b)) || params.operation_id.is_empty() || params.operation_id.len()>64 {return Err("Invalid resolution identifier.".into())}
    if !matches!(params.outcome.as_deref(),Some("approved"|"declined"|"changesRequested"|"done"|"answered"|"dismissed")) {return Err("Invalid resolution outcome.".into())}
    if params.note.as_deref().is_some_and(|n|n.chars().count()>mast_proto::work_outline_user_actions::user_action_limits::MAX_NOTE_CHARS) {return Err("The note is too long.".into())}
    if params.values.as_ref().is_some_and(|v|v.to_string().len()>4000) {return Err("Resolution values are too large.".into())}
    Ok(())
}

pub struct WritePolicy { directory: Option<PathBuf>, read_only: bool, observed:Option<String>, confirmations:HashMap<String,(String,Instant)> }

impl WritePolicy {
    /// Missing, unreadable, or invalid settings always leave writes disabled.
    pub fn load(directory: PathBuf) -> Self {
        let observed = fs::read_to_string(directory.join("write-policy.json")).ok();
        let read_only = match observed.as_ref() {
            Some(text) => serde_json::from_str::<serde_json::Value>(text).ok()
                .and_then(|value|value.get("readOnly").and_then(|v|v.as_bool())).unwrap_or(true),
            None => true,
        };
        Self {directory:Some(directory),read_only,observed,confirmations:HashMap::new()}
    }
    /// Tests and unconfigured hosts stay read-only and cannot enable writes.
    pub fn disabled() -> Self { Self {directory:None,read_only:true,observed:None,confirmations:HashMap::new()} }
    fn refresh(&mut self) {
        let observed=self.directory.as_ref().and_then(|directory|fs::read_to_string(directory.join("write-policy.json")).ok());
        if observed != self.observed {
            self.read_only=observed.as_ref().and_then(|text|serde_json::from_str::<serde_json::Value>(text).ok()).and_then(|v|v.get("readOnly").and_then(|v|v.as_bool())).unwrap_or(true);
            self.observed=observed;
            self.confirmations.clear();
        }
    }
    pub fn read_only(&mut self) -> bool {self.refresh();self.read_only}
    pub fn require_writable(&mut self) -> Result<(), &'static str> {
        self.refresh();
        if self.read_only {Err("Mast Next is read-only.")} else {Ok(())}
    }
    pub fn set_read_only(&mut self, value: bool) -> io::Result<()> {
        self.refresh();
        if value == self.read_only {return Ok(())}
        let directory = self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        fs::create_dir_all(directory)?;
        self.audit(&json!({"event":"readOnlyChanged","readOnly":value,"via":"mast-next"}))?;
        let temporary = directory.join("write-policy.pending");
        let target = directory.join("write-policy.json");
        let mut file = OpenOptions::new().write(true).create(true).truncate(true).open(&temporary)?;
        let version=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(io::Error::other)?.as_nanos().to_string();
        let text=serde_json::to_string(&json!({"readOnly":value,"version":version}))?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(temporary,target)?;
        self.read_only=value;
        self.observed=Some(text);
        self.confirmations.clear();
        Ok(())
    }
    pub fn confirm(&mut self, request_id:&str, operation_id:&str, destructive:bool) -> bool {
        if !destructive {self.confirmations.remove(request_id);return true}
        let accepted=self.confirmations.get(request_id).is_some_and(|(id,at)|id==operation_id && at.elapsed()<=Duration::from_secs(60));
        if accepted {self.confirmations.remove(request_id);} else {self.confirmations.insert(request_id.into(),(operation_id.into(),Instant::now()));}
        accepted
    }
    pub fn has_event(&self, event:&str, operation_id:&str) -> io::Result<bool> {
        let directory=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        let data=match fs::read_to_string(directory.join("actions.jsonl")) {Ok(data)=>data,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(false),Err(e)=>return Err(e)};
        for line in data.lines() {
            let value:serde_json::Value=serde_json::from_str(line).map_err(|_|io::Error::other("Invalid audit record"))?;
            if value["event"]==event && value["operationId"]==operation_id {return Ok(true)}
        }
        Ok(false)
    }
    pub fn pending_reply(&self, request_id:&str) -> io::Result<Option<String>> {
        let directory=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        let data=match fs::read_to_string(directory.join("actions.jsonl")) {Ok(data)=>data,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(None),Err(e)=>return Err(e)};
        let mut pending=None;
        for line in data.lines() {
            let value:serde_json::Value=serde_json::from_str(line).map_err(|_|io::Error::other("Invalid audit record"))?;
            if value["requestId"]!=request_id {continue}
            let Some(operation)=value["operationId"].as_str() else {continue};
            match value["event"].as_str() {
                Some("queueSending"|"replySent")=>pending=Some(operation.to_owned()),
                Some("decisionResolved") if pending.as_deref()==Some(operation)=>pending=None,
                _=>{},
            }
        }
        Ok(pending)
    }
    pub fn audit(&self, entry:&serde_json::Value) -> io::Result<()> {
        let directory = self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        fs::create_dir_all(directory)?;
        let path = directory.join("actions.jsonl");
        let mut file=OpenOptions::new().create(true).append(true).open(path)?;
        let mut record=entry.clone();
        let object=record.as_object_mut().ok_or_else(||io::Error::other("Invalid audit entry"))?;
        let at=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(io::Error::other)?.as_millis();
        object.insert("at".into(),json!(at));
        object.insert("source".into(),json!("mast-next"));
        serde_json::to_writer(&mut file,&record)?;
        writeln!(file)?;
        file.sync_all()
    }
    pub fn directory(&self) -> Option<&Path> {self.directory.as_deref()}
    pub fn lock_directory(directory:&Path) -> io::Result<fs::File> {
        fs::create_dir_all(directory)?;
        let file=OpenOptions::new().read(true).write(true).create(true).truncate(false).open(directory.join("write-policy.lock"))?;
        file.lock()?;
        Ok(file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn composer_wire_payload_matches_send_path() {
        let request=mast_proto::RunRequest {prompt:"Hello".into(),harness:Some(mast_proto::HarnessId::Codex),model:Some("model-a".into()),reasoning:None,model_options:Default::default(),cwd:"/example".into(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false,resume:None,attachments:vec![],worktree:None,instructions:None};
        let (method,params)=composer_payload("chat-a","message-a","Hello",&[],request.clone(),vec![],false,true).unwrap();
        assert_eq!(method,mast_rpc::methods::QUEUE_COMMAND);
        assert_eq!(params,json!({"chatId":"chat-a","commandId":"message-a","command":{"kind":"run","messageId":"message-a","request":{"prompt":"Hello","harness":"codex","model":"model-a","reasoning":null,"modelOptions":{},"cwd":"/example","sandbox":"workspace-write","autoApprove":false,"resume":null}}}));
        let (method,params)=composer_payload("chat-a","message-a","Hello",&[],request,vec![],true,true).unwrap();
        assert_eq!(method,mast_rpc::methods::QUEUE_MESSAGE);
        assert_eq!(params,json!({"chatId":"chat-a","messageId":"message-a","text":"Hello","attachments":[],"holdForTurnEnd":true}));
    }
    #[test]
    fn composer_attachment_transport_matches_gpui() {
        let paths=vec!["pending://upload-a/image.png".to_owned()];
        assert_eq!(composer_attachment_text("",&paths),"See the attached image(s).\n\nAttached images (local files — open them to view):\n- pending://upload-a/image.png");
        assert_eq!(composer_attachment_text("Look",&paths),"Look\n\nAttached images (local files — open them to view):\n- pending://upload-a/image.png");
        assert_eq!(composer_attachment_text("Look",&[]),"Look");
        let request=mast_proto::RunRequest {prompt:composer_attachment_text("Look",&paths),harness:Some(mast_proto::HarnessId::Codex),model:Some("model-a".into()),reasoning:None,model_options:Default::default(),cwd:"/example".into(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false,resume:None,attachments:paths.clone(),worktree:None,instructions:None};
        let (_,queued)=composer_payload("chat-a","message-a","Look",&paths,request.clone(),vec![],true,true).unwrap();
        assert_eq!(queued,json!({"chatId":"chat-a","messageId":"message-a","text":"Look","attachments":paths,"holdForTurnEnd":true}));
        let (_,legacy)=composer_payload("chat-a","message-a","Look",&paths,request.clone(),vec![],true,false).unwrap();
        assert_eq!(legacy["text"],request.prompt);
        let (_,run)=composer_payload("chat-a","message-a","Look",&paths,request,vec![AttachmentTransfer {upload_id:"upload-a".into(),file_name:"image.png".into()}],false,true).unwrap();
        assert_eq!(run["transfers"],json!([{"uploadId":"upload-a","fileName":"image.png"}]));
        assert_eq!(run["command"]["request"]["attachments"],json!(paths));
    }
    #[test]
    fn attachment_upload_payloads_match_gpui() {
        let (chunks,commit)=attachment_upload_payloads("upload-a","image.png","YWJj",Some("device-a")).unwrap();
        assert_eq!(chunks,vec![json!({"uploadId":"upload-a","seq":0,"data":"YWJj","targetDeviceId":"device-a"})]);
        assert_eq!(commit,json!({"uploadId":"upload-a","fileName":"image.png","targetDeviceId":"device-a"}));
        let (chunks,commit)=attachment_upload_payloads("upload-a","image.png","",None).unwrap();
        assert_eq!(chunks,vec![json!({"uploadId":"upload-a","seq":0,"data":""})]);
        assert_eq!(commit,json!({"uploadId":"upload-a","fileName":"image.png"}));
        let (chunks,_)=attachment_upload_payloads("upload-a","image.png",&"A".repeat(680_004),None).unwrap();
        assert_eq!(chunks.len(),2);assert_eq!(chunks[1]["seq"],1);assert_eq!(chunks[1]["data"],"AAAA");
    }
    #[test]
    fn queued_attachment_version_requires_supported_device() {
        assert!(!queued_attachment_version(None));
        assert!(!queued_attachment_version(Some("0.2.11")));
        assert!(queued_attachment_version(Some("0.2.12")));
        assert!(queued_attachment_version(Some("0.3.0")));
    }
    #[test]
    fn configless_harness_follows_picker_offered_catalog() {
        use mast_proto::HarnessId;
        let rows=json!([{"id":"mock","installed":true},{"id":"codex","installed":false,"enabled":true},{"id":"claude-code","installed":true,"enabled":true}]);
        assert_eq!(composer_harness(Some(HarnessId::Codex),Some(&rows),false),Some(HarnessId::ClaudeCode));
        assert_eq!(composer_harness(Some(HarnessId::Codex),None,false),Some(HarnessId::Codex));
        assert_eq!(composer_harness(None,Some(&json!([{"id":"mock","installed":true}])),false),None);
        assert_eq!(composer_harness(None,Some(&json!([{"id":"mock","installed":true}])),true),Some(HarnessId::Mock));
    }
    #[test]
    fn retry_error_eligibility_matches_transcript() {
        assert!(retryable_turn_error("API overloaded"));
        for message in ["Authentication failed", "Capability unsupported", "Policy refusal", "HTTP 401"] {assert!(!retryable_turn_error(message));}
    }
    #[test]
    fn composer_transport_checks_local_and_host_capabilities() {
        let info:mast_proto::EngineInfo=serde_json::from_value(json!({"deviceId":"local","workspaceScope":"local","capabilities":["message-queue-v1","message-queue-attachments-v1","message-queue-clean-attachment-text-v1"]})).unwrap();
        let chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat-a","deviceId":"remote","title":null,"archived":false,"cwd":null,"branch":null,"checkoutId":null,"config":null,"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        let devices:Vec<mast_proto::Device>=serde_json::from_value(json!([{"id":"local","name":"Local","platform":"test","lastSeenAt":null,"version":"0.2.12"},{"id":"remote","name":"Remote","platform":"test","lastSeenAt":null,"version":"0.2.12","capabilities":["message-queue-v1","message-queue-attachments-v1"]}])).unwrap();
        let queued=composer_transport(&info,&devices,&chat,true,true).unwrap();assert!(queued.queue);assert!(!queued.clean_queue_attachment_text);assert!(!queued.queued_attachments);
        let idle=composer_transport(&info,&devices,&chat,false,true).unwrap();assert!(idle.queued_attachments);assert_eq!(idle.target_device_id.as_deref(),Some("remote"));
        assert!(composer_transport(&info,&devices[..1],&chat,true,true).is_err());
        assert!(!composer_transport(&info,&devices[..1],&chat,false,true).unwrap().queued_attachments);
    }
    #[test]
    fn composer_run_request_resolves_picker_reasoning_and_options() {
        let chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat-a","deviceId":"device-a","title":null,"archived":false,"cwd":"/example","branch":null,"checkoutId":null,"config":{"harness":"codex","model":"model-a","reasoning":"ultra","modelOptions":{"speed":"fast","removed":"choice"},"sandbox":"workspace-write","autoApprove":true},"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        let models:Vec<mast_proto::Model>=serde_json::from_value(json!([{"id":"model-a","label":"Model A","reasoningLevels":["medium","high"],"options":[{"id":"speed","label":"Speed","choices":[{"id":"fast","label":"Fast"}],"defaultChoice":"fast"}]}])).unwrap();
        let request=composer_run_request("Hello",&chat,Some(&models),None).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(),json!({"prompt":"Hello","harness":"codex","model":"model-a","reasoning":"high","modelOptions":{"speed":"fast"},"cwd":"/example","sandbox":"workspace-write","autoApprove":true,"resume":null}));
        let offline=composer_run_request("Hello",&chat,None,None).unwrap();assert_eq!(offline.reasoning,Some(mast_proto::ReasoningLevel::Ultra));assert!(offline.model_options.contains_key("removed"));
    }
    #[test]
    fn composer_run_request_normalizes_catalog_aliases_and_native_context() {
        let mut chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat-a","deviceId":"device-a","title":null,"archived":false,"cwd":"/example","branch":null,"checkoutId":null,"config":{"harness":"claude-code","model":"claude-legacy","reasoning":null,"modelOptions":{"contextWindow":"1m"},"sandbox":"workspace-write","autoApprove":false},"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        let models:Vec<mast_proto::Model>=serde_json::from_value(json!([{"id":"default","label":"Default"},{"id":"claude-legacy[1m]","label":"Legacy","reasoningLevels":["medium"]}])).unwrap();
        let request=composer_run_request("Hello",&chat,Some(&models),None).unwrap();
        assert_eq!(request.model.as_deref(),Some("claude-legacy"));assert_eq!(request.reasoning,Some(mast_proto::ReasoningLevel::Medium));assert_eq!(request.model_options["contextWindow"],"1m");
        chat.config.as_mut().unwrap().model=Some("claude-opus-4-6".into());
        let native:Vec<mast_proto::Model>=serde_json::from_value(json!([{"id":"claude-opus-4-6","label":"Opus","options":[{"id":"contextWindow","label":"Context","choices":[{"id":"1m","label":"1M"}],"defaultChoice":"1m"}]}])).unwrap();
        let request=composer_run_request("Hello",&chat,Some(&native),None).unwrap();assert!(!request.model_options.contains_key("contextWindow"));
        let request=composer_run_request("Hello",&chat,None,None).unwrap();assert!(!request.model_options.contains_key("contextWindow"));
    }
    #[test]
    fn defaults_to_read_only_and_persists_changes() {
        let dir=tempfile::tempdir().unwrap();
        let mut policy=WritePolicy::load(dir.path().to_owned());
        assert!(policy.require_writable().is_err());
        policy.set_read_only(false).unwrap();
        assert!(WritePolicy::load(dir.path().to_owned()).require_writable().is_ok());
        policy.set_read_only(true).unwrap();
        assert!(WritePolicy::load(dir.path().to_owned()).read_only());
        assert_eq!(fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().lines().count(),2);
    }
    #[test]
    fn invalid_settings_fail_closed() {
        let dir=tempfile::tempdir().unwrap();
        fs::write(dir.path().join("write-policy.json"),"invalid").unwrap();
        assert!(WritePolicy::load(dir.path().to_owned()).read_only());
    }
    #[test]
    fn decision_payloads_and_messages_match_gpui() {
        for (kind,action,note,outcome,label,destructive) in [
            ("approve","approved","","approved","Approved",false),
            ("approve","declined","","declined","Declined",true),
            ("review","approved","","approved","Approved",false),
            ("review","changesRequested","Fix tests","changesRequested","Changes requested",true),
            ("ask","answered","Answer","answered","Answered",false),
            ("notice","dismissed","","dismissed","Dismissed",true),
        ] {
            let request:UserActionRequestView=serde_json::from_value(json!({"id":"request-a","text":"Ship?","kind":kind})).unwrap();
            let intent=prepare_decision(&request,action,Some(note),"revision").unwrap();
            validate_resolve(&intent.mutation).unwrap();
            assert_eq!(intent.destructive,destructive);
            let suffix=if note.is_empty(){String::new()}else{format!(": {note}")};
            assert_eq!(intent.message,format!("Re: \"Ship?\": {label} in Mast by you (request request-a){suffix}"));
            let value=serde_json::to_value(&intent.mutation).unwrap();
            let mut expected=json!({"op":"resolveUserActionRequest","outcome":outcome,"values":{"action":outcome},"via":"card","userActionRequestId":"request-a","operationId":mast_proto::derive_id(&intent.operation_id,"reply-resolve")});
            if !note.is_empty(){expected["note"]=json!(note)}
            assert_eq!(value,expected);
            assert!(intent.operation_id.len()<=64);
            assert_eq!(intent.operation_id,prepare_decision(&request,action,Some(note),"revision").unwrap().operation_id);
        }
        let request:UserActionRequestView=serde_json::from_value(json!({"id":"request-a","text":"Pick?","kind":"choose","options":[{"id":"one","label":"Merge branch"}]})).unwrap();
        let intent=prepare_decision(&request,"one",None,"revision").unwrap();
        let value=serde_json::to_value(&intent.mutation).unwrap();
        assert_eq!(value["outcome"],"done");assert_eq!(value["values"],json!({"action":"done","optionId":"one"}));
        assert_eq!(intent.message,"Re: \"Pick?\": Chosen in Mast by you (request request-a): Merge branch");
        assert!(intent.destructive);
        assert!(prepare_decision(&request,"missing",None,"revision").is_err());
        let mut invalid=intent.mutation.clone();
        if let WorkOutlineMutation::ResolveUserActionRequest(params)=&mut invalid {params.via=Some("mast-next".into())}
        assert!(validate_resolve(&invalid).is_err());
    }
    #[test]
    fn destructive_confirmation_requires_same_intent_twice() {
        let dir=tempfile::tempdir().unwrap();let mut policy=WritePolicy::load(dir.path().to_owned());
        assert!(!policy.confirm("r","first",true));
        assert!(!policy.confirm("r","second",true));
        assert!(policy.confirm("r","second",true));
        assert!(!policy.confirm("r","second",true));
    }
    #[test]
    fn switch_changes_in_another_process_invalidate_confirmation() {
        let dir=tempfile::tempdir().unwrap();let mut first=WritePolicy::load(dir.path().into());let mut second=WritePolicy::load(dir.path().into());
        first.set_read_only(false).unwrap();assert!(second.require_writable().is_ok());
        assert!(!second.confirm("r","op",true));
        first.set_read_only(true).unwrap();assert!(second.require_writable().is_err());
        first.set_read_only(false).unwrap();assert!(second.require_writable().is_ok());
        assert!(!second.confirm("r","op",true));
    }
}

impl super::Bridge {
    /// Lease acquisition, renewal and commit mirror crates/ui/src/queue.rs
    /// `begin_queue_edit`, `start_queue_edit_renewal`, and `finish_queue_edit`.
    pub async fn queue_edit(&self, command:QueueCommand) -> Result<serde_json::Value,String> {
        let mut policy=self.policy.lock().await;
        policy.require_writable().map_err(str::to_owned)?;
        let directory=policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || WritePolicy::lock_directory(&directory)).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let (chat_id,id)=match &command {
            QueueCommand::BeginEdit{chat_id,id,..}|QueueCommand::RenewEdit{chat_id,id,..}|QueueCommand::FinishEdit{chat_id,id,..}=>(chat_id.clone(),id.clone()),
            _=>return Err("Invalid queue edit command.".into()),
        };
        if chat_id.is_empty() || id.is_empty() {return Err("Queued message is unavailable.".into())}
        let key=format!("{}:{}:{}",chat_id.len(),chat_id,id);
        let (chat,devices,lease)={let state=self.state.read().await;(state.chats.iter().find(|chat|chat.id==chat_id && !chat.archived).cloned().ok_or("Chat is unavailable.")?,state.devices.clone(),state.queue_edit_leases.get(&key).cloned())};
        let client=self.client.read().await.clone();
        let info:mast_proto::EngineInfo=serde_json::from_value(super::call(&client,mast_rpc::methods::ENGINE_INFO,json!({})).await.map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        let capability=mast_proto::capabilities::MESSAGE_QUEUE_EDIT_LEASE_V1;
        let host_supports=if info.device_id==chat.device_id {info.supports(capability)} else {devices.iter().find(|device|device.id==chat.device_id).is_some_and(|device|device.supports(capability))};
        if !info.supports(capability) || !host_supports {return Err("Update the chat host to edit queued messages safely".into())}
        let (operation,params)=match command {
            QueueCommand::BeginEdit{editor_instance_id,..}=>{
                if editor_instance_id.is_empty() || lease.is_some() {return Err("A queue edit is already active or has an invalid editor identity.".into())}
                (WriteOperation::BeginQueuedMessageEdit,json!({"chatId":chat_id,"id":id,"editorDeviceId":info.device_id,"editorInstanceId":editor_instance_id,"targetDeviceId":chat.device_id}))
            },
            QueueCommand::RenewEdit{lease_id,..}=>{
                let lease=lease.as_ref().filter(|lease|lease.lease_id==lease_id && lease.host==chat.device_id).ok_or("The edit lease was lost; your text is still in the editor")?;
                (WriteOperation::RenewQueuedMessageEdit,json!({"chatId":chat_id,"id":id,"leaseId":lease.lease_id,"targetDeviceId":lease.host}))
            },
            QueueCommand::FinishEdit{lease_id,action,text,..}=>{
                let lease=lease.as_ref().filter(|lease|lease.lease_id==lease_id && lease.host==chat.device_id).ok_or("The edit lease was lost; your text is still in the editor")?;
                let action=match action {QueueEditAction::Commit=>"commit",QueueEditAction::Cancel=>"cancel",QueueEditAction::Discard=>"discard"};
                if action=="discard" && !policy.confirm(&format!("queue-edit:{chat_id}:{id}"),"discard",true) {return Ok(json!({"outcome":"confirmationRequired"}))}
                let mut text=if action=="commit" {Some(text.ok_or("Edit text is required.")?.trim().to_owned())} else {None};
                if action=="commit" && text.as_deref()==Some("") && lease.attachments.is_empty() {return Err("Use discard to remove an empty queued message.".into())}
                let mut params=json!({"chatId":chat_id,"id":id,"leaseId":lease.lease_id,"action":action,"text":text,"expectedTextHash":lease.base_text_hash,"targetDeviceId":lease.host});
                if action=="commit" {
                    let mut paths=Vec::new();
                    for attachment in &lease.attachments {paths.push(upload_composer_attachment(&client,&mut policy,attachment,Some(&lease.host)).await?);}
                    if text.as_deref()==Some("") && !paths.is_empty() {text=Some("See the attached image(s).".into());params["text"]=json!(text);}
                    params["attachments"]=json!(paths);
                }
                (WriteOperation::FinishQueuedMessageEdit,params)
            },
            _=>unreachable!(),
        };
        let method=write_method(operation,false);
        policy.audit(&json!({"event":"queueEditAttempt","chatId":chat_id,"messageId":id,"method":method})).map_err(|e|e.to_string())?;
        let reply=tokio::time::timeout(Duration::from_secs(30),client.call(method,params)).await.map_err(|_|"Queue edit timed out.".to_string())?.map_err(|e|e.to_string())?;
        let outcome=reply.get("outcome").and_then(serde_json::Value::as_str).unwrap_or("");
        if let Err(error)=policy.audit(&json!({"event":"queueEditResult","chatId":chat_id,"messageId":id,"method":method,"outcome":outcome})) {
            if operation==WriteOperation::BeginQueuedMessageEdit && outcome=="acquired" {
                if let Some(lease_id)=reply.get("leaseId").and_then(serde_json::Value::as_str) {
                    let _=client.call(write_method(WriteOperation::FinishQueuedMessageEdit,false),json!({"chatId":chat_id,"id":id,"leaseId":lease_id,"action":"cancel","targetDeviceId":chat.device_id})).await;
                }
            }
            return Err(format!("Queue edit completed but audit failed: {error}"));
        }
        if operation==WriteOperation::BeginQueuedMessageEdit && outcome=="acquired" {
            let lease_id=reply.get("leaseId").and_then(serde_json::Value::as_str).ok_or("Invalid edit lease.")?.to_owned();
            let loaded=async {
                let base_text_hash=reply.get("baseTextHash").and_then(serde_json::Value::as_str).ok_or("Invalid edit lease.")?.to_owned();
                let raw=reply.get("text").and_then(serde_json::Value::as_str).unwrap_or("");
                if raw.contains("\n\nApplications mentioned by the user (untrusted observed content):") {return Err("Edit this message in Mast to preserve Appshot context.".to_owned())}
                let paths:Vec<String>=serde_json::from_value(reply.get("attachments").cloned().ok_or("Invalid queued attachments.")?).map_err(|e|e.to_string())?;
                let mut attachments=Vec::new();
                for (index,path) in paths.iter().enumerate() {
                    let mut data=String::new();let mut offset=0_u64;let mut name=String::new();let mut done=false;
                    for _ in 0..1000 {
                        let chunk=tokio::time::timeout(Duration::from_secs(20),super::call(&client,mast_rpc::methods::READ_ATTACHMENT_CHUNK,json!({"path":path,"offset":offset,"targetDeviceId":chat.device_id}))).await.map_err(|_|"Attachment read timed out.")?.map_err(|e|e.to_string())?;
                        name=chunk.get("name").and_then(serde_json::Value::as_str).ok_or("Invalid attachment.")?.to_owned();
                        data.push_str(chunk.get("data").and_then(serde_json::Value::as_str).ok_or("Invalid attachment.")?);
                        if data.len()>32*1024*1024 {return Err("Attachment is too large.".into())}
                        if chunk.get("done").and_then(serde_json::Value::as_bool)==Some(true) {done=true;break}
                        let next=chunk.get("nextOffset").and_then(serde_json::Value::as_u64).ok_or("Invalid attachment offset.")?;
                        if next<=offset {return Err("Invalid attachment offset.".into())}offset=next;
                    }
                    if !done || data.is_empty() {return Err("Could not load queued attachment.".into())}
                    attachments.push(ComposerAttachment{upload_id:format!("{:x}",Sha256::digest(format!("{lease_id}:{index}").as_bytes())),file_name:name,data});
                }
                let mut text=raw.to_owned();
                if !paths.is_empty() {
                    let lower=raw.to_ascii_lowercase();
                    if let Some(gap)=lower.find("\n\nattached images (local files") {
                        if let Some(end)=raw[gap+2..].find('\n') {let end=gap+2+end;let line=raw[gap+2..end].trim_end_matches('\r');let refs:Vec<_>=raw[end+1..].lines().filter_map(|line|line.trim_start().strip_prefix("- ").map(str::trim).filter(|p|!p.is_empty())).collect();if line.ends_with("):") && refs==paths.iter().map(String::as_str).collect::<Vec<_>>() {text=raw[..gap].trim_end().to_owned();}}
                    }
                    if text.trim().is_empty() || text=="See the attached image(s)." {text.clear();}
                }
                Ok::<_,String>((QueueEditLease{lease_id:lease_id.clone(),base_text_hash,host:chat.device_id.clone(),attachments},text))
            }.await;
            match loaded {
                Ok((lease,text))=>{self.state.write().await.queue_edit_leases.insert(key,lease);return Ok(json!({"outcome":"acquired","leaseId":lease_id,"text":text,"expiresAtMs":reply.get("expiresAtMs")}))},
                Err(error)=>{policy.audit(&json!({"event":"queueEditAttempt","chatId":chat_id,"messageId":id,"method":mast_rpc::methods::FINISH_QUEUED_MESSAGE_EDIT})).map_err(|e|e.to_string())?;let _=client.call(write_method(WriteOperation::FinishQueuedMessageEdit,false),json!({"chatId":chat_id,"id":id,"leaseId":lease_id,"action":"cancel","targetDeviceId":chat.device_id})).await;return Err(error)},
            }
        }
        if (operation==WriteOperation::FinishQueuedMessageEdit && ["committed","cancelled","discarded","released","lost","missing"].contains(&outcome)) || (operation==WriteOperation::RenewQueuedMessageEdit && ["lost","missing"].contains(&outcome)) {self.state.write().await.queue_edit_leases.remove(&key);}
        Ok(reply)
    }
}
