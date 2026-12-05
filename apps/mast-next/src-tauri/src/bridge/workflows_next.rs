//! Workflow editor commands, independent of the store implementation.
use mast_next_core::workflows::storage::PatchOperation;
use mast_next_core::workflows::storage::WorkflowStorage;
use mast_next_core::{Workflow, WorkflowVersion};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum WorkflowCommand {
    #[serde(rename_all = "camelCase")]
    Create {
        workflow: Workflow,
        version: WorkflowVersion,
        operation_id: String,
    },
    #[serde(rename_all = "camelCase")]
    SaveVersion {
        version: WorkflowVersion,
        operation_id: String,
    },
    #[serde(rename_all = "camelCase")]
    SetProject {
        project_id: String,
        expected_effective_version_id: String,
        version_id: String,
        overrides: Vec<PatchOperation>,
        effective_version_id: String,
        operation_id: String,
    },
}

impl WorkflowCommand {
    pub fn operation_id(&self) -> &str {
        match self {
            Self::Create { operation_id, .. }
            | Self::SaveVersion { operation_id, .. }
            | Self::SetProject { operation_id, .. } => operation_id,
        }
    }
}

/// Called inside the guarded store transaction boundary by the bridge adapter.
pub fn apply<S: WorkflowStorage>(
    store: &mut S,
    command: WorkflowCommand,
) -> mast_next_core::Result<()> {
    match command {
        WorkflowCommand::Create {
            workflow,
            version,
            operation_id,
        } => store.create_workflow(&operation_id, workflow, version),
        WorkflowCommand::SaveVersion {
            version,
            operation_id,
        } => store.save_workflow_version(&operation_id, version),
        WorkflowCommand::SetProject {
            project_id,
            expected_effective_version_id,
            version_id,
            overrides,
            effective_version_id,
            operation_id,
        } => store.set_project_workflow(
            &operation_id,
            &project_id,
            &expected_effective_version_id,
            &version_id,
            overrides,
            &effective_version_id,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mast_next_core::{
        Error,
        workflows::storage::{ProjectWorkflow, WorkflowLibrary, WorkflowUpgradePreview},
    };

    #[derive(Default)]
    struct RecordingStore {
        called: String,
    }
    impl WorkflowStorage for RecordingStore {
        fn seed_workflow_if_empty(
            &mut self,
            _: &str,
            _: Workflow,
            _: WorkflowVersion,
        ) -> mast_next_core::Result<()> {
            self.called = "seed".into();
            Ok(())
        }
        fn workflow_library(&self) -> mast_next_core::Result<WorkflowLibrary> {
            Err(Error::Invalid("unused".into()))
        }
        fn project_workflow(&self, _: &str) -> mast_next_core::Result<ProjectWorkflow> {
            Err(Error::Invalid("unused".into()))
        }
        fn create_workflow(
            &mut self,
            _: &str,
            _: Workflow,
            _: WorkflowVersion,
        ) -> mast_next_core::Result<()> {
            self.called = "create".into();
            Ok(())
        }
        fn save_workflow_version(
            &mut self,
            operation_id: &str,
            version: WorkflowVersion,
        ) -> mast_next_core::Result<()> {
            self.called = format!("{operation_id}:{}", version.id);
            Ok(())
        }
        fn preview_project_workflow(
            &self,
            _: &str,
            _: &str,
            _: Vec<PatchOperation>,
        ) -> mast_next_core::Result<WorkflowUpgradePreview> {
            Err(Error::Invalid("unused".into()))
        }
        fn set_project_workflow(
            &mut self,
            _: &str,
            _: &str,
            _: &str,
            _: &str,
            _: Vec<PatchOperation>,
            _: &str,
        ) -> mast_next_core::Result<()> {
            self.called = "select".into();
            Ok(())
        }
    }
    #[test]
    fn preset_is_valid_and_is_given_to_store() {
        let mut store = RecordingStore::default();
        seed(&mut store).unwrap();
        assert_eq!(store.called, "seed");
    }
    #[test]
    fn dispatches_save_with_its_operation_id() {
        let command: WorkflowCommand = serde_json::from_value(serde_json::json!({"type":"saveVersion","operationId":"op","version":{"id":"v","workflowId":"w","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]},"layout":null}})).unwrap();
        assert_eq!(command.operation_id(), "op");
        let mut store = RecordingStore::default();
        apply(&mut store, command).unwrap();
        assert_eq!(store.called, "op:v");
    }
}

#[tauri::command]
pub fn next_inspect_workflow(text: String) -> mast_next_core::WorkflowInspection {
    mast_next_core::inspect_workflow(&text)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InspectionRequest {
    text: String,
}

fn allowed_origin(headers: &axum::http::HeaderMap) -> Option<axum::http::HeaderValue> {
    use axum::http::header::ORIGIN;
    headers
        .get(ORIGIN)
        .filter(|value| {
            [
                "http://127.0.0.1:5180",
                "http://127.0.0.1:5182",
                "http://127.0.0.1:5184",
                "http://127.0.0.1:5196",
            ]
            .iter()
            .any(|origin| *value == *origin)
        })
        .cloned()
}
async fn inspect(
    headers: axum::http::HeaderMap,
    axum::Json(request): axum::Json<InspectionRequest>,
) -> axum::response::Response {
    use axum::{
        http::{StatusCode, header},
        response::IntoResponse,
    };
    let Some(origin) = allowed_origin(&headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let mut response = axum::Json(next_inspect_workflow(request.text)).into_response();
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response
        .headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn preflight(headers: axum::http::HeaderMap) -> axum::response::Response {
    use axum::{
        http::{StatusCode, header},
        response::IntoResponse,
    };
    let Some(origin) = allowed_origin(&headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response
        .headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        "POST, OPTIONS".parse().unwrap(),
    );
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        "content-type".parse().unwrap(),
    );
    response
}
pub fn routes() -> axum::Router<std::sync::Arc<crate::next_bridge::NextBridge>> {
    axum::Router::new().route(
        "/next/workflows/inspect",
        axum::routing::post(inspect).options(preflight),
    )
}

/// Install the shipped preset once, using the store's atomic empty check.
pub fn seed<S: WorkflowStorage>(store: &mut S) -> mast_next_core::Result<()> {
    let inspection =
        mast_next_core::inspect_workflow(mast_next_core::workflows::storage::COFACTR_PRESET);
    let definition = inspection
        .definition
        .ok_or_else(|| mast_next_core::Error::Invalid("Invalid Cofactr preset".into()))?;
    if !inspection.problems.is_empty() {
        return Err(mast_next_core::Error::Invalid(
            "Cofactr preset has validation problems".into(),
        ));
    }
    let workflow = Workflow {
        id: "cofactr-project".into(),
        name: "Cofactr project".into(),
    };
    let version = WorkflowVersion {
        id: "cofactr-project-initial".into(),
        workflow_id: workflow.id.clone(),
        definition,
        layout: None,
    };
    store.seed_workflow_if_empty("seed-cofactr-workflow", workflow, version)
}
