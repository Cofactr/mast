use mast_rpc::{methods, RpcClient, RpcError};
use serde_json::Value;

// EngineReady is the startup barrier. The remaining methods supply read-only
// snapshot, transcript, PR and account data to the bridge.
const ALLOWED_METHODS: &[&str] = &[
    methods::ENGINE_INFO, methods::ENGINE_READY, methods::WATCH_SPACES,
    methods::WATCH_CHATS, methods::WATCH_DOC_MESSAGES, methods::WATCH_WORK_OUTLINE,
    methods::PR_STATUS, methods::WATCH_TRACKER_PR_CACHE, methods::LIST_AGENT_ACCOUNTS,
    methods::LIST_MANAGED_ACCOUNTS,
];

pub fn validate_method(method: &str) -> Result<(), RpcError> {
    if ALLOWED_METHODS.contains(&method) { Ok(()) } else { Err(RpcError::Failed(format!("method not allowed: {method}"))) }
}

pub async fn call(client: &RpcClient, method: &str, params: Value) -> Result<Value, RpcError> {
    validate_method(method)?;
    client.call(method, params).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn denies_mutation_and_unknown_methods() {
        for method in [methods::MUTATE, methods::WORK_OUTLINE_MUTATE, methods::STOP_ENGINE, "Unknown"] {
            assert!(validate_method(method).is_err());
        }
        assert!(validate_method(methods::WATCH_CHATS).is_ok());
    }
}
