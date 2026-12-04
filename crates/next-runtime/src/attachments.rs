use crate::runtime::RuntimeError;
use mast_rpc::{RpcClient, methods};
use serde_json::json;
use std::time::Duration;

const CHUNK_SIZE: usize = 680_000;
const MAX_ENCODED_BYTES: usize = 32 * 1024 * 1024;

async fn upload_chunk(client: &RpcClient, upload_id: &str, seq: usize, data: &str) -> Result<(), RuntimeError> {
    let params = json!({"uploadId": upload_id, "seq": seq, "data": data});
    let timeout = Duration::from_secs(if seq < 3 { 90 } else { 30 });
    for attempt in 0..3 {
        match tokio::time::timeout(timeout, client.call(methods::UPLOAD_CHUNK, params.clone())).await {
            Ok(Ok(_)) => return Ok(()),
            error if attempt == 2 => return Err(RuntimeError::Engine(format!("Attachment chunk failed: {error:?}"))),
            _ => tokio::time::sleep(Duration::from_millis(50 * (attempt + 1) * (seq as u64 + 1))).await,
        }
    }
    unreachable!()
}

pub(crate) async fn upload(client: &RpcClient, upload_id: &str, file_name: &str, data: &str) -> Result<String, RuntimeError> {
    if upload_id.is_empty() || file_name.is_empty() || data.len() > MAX_ENCODED_BYTES
        || !data.is_ascii() || data.bytes().any(|b| !b.is_ascii_alphanumeric() && !b"+/=".contains(&b))
    {
        return Err(RuntimeError::Engine("Invalid attachment data or identity".into()));
    }
    let chunks: Vec<&str> = if data.is_empty() { vec![""] } else {
        data.as_bytes().chunks(CHUNK_SIZE).map(|chunk| std::str::from_utf8(chunk).expect("ASCII")).collect()
    };
    let deadline = Duration::from_secs((120 + 15 * chunks.len() as u64).min(900));
    let work = async {
        for attempt in 0..3 {
            for (group, batch) in chunks.chunks(3).enumerate() {
                let start = group * 3;
                let first = upload_chunk(client, upload_id, start, batch[0]);
                let second = async { if let Some(data) = batch.get(1) { upload_chunk(client, upload_id, start + 1, data).await } else { Ok(()) } };
                let third = async { if let Some(data) = batch.get(2) { upload_chunk(client, upload_id, start + 2, data).await } else { Ok(()) } };
                let (a,b,c) = tokio::join!(first, second, third);
                a?; b?; c?;
            }
            let commit = json!({"uploadId": upload_id, "fileName": file_name});
            match tokio::time::timeout(Duration::from_secs(150), client.call(methods::UPLOAD_COMMIT, commit)).await {
                Ok(Ok(value)) => return value.get("path").and_then(|value| value.as_str()).map(str::to_owned)
                    .ok_or_else(|| RuntimeError::Engine("Attachment upload returned no path".into())),
                error if attempt == 2 => return Err(RuntimeError::Engine(format!("Attachment commit failed: {error:?}"))),
                _ => tokio::time::sleep(Duration::from_millis(50 * (attempt + 1))).await,
            }
        }
        unreachable!()
    };
    tokio::time::timeout(deadline, work).await.map_err(|_| RuntimeError::Engine("Attachment upload timed out".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcError, RpcReply, RpcService};
    use std::sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}};

    #[derive(Default)]
    struct UploadService {
        calls: Mutex<Vec<(String, serde_json::Value)>>,
        lose_chunk: AtomicBool,
        lose_commit: AtomicBool,
    }
    #[async_trait]
    impl RpcService for UploadService {
        async fn handle(&self, method: &str, params: serde_json::Value) -> Result<RpcReply, RpcError> {
            self.calls.lock().unwrap().push((method.into(), params));
            if method == methods::UPLOAD_CHUNK && self.lose_chunk.swap(false, Ordering::SeqCst) {
                return Err(RpcError::Failed("lost chunk acknowledgement".into()));
            }
            if method == methods::UPLOAD_COMMIT && self.lose_commit.swap(false, Ordering::SeqCst) {
                return Err(RpcError::Failed("lost commit acknowledgement".into()));
            }
            match method {
                methods::UPLOAD_CHUNK => Ok(RpcReply::Value(json!({"ok":true}))),
                methods::UPLOAD_COMMIT => Ok(RpcReply::Value(json!({"path":"/profile/uploads/image.png"}))),
                _ => Err(RpcError::UnknownMethod(method.into())),
            }
        }
    }
    #[tokio::test]
    async fn retries_reuse_upload_identity_and_chunks() {
        let service = Arc::new(UploadService::default());
        service.lose_chunk.store(true, Ordering::SeqCst);
        service.lose_commit.store(true, Ordering::SeqCst);
        let client = mast_rpc::memory_client(service.clone());
        let data = "A".repeat(CHUNK_SIZE + 4);
        assert_eq!(upload(&client, "upload-a", "image.png", &data).await.unwrap(), "/profile/uploads/image.png");
        let calls = service.calls.lock().unwrap();
        assert!(calls.iter().all(|(_, value)| value["uploadId"] == "upload-a"));
        let chunks: Vec<_> = calls.iter().filter(|(method, _)| method == methods::UPLOAD_CHUNK).collect();
        assert!(chunks.iter().filter(|(_, value)| value["seq"] == 0).count() >= 3);
        assert!(chunks.iter().any(|(_, value)| value["seq"] == 1 && value["data"] == "AAAA"));
        assert_eq!(calls.iter().filter(|(method, _)| method == methods::UPLOAD_COMMIT).count(), 2);
    }

    #[tokio::test]
    async fn rejects_invalid_and_oversized_uploads_before_rpc() {
        let service = Arc::new(UploadService::default());
        let client = mast_rpc::memory_client(service.clone());
        assert!(upload(&client, "u", "image.png", "bad!").await.is_err());
        assert!(upload(&client, "u", "image.png", &"A".repeat(MAX_ENCODED_BYTES + 4)).await.is_err());
        assert!(service.calls.lock().unwrap().is_empty());
    }
}
