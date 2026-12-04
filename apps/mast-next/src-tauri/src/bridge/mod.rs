use mast_rpc::{methods, RpcClient, RpcError};
use serde_json::Value;
use std::sync::Arc;
use mast_rpc::RpcSubscription;
use mast_proto::{AgentAccountsSnapshot, Chat, Session, Space, WorkOutlineSnapshot};
use tokio::sync::{broadcast, RwLock};
use std::collections::HashMap;

pub mod mapping;

// EngineReady is the startup barrier. The remaining methods supply read-only
// snapshot, transcript, PR and account data to the bridge.
const ALLOWED_METHODS: &[&str] = &[
    methods::ENGINE_INFO, methods::ENGINE_READY, methods::WATCH_SPACES,
    methods::WATCH_CHATS, methods::WATCH_DOC_MESSAGES, methods::WATCH_WORK_OUTLINE,
    methods::PR_STATUS, methods::WATCH_TRACKER_PR_CACHE, methods::LIST_AGENT_ACCOUNTS,
    methods::LIST_MANAGED_ACCOUNTS,
    // Session state is the authoritative live source for agent status.
    methods::WATCH_SESSIONS,
];

pub fn validate_method(method: &str) -> Result<(), RpcError> {
    if ALLOWED_METHODS.contains(&method) { Ok(()) } else { Err(RpcError::Failed(format!("method not allowed: {method}"))) }
}

pub async fn call(client: &RpcClient, method: &str, params: Value) -> Result<Value, RpcError> {
    validate_method(method)?;
    client.call(method, params).await
}

pub async fn subscribe(client: &RpcClient, method: &str, params: Value) -> Result<RpcSubscription, RpcError> {
    validate_method(method)?;
    client.subscribe_checked(method, params).await
}

pub async fn connect() -> Result<Arc<RpcClient>, RpcError> {
    let port = std::env::var("MAST_IPC_PORT").ok().and_then(|v| v.parse::<u16>().ok()).unwrap_or(27654);
    let client = Arc::new(mast_rpc::connect_ws(&format!("ws://127.0.0.1:{port}")).await?);
    call(&client, methods::ENGINE_INFO, serde_json::json!({})).await?;
    match call(&client, methods::ENGINE_READY, serde_json::json!({})).await {
        Ok(_) => {},
        Err(RpcError::UnknownMethod(method)) if method == methods::ENGINE_READY => {},
        Err(error) => return Err(error),
    }
    Ok(client)
}

#[derive(Default)]
struct State {
    spaces: Vec<Space>, chats: Vec<Chat>, sessions: Vec<Session>,
    outlines: HashMap<String, WorkOutlineSnapshot>, accounts: AgentAccountsSnapshot,
}

pub struct Bridge {
    client: Arc<RpcClient>, state: Arc<RwLock<State>>, updates: broadcast::Sender<Value>,
}

impl Bridge {
    pub async fn start(client: Arc<RpcClient>) -> Result<Arc<Self>, RpcError> {
        let accounts = call(&client, methods::LIST_AGENT_ACCOUNTS, serde_json::json!({"forceUsage":false})).await
            .ok().and_then(|v|serde_json::from_value(v).ok()).unwrap_or_default();
        let (updates, _) = broadcast::channel(32);
        let bridge = Arc::new(Self {client, state:Arc::new(RwLock::new(State {accounts,..State::default()})), updates});
        for method in [methods::WATCH_SPACES, methods::WATCH_CHATS, methods::WATCH_SESSIONS] {
            let stream = subscribe(&bridge.client, method, serde_json::json!({})).await?;
            let bridge = bridge.clone();
            tokio::spawn(async move { bridge.watch(method, stream).await; });
        }
        Ok(bridge)
    }

    pub async fn snapshot(&self) -> Value {
        let state = self.state.read().await;
        mapping::map_snapshot(&state.spaces, &state.outlines.values().cloned().collect::<Vec<_>>(), &state.chats, &state.sessions, &state.accounts)
    }

    pub fn updates(&self) -> broadcast::Receiver<Value> { self.updates.subscribe() }

    async fn publish(&self) { let _ = self.updates.send(serde_json::json!({"snapshot":self.snapshot().await})); }

    async fn watch(self: Arc<Self>, method: &'static str, mut stream: RpcSubscription) {
        while let Some(value) = stream.recv().await {
            match method {
                methods::WATCH_SPACES => if let Ok(spaces) = serde_json::from_value::<Vec<Space>>(value) {
                    let ids: Vec<_> = spaces.iter().map(|s|s.id.clone()).collect();
                    { let mut state = self.state.write().await; state.spaces = spaces; state.outlines.retain(|id,_|ids.contains(id)); }
                    for id in ids {
                        let known = self.state.read().await.outlines.contains_key(&id);
                        if known { continue; }
                        if let Ok(mut outline_stream) = subscribe(&self.client, methods::WATCH_WORK_OUTLINE, serde_json::json!({"spaceId":id})).await {
                            if let Some(first) = outline_stream.recv().await.and_then(|v|serde_json::from_value::<WorkOutlineSnapshot>(v).ok()) {
                                self.state.write().await.outlines.insert(id.clone(),first);
                                let bridge = self.clone();
                                tokio::spawn(async move { while let Some(value) = outline_stream.recv().await { if let Ok(outline) = serde_json::from_value(value) {bridge.state.write().await.outlines.insert(id.clone(),outline);bridge.publish().await;} } });
                            }
                        }
                    }
                },
                methods::WATCH_CHATS => if let Ok(chats) = serde_json::from_value(value) {self.state.write().await.chats = chats;},
                methods::WATCH_SESSIONS => if let Ok(sessions) = serde_json::from_value(value) {self.state.write().await.sessions = sessions;},
                _ => {},
            }
            self.publish().await;
        }
    }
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
