//! Wire types for stored workflow definitions and project attachments.
use crate::work_outline::WorkOutlineActor;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDefinitionView {
    pub id: String,
    pub space_id: String,
    pub name: String,
    pub version: u32,
    pub definition: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<Value>,
    pub updated_at: i64,
    pub created_by: WorkOutlineActor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkflow {
    pub definition_id: String,
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overrides: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowProblem {
    pub code: String,
    pub node: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkflowDefinitionParams {
    pub space_id: String,
    pub name: String,
    pub definition: Value,
    #[serde(default)]
    pub layout: Option<Value>,
    #[serde(default)]
    pub definition_id: Option<String>,
    pub operation_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachWorkflowToProjectParams {
    pub project_work_item_id: String,
    pub definition_id: String,
    pub version: u32,
    pub operation_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProjectWorkflowOverridesParams {
    pub project_work_item_id: String,
    pub overrides: Option<Value>,
    pub operation_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachWorkflowFromProjectParams {
    pub project_work_item_id: String,
    pub operation_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpgradeProjectWorkflowParams {
    pub project_work_item_id: String,
    pub version: u32,
    pub operation_id: String,
}

/// A work item's last explicitly selected workflow node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemWorkflowStep {
    pub node_id: String,
    pub updated_at: i64,
    pub set_by: WorkOutlineActor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetItemWorkflowStepParams {
    pub work_item_id: String,
    pub node_id: String,
    pub operation_id: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work_outline::{WorkOutlineError, WorkOutlineErrorCode, WorkOutlineSnapshot};
    use serde_json::json;

    #[test]
    fn workflow_error_and_snapshot_wire_shapes_round_trip() {
        let mut error =
            WorkOutlineError::new(WorkOutlineErrorCode::WorkflowValidation, "Invalid workflow");
        error.problems.push(WorkflowProblem {
            code: "invalid_definition".into(),
            node: None,
            message: "Invalid".into(),
        });
        assert_eq!(
            WorkOutlineError::from_wire_message(&error.to_wire_message()),
            Some(error)
        );
        let mut snapshot = WorkOutlineSnapshot::unavailable("space", true, 1);
        let before = snapshot.clone();
        snapshot.workflow_definitions.push(WorkflowDefinitionView {
            id: "workflow".into(),
            space_id: "space".into(),
            name: "Flow".into(),
            version: 1,
            definition: json!({"version":1}),
            layout: None,
            updated_at: 10,
            created_by: WorkOutlineActor {
                kind: crate::work_outline::WorkOutlineActorKind::User,
                device_id: "device".into(),
                chat_id: None,
                message_id: None,
            },
        });
        assert!(!before.same_content_as(&snapshot));
        let wire = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(wire["workflowDefinitions"][0]["id"], "workflow");
        assert_eq!(
            serde_json::from_value::<WorkOutlineSnapshot>(wire).unwrap(),
            snapshot
        );
    }
}
