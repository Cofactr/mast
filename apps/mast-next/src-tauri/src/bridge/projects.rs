//! Guarded creation of Mast Next projects.
use crate::next_bridge::{CommandError, GuardError, NextBridge};
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateProject {
    pub project_id: String,
    pub name: String,
    pub execution_root: String,
    pub workflow_version_id: Option<String>,
    pub operation_id: String,
}

pub async fn execute(
    bridge: &NextBridge,
    request: CreateProject,
) -> Result<serde_json::Value, CommandError> {
    let operation_id = request.operation_id.clone();
    let bytes = serde_json::to_vec(&request).map_err(|error| CommandError {
        code: "failed",
        message: error.to_string(),
    })?;
    let kind = format!("project:{:x}", Sha256::digest(bytes));
    bridge
        .guarded_store(&kind, &operation_id, false, move |context| {
            Box::pin(async move {
                let mut store = context
                    .store
                    .lock()
                    .map_err(|error| GuardError::Definite(error.to_string()))?;
                store
                    .create_project_record(
                        &request.project_id,
                        &request.name,
                        &request.execution_root,
                        request.workflow_version_id.as_deref(),
                        &request.operation_id,
                    )
                    .map_err(|error| GuardError::Definite(error.to_string()))?;
                Ok(serde_json::json!({"status":"done", "projectId":request.project_id}))
            })
        })
        .await
}
#[tauri::command]
pub async fn next_create_project(
    state: tauri::State<'_, Arc<NextBridge>>,
    request: CreateProject,
) -> Result<serde_json::Value, CommandError> {
    execute(&state, request).await
}
fn origin(headers: &HeaderMap) -> Option<axum::http::HeaderValue> {
    headers
        .get(header::ORIGIN)
        .filter(|value| {
            [
                "http://127.0.0.1:5180",
                "http://127.0.0.1:5182",
                "http://127.0.0.1:5184",
                "http://127.0.0.1:5194",
                "http://127.0.0.1:5196",
            ]
            .iter()
            .any(|origin| *value == *origin)
        })
        .cloned()
}
async fn action(
    State(bridge): State<Arc<NextBridge>>,
    headers: HeaderMap,
    Json(request): Json<CreateProject>,
) -> Response {
    let Some(origin) = origin(&headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let (status, value) = match execute(&bridge, request).await {
        Ok(value) => (StatusCode::OK, value),
        Err(error) => (StatusCode::CONFLICT, serde_json::json!(error)),
    };
    let mut response = (status, Json(value)).into_response();
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response
        .headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn preflight(headers: HeaderMap) -> Response {
    let Some(origin) = origin(&headers) else {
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
pub fn routes() -> Router<Arc<NextBridge>> {
    Router::new().route("/next/projects/create", post(action).options(preflight))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::next_bridge::UnavailableRuntime;
    #[test]
    #[ignore = "explicit TypeScript generation"]
    fn export_project_types() {
        use ts_rs::TS;
        let output = std::path::PathBuf::from(std::env::var_os("MAST_NEXT_TYPES_OUT").unwrap());
        CreateProject::export_all_to(output).unwrap();
    }
    #[tokio::test]
    async fn creation_is_guarded_and_replayable() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let folder = root.path().join("project");
        std::fs::create_dir(&folder).unwrap();
        let bridge = NextBridge::open(&data, Arc::new(UnavailableRuntime)).unwrap();
        let request = CreateProject {
            project_id: "project".into(),
            name: "Project".into(),
            execution_root: folder.to_str().unwrap().into(),
            workflow_version_id: None,
            operation_id: "operation".into(),
        };
        assert_eq!(
            execute(&bridge, request.clone()).await.unwrap_err().code,
            "readOnly"
        );
        bridge.set_read_only(false).await.unwrap();
        assert_eq!(
            execute(&bridge, request.clone()).await.unwrap()["status"],
            "done"
        );
        assert_eq!(execute(&bridge, request).await.unwrap()["status"], "done");
        assert_eq!(bridge.project("project").unwrap().project.name, "Project");
    }
}
