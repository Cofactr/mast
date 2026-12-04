//! Project import reads only an exported registry backup.
use mast_next_core::ImportPlan;
use mast_next_core::import::{self, ProjectCandidate, ProjectKind};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSelection {
    pub backup: String,
    pub kind: ProjectKind,
    pub id: String,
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
