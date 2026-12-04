use serde::{Deserialize, Serialize};
use serde_json::Value;

macro_rules! record {
    ($name:ident { $($field:ident : $ty:ty),* $(,)? }) => {
        #[derive(Debug, Clone, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name { $(pub $field: $ty),* }
    };
}
record!(Space { id:String, name:String });
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Project { pub id:String, pub space_id:String, pub name:String, #[serde(default, skip_serializing_if = "Option::is_none")] pub workflow:Option<ProjectWorkflow> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectWorkflow { pub name:String, pub definition_id:String, pub version:u64, pub latest_version:u64, pub has_overrides:bool, pub definition:Value, pub problems:Vec<WorkflowProblem>, #[serde(default, skip_serializing_if = "Option::is_none")] pub layout:Option<Value> }
record!(WorkflowProblem { code:String, node:Option<String>, message:String });
record!(WorkflowStep { node_id:String, updated_at:i64, set_by:mast_proto::WorkOutlineActor });
fn present_value<'de, D: serde::Deserializer<'de>>(d:D) -> Result<Option<Value>, D::Error> { Value::deserialize(d).map(Some) }
record!(ExternalReference { kind:String, url:String, label:Option<String> });
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Item { pub id:String, pub space_id:String, pub project_id:Option<String>, pub parent_id:Option<String>, pub depth:u32, pub is_project:bool, pub completed_at:Option<i64>, pub created_at:i64, pub title:String, pub status:String, pub status_label:String, pub external_references:Vec<ExternalReference>, pub chat_ids:Vec<String>, pub item_url:Option<String>, pub item_ref:Option<String>, #[serde(default, deserialize_with = "present_value", skip_serializing_if = "Option::is_none")] pub workflow_step:Option<Value> }
record!(DecisionLink { label:String, target:Value });
record!(DecisionFact { label:String, value:String });
record!(DecisionDeepLink { kind:String, chat_id:Option<String>, url:Option<String>, note:Option<String> });
record!(DecisionOption { id:String, label:String, detail:Option<String> });
record!(Decision { id:String, item_id:String, item_title:Option<String>, created_at:i64, chat_id:Option<String>, kind:String, text:String, info:Option<String>, links:Vec<DecisionLink>, facts:Vec<DecisionFact>, revision:String, options:Vec<DecisionOption>, deep_link:DecisionDeepLink });
record!(Chat { id:String, title:String, display_title:String, status:String, model:Option<String>, harness:Option<String>, parent_id:Option<String>, last_activity_at:Option<i64>, is_active:bool, deep_link:Option<String> });
record!(Account { id:String, name:String, harness:String, usage_percent:Option<f32>, usage:Option<f32>, usage_unavailable_reason:Option<String>, usage_history:Option<Vec<f32>> });
record!(RecentEntry { id:String, at:i64, kind:String, title:String, project_id:Option<String>, item_id:Option<String>, chat_id:Option<String>, deep_link:Option<String>, outcome:Option<String>, via:Option<String> });
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStatus { Connected, Reconnecting, Offline }
record!(Snapshot { connection:ConnectionStatus, ready:bool, loading:Vec<String>, read_only:bool, spaces:Vec<Space>, projects:Vec<Project>, items:Vec<Item>, decisions:Vec<Decision>, chats:Vec<Chat>, accounts:Vec<Account>, recent:Vec<RecentEntry> });
record!(SnapshotDelta { snapshot:Snapshot });
record!(SnapshotMessage { contract_version:u32, r#type:String, seq:u64, snapshot:Snapshot });
record!(EntityUpserts { projects:Vec<Project>, items:Vec<Item>, decisions:Vec<Decision>, chats:Vec<Chat>, accounts:Vec<Account>, recent:Vec<RecentEntry> });
record!(EntityRemoves { projects:Vec<String>, items:Vec<String>, decisions:Vec<String>, chats:Vec<String>, accounts:Vec<String>, recent:Vec<String> });
record!(SnapshotMetadata { connection:ConnectionStatus, ready:bool, read_only:bool, loading:Vec<String>, spaces:Vec<Space> });
record!(PatchMessage { contract_version:u32, r#type:String, seq:u64, upserts:EntityUpserts, removes:EntityRemoves, metadata:SnapshotMetadata });
record!(Transcript { chat_id:String, messages:Vec<Value>, history_pending:bool });
record!(Vitals { working:usize, waiting:usize, idle:usize, cpu_percent:Option<f32>, memory_used_bytes:Option<u64>, memory_total_bytes:Option<u64>, disk_free_bytes:Option<u64>, accounts:Vec<Account> });
