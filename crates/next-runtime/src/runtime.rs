//! The interface between Mast Next's identifiers and its agent runtime.

use async_trait::async_trait;
use mast_doc::SessionCommandPayload;
use mast_proto::AgentEvent;
use mast_proto::{Chat, ChatConfig, RunRequest, Session, UserInputAnswer};
use serde_json::Value;
use std::path::PathBuf;
use tokio::sync::mpsc;

/// An identifier owned by Mast Next, rather than the engine's chat registry.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ChatId(pub String);

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct RuntimeEvent {
    pub sequence: u64,
    pub event: AgentEvent,
}

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("{0}")]
    Engine(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum SendOutcome { Queued, Started }

/// Durable status of a runtime command. `Accepted` means the engine applied
/// the command; it does not imply that the resulting turn succeeded.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum CommandStatus { Pending, Accepted, Rejected { reason:String }, Expired }

#[derive(Clone,Debug,serde::Serialize,serde::Deserialize)]
pub enum QueueAction {
    Move { id:String, to_index:usize }, Remove { id:String }, SendNow { id:String }, SteerNow { id:String },
    BeginEdit { id:String, editor_instance_id:String }, RenewEdit { id:String, lease_id:String },
    FinishEdit { id:String, lease_id:String, action:String, text:Option<String> },
}

/// The contract is independent of whether the engine is embedded or remote.
#[async_trait]
pub trait Runtime: Send + Sync {
    async fn upload_attachment(&self, _upload_id: &str, _file_name: &str, _data: &str) -> Result<String, RuntimeError> {
        Err(RuntimeError::Engine("Attachment uploads are unavailable".into()))
    }
    async fn shutdown(&self);
    async fn workspace_search(&self, _id: &ChatId, _checkout: &str, _kind: crate::search::SearchKind) -> Result<mpsc::Receiver<Value>, RuntimeError> { Err(RuntimeError::Engine("Workspace search is unavailable".into())) }
    async fn list_harnesses(&self) -> Result<Value, RuntimeError> {
        Err(RuntimeError::Engine("Harness catalog is unavailable".into()))
    }
    async fn list_models(&self, _harness: &str) -> Result<Value, RuntimeError> {
        Err(RuntimeError::Engine("Model catalog is unavailable".into()))
    }
    async fn interrupted_runs(&self) -> Result<Vec<mast_proto::InterruptedRun>,RuntimeError> {Err(RuntimeError::Engine("Interrupted runs are unavailable".into()))}
    async fn resume_interrupted_run(&self,_id:&ChatId)->Result<bool,RuntimeError> {Err(RuntimeError::Engine("Resume is unavailable".into()))}
    async fn dismiss_interrupted_run(&self,_id:&ChatId)->Result<(),RuntimeError> {Err(RuntimeError::Engine("Dismiss is unavailable".into()))}
    async fn retry_errored_turn(&self,_id:&ChatId,_error_entry_id:&str)->Result<bool,RuntimeError> {Err(RuntimeError::Engine("Retry is unavailable".into()))}
    async fn watch_queue(&self,_id:&ChatId)->Result<mpsc::Receiver<Value>,RuntimeError> {Err(RuntimeError::Engine("Queue watch is unavailable".into()))}
    async fn queue_action(&self,_id:&ChatId,_action:QueueAction)->Result<Value,RuntimeError> {Err(RuntimeError::Engine("Queue actions are unavailable".into()))}
    /// Queue a message with a stable identifier, including when the chat is idle.
    async fn queue_message_with_id(&self, _id: &ChatId, _message_id: &str, _text: &str) -> Result<(), RuntimeError> {
        Err(RuntimeError::Engine("Queueing with a stable message id is unsupported".into()))
    }
    /// Queue behind a running turn, or start a turn when idle. The operation
    /// and message IDs are stable across retries of the same send.
    async fn send_message(&self, id:&ChatId, operation_id:&str, request:RunRequest, message_id:String) -> Result<SendOutcome, RuntimeError>;
    /// Durably queue text under a stable message ID, even if the chat is idle.
    /// Repeating the same ID must not start or queue a second turn, including
    /// while the engine is promoting the original queue row to a turn.
    async fn queue_message_with_id(&self, _id:&ChatId, _message_id:&str, _text:&str) -> Result<(), RuntimeError> {
        Err(RuntimeError::Engine("Stable message queueing is unavailable".into()))
    }
    async fn create_chat(
        &self,
        id: &ChatId,
        cwd: PathBuf,
        config: Option<ChatConfig>,
    ) -> Result<(), RuntimeError>;
    /// An operation id identifies one immutable command within a chat. Reusing
    /// it retries that command; callers must not reuse it for different input.
    async fn command(
        &self,
        id: &ChatId,
        operation_id: &str,
        command: SessionCommandPayload,
    ) -> Result<String, RuntimeError>;
    /// `command_id` is the stable identifier returned by `command` / `run`.
    async fn command_status(&self, _id:&ChatId, _command_id:&str)->Result<CommandStatus,RuntimeError> {
        Err(RuntimeError::Engine("Command status is not supported by this runtime".into()))
    }
    /// Emits the current status first, followed by changes; errors are explicit.
    async fn watch_command_status(&self, _id:&ChatId, _command_id:&str)->Result<mpsc::Receiver<Result<CommandStatus,RuntimeError>>,RuntimeError> {
        Err(RuntimeError::Engine("Command status watch is not supported by this runtime".into()))
    }
    async fn watch_chats(&self) -> Result<mpsc::Receiver<Vec<Chat>>, RuntimeError>;
    async fn watch_sessions(&self) -> Result<mpsc::Receiver<Vec<Session>>, RuntimeError>;
    /// Current chat status, including the persisted status after engine restart.
    async fn session(&self, id: &ChatId) -> Result<Option<Session>, RuntimeError> {
        let mut sessions = self.watch_sessions().await?;
        Ok(tokio::time::timeout(std::time::Duration::from_millis(500), sessions.recv()).await.ok().flatten().and_then(|rows| rows.into_iter().find(|row| row.chat_id == id.0)))
    }
    /// Durable assistant-message ID of the most recent successfully completed turn.
    async fn last_completed_turn(&self, _id: &ChatId) -> Result<Option<String>, RuntimeError> {
        Err(RuntimeError::Engine("Turn completion lookup is unavailable".into()))
    }
    async fn watch_transcript(&self, id: &ChatId) -> Result<mpsc::Receiver<Value>, RuntimeError>;
    async fn watch_events(
        &self,
        id: &ChatId,
        after_sequence: u64,
    ) -> Result<mpsc::Receiver<Result<RuntimeEvent, RuntimeError>>, RuntimeError>;

    /// `request.worktree.branch` carries an optional explicit worktree branch
    /// to the embedded host unchanged.
    async fn run(
        &self,
        id: &ChatId,
        operation_id: &str,
        request: RunRequest,
        message_id: String,
    ) -> Result<String, RuntimeError> {
        self.command(
            id,
            operation_id,
            SessionCommandPayload::Run {
                request,
                message_id,
            },
        )
        .await
    }
    async fn steer(
        &self,
        id: &ChatId,
        operation_id: &str,
        prompt: String,
        message_id: Option<String>,
    ) -> Result<String, RuntimeError> {
        self.command(
            id,
            operation_id,
            SessionCommandPayload::Steer { prompt, message_id },
        )
        .await
    }
    async fn interrupt(&self, id: &ChatId, operation_id: &str) -> Result<String, RuntimeError> {
        self.command(id, operation_id, SessionCommandPayload::Interrupt {})
            .await
    }
    async fn respond_to_input(
        &self,
        id: &ChatId,
        operation_id: &str,
        request_id: String,
        answers: Vec<UserInputAnswer>,
    ) -> Result<String, RuntimeError> {
        self.command(
            id,
            operation_id,
            SessionCommandPayload::RespondInput {
                request_id,
                answers,
            },
        )
        .await
    }
}
