//! Checkout reads and guarded changes-pane actions.
use mast_rpc::{methods, RpcError};
use serde_json::{json, Value};
use super::{call, Bridge};

impl Bridge {
    pub async fn list_chat_checkouts(&self, chat_id:&str)->Result<Value,RpcError> {
        if chat_id.is_empty() {return Err(RpcError::BadParams("chatId is required".into()))}
        let client=self.client.read().await.clone();
        call(&client,methods::LIST_CHAT_DIFF_CHECKOUTS,json!({"chatId":chat_id})).await
    }
}
