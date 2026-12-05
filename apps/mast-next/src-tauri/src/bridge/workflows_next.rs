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
        expected_effective_version_id: Option<String>,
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
            expected_effective_version_id.as_deref(),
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
        fn project_workflow(&self, _: &str) -> mast_next_core::Result<Option<ProjectWorkflow>> {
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
            _: Option<&str>,
            _: &str,
            _: Vec<PatchOperation>,
            _: &str,
        ) -> mast_next_core::Result<()> {
            self.called = "select".into();
            Ok(())
        }
    }
    #[tokio::test]
    async fn workflow_writes_obey_read_only_policy() {
        let directory = tempfile::tempdir().unwrap();
        let bridge = crate::next_bridge::NextBridge::open(
            directory.path(),
            std::sync::Arc::new(crate::next_bridge::UnavailableRuntime),
        )
        .unwrap();
        let command: WorkflowCommand = serde_json::from_value(serde_json::json!({"type":"saveVersion","operationId":"op","version":{"id":"v","workflowId":"w","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]},"layout":null}})).unwrap();
        assert_eq!(
            execute(&bridge, command).await.unwrap_err().code,
            "readOnly"
        );
    }
    #[tokio::test]
    async fn project_folder_write_is_refused_in_read_only_mode() {
        let directory = tempfile::tempdir().unwrap();
        let bridge = crate::next_bridge::NextBridge::open(
            directory.path(),
            std::sync::Arc::new(crate::next_bridge::UnavailableRuntime),
        )
        .unwrap();
        let input = ProjectFolderRequest {
            project_id: "project".into(),
            path: directory.path().to_string_lossy().into_owned(),
            operation_id: "folder-op".into(),
        };
        assert_eq!(
            set_project_folder(&bridge, input).await.unwrap_err().code,
            "readOnly"
        );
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
    axum::Router::new()
        .route(
            "/next/workflows/inspect",
            axum::routing::post(inspect).options(preflight),
        )
        .route("/next/workflows", axum::routing::get(library_route))
        .route(
            "/next/projects/{id}/workflow",
            axum::routing::get(project_route),
        )
        .route(
            "/next/workflows/preview",
            axum::routing::post(preview_route).options(preflight),
        )
        .route(
            "/next/workflows/folder",
            axum::routing::post(folder_route).options(preflight),
        )
        .route(
            "/next/workflows/action",
            axum::routing::post(action_route).options(preflight),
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

// Adapt the editor contract to the store implementation.
struct StoreAdapter<'a>(&'a mut mast_next_core::Store);
impl WorkflowStorage for StoreAdapter<'_> {
    fn seed_workflow_if_empty(
        &mut self,
        op: &str,
        workflow: Workflow,
        version: WorkflowVersion,
    ) -> mast_next_core::Result<()> {
        self.0.seed_workflow_if_empty(op, workflow, version)
    }
    fn workflow_library(
        &self,
    ) -> mast_next_core::Result<mast_next_core::workflows::storage::WorkflowLibrary> {
        let value = self.0.workflow_library()?;
        Ok(mast_next_core::workflows::storage::WorkflowLibrary {
            workflows: value.workflows,
            versions: value.versions,
        })
    }
    fn project_workflow(
        &self,
        id: &str,
    ) -> mast_next_core::Result<Option<mast_next_core::workflows::storage::ProjectWorkflow>> {
        Ok(self.0.project_workflow(id)?.map(|value| {
            mast_next_core::workflows::storage::ProjectWorkflow {
                project_id: value.project_id,
                workflow_id: value.workflow_id,
                version_id: value.version_id,
                overrides: value.overrides,
                effective_version_id: value.effective_version_id,
                effective_definition: value.effective_definition,
                layout: value.layout,
            }
        }))
    }
    fn create_workflow(
        &mut self,
        op: &str,
        workflow: Workflow,
        version: WorkflowVersion,
    ) -> mast_next_core::Result<()> {
        self.0.create_workflow(op, workflow, version)
    }
    fn save_workflow_version(
        &mut self,
        op: &str,
        version: WorkflowVersion,
    ) -> mast_next_core::Result<()> {
        self.0.save_workflow_version(op, version)
    }
    fn preview_project_workflow(
        &self,
        project: &str,
        version: &str,
        overrides: Vec<PatchOperation>,
    ) -> mast_next_core::Result<mast_next_core::workflows::storage::WorkflowUpgradePreview> {
        let value = self
            .0
            .preview_project_workflow(project, version, overrides)?;
        Ok(serde_json::from_value(serde_json::to_value(value)?)?)
    }
    fn set_project_workflow(
        &mut self,
        op: &str,
        project: &str,
        expected: Option<&str>,
        version: &str,
        overrides: Vec<PatchOperation>,
        effective: &str,
    ) -> mast_next_core::Result<()> {
        self.0
            .set_project_workflow(op, project, expected, version, overrides, effective)
    }
}

/// Initialize a new store before exposing it to the application.
pub fn seed_store(store: &mut mast_next_core::Store) -> mast_next_core::Result<()> {
    seed(&mut StoreAdapter(store))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    project_id: String,
    version_id: String,
    overrides: Vec<PatchOperation>,
}
fn library(
    bridge: &crate::next_bridge::NextBridge,
) -> Result<mast_next_core::workflows::storage::WorkflowLibrary, String> {
    let mut store = bridge.store.lock().map_err(|error| error.to_string())?;
    StoreAdapter(&mut store)
        .workflow_library()
        .map_err(|error| error.to_string())
}
fn project(
    bridge: &crate::next_bridge::NextBridge,
    id: &str,
) -> Result<Option<mast_next_core::workflows::storage::ProjectWorkflow>, String> {
    let mut store = bridge.store.lock().map_err(|error| error.to_string())?;
    StoreAdapter(&mut store)
        .project_workflow(id)
        .map_err(|error| error.to_string())
}
fn preview(
    bridge: &crate::next_bridge::NextBridge,
    input: PreviewRequest,
) -> Result<mast_next_core::workflows::storage::WorkflowUpgradePreview, String> {
    let mut store = bridge.store.lock().map_err(|error| error.to_string())?;
    StoreAdapter(&mut store)
        .preview_project_workflow(&input.project_id, &input.version_id, input.overrides)
        .map_err(|error| error.to_string())
}
async fn execute(
    bridge: &crate::next_bridge::NextBridge,
    command: WorkflowCommand,
) -> Result<serde_json::Value, crate::next_bridge::CommandError> {
    use sha2::{Digest, Sha256};
    let operation_id = command.operation_id().to_owned();
    let payload =
        serde_json::to_vec(&command).map_err(|error| crate::next_bridge::CommandError {
            code: "failed",
            message: error.to_string(),
        })?;
    let kind = format!("workflow:{:x}", Sha256::digest(payload));
    bridge
        .guarded_store(&kind, &operation_id, false, move |context| {
            Box::pin(async move {
                let mut store = context
                    .store
                    .lock()
                    .map_err(|error| crate::next_bridge::GuardError::Definite(error.to_string()))?;
                apply(&mut StoreAdapter(&mut store), command)
                    .map_err(|error| crate::next_bridge::GuardError::Definite(error.to_string()))?;
                Ok(serde_json::json!({"status":"done"}))
            })
        })
        .await
}
#[tauri::command]
pub fn next_workflow_library(
    state: tauri::State<'_, std::sync::Arc<crate::next_bridge::NextBridge>>,
) -> Result<mast_next_core::workflows::storage::WorkflowLibrary, String> {
    library(&state)
}
#[tauri::command]
pub fn next_project_workflow(
    state: tauri::State<'_, std::sync::Arc<crate::next_bridge::NextBridge>>,
    project_id: String,
) -> Result<Option<mast_next_core::workflows::storage::ProjectWorkflow>, String> {
    project(&state, &project_id)
}
#[tauri::command]
pub fn next_preview_workflow(
    state: tauri::State<'_, std::sync::Arc<crate::next_bridge::NextBridge>>,
    project_id: String,
    version_id: String,
    overrides: Vec<PatchOperation>,
) -> Result<mast_next_core::workflows::storage::WorkflowUpgradePreview, String> {
    preview(
        &state,
        PreviewRequest {
            project_id,
            version_id,
            overrides,
        },
    )
}
#[tauri::command]
pub async fn next_workflow_action(
    state: tauri::State<'_, std::sync::Arc<crate::next_bridge::NextBridge>>,
    command: WorkflowCommand,
) -> Result<serde_json::Value, crate::next_bridge::CommandError> {
    execute(&state, command).await
}

fn json_response<T: Serialize>(
    headers: &axum::http::HeaderMap,
    result: Result<T, String>,
) -> axum::response::Response {
    use axum::{
        http::{StatusCode, header},
        response::IntoResponse,
    };
    let Some(origin) = allowed_origin(headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let (status, value) = match result {
        Ok(value) => (StatusCode::OK, serde_json::to_value(value).unwrap()),
        Err(error) => (
            StatusCode::CONFLICT,
            serde_json::json!({"code":"failed","message":error}),
        ),
    };
    let mut response = (status, axum::Json(value)).into_response();
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response
        .headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn library_route(
    axum::extract::State(bridge): axum::extract::State<
        std::sync::Arc<crate::next_bridge::NextBridge>,
    >,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    json_response(&headers, library(&bridge))
}
async fn project_route(
    axum::extract::State(bridge): axum::extract::State<
        std::sync::Arc<crate::next_bridge::NextBridge>,
    >,
    axum::extract::Path(id): axum::extract::Path<String>,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    json_response(&headers, project(&bridge, &id))
}
async fn preview_route(
    axum::extract::State(bridge): axum::extract::State<
        std::sync::Arc<crate::next_bridge::NextBridge>,
    >,
    headers: axum::http::HeaderMap,
    axum::Json(input): axum::Json<PreviewRequest>,
) -> axum::response::Response {
    json_response(&headers, preview(&bridge, input))
}
async fn action_route(
    axum::extract::State(bridge): axum::extract::State<
        std::sync::Arc<crate::next_bridge::NextBridge>,
    >,
    headers: axum::http::HeaderMap,
    axum::Json(command): axum::Json<WorkflowCommand>,
) -> axum::response::Response {
    if allowed_origin(&headers).is_none() {
        return axum::response::IntoResponse::into_response(axum::http::StatusCode::FORBIDDEN);
    }
    match execute(&bridge, command).await {
        Ok(value) => json_response(&headers, Ok(value)),
        Err(error) => {
            let mut response = json_response(&headers, Ok(serde_json::json!(error)));
            *response.status_mut() = axum::http::StatusCode::CONFLICT;
            response
        }
    }
}

#[tauri::command]
pub async fn next_choose_project_folder() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        rfd::AsyncFileDialog::new()
            .pick_folder()
            .await
            .map(|folder| folder.path().to_string_lossy().into_owned())
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectFolderRequest {
    project_id: String,
    path: String,
    operation_id: String,
}
async fn set_project_folder(
    bridge: &crate::next_bridge::NextBridge,
    input: ProjectFolderRequest,
) -> Result<serde_json::Value, crate::next_bridge::CommandError> {
    use sha2::{Digest, Sha256};
    let payload = serde_json::to_vec(&input).map_err(|error| crate::next_bridge::CommandError {
        code: "failed",
        message: error.to_string(),
    })?;
    let kind = format!("project-folder:{:x}", Sha256::digest(payload));
    let operation_id = input.operation_id.clone();
    bridge
        .guarded_store(&kind, &operation_id, false, move |context| {
            Box::pin(async move {
                let mut store = context
                    .store
                    .lock()
                    .map_err(|error| crate::next_bridge::GuardError::Definite(error.to_string()))?;
                store
                    .set_project_execution_root(&input.project_id, &input.path, &input.operation_id)
                    .map_err(|error| crate::next_bridge::GuardError::Definite(error.to_string()))?;
                Ok(serde_json::json!({"status":"done"}))
            })
        })
        .await
}
#[tauri::command]
pub async fn next_set_project_folder(
    state: tauri::State<'_, std::sync::Arc<crate::next_bridge::NextBridge>>,
    project_id: String,
    path: String,
    operation_id: String,
) -> Result<serde_json::Value, crate::next_bridge::CommandError> {
    set_project_folder(
        &state,
        ProjectFolderRequest {
            project_id,
            path,
            operation_id,
        },
    )
    .await
}
async fn folder_route(
    axum::extract::State(bridge): axum::extract::State<
        std::sync::Arc<crate::next_bridge::NextBridge>,
    >,
    headers: axum::http::HeaderMap,
    axum::Json(input): axum::Json<ProjectFolderRequest>,
) -> axum::response::Response {
    if allowed_origin(&headers).is_none() {
        return axum::response::IntoResponse::into_response(axum::http::StatusCode::FORBIDDEN);
    }
    match set_project_folder(&bridge, input).await {
        Ok(value) => json_response(&headers, Ok(value)),
        Err(error) => {
            let mut response = json_response(&headers, Ok(serde_json::json!(error)));
            *response.status_mut() = axum::http::StatusCode::CONFLICT;
            response
        }
    }
}
