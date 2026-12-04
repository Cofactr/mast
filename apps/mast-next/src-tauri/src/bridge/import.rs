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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub plan: ImportPlan,
    pub dropped: Vec<String>,
}

pub fn list_projects(backup: &str) -> Result<Vec<ProjectCandidate>, String> {
    import::list_projects(&import::read_registry(backup).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())
}

pub fn preview_project(selection: &ImportSelection) -> Result<ImportPreview, String> {
    let registry = import::read_registry(&selection.backup).map_err(|error| error.to_string())?;
    let preview = import::preview_project(&registry, selection.kind.clone(), &selection.id)
        .map_err(|error| error.to_string())?;
    let definition = serde_json::from_value(serde_json::json!({"version":1,"name":"imported","title":"Imported project","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]})).map_err(|error: serde_json::Error| error.to_string())?;
    let plan =
        import::build_import_plan(&preview, definition).map_err(|error| error.to_string())?;
    let mut dropped = preview.dropped;
    dropped.push("The imported project starts with an empty workflow.".into());
    Ok(ImportPreview { plan, dropped })
}
