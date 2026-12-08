//! Project import reads only an exported registry backup.
use mast_next_core::ImportPlan;
use mast_next_core::import::{self, ProjectCandidate, ProjectKind};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use crate::next_bridge::{GuardError, NextBridge};
use serde_json::{json, Value};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSelection {
    pub backup: String,
    pub kind: ProjectKind,
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportApply { pub plan: ImportPlan, pub operation_id: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportUndo { pub project_id: String, pub operation_id: String }

pub async fn apply(bridge: &NextBridge, input: ImportApply) -> Result<Value, crate::next_bridge::CommandError> {
    let operation_id = input.operation_id.clone();
    bridge.guarded_store("importProject", &operation_id, false, move |bridge| Box::pin(async move {
        bridge.store.lock().map_err(|error| GuardError::Definite(error.to_string()))?.apply_project_import(input.plan, &input.operation_id).map_err(|error| GuardError::Definite(error.to_string()))?;
        Ok(json!({"status":"done"}))
    })).await
}

pub async fn undo(bridge: &NextBridge, input: ImportUndo) -> Result<Value, crate::next_bridge::CommandError> {
    let operation_id = input.operation_id.clone();
    bridge.guarded_store("undoProjectImport", &operation_id, true, move |bridge| Box::pin(async move {
        bridge.store.lock().map_err(|error| GuardError::Definite(error.to_string()))?.undo_project_import(&input.project_id, &input.operation_id).map_err(|error| GuardError::Definite(error.to_string()))?;
        Ok(json!({"status":"done"}))
    })).await
}

#[tauri::command]
fn next_import_list(backup: String) -> Result<Vec<ProjectCandidate>, String> { list_projects(&backup) }
#[tauri::command]
fn next_import_preview(backup: String, kind: ProjectKind, id: String) -> Result<ImportPreview, String> { preview_project(&ImportSelection { backup, kind, id }) }
#[tauri::command]
async fn next_import_apply(bridge: tauri::State<'_, Arc<NextBridge>>, plan: ImportPlan, operation_id: String) -> Result<Value, crate::next_bridge::CommandError> { apply(&bridge, ImportApply { plan, operation_id }).await }
#[tauri::command]
async fn next_import_undo(bridge: tauri::State<'_, Arc<NextBridge>>, project_id: String, operation_id: String) -> Result<Value, crate::next_bridge::CommandError> { undo(&bridge, ImportUndo { project_id, operation_id }).await }

pub fn register<R: tauri::Runtime>(registry: &mut crate::extensions::CommandRegistry<R>) {
    registry.register(&["next_import_list", "next_import_preview", "next_import_apply", "next_import_undo"], tauri::generate_handler![next_import_list, next_import_preview, next_import_apply, next_import_undo]);
}

use axum::{extract::State, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::post, Json, Router};

#[derive(Deserialize)]
struct Backup { backup: String }
fn response(headers: &HeaderMap, value: Value, status: StatusCode) -> Response {
    let Some(origin) = headers.get(header::ORIGIN).filter(|origin| ["http://127.0.0.1:5180", "http://127.0.0.1:5182", "http://127.0.0.1:5184", "http://127.0.0.1:5196"].iter().any(|allowed| *origin == *allowed) || crate::extensions::is_fixture_origin(origin)) else { return StatusCode::FORBIDDEN.into_response(); };
    let mut response = (status, Json(value)).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    response.headers_mut().insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn preflight(headers: HeaderMap) -> Response {
    let mut reply = response(&headers, json!({}), StatusCode::NO_CONTENT);
    if reply.status() == StatusCode::NO_CONTENT {
        reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_METHODS, "POST, OPTIONS".parse().unwrap());
        reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS, "content-type".parse().unwrap());
    }
    reply
}
async fn list_route(headers: HeaderMap, Json(input): Json<Backup>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match list_projects(&input.backup) { Ok(value) => response(&headers, json!(value), StatusCode::OK), Err(error) => response(&headers, json!({"message":error}), StatusCode::CONFLICT) }
}
async fn preview_route(headers: HeaderMap, Json(input): Json<ImportSelection>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match preview_project(&input) { Ok(value) => response(&headers, json!(value), StatusCode::OK), Err(error) => response(&headers, json!({"message":error}), StatusCode::CONFLICT) }
}
async fn apply_route(State(bridge): State<Arc<NextBridge>>, headers: HeaderMap, Json(input): Json<ImportApply>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match apply(&bridge, input).await { Ok(value) => response(&headers, value, StatusCode::OK), Err(error) => response(&headers, json!(error), StatusCode::CONFLICT) }
}
async fn undo_route(State(bridge): State<Arc<NextBridge>>, headers: HeaderMap, Json(input): Json<ImportUndo>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match undo(&bridge, input).await { Ok(value) => response(&headers, value, StatusCode::OK), Err(error) => response(&headers, json!(error), StatusCode::CONFLICT) }
}
fn allowed_origin(headers: &HeaderMap) -> bool { headers.get(header::ORIGIN).is_some_and(|origin| ["http://127.0.0.1:5180", "http://127.0.0.1:5182", "http://127.0.0.1:5184", "http://127.0.0.1:5196"].iter().any(|allowed| origin == *allowed) || crate::extensions::is_fixture_origin(origin)) }
pub fn routes() -> Router<Arc<NextBridge>> {
    Router::new().route("/next/import/list", post(list_route).options(preflight)).route("/next/import/preview", post(preview_route).options(preflight)).route("/next/import/apply", post(apply_route).options(preflight)).route("/next/import/undo", post(undo_route).options(preflight))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub plan: ImportPlan,
    pub dropped: Vec<String>,
}

pub fn list_projects(backup: &str) -> Result<Vec<ProjectCandidate>, String> {
    import::list_projects(&read_source(backup)?)
        .map_err(|error| error.to_string())
}

fn read_source(backup: &str) -> Result<import::Registry, String> {
    if !backup.is_empty() { return import::read_registry(backup).map_err(|error| error.to_string()); }
    let profile = std::env::var_os("MAST_NEXT_IMPORT_SOURCE").map(std::path::PathBuf::from).or_else(|| std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join(".zeron/profiles/local"))).ok_or("Mast profile is unavailable")?;
    import::read_mast_registry(&profile).map_err(|error| error.to_string())
}

pub(crate) fn folder_paths() -> Result<Vec<String>, String> {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<String>)>>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(|| Mutex::new(None)).lock().map_err(|error| error.to_string())?;
    if let Some((loaded, paths)) = &*cache {
        if loaded.elapsed() < Duration::from_secs(30) { return Ok(paths.clone()); }
    }
    let registry = read_source("")?;
    let paths: Vec<String> = registry.rows.into_iter().filter(|row| !row.deleted && row.kind == "spaces").filter_map(|row| row.fields.get("path").and_then(|v| v.as_str()).map(str::to_owned)).collect();
    *cache = Some((Instant::now(), paths.clone()));
    Ok(paths)
}

pub fn preview_project(selection: &ImportSelection) -> Result<ImportPreview, String> {
    let registry = read_source(&selection.backup)?;
    let preview = import::preview_project(&registry, selection.kind.clone(), &selection.id)
        .map_err(|error| error.to_string())?;
    let definition = serde_json::from_value(serde_json::json!({"version":1,"name":"imported","title":"Imported project","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]})).map_err(|error: serde_json::Error| error.to_string())?;
    let plan =
        import::build_import_plan(&preview, definition).map_err(|error| error.to_string())?;
    let mut dropped = preview.dropped;
    dropped.push("The imported project starts with an empty workflow.".into());
    Ok(ImportPreview { plan, dropped })
}
