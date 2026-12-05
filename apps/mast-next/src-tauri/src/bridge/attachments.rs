use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// An image staged by the composer. Its identity remains stable on retry.
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComposerAttachment {
    pub upload_id: String,
    pub file_name: String,
    pub data: String,
}

pub(super) async fn upload(
    runtime: &dyn mast_next_runtime::runtime::Runtime,
    attachments: &[ComposerAttachment],
) -> Result<Vec<String>, String> {
    let mut paths = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        paths.push(runtime.upload_attachment(&attachment.upload_id, &attachment.file_name, &attachment.data)
            .await.map_err(|error| error.to_string())?);
    }
    Ok(paths)
}

pub(super) fn prompt(text: &str, paths: &[String]) -> String {
    if paths.is_empty() { return text.trim().to_owned(); }
    let body = if text.trim().is_empty() { "See the attached image(s)." } else { text.trim() };
    let references = paths.iter().map(|path| format!("- {path}")).collect::<Vec<_>>().join("\n");
    format!("{body}\n\nAttached images (local files — open them to view):\n{references}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::next_bridge::{EmbeddedAdapter, Runtime as BridgeRuntime, SendMessage};
    use async_trait::async_trait;
    use mast_next_runtime::runtime::{ChatId, Runtime, RuntimeError, RuntimeEvent, SendOutcome};
    use std::sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}};
    use tokio::sync::mpsc;

    #[derive(Default)]
    struct FakeRuntime { uploads: Mutex<Vec<String>>, sends: Mutex<Vec<(String, String, mast_proto::RunRequest)>>, fail_send: AtomicBool }
    #[async_trait]
    impl Runtime for FakeRuntime {
        async fn upload_attachment(&self, id: &str, _: &str, _: &str) -> Result<String, RuntimeError> {
            self.uploads.lock().unwrap().push(id.into());
            Ok(format!("/profile/uploads/{id}.png"))
        }
        async fn shutdown(&self) {}
        async fn create_chat(&self, _: &ChatId, _: std::path::PathBuf, _: Option<mast_proto::ChatConfig>) -> Result<(), RuntimeError> { Ok(()) }
        async fn command(&self, _: &ChatId, _: &str, _: mast_doc::SessionCommandPayload) -> Result<String, RuntimeError> { unreachable!() }
        async fn send_message(&self, _: &ChatId, operation: &str, request: mast_proto::RunRequest, message: String) -> Result<SendOutcome, RuntimeError> {
            self.sends.lock().unwrap().push((operation.into(), message, request));
            if self.fail_send.swap(false, Ordering::SeqCst) { return Err(RuntimeError::Engine("lost acknowledgement".into())); }
            Ok(SendOutcome::Started)
        }
        async fn watch_chats(&self) -> Result<mpsc::Receiver<Vec<mast_proto::Chat>>, RuntimeError> {
            let (tx, rx) = mpsc::channel(1);
            let chat = serde_json::from_value(serde_json::json!({"id":"chat","deviceId":"device","archived":false,"cwd":"/work","createdAt":"2026-01-01T00:00:00Z","config":{"harness":"mock","model":"mock-1","reasoning":null,"modelOptions":{},"sandbox":"workspace-write","autoApprove":false}})).unwrap();
            tx.try_send(vec![chat]).unwrap(); Ok(rx)
        }
        async fn watch_sessions(&self) -> Result<mpsc::Receiver<Vec<mast_proto::Session>>, RuntimeError> { Ok(mpsc::channel(1).1) }
        async fn watch_transcript(&self, _: &ChatId) -> Result<mpsc::Receiver<serde_json::Value>, RuntimeError> { Ok(mpsc::channel(1).1) }
        async fn watch_events(&self, _: &ChatId, _: u64) -> Result<mpsc::Receiver<Result<RuntimeEvent, RuntimeError>>, RuntimeError> { Ok(mpsc::channel(1).1) }
    }

    #[tokio::test]
    async fn retries_reuse_upload_and_message_ids() {
        let fake = Arc::new(FakeRuntime::default());
        fake.fail_send.store(true, Ordering::SeqCst);
        let adapter = EmbeddedAdapter(fake.clone());
        let command = SendMessage { chat_id: "chat".into(), text: "Look".into(), operation_id: "operation".into(), attachments: vec![ComposerAttachment { upload_id: "upload".into(), file_name: "image.png".into(), data: "YWJj".into() }] };
        assert!(BridgeRuntime::send_message(&adapter, &command).await.is_err());
        BridgeRuntime::send_message(&adapter, &command).await.unwrap();
        assert_eq!(*fake.uploads.lock().unwrap(), vec!["upload", "upload"]);
        let sends = fake.sends.lock().unwrap();
        assert_eq!(sends[0], sends[1]);
        assert_eq!(sends[0].0, "operation");
        assert_eq!(sends[0].1, "operation");
        assert_eq!(sends[0].2.attachments, vec!["/profile/uploads/upload.png"]);
        assert!(sends[0].2.prompt.contains("/profile/uploads/upload.png"));
    }
}
