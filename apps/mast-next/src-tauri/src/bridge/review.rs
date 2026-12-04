use mast_rpc::{methods, RpcError};
use serde_json::{json, Value};

use super::{call, Bridge};

impl Bridge {
    /// Read the current revision of a linked artifact from the engine.
    pub async fn artifact_content(&self, artifact_id: &str) -> Result<Value, RpcError> {
        if artifact_id.trim().is_empty() {
            return Err(RpcError::Failed("artifactId is required".into()));
        }
        let client = self.client.read().await.clone();
        call(&client, methods::ARTIFACT_CONTENT, json!({"artifactId": artifact_id})).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcReply, RpcService};
    use std::sync::Arc;

    struct FakeEngine;
    #[async_trait]
    impl RpcService for FakeEngine {
        async fn handle(&self, method: &str, params: Value) -> Result<RpcReply, RpcError> {
            assert_eq!(method, methods::ARTIFACT_CONTENT);
            assert_eq!(params["artifactId"], "artifact-example");
            Ok(RpcReply::Value(json!({"artifactId":"artifact-example","kind":"markdown","content":"Example"})))
        }
    }

    #[tokio::test]
    async fn reads_artifact_content_from_engine() {
        let client = mast_rpc::memory_client(Arc::new(FakeEngine));
        let result = call(&client, methods::ARTIFACT_CONTENT, json!({"artifactId":"artifact-example"})).await.unwrap();
        assert_eq!(result["content"], "Example");
    }
}
