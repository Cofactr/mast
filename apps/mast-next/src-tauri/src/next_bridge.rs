//! Independent Mast Next store and its explicitly classified commands.
#[path="bridge/search_next.rs"]
pub mod search_next;
#[path="next_policy.rs"]
mod policy;
#[path="bridge/attachments.rs"]
pub mod attachments;
use std::{future::Future, path::{Path,PathBuf}, pin::Pin, sync::{Arc,Mutex}};
use mast_next_core::{AskResolution,Change,GlobalSnapshot,RecoverySnapshot,ProjectSnapshot,Run,Store};
use serde::{Deserialize,Serialize};
use ts_rs::TS;
use serde_json::json;
use policy::WritePolicy;

type RuntimeFuture<'a> = Pin<Box<dyn Future<Output=Result<(),String>> + Send + 'a>>;
type CatalogFuture<'a> = Pin<Box<dyn Future<Output=Result<serde_json::Value,String>> + Send + 'a>>;
type QueueWatchFuture<'a> = Pin<Box<dyn Future<Output=Result<tokio::sync::mpsc::Receiver<serde_json::Value>,String>> + Send + 'a>>;
/// T3 supplies the local runtime implementation; this adapter cannot contact Mast.app.
pub trait Runtime:Send+Sync {
    fn read_attachment_chunk<'a>(&'a self,_chat_id:&'a str,_path:&'a str,_offset:u64)->CatalogFuture<'a> {Box::pin(async {Err("Attachment reads are unavailable.".into())})}
    fn workspace_search<'a>(&'a self,_chat_id:&'a str,_checkout:&'a str,_kind:mast_next_runtime::search::SearchKind)->QueueWatchFuture<'a> {Box::pin(async {Err("Workspace search is unavailable.".into())})}
    fn list_harnesses(&self)->CatalogFuture<'_> {Box::pin(async {Err("Harness catalog is unavailable.".into())})}
    fn list_models<'a>(&'a self,_harness:&'a str)->CatalogFuture<'a> {Box::pin(async {Err("Model catalog is unavailable.".into())})}
    fn respond_to_input<'a>(&'a self,_command:&'a RespondToInput)->RuntimeFuture<'a> {Box::pin(async {Err("Agent input is unavailable.".into())})}
    fn interrupted_runs(&self)->CatalogFuture<'_> {Box::pin(async {Err("Interrupted runs are unavailable.".into())})}
    fn retry_errored_turn<'a>(&'a self,_command:&'a RetryErroredTurn)->RuntimeFuture<'a> {Box::pin(async {Err("Retry is unavailable.".into())})}
    fn interrupted_run_action<'a>(&'a self,_command:&'a InterruptedRunAction,_resume:bool)->RuntimeFuture<'a> {Box::pin(async {Err("Interrupted runs are unavailable.".into())})}
    fn validate_retry<'a>(&'a self,_command:&'a RetryErroredTurn)->RuntimeFuture<'a> {Box::pin(async {Ok(())})}
    fn validate_interrupted<'a>(&'a self,_command:&'a InterruptedRunAction,_resume:bool)->RuntimeFuture<'a> {Box::pin(async {Ok(())})}
    fn watch_queue<'a>(&'a self,_chat_id:&'a str)->QueueWatchFuture<'a> {Box::pin(async {Err("Queue watch is unavailable.".into())})}
    fn watch_transcript<'a>(&'a self,_chat_id:&'a str)->QueueWatchFuture<'a> {Box::pin(async {Err("Transcript watch is unavailable.".into())})}
    fn queue_action<'a>(&'a self,_command:&'a QueueMutation)->CatalogFuture<'a> {Box::pin(async {Err("Queue controls are unavailable.".into())})}
    fn queue_edit<'a>(&'a self,_command:&'a QueueEdit)->CatalogFuture<'a> {Box::pin(async {Err("Queue editing is unavailable.".into())})}
    /// Open a chat that belongs to no workflow node and send its first message: the way a node's chat is opened and first prompted.
    fn start_side_chat<'a>(&'a self,_chat_id:&'a str,_cwd:&'a str,_open:&'a SideChatOpen)->RuntimeFuture<'a> {Box::pin(async {Err("Side chats are unavailable.".into())})}
    fn send_message<'a>(&'a self,command:&'a SendMessage) -> RuntimeFuture<'a>;
    fn interrupt<'a>(&'a self,command:&'a Interrupt) -> RuntimeFuture<'a>;
}
/// What the runtime needs to open a side chat: the agent, the model and the first message.
pub struct SideChatOpen {pub harness:String,pub model:Option<String>,pub prompt:String,pub operation_id:String,pub message_id:String}
/// Adapter to Mast Next's own embedded runtime; it never attaches to Mast.app.
pub struct EmbeddedAdapter(pub Arc<dyn mast_next_runtime::runtime::Runtime>);
fn transcript_reset(value:serde_json::Value)->Result<Vec<mast_doc::SessionMessageEntry>,String> {
    let update:mast_doc::TranscriptUpdate=serde_json::from_value(value).map_err(|e|e.to_string())?;
    match update.frame {mast_doc::TranscriptFrame::Reset {reset}=>Ok(reset),_=>Err("Transcript did not start with a reset.".into())}
}
impl Runtime for EmbeddedAdapter {
    fn read_attachment_chunk<'a>(&'a self,chat_id:&'a str,path:&'a str,offset:u64)->CatalogFuture<'a> {Box::pin(async move {self.0.read_attachment_chunk(&mast_next_runtime::runtime::ChatId(chat_id.into()),path,offset).await.map_err(|e|e.to_string())})}
    fn workspace_search<'a>(&'a self,chat_id:&'a str,checkout:&'a str,kind:mast_next_runtime::search::SearchKind)->QueueWatchFuture<'a> {Box::pin(async move {self.0.workspace_search(&mast_next_runtime::runtime::ChatId(chat_id.into()),checkout,kind).await.map_err(|e|e.to_string())})}
    fn queue_edit<'a>(&'a self,command:&'a QueueEdit)->CatalogFuture<'a> {Box::pin(async move {
        use mast_next_runtime::runtime::QueueAction;let id=command.id.clone();
        let action=match command.action {QueueEditKind::Begin=>QueueAction::BeginEdit{id,editor_instance_id:command.editor_instance_id.clone().ok_or("Editor identity is required.")?},QueueEditKind::Renew=>QueueAction::RenewEdit{id,lease_id:command.lease_id.clone().ok_or("Lease ID is required.")?},QueueEditKind::Commit|QueueEditKind::Cancel|QueueEditKind::Discard=>QueueAction::FinishEdit{id,lease_id:command.lease_id.clone().ok_or("Lease ID is required.")?,action:match command.action {QueueEditKind::Commit=>"commit",QueueEditKind::Cancel=>"cancel",_=>"discard"}.into(),text:command.text.clone(),retained_attachments:command.retained_attachments.clone(),added_attachments:attachments::upload(self.0.as_ref(),&command.added_attachments).await?}};
        self.0.queue_action(&mast_next_runtime::runtime::ChatId(command.chat_id.clone()),action).await.map_err(|e|e.to_string())
    })}
    fn queue_action<'a>(&'a self,command:&'a QueueMutation)->CatalogFuture<'a> {Box::pin(async move {
        use mast_next_runtime::runtime::QueueAction;
        let id=command.id.clone();let action=match command.action {QueueMutationKind::Move=>QueueAction::Move{id,to_index:command.to_index.ok_or("Queue position is required.")?},QueueMutationKind::Remove=>QueueAction::Remove{id},QueueMutationKind::SendNow=>QueueAction::SendNow{id},QueueMutationKind::SteerNow=>QueueAction::SteerNow{id}};
        self.0.queue_action(&mast_next_runtime::runtime::ChatId(command.chat_id.clone()),action).await.map_err(|e|e.to_string())
    })}
    fn watch_queue<'a>(&'a self,chat_id:&'a str)->QueueWatchFuture<'a> {Box::pin(async move {self.0.watch_queue(&mast_next_runtime::runtime::ChatId(chat_id.to_owned())).await.map_err(|e|e.to_string())})}
    fn watch_transcript<'a>(&'a self,chat_id:&'a str)->QueueWatchFuture<'a> {Box::pin(async move {self.0.watch_transcript(&mast_next_runtime::runtime::ChatId(chat_id.to_owned())).await.map_err(|e|e.to_string())})}
    fn validate_retry<'a>(&'a self,command:&'a RetryErroredTurn)->RuntimeFuture<'a> {Box::pin(async move {
        let id=mast_next_runtime::runtime::ChatId(command.chat_id.clone());
        let session=self.0.session(&id).await.map_err(|e|e.to_string())?;
        if !session.is_some_and(|s|s.status==mast_proto::SessionStatus::Errored) {return Err("The chat is not in an errored state.".into())}
        let mut stream=self.0.watch_transcript(&id).await.map_err(|e|e.to_string())?;
        let transcript=tokio::time::timeout(std::time::Duration::from_secs(5),stream.recv()).await.map_err(|_|"Transcript lookup timed out.")?.ok_or("Transcript lookup closed.")?;
        let messages=transcript_reset(transcript)?;
        let latest=messages.iter().rev().find(|entry|entry.role==mast_doc::MessageRole::User || entry.parts.iter().any(|part|matches!(part,mast_doc::MessagePart::Error {..})));
        let message=latest.filter(|entry|entry.id==command.error_entry_id && entry.role!=mast_doc::MessageRole::User).and_then(|entry|entry.parts.iter().rev().find_map(|part|match part {mast_doc::MessagePart::Error {message,..}=>Some(message),_=>None})).ok_or("The error is no longer retryable.")?;
        let lower=message.to_lowercase();if ["capability","policy","not supported","unsupported","refused","permission denied","authentication failed","authentication_failed","not logged in","not authenticated","unauthenticated","unauthorized","invalid api key","status 401","http 401","status code: 401","status code 401"].iter().any(|phrase|lower.contains(phrase)){return Err("This error cannot be retried here.".into())}Ok(())
    })}
    fn validate_interrupted<'a>(&'a self,command:&'a InterruptedRunAction,resume:bool)->RuntimeFuture<'a> {Box::pin(async move {
        let runs=self.0.interrupted_runs().await.map_err(|e|e.to_string())?;
        let run=runs.iter().find(|run|run.chat_id==command.chat_id).ok_or("The interrupted run is unavailable.")?;
        if resume && run.outcome==mast_proto::InterruptedOutcome::Resumed {return Err("This run has already resumed.".into())}Ok(())
    })}
    fn interrupted_runs(&self)->CatalogFuture<'_> {Box::pin(async {serde_json::to_value(self.0.interrupted_runs().await.map_err(|e|e.to_string())?).map_err(|e|e.to_string())})}
    fn retry_errored_turn<'a>(&'a self,command:&'a RetryErroredTurn)->RuntimeFuture<'a> {Box::pin(async move {if self.0.retry_errored_turn(&mast_next_runtime::runtime::ChatId(command.chat_id.clone()),&command.error_entry_id).await.map_err(|e|e.to_string())? {Ok(())} else {Err("The turn could not be retried.".into())}})}
    fn interrupted_run_action<'a>(&'a self,command:&'a InterruptedRunAction,resume:bool)->RuntimeFuture<'a> {Box::pin(async move {let id=mast_next_runtime::runtime::ChatId(command.chat_id.clone());if resume {if !self.0.resume_interrupted_run(&id).await.map_err(|e|e.to_string())? {return Err("The run could not be resumed.".into())}} else {self.0.dismiss_interrupted_run(&id).await.map_err(|e|e.to_string())?;}Ok(())})}
    fn list_harnesses(&self)->CatalogFuture<'_> {Box::pin(async {self.0.list_harnesses().await.map_err(|e|e.to_string())})}
    fn list_models<'a>(&'a self,harness:&'a str)->CatalogFuture<'a> {Box::pin(async move {self.0.list_models(harness).await.map_err(|e|e.to_string())})}
    // GPUI queues RespondInput in crates/ui/src/composer/question_wizard.rs::wizard_finish.
    fn respond_to_input<'a>(&'a self,command:&'a RespondToInput)->RuntimeFuture<'a> {Box::pin(async move {
        let id=mast_next_runtime::runtime::ChatId(command.chat_id.clone());
        let mut transcript=self.0.watch_transcript(&id).await.map_err(|e|e.to_string())?;
        let snapshot=tokio::time::timeout(std::time::Duration::from_secs(5),transcript.recv()).await.map_err(|_|"Chat lookup timed out.")?.ok_or("Chat lookup closed.")?;
        let messages=transcript_reset(snapshot)?;
        let pending=messages.iter().rev().find(|entry|entry.role==mast_doc::MessageRole::Assistant).and_then(|entry|entry.parts.iter().find_map(|part|match part {mast_doc::MessagePart::Input {request_id,questions,resolved:false,..}=>Some((request_id,questions)),_=>None})).ok_or("The question is no longer available.")?;
        if pending.0!=&command.request_id{return Err("The question changed. Review it again.".into())}
        let mut answers:Vec<mast_proto::UserInputAnswer>=command.answers.iter().map(|answer|mast_proto::UserInputAnswer {question_id:answer.question_id.clone(),labels:answer.labels.clone()}).collect();
        mast_proto::validate_input_answers(pending.1,&mut answers)?;
        self.0.respond_to_input(&id,&command.operation_id,command.request_id.clone(),answers).await.map(|_|()).map_err(|e|e.to_string())
    })}
    fn start_side_chat<'a>(&'a self,chat_id:&'a str,cwd:&'a str,open:&'a SideChatOpen)->RuntimeFuture<'a> {Box::pin(async move {
        use mast_proto::HarnessId;
        let harness=match open.harness.as_str() {"claude"|"claude-code"=>HarnessId::ClaudeCode,"codex"=>HarnessId::Codex,"mock"=>HarnessId::Mock,other=>serde_json::from_value(json!(other)).map_err(|_|format!("unsupported harness {other}"))?};
        let config=mast_proto::ChatConfig {harness,model:mast_proto::resolve_model(harness,open.model.as_deref()),reasoning:None,model_options:Default::default(),sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:false};
        let id=mast_next_runtime::runtime::ChatId(chat_id.to_owned());
        self.0.create_chat(&id,PathBuf::from(cwd),Some(config.clone())).await.map_err(|e|e.to_string())?;
        let request=mast_proto::RunRequest {prompt:open.prompt.clone(),harness:Some(config.harness),model:config.model,reasoning:config.reasoning,model_options:config.model_options,cwd:cwd.to_owned(),sandbox:config.sandbox,auto_approve:false,attachments:vec![],worktree:None,resume:None,instructions:None};
        self.0.send_message(&id,&open.operation_id,request,open.message_id.clone()).await.map(|_|()).map_err(|e|e.to_string())
    })}
    fn send_message<'a>(&'a self,command:&'a SendMessage)->RuntimeFuture<'a> {Box::pin(async move {
        let mut chats=self.0.watch_chats().await.map_err(|e|e.to_string())?;
        let rows=tokio::time::timeout(std::time::Duration::from_secs(10),chats.recv()).await.map_err(|_|"Chat lookup timed out.")?.ok_or("Chat lookup closed.")?;
        let chat=rows.into_iter().find(|chat|chat.id==command.chat_id && !chat.archived).ok_or("Chat is unavailable.")?;
        if command.text.trim().is_empty() && command.attachments.is_empty() {return Err("Message is empty.".into())}
        if chat.cwd.is_none() || chat.config.is_none() {return Err("Chat configuration is unavailable.".into())}
        let paths=attachments::upload(self.0.as_ref(),&command.attachments).await?;
        let mut request=composer_request(chat,&attachments::prompt(&command.text,&paths))?;
        request.attachments=paths;
        self.0.send_message(&mast_next_runtime::runtime::ChatId(command.chat_id.clone()),&command.operation_id,request,command.operation_id.clone()).await.map(|_|()).map_err(|e|e.to_string())
    })}
    fn interrupt<'a>(&'a self,command:&'a Interrupt)->RuntimeFuture<'a> {Box::pin(async move {
        use mast_next_runtime::runtime::{ChatId, CommandStatus};
        let id=ChatId(command.chat_id.clone());
        let command_id=self.0.interrupt(&id,&command.operation_id).await.map_err(|e|e.to_string())?;
        let mut commands=self.0.watch_command_status(&id,&command_id).await.map_err(|e|e.to_string())?;
        let mut sessions=self.0.watch_sessions().await.map_err(|e|e.to_string())?;
        tokio::time::timeout(std::time::Duration::from_secs(10),async {
            loop {match commands.recv().await.ok_or("Stop confirmation closed.")?.map_err(|e|e.to_string())? {
                CommandStatus::Accepted=>break,
                CommandStatus::Rejected{reason}=>return Err(reason),
                CommandStatus::Expired=>return Err("Stop command expired.".into()),
                CommandStatus::Pending=>{},
            }}
            loop {
                let rows=sessions.recv().await.ok_or("Session watch closed.")?;
                if rows.iter().find(|session|session.chat_id==id.0).is_none_or(|session|!matches!(session.status,mast_proto::SessionStatus::Working|mast_proto::SessionStatus::AwaitingInput)) {return Ok(());}
            }
        }).await.map_err(|_|"The turn is still stopping. Try again shortly.".to_owned())?
    })}
}
fn composer_request(chat:mast_proto::Chat,text:&str)->Result<mast_proto::RunRequest,String> {
    let cwd=chat.cwd.ok_or("Chat working directory is unavailable.")?;
    let config=chat.config.ok_or("Chat model configuration is unavailable.")?;
    let prompt=text.trim().to_owned();if prompt.is_empty(){return Err("Message is empty.".into())}
    Ok(mast_proto::RunRequest {prompt,harness:Some(config.harness),model:config.model,reasoning:config.reasoning,model_options:config.model_options,cwd,sandbox:mast_proto::SandboxLevel::WorkspaceWrite,auto_approve:config.auto_approve,resume:None,attachments:vec![],worktree:None,instructions:None})
}
/// Runner dispatch stays injectable so guard and recovery tests use a fake runtime.
pub trait RunExecutor:Send+Sync {
    fn start_run<'a>(&'a self,operation_id:&'a str,run:Run)->RuntimeFuture<'a>;
    fn resume_all(&self)->RuntimeFuture<'_>;
    fn stop_execution<'a>(&'a self,_run:&'a str,_execution:&'a str,_chat:&'a str)->RuntimeFuture<'a> {Box::pin(async {Ok(())})}
}
pub struct RunnerAdapter(pub Arc<mast_next_runner::runner::Runner>);
impl RunExecutor for RunnerAdapter {
    fn start_run<'a>(&'a self,operation_id:&'a str,run:Run)->RuntimeFuture<'a> {Box::pin(async move {self.0.start_run(operation_id,run).await.map_err(|e|e.to_string())})}
    fn resume_all(&self)->RuntimeFuture<'_> {Box::pin(async move {self.0.resume_all().await.map_err(|e|e.to_string())})}
    fn stop_execution<'a>(&'a self,run:&'a str,execution:&'a str,chat:&'a str)->RuntimeFuture<'a> {Box::pin(async move {self.0.stop_execution(run,execution,chat).await.map_err(|e|e.to_string())})}
}
pub struct UnavailableRunner;
impl RunExecutor for UnavailableRunner {
    fn start_run<'a>(&'a self,_:&'a str,_:Run)->RuntimeFuture<'a>{Box::pin(async {Err("The workflow runner is not available yet.".into())})}
    fn resume_all(&self)->RuntimeFuture<'_>{Box::pin(async {Ok(())})}
}
pub struct UnavailableRuntime;
impl Runtime for UnavailableRuntime {
    fn send_message<'a>(&'a self,_:&'a SendMessage)->RuntimeFuture<'a>{Box::pin(async {Err("The Mast Next runtime is not available yet.".into())})}
    fn interrupt<'a>(&'a self,_:&'a Interrupt)->RuntimeFuture<'a>{Box::pin(async {Err("The Mast Next runtime is not available yet.".into())})}
}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct AnswerAsk {pub ask_id:String,pub resolution:AskResolution,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct ApprovePlan {pub ask_id:String,pub expected:Vec<mast_next_core::ticket_proposal::ProposedTicket>,#[serde(default)] pub expected_turn:Option<String>,pub tickets:Vec<mast_next_core::ticket_proposal::ProposedTicket>,pub resolution:AskResolution,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct RequestPlanRevision {pub ask_id:String,pub expected:Vec<mast_next_core::ticket_proposal::ProposedTicket>,#[serde(default)] pub expected_turn:Option<String>,pub action:String,pub note:String,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct StartRun {pub run:Run,pub operation_id:String,#[serde(default)] #[ts(optional = nullable)] pub config:Option<mast_next_core::ChatConfig>}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct SendMessage {pub chat_id:String,pub text:String,pub operation_id:String,#[serde(default)] #[ts(as="Option<_>",optional)] pub attachments:Vec<attachments::ComposerAttachment>}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct Interrupt {pub chat_id:String,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct InputAnswer {pub question_id:String,pub labels:Vec<String>}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct RespondToInput {pub chat_id:String,pub request_id:String,pub answers:Vec<InputAnswer>,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct RetryErroredTurn {pub chat_id:String,pub error_entry_id:String,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct InterruptedRunAction {pub chat_id:String,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct InterruptedRun {pub chat_id:String,#[ts(type="number")] pub interrupted_at_ms:i64,pub outcome:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct QueueEntry {pub id:String,pub text:String,#[serde(default)] pub attachments:Vec<String>,#[serde(default)] pub hold_for_turn_end:bool,pub issued_by:String,#[ts(type="number")] pub issued_at:i64,#[ts(type="number | null")] pub edited_at:Option<i64>,#[ts(type="unknown")] pub delivery_gate:Option<serde_json::Value>}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct QueueSnapshot {pub chat_id:String,#[serde(default)] pub items:Vec<QueueEntry>,#[serde(default)] #[ts(type="unknown[]")] pub rejected_sends:Vec<serde_json::Value>}
#[derive(Clone,Copy,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub enum QueueMutationKind {Move,Remove,SendNow,SteerNow}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct QueueMutation {pub chat_id:String,pub id:String,pub action:QueueMutationKind,pub to_index:Option<usize>,pub operation_id:String}
#[derive(Clone,Copy,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub enum QueueEditKind {Begin,Renew,Commit,Cancel,Discard}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct QueueEdit {pub chat_id:String,pub id:String,pub action:QueueEditKind,pub editor_instance_id:Option<String>,pub lease_id:Option<String>,pub text:Option<String>,#[serde(default)] pub retained_attachments:Option<Vec<String>>,#[serde(default)] pub added_attachments:Vec<attachments::ComposerAttachment>,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct QueueEditResult {pub status:String,pub outcome:Option<String>,pub lease_id:Option<String>,pub text:Option<String>,pub current_text:Option<String>,#[ts(type="number | null")] pub expires_at_ms:Option<i64>}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct HarnessCatalogEntry {pub id:String,pub name:String,pub supports_steering:bool,pub steering_mode:String,pub reasoning_levels:Vec<String>,pub installed:bool,pub can_install:bool,pub enabled:Option<bool>}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct ModelChoice {pub id:String,pub label:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct ModelOption {pub id:String,pub label:String,pub choices:Vec<ModelChoice>,pub default_choice:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase")]
pub struct ModelCatalogEntry {pub id:String,pub label:String,pub description:Option<String>,pub reasoning_levels:Vec<String>,pub options:Vec<ModelOption>}
/// A chat on a project's plan, opened beside the planner chat: it is recorded as a chat session on the planner's run, never scheduled by the runner.
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct StartSideChat {pub project_id:String,pub planner_chat_id:String,pub prompt:String,pub harness:String,#[serde(default)] #[ts(optional = nullable)] pub model:Option<String>,pub operation_id:String}
#[derive(Clone,Debug,Deserialize,Serialize,TS)]
#[serde(tag="type",content="input",rename_all="camelCase",deny_unknown_fields)]
#[ts(rename="NextCommand")]
pub enum Command {StartSideChat(StartSideChat),AnswerAsk(AnswerAsk),ApprovePlan(ApprovePlan),RequestPlanRevision(RequestPlanRevision),StartRun(StartRun),SendMessage(SendMessage),Interrupt(Interrupt),RespondToInput(RespondToInput),RetryErroredTurn(RetryErroredTurn),ResumeInterruptedRun(InterruptedRunAction),DismissInterruptedRun(InterruptedRunAction),QueueMutation(QueueMutation),QueueEdit(QueueEdit)}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct CommandError {pub code:&'static str,pub message:String}
/// Definite refusals are replayed; an unknown engine outcome fails closed.
pub(crate) enum GuardError {Definite(String),OutcomeUnknown(String)}
impl From<String> for GuardError {fn from(value:String)->Self {Self::Definite(value)}}
impl From<&str> for GuardError {fn from(value:&str)->Self {Self::Definite(value.to_owned())}}
fn failed(message:impl ToString)->CommandError {CommandError{code:"failed",message:message.to_string()}}

pub struct NextBridge {pub(crate) store:Mutex<Store>,policy:tokio::sync::Mutex<WritePolicy>,pub(crate) runtime:Arc<dyn Runtime>,runner:Arc<dyn RunExecutor>,directory:PathBuf,last_deleted_purge:Mutex<std::time::Instant>,pub(crate) diff_cache:crate::extensions::ticket_diff::DiffCache}
impl NextBridge {
    /// Guard one extension command. `command_kind` must identify the immutable
    /// command and its input; use a deterministic digest when inputs vary.
    /// A pending record fails closed if dispatch succeeded but the process died
    /// before it could persist the result.
    pub(crate) async fn guarded<'a,F>(&'a self,command_kind:&str,operation_id:&str,dangerous:bool,action:F)->Result<serde_json::Value,CommandError>
    where F:FnOnce(&'a Self)->Pin<Box<dyn Future<Output=Result<serde_json::Value,GuardError>>+Send+'a>> {
        self.guarded_with_mode(command_kind,operation_id,dangerous,false,action).await
    }
    /// The store owns operation replay; no bridge-side pending record is used.
    pub(crate) async fn guarded_store<'a,F>(&'a self,command_kind:&str,operation_id:&str,dangerous:bool,action:F)->Result<serde_json::Value,CommandError>
    where F:FnOnce(&'a Self)->Pin<Box<dyn Future<Output=Result<serde_json::Value,GuardError>>+Send+'a>> {
        self.guarded_with_mode(command_kind,operation_id,dangerous,true,action).await
    }
    async fn guarded_with_mode<'a,F>(&'a self,command_kind:&str,operation_id:&str,dangerous:bool,idempotent_store:bool,action:F)->Result<serde_json::Value,CommandError>
    where F:FnOnce(&'a Self)->Pin<Box<dyn Future<Output=Result<serde_json::Value,GuardError>>+Send+'a>> {
        let mut policy=self.policy.lock().await;
        let path=self.directory.clone();let _lock=tokio::task::spawn_blocking(move || WritePolicy::lock_directory(&path)).await.map_err(failed)?.map_err(failed)?;
        
        if command_kind.is_empty() || operation_id.is_empty() || operation_id.len()>64 {return Err(failed("Invalid command or operation ID."))}
        if !idempotent_store {match policy.extension_status(operation_id,command_kind).map_err(failed)? {Some(Some(value))=>{if let Some(message)=value.get("error").and_then(serde_json::Value::as_str){return Err(failed(message))}return value.get("ok").cloned().ok_or_else(||failed("Invalid stored command result."))},Some(None)=>return Err(failed("The previous attempt has an unknown outcome; inspect the result before trying again.")),None=>{}}}
        let confirmation_key=serde_json::to_string(&(command_kind,operation_id)).map_err(failed)?;
        if !policy.confirm(&confirmation_key,operation_id,dangerous) {return Ok(json!({"status":"confirmationRequired"}))}
        policy.audit(&json!({"event":"commandAttempt","command":command_kind,"operationId":operation_id})).map_err(failed)?;
        if !idempotent_store {policy.record_extension(operation_id,command_kind,None).map_err(failed)?;}
        let result=match action(self).await {Ok(value)=>value,Err(GuardError::Definite(error))=>{if !idempotent_store {policy.record_extension(operation_id,command_kind,Some(json!({"error":error}))).map_err(failed)?;}return Err(failed(error))},Err(GuardError::OutcomeUnknown(error))=>return Err(failed(error))};
        if !idempotent_store {policy.record_extension(operation_id,command_kind,Some(json!({"ok":result}))).map_err(failed)?;}
        policy.audit(&json!({"event":"commandCompleted","command":command_kind,"operationId":operation_id})).map_err(failed)?;
        Ok(result)
    }
    pub async fn watch_queue(&self,chat_id:String)->Result<tokio::sync::mpsc::Receiver<QueueSnapshot>,String> {
        let mut source=self.runtime.watch_queue(&chat_id).await?;let (sender,receiver)=tokio::sync::mpsc::channel(16);
        tokio::spawn(async move {while let Some(mut value)=source.recv().await {if let Some(object)=value.as_object_mut() {object.insert("chatId".into(),json!(chat_id));}if let Ok(frame)=serde_json::from_value(value) {if sender.send(frame).await.is_err(){break}}}});Ok(receiver)
    }
    pub async fn interrupted_runs(&self)->Result<Vec<InterruptedRun>,String> {serde_json::from_value(self.runtime.interrupted_runs().await?).map_err(|e|e.to_string())}
    pub async fn list_harnesses(&self)->Result<Vec<HarnessCatalogEntry>,String> {serde_json::from_value(self.runtime.list_harnesses().await?).map_err(|e|e.to_string())}
    pub async fn list_models(&self,harness:&str)->Result<Vec<ModelCatalogEntry>,String> {serde_json::from_value(self.runtime.list_models(harness).await?).map_err(|e|e.to_string())}
    pub fn open(directory:impl AsRef<Path>,runtime:Arc<dyn Runtime>)->Result<Self,String>{
        Self::open_with_runner(directory,runtime,Arc::new(UnavailableRunner))
    }
    pub fn open_with_runner(directory:impl AsRef<Path>,runtime:Arc<dyn Runtime>,runner:Arc<dyn RunExecutor>)->Result<Self,String>{
        let directory=directory.as_ref().to_path_buf();
        let mut store=Store::open(&directory).map_err(|e|e.to_string())?;
        store.purge_deleted_projects_before(chrono::Utc::now() - chrono::Duration::days(30)).map_err(|e|e.to_string())?;
        crate::extensions::workflows_next::seed_store(&mut store).map_err(|e|e.to_string())?;
        Ok(Self {store:Mutex::new(store),policy:tokio::sync::Mutex::new(WritePolicy::load(directory.clone())),runtime,runner,directory,last_deleted_purge:Mutex::new(std::time::Instant::now()),diff_cache:Default::default()})
    }
    pub async fn open_with_recovery(directory:impl AsRef<Path>,runtime:Arc<dyn Runtime>,runner:Arc<dyn RunExecutor>)->Result<Self,String>{
        let bridge=Self::open_with_runner(directory,runtime,runner)?;
        bridge.runner.resume_all().await?;
        Ok(bridge)
    }
    pub async fn start_embedded(directory:impl AsRef<Path>)->Result<Self,String>{
        Self::start_embedded_mode(directory,false).await
    }
    pub async fn start_embedded_fixture(directory:impl AsRef<Path>)->Result<Self,String>{
        Self::start_embedded_mode(directory,true).await
    }
    async fn start_embedded_mode(directory:impl AsRef<Path>,fixture:bool)->Result<Self,String>{
        let directory=directory.as_ref().to_path_buf();
        let port=match std::env::var("MAST_NEXT_RUNTIME_PORT") {Ok(value)=>Some(value.parse::<u16>().map_err(|_|"Invalid Mast Next runtime port.".to_string())?),Err(std::env::VarError::NotPresent)=>None,Err(_)=>return Err("Invalid Mast Next runtime port.".into())};
        let runtime=Arc::new(if fixture {mast_next_runtime::embedded::EmbeddedRuntime::start_fixture(directory.join("runtime"),port.unwrap_or(mast_next_runtime::embedded::NEXT_PORT)).await} else {mast_next_runtime::embedded::EmbeddedRuntime::start_auto(directory.join("runtime"),port).await}.map_err(|e|e.to_string())?);
        let store=Store::open(&directory).map_err(|e|e.to_string())?;
        let runner=Arc::new(RunnerAdapter(mast_next_runner::runner::Runner::new(Arc::new(mast_next_runner::store::CoreStore::new(store)),runtime.clone())));
        Self::open_with_recovery(directory,Arc::new(EmbeddedAdapter(runtime)),runner).await
    }
    pub async fn run_fixture_scenario(&self)->Result<crate::fixture_scenario::ScenarioSummary,String>{
        crate::fixture_scenario::run(&self.directory,self.runner.as_ref()).await
    }
    #[cfg(unix)]
    pub async fn open_default()->Result<Self,String>{
        let started=std::time::Instant::now();
        let directory=mast_next_core::data_dir().map_err(|e|e.to_string())?;
        let runtime=Arc::new(mast_next_runtime::process::ProcessRuntime::connect_or_start(directory.clone()).await.map_err(|e|e.to_string())?);
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("startup runtime={}ms",started.elapsed().as_millis());}
        let store_started=std::time::Instant::now();
        let store=Store::open(&directory).map_err(|e|e.to_string())?;
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("startup runner_store={}ms",store_started.elapsed().as_millis());}
        let runner=Arc::new(RunnerAdapter(mast_next_runner::runner::Runner::new(Arc::new(mast_next_runner::store::CoreStore::new(store)),runtime.clone())));
        let recovery_started=std::time::Instant::now();
        let bridge=Self::open_with_recovery(directory,Arc::new(EmbeddedAdapter(runtime)),runner).await;
        if std::env::var_os("MAST_NEXT_STARTUP_TRACE").is_some() {eprintln!("startup bridge_and_recovery={}ms",recovery_started.elapsed().as_millis());}
        bridge
    }
    #[cfg(not(unix))]
    pub async fn open_default()->Result<Self,String>{Err("The process runtime is unavailable on this platform".into())}
    /// Pin the run to its persisted workflow and project execution root.
    /// Open a chat on a project's plan beside the planner chat. The planner session and its run are only read; the new chat is a chat session
    /// under a `plan-side-<n>` key on the planner's run, which no workflow node uses, so the runner never schedules or ends it. Retries of one
    /// operation id find the same chat and key.
    async fn start_side_chat(&self,op:&str,v:&StartSideChat)->Result<serde_json::Value,String> {
        use mast_next_core::{Chat,ChatSession,ChatState};
        if v.prompt.trim().is_empty() {return Err("Enter what the chat is for.".into())}
        let snapshot=self.project(&v.project_id)?;
        let planner=snapshot.chat_sessions.iter().find(|s|s.chat_id==v.planner_chat_id && s.chat_key=="planner").ok_or("This project has no planner chat.")?.clone();
        let cwd=snapshot.project.execution_root.clone().filter(|root|!root.trim().is_empty()).ok_or("The project has no execution directory.")?;
        let chat_id=format!("next-{}",mast_proto::derive_id(op,"side-chat"));
        let key=match snapshot.chat_sessions.iter().find(|s|s.run_id==planner.run_id && s.chat_id==chat_id) {
            Some(existing)=>existing.chat_key.clone(),
            None=>format!("plan-side-{}",snapshot.chat_sessions.iter().filter(|s|s.run_id==planner.run_id && s.chat_key.starts_with("plan-side-")).count()+1),
        };
        let planner_name=self.global()?.chats.into_iter().find(|c|c.id==v.planner_chat_id).map(|c|c.name).unwrap_or_default();
        let message=format!("{}\n\nThis chat continues the planning work on {} ({}). The planner chat is \"{}\" ({}); it keeps running and this chat is separate. Mast Next has no plan or decision sheet records yet, so the plan and sheet are in the planner chat.",v.prompt.trim(),snapshot.project.name,snapshot.project.id,planner_name,v.planner_chat_id);
        {
            let mut store=self.store.lock().map_err(|e|e.to_string())?;
            store.put_chat(&mast_proto::derive_id(op,"side-chat-record"),Chat {id:chat_id.clone(),project_id:Some(v.project_id.clone()),ticket_id:None,role:Some("agent".into()),name:"Chat on the plan".into(),harness:Some(v.harness.clone()),model:v.model.clone(),reasoning:None,model_options:Default::default(),state:ChatState::Idle,started_at:None,waiting_on_ask_id:None,archived:false}).map_err(|e|e.to_string())?;
            store.put_chat_session(&mast_proto::derive_id(op,"side-chat-session"),ChatSession {run_id:planner.run_id.clone(),chat_key:key,chat_id:chat_id.clone(),ended:false}).map_err(|e|e.to_string())?;
        }
        let open=SideChatOpen {harness:v.harness.clone(),model:v.model.clone(),prompt:message,operation_id:mast_proto::derive_id(op,"side-chat-send"),message_id:mast_proto::derive_id(op,"side-chat-message")};
        self.runtime.start_side_chat(&chat_id,&cwd,&open).await?;
        Ok(json!({"status":"done","chatId":chat_id}))
    }
    fn prepare_run(&self,mut run:Run)->Result<Run,String> {
        let snapshot=self.project(&run.project_id)?;
        if snapshot.project_workflow.is_none() { return Err("Attach a workflow to this project before starting a run.".into()); }
        let version=snapshot.workflow_versions.iter().find(|version|version.id==run.workflow_version_id).ok_or("The selected workflow version is unavailable.")?;
        let cwd=snapshot.project.execution_root.filter(|root|!root.trim().is_empty()).ok_or("The project has no execution directory.")?;
        run.current_node=Some(if run.ticket_id.is_some() {
            version.definition.nodes.values().find(|node|node.kind=="fanout" && node.body.is_some() && (node.over.as_deref()==Some("tickets") || node.body.as_ref().and_then(|body|body.scope.as_deref())==Some("ticket")))
                .and_then(|node|node.body.as_ref()).map(|body|body.entry.clone())
                .ok_or("This workflow has no ticket entry.")?
        } else { version.definition.start.clone() });
        run.cwd=Some(cwd);
        run.state=mast_next_core::RunState::Running;
        Ok(run)
    }
    pub fn global(&self)->Result<GlobalSnapshot,String>{
        let mut store=self.store.lock().map_err(|e|e.to_string())?;
        let mut last=self.last_deleted_purge.lock().map_err(|e|e.to_string())?;
        if last.elapsed() >= std::time::Duration::from_secs(86400) {
            store.purge_deleted_projects_before(chrono::Utc::now() - chrono::Duration::days(30)).map_err(|e|e.to_string())?;
            *last=std::time::Instant::now();
        }
        store.global_snapshot().map_err(|e|e.to_string())
    }
    pub fn recovery(&self)->Result<RecoverySnapshot,String>{
        let mut store=self.store.lock().map_err(|e|e.to_string())?;
        let mut last=self.last_deleted_purge.lock().map_err(|e|e.to_string())?;
        if last.elapsed() >= std::time::Duration::from_secs(86400) {
            store.purge_deleted_projects_before(chrono::Utc::now() - chrono::Duration::days(30)).map_err(|e|e.to_string())?;
            *last=std::time::Instant::now();
        }
        store.recovery_snapshot().map_err(|e|e.to_string())
    }
    pub fn project(&self,id:&str)->Result<ProjectSnapshot,String>{self.store.lock().map_err(|e|e.to_string())?.project_snapshot(id).map_err(|e|e.to_string())}
    pub fn watch_global(&self)->Result<std::sync::mpsc::Receiver<Change>,String>{self.store.lock().map_err(|e|e.to_string())?.subscribe_global().map_err(|e|e.to_string())}
    pub fn watch_project(&self,id:&str)->Result<std::sync::mpsc::Receiver<Change>,String>{self.store.lock().map_err(|e|e.to_string())?.subscribe_project(id).map_err(|e|e.to_string())}
    pub async fn execute(&self,command:Command)->Result<serde_json::Value,CommandError>{
        let mut policy=self.policy.lock().await;
        let path=self.directory.clone();let _lock=tokio::task::spawn_blocking(move || WritePolicy::lock_directory(&path)).await.map_err(failed)?.map_err(failed)?;
        
        let (name,op)=match &command {Command::StartSideChat(v)=>("startSideChat",&v.operation_id),Command::AnswerAsk(v)=>("answerAsk",&v.operation_id),Command::ApprovePlan(v)=>("approvePlan",&v.operation_id),Command::RequestPlanRevision(v)=>("requestPlanRevision",&v.operation_id),Command::StartRun(v)=>("startRun",&v.operation_id),Command::SendMessage(v)=>("sendMessage",&v.operation_id),Command::Interrupt(v)=>("interrupt",&v.operation_id),Command::RespondToInput(v)=>("respondToInput",&v.operation_id),Command::RetryErroredTurn(v)=>("retryErroredTurn",&v.operation_id),Command::ResumeInterruptedRun(v)=>("resumeInterruptedRun",&v.operation_id),Command::DismissInterruptedRun(v)=>("dismissInterruptedRun",&v.operation_id),Command::QueueMutation(v)=>("queueMutation",&v.operation_id),Command::QueueEdit(v)=>("queueEdit",&v.operation_id)};
        if op.is_empty() || op.len()>64 {return Err(failed("Invalid operation ID."))}
        let recovery=matches!(&command,Command::RetryErroredTurn(_)|Command::ResumeInterruptedRun(_)|Command::DismissInterruptedRun(_));
        let intent=if recovery {Some(serde_json::to_string(&command).map_err(failed)?)} else {None};
        if let Some(intent)=intent.as_deref() {match policy.recovery_status(op,intent).map_err(failed)? {Some(true)=>return Ok(json!({"status":"done"})),Some(false)=>return Err(failed("The previous attempt has an unknown outcome; inspect the chat before trying again.")),None=>{}}}
        match &command {Command::RetryErroredTurn(v)=>self.runtime.validate_retry(v).await.map_err(failed)?,Command::ResumeInterruptedRun(v)=>self.runtime.validate_interrupted(v,true).await.map_err(failed)?,Command::DismissInterruptedRun(v)=>self.runtime.validate_interrupted(v,false).await.map_err(failed)?,_=>{}}
        if let Command::Interrupt(v)=&command {if !policy.confirm(&v.chat_id,op,true) {return Ok(json!({"status":"confirmationRequired"}))}}
        if let Command::QueueMutation(v)=&command {if v.chat_id.is_empty() || v.id.is_empty(){return Err(failed("Queued message is unavailable."))}let confirm=matches!(v.action,QueueMutationKind::Remove|QueueMutationKind::SendNow);let key=format!("queue:{}:{}",v.chat_id,v.id);if !policy.confirm(&key,&format!("{op}:{:?}",v.action),confirm){return Ok(json!({"status":"confirmationRequired"}))}}
        if let Command::QueueEdit(v)=&command {if v.chat_id.is_empty() || v.id.is_empty(){return Err(failed("Queued message is unavailable."))}if matches!(v.action,QueueEditKind::Discard) && !policy.confirm(&format!("queue-edit:{}:{}",v.chat_id,v.id),op,true){return Ok(json!({"status":"confirmationRequired"}))}}
        if let Command::AnswerAsk(v)=&command {
            let snapshot=self.global().map_err(failed)?;
            if let Some(ask)=snapshot.inbox.groups.iter().flat_map(|group|group.asks.iter()).find(|ask|ask.id==v.ask_id) {
                let option=ask.options.iter().find(|option|option.key==v.resolution.key && option.label==v.resolution.label).ok_or_else(||failed("Resolution is not an ask option."))?;
                let intent=format!("{}:{}:{}",op,v.resolution.key,v.resolution.label);
                if !policy.confirm(&v.ask_id,&intent,option.danger || ask.destructive) {return Ok(json!({"status":"confirmationRequired"}))}
            }
        }
        if let Command::ApprovePlan(v)=&command {
            let snapshot=self.global().map_err(failed)?;
            if let Some(ask)=snapshot.inbox.groups.iter().flat_map(|group|group.asks.iter()).find(|ask|ask.id==v.ask_id) {
                let option=ask.options.iter().find(|option|option.key==v.resolution.key && option.label==v.resolution.label).ok_or_else(||failed("Resolution is not an ask option."))?;
                let intent=serde_json::to_string(v).map_err(failed)?;
                if !policy.confirm(&v.ask_id,&intent,option.danger || ask.destructive) {return Ok(json!({"status":"confirmationRequired"}))}
            }
        }
        policy.audit(&json!({"event":"commandAttempt","command":name,"operationId":op})).map_err(failed)?;
        if let Some(intent)=intent.as_deref() {policy.record_recovery(op,intent,false).map_err(failed)?;}
        let mut result=json!({"status":"done"});match &command {
            Command::AnswerAsk(v)=>self.store.lock().map_err(failed)?.resolve_ask(op,&v.ask_id,v.resolution.clone()).map_err(failed)?,
            Command::ApprovePlan(v)=>self.store.lock().map_err(failed)?.approve_plan_tickets(op,&v.ask_id,v.expected.clone(),v.expected_turn.clone(),v.tickets.clone(),v.resolution.clone()).map_err(failed)?,
            Command::RequestPlanRevision(v)=>self.store.lock().map_err(failed)?.request_plan_revision(op,&v.ask_id,v.expected.clone(),v.expected_turn.clone(),&v.action,&v.note).map_err(failed)?,
            Command::StartRun(v)=>{let mut run=self.prepare_run(v.run.clone()).map_err(failed)?;if let Some(config)=&v.config {run.default_chat_config=Some(config.clone());}self.runner.start_run(op,run).await.map_err(failed)?;},
            Command::StartSideChat(v)=>{result=self.start_side_chat(op,v).await.map_err(failed)?;},
            Command::SendMessage(v)=>self.runtime.send_message(v).await.map_err(failed)?,
            Command::Interrupt(v)=>{
                let project = self.global().map_err(failed)?.chats.into_iter().find(|chat|chat.id==v.chat_id).and_then(|chat|chat.project_id);
                let target = project.map(|project|self.project(&project)).transpose().map_err(failed)?
                    .and_then(|snapshot|snapshot.node_executions.into_iter().find(|execution|execution.state==mast_next_core::NodeState::Running && execution.chat.as_ref().is_some_and(|chat|chat.chat_id==v.chat_id)))
                    .map(|execution|(execution.run_id,execution.id));
                self.runtime.interrupt(v).await.map_err(failed)?;
                if let Some((run,execution))=target {self.runner.stop_execution(&run,&execution,&v.chat_id).await.map_err(failed)?;}
            },
            Command::RespondToInput(v)=>self.runtime.respond_to_input(v).await.map_err(failed)?,
            Command::RetryErroredTurn(v)=>self.runtime.retry_errored_turn(v).await.map_err(failed)?,
            Command::ResumeInterruptedRun(v)=>self.runtime.interrupted_run_action(v,true).await.map_err(failed)?,
            Command::DismissInterruptedRun(v)=>self.runtime.interrupted_run_action(v,false).await.map_err(failed)?,
            Command::QueueMutation(v)=>{let reply=self.runtime.queue_action(v).await.map_err(failed)?;let key=match v.action {QueueMutationKind::Move=>"changed",QueueMutationKind::Remove=>"removed",QueueMutationKind::SendNow|QueueMutationKind::SteerNow=>"sent"};let applied=reply.get(key).and_then(serde_json::Value::as_bool).ok_or_else(||failed("Invalid queue action result."))?;result["applied"]=json!(applied);},
            Command::QueueEdit(v)=>{result=self.runtime.queue_edit(v).await.map_err(failed)?;let object=result.as_object_mut().ok_or_else(||failed("Invalid queue edit result."))?;object.insert("status".into(),json!("done"));let typed:QueueEditResult=serde_json::from_value(result).map_err(failed)?;result=serde_json::to_value(typed).map_err(failed)?;},
        }
        if let Some(intent)=intent.as_deref() {policy.record_recovery(op,intent,true).map_err(failed)?;}
        policy.audit(&json!({"event":"commandCompleted","command":name,"operationId":op})).map_err(failed)?;
        Ok(result)
    }
}

#[derive(Deserialize)]
struct Fixture {version:u32,projects:Vec<mast_next_core::Project>,tickets:Vec<mast_next_core::Ticket>,dependencies:Vec<mast_next_core::TicketDependency>,asks:Vec<mast_next_core::Ask>}
/// Seed only a dedicated empty dev store. The fixture is scrubbed and contains no runtime history.
pub fn seed_fixture(directory:impl AsRef<Path>)->Result<(),String> {
    let directory=directory.as_ref();
    let mut store=Store::open(directory).map_err(|e|e.to_string())?;
    let marker=directory.join("fixture-seeding");
    if !marker.exists() {
        if store.global_snapshot().map_err(|e|e.to_string())?.revision != 0 {return Ok(())}
        std::fs::write(&marker,b"T6 fixture v1").map_err(|e|e.to_string())?;
    }
    // Match a fresh application's startup before adding fixture workflows.
    crate::extensions::workflows_next::seed_store(&mut store).map_err(|e|e.to_string())?;
    let fixture:Fixture=serde_json::from_str(include_str!("../../../../crates/next-core/tests/fixtures/real/fixture.json")).map_err(|e|format!("Invalid fixture: {e}"))?;
    if fixture.version!=1 {return Err("Unsupported fixture version".into())}
    let definition=json!({"version":1,"name":"sample","title":"Sample workflow","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]});
    for project in fixture.projects {
        let workflow=mast_next_core::Workflow{id:project.workflow_id.clone(),name:"Sample workflow".into()};
        let version:mast_next_core::WorkflowVersion=serde_json::from_value(json!({"id":format!("version-{}",project.id),"workflowId":workflow.id,"definition":definition,"layout":null})).map_err(|e|format!("Invalid fixture workflow: {e}"))?;
        store.create_project(&format!("fixture-project-{}",project.id),project,workflow,version).map_err(|e|e.to_string())?;
    }
    for ticket in fixture.tickets {store.add_ticket(&format!("fixture-ticket-{}",ticket.id),ticket,vec![]).map_err(|e|e.to_string())?;}
    for (index,dependency) in fixture.dependencies.into_iter().enumerate() {store.add_dependency(&format!("fixture-dependency-{index}"),dependency).map_err(|e|e.to_string())?;}
    for mut ask in fixture.asks {let resolution=ask.resolution.take();let id=ask.id.clone();store.raise_ask(&format!("fixture-ask-{id}"),ask).map_err(|e|e.to_string())?;if let Some(resolution)=resolution {store.resolve_ask(&format!("fixture-resolution-{id}"),&id,resolution).map_err(|e|e.to_string())?;}}
    std::fs::remove_file(marker).map_err(|e|e.to_string())?;
    Ok(())
}

impl NextBridge {
    pub async fn vitals(&self)->serde_json::Value {
        let running=self.global().map(|snapshot|snapshot.map.projects.iter().map(|project|project.running_count).sum::<usize>()).unwrap_or(0);
        let mut system=sysinfo::System::new_all();system.refresh_memory();system.refresh_cpu_usage();
        tokio::time::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL).await;system.refresh_cpu_usage();
        let disks=sysinfo::Disks::new_with_refreshed_list();
        let free=disks.list().iter().find(|disk|disk.mount_point()==Path::new("/")).map(|disk|disk.available_space());
        json!({"working":running,"waiting":0,"idle":0,"cpuPercent":system.global_cpu_usage(),"memoryUsedBytes":system.used_memory(),"memoryTotalBytes":system.total_memory(),"diskFreeBytes":free,"accounts":[]})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn old_seed(dir:&Path)->(mast_next_core::Workflow,mast_next_core::WorkflowVersion) {
        let definition=mast_next_core::inspect_workflow(include_str!("../../../../crates/next-core/fixtures/cofactr-project-v1.json")).definition.unwrap();
        let workflow=mast_next_core::Workflow{id:"cofactr-project".into(),name:"Cofactr project".into()};
        let version=mast_next_core::WorkflowVersion{id:"cofactr-project-initial".into(),workflow_id:workflow.id.clone(),definition,layout:None};
        Store::open(dir).unwrap().seed_workflow_if_empty("seed-cofactr-workflow",workflow.clone(),version.clone()).unwrap();
        (workflow,version)
    }
    #[test]
    fn open_upgrades_only_untouched_legacy_seed_once() {
        let dir=tempfile::tempdir().unwrap();
        let (_,old)=old_seed(dir.path());
        for _ in 0..2 {
            let bridge=NextBridge::open(dir.path(),Arc::new(UnavailableRuntime)).unwrap();
            let library=bridge.store.lock().unwrap().workflow_library().unwrap();
            // Legacy seed plus the upgrades v2, v3 and v4; reopening must not add more.
            assert_eq!(library.versions.len(),4);
            assert_eq!(library.versions.iter().find(|v|v.id==old.id),Some(&old));
            assert_eq!(library.versions.iter().find(|v|v.id=="cofactr-project-v2").unwrap().definition.version,2);
        }
    }
    #[test]
    fn open_leaves_edited_legacy_seed_alone() {
        let dir=tempfile::tempdir().unwrap();
        let (_,old)=old_seed(dir.path());
        let mut edited=old.clone();edited.id="user-edit".into();edited.definition.title="Michael's edit".into();
        Store::open(dir.path()).unwrap().save_workflow_version("edit",edited.clone()).unwrap();
        let bridge=NextBridge::open(dir.path(),Arc::new(UnavailableRuntime)).unwrap();
        let library=bridge.store.lock().unwrap().workflow_library().unwrap();
        assert_eq!(library.versions.len(),2);
        assert!(library.versions.contains(&old));assert!(library.versions.contains(&edited));
    }
    #[test]
    fn fresh_bridge_seeds_preset_once() {
        let dir=tempfile::tempdir().unwrap();
        for _ in 0..2 {
            let bridge=NextBridge::open(dir.path(),Arc::new(UnavailableRuntime)).unwrap();
            let library=bridge.store.lock().unwrap().workflow_library().unwrap();
            assert_eq!(library.workflows.iter().filter(|workflow|workflow.id=="cofactr-project" && workflow.name=="Cofactr project").count(),1);
            assert_eq!(library.versions.iter().filter(|version|version.id=="cofactr-project-initial").count(),1);
        }
    }
    #[test]
    fn transcript_checks_require_the_initial_reset_frame() {
        let messages=transcript_reset(json!({"reset":[{"id":"message-a","role":"assistant","parts":[],"createdAt":0,"deviceId":"device-a"}]})).unwrap();
        assert_eq!(messages[0].id,"message-a");
        assert!(transcript_reset(json!({"upsert":[],"append":[],"remove":[],"count":0})).is_err());
    }
    #[test]
    fn run_uses_pinned_definition_and_project_directory() {
        let dir=tempfile::tempdir().unwrap();let mut store=Store::open(dir.path()).unwrap();
        let project:mast_next_core::Project=serde_json::from_value(json!({"id":"project-a","name":"Example","workflowId":"workflow-a","executionRoot":"/example"})).unwrap();
        let workflow=mast_next_core::Workflow{id:"workflow-a".into(),name:"Example".into()};
        let version:mast_next_core::WorkflowVersion=serde_json::from_value(json!({"id":"version-a","workflowId":"workflow-a","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"finish","nodes":{"finish":{"kind":"end","title":"Finish"}},"edges":[]},"layout":null})).unwrap();
        store.create_project("create",project,workflow,version).unwrap();drop(store);
        let bridge=NextBridge::open(dir.path(),Arc::new(UnavailableRuntime)).unwrap();
        let run:Run=serde_json::from_value(json!({"id":"run-a","projectId":"project-a","ticketId":null,"workflowVersionId":"version-a","title":"Example","state":"queued","currentNode":"wrong","cwd":"/wrong"})).unwrap();
        let prepared=bridge.prepare_run(run.clone()).unwrap();assert_eq!(prepared.current_node.as_deref(),Some("finish"));assert_eq!(prepared.cwd.as_deref(),Some("/example"));assert_eq!(prepared.state,mast_next_core::RunState::Running);
        let mut missing=run;missing.workflow_version_id="missing".into();assert!(bridge.prepare_run(missing).unwrap_err().contains("workflow version"));
    }
    #[test]
    fn ticket_run_starts_at_the_ticket_body() {
        let dir=tempfile::tempdir().unwrap();let mut store=Store::open(dir.path()).unwrap();
        let project:mast_next_core::Project=serde_json::from_value(json!({"id":"project-a","name":"Example","workflowId":"workflow-a","executionRoot":"/example"})).unwrap();
        let workflow=mast_next_core::Workflow{id:"workflow-a".into(),name:"Example".into()};
        let definition=serde_json::from_str(include_str!("../../../../crates/workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let version=mast_next_core::WorkflowVersion{id:"version-a".into(),workflow_id:"workflow-a".into(),definition,layout:None};
        store.create_project("create",project,workflow,version).unwrap();drop(store);
        let bridge=NextBridge::open(dir.path(),Arc::new(UnavailableRuntime)).unwrap();
        let run:Run=serde_json::from_value(json!({"id":"run-a","projectId":"project-a","ticketId":"ticket-a","workflowVersionId":"version-a","title":"Example","state":"queued","currentNode":null})).unwrap();
        assert_eq!(bridge.prepare_run(run).unwrap().current_node.as_deref(),Some("design"));
    }
    #[test]
    fn unattached_project_reports_why_a_run_cannot_start() {
        let dir=tempfile::tempdir().unwrap();let mut store=Store::open(dir.path()).unwrap();
        let plan:mast_next_core::ImportPlan=serde_json::from_value(json!({"project":{"id":"p","name":"Imported","workflowId":"placeholder"},"workflow":{"id":"placeholder","name":"Imported"},"version":{"id":"v","workflowId":"placeholder","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]},"layout":null},"tickets":[],"dependencies":[]})).unwrap();
        store.apply_project_import(plan,"import").unwrap();drop(store);
        let bridge=NextBridge::open(dir.path(),Arc::new(UnavailableRuntime)).unwrap();
        let run:Run=serde_json::from_value(json!({"id":"r","projectId":"p","workflowVersionId":"v","title":"Run","state":"queued","currentNode":null})).unwrap();
        assert_eq!(bridge.prepare_run(run).unwrap_err(),"Attach a workflow to this project before starting a run.");
    }
    #[test]
    fn composer_uses_stored_model_and_refuses_missing_config() {
        let mut chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat-a","deviceId":"device-a","title":null,"archived":false,"cwd":"/example","branch":null,"checkoutId":null,"config":{"harness":"codex","model":"model-a","reasoning":"high","sandbox":"workspace-write","modelOptions":{"mode":"fast"},"autoApprove":false},"lastMessagePreview":null,"lastMessageAt":null,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        let request=composer_request(chat.clone()," Hello ").unwrap();
        assert_eq!(request.harness,Some(mast_proto::HarnessId::Codex));assert_eq!(request.model.as_deref(),Some("model-a"));assert_eq!(request.model_options["mode"],"fast");assert_eq!(request.prompt,"Hello");
        chat.config=None;assert!(composer_request(chat,"Hello").unwrap_err().contains("configuration is unavailable"));
    }
}
