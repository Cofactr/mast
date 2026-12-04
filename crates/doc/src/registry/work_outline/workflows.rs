//! Immutable workflow definition versions and project attachments.
use std::collections::{BTreeMap, BTreeSet};
use mast_proto::work_outline::{derive_id, WorkItemView, WorkOutlineActor, WorkOutlineErrorCode};
use mast_proto::work_outline_workflows::*;
use serde_json::{json, Value};
use super::{check_operation_id, err, invalid, not_found, Outcome, Planned, KIND_WORK_ITEMS, WORK_OUTLINE_ROW_VERSION};
use crate::registry::{RegistryDoc, RegistryRow, RowState};

pub const KIND_WORKFLOW_DEFINITIONS: &str = "workflowDefinitions";

pub fn decode(row: &RegistryRow) -> Option<WorkflowDefinitionView> {
    Some(WorkflowDefinitionView {
        id: row.fields.get("definitionId")?.as_str()?.to_owned(),
        space_id: row.fields.get("spaceId")?.as_str()?.to_owned(),
        name: row.fields.get("name")?.as_str()?.to_owned(),
        version: u32::try_from(row.fields.get("version")?.as_u64()?).ok()?,
        definition: row.fields.get("definition")?.clone(),
        layout: row.fields.get("layout").filter(|v| !v.is_null()).cloned(),
        updated_at: row.fields.get("updatedAt")?.as_i64()?,
        created_by: serde_json::from_value(row.fields.get("createdBy")?.clone()).ok()?,
    })
}

fn validation_error(problems: Vec<mast_workflow::Problem>) -> mast_proto::WorkOutlineError {
    let mut error = err(WorkOutlineErrorCode::WorkflowValidation, "Workflow definition is invalid");
    error.problems = problems.into_iter().map(|p| WorkflowProblem { code: p.code, node: p.node, message: p.message }).collect();
    error
}
fn definition(value: &Value) -> Outcome<mast_workflow::Definition> {
    let parsed = mast_workflow::parse_definition(&value.to_string()).map_err(|problem| validation_error(vec![problem]))?;
    let problems = mast_workflow::validate(&parsed);
    if !problems.is_empty() { return Err(validation_error(problems)); }
    Ok(parsed)
}

fn effective(base: &WorkflowDefinitionView, overrides: Option<&Value>) -> Outcome<Value> {
    let base = definition(&base.definition)?;
    let result = match overrides {
        None => base,
        Some(value) => {
            let patch: Vec<mast_workflow::PatchOperation> = serde_json::from_value(value.clone()).map_err(|e| invalid(e.to_string()))?;
            mast_workflow::apply_patch(&base, &patch).map_err(|e| {
                let mut result = err(WorkOutlineErrorCode::WorkflowConflict, e.to_string());
                if let mast_workflow::PatchError::Validation(problems) = e { result.problems = validation_error(problems).problems; }
                result
            })?
        }
    };
    serde_json::to_value(result).map_err(|e| invalid(e.to_string()))
}

pub(crate) fn materialize(space_id: &str, rows: &[RegistryRow], items: &mut [WorkItemView]) -> Vec<WorkflowDefinitionView> {
    let mut definitions: Vec<_> = rows.iter().filter_map(decode).filter(|d| d.space_id == space_id).collect();
    definitions.sort_by(|a,b| (&a.id,a.version).cmp(&(&b.id,b.version)));
    let mut selected = BTreeSet::new();
    for d in &definitions { selected.insert((d.id.clone(), d.version)); }
    let mut latest = BTreeMap::new();
    for d in &definitions { latest.insert(d.id.clone(), d.version); }
    selected.clear();
    selected.extend(latest);
    for item in items.iter_mut() {
        let Some(link) = &item.workflow else { continue; };
        selected.insert((link.definition_id.clone(), link.version));
        let mut matching = definitions.iter().filter(|d| d.id == link.definition_id && d.version == link.version);
        let first = matching.next();
        if matching.next().is_some() {
            item.workflow_validation_problems.push(WorkflowProblem { code: "versionConflict".into(), node: None, message: "Concurrent workflow versions conflict".into() });
            continue;
        }
        match first {
            Some(base) => match effective(base, link.overrides.as_ref()) {
                Ok(value) => item.effective_workflow_definition = Some(value),
                Err(e) => item.workflow_validation_problems.push(WorkflowProblem { code: "workflowConflict".into(), node: None, message: e.message }),
            },
            None => item.workflow_validation_problems.push(WorkflowProblem { code: "definitionNotFound".into(), node: None, message: "Workflow definition version not found".into() }),
        }
    }
    definitions.retain(|d| selected.contains(&(d.id.clone(), d.version)));
    definitions
}

impl RegistryDoc {
    fn workflow_versions(&self, id: &str) -> Vec<WorkflowDefinitionView> {
        self.overlay_rows(KIND_WORKFLOW_DEFINITIONS).iter().filter_map(decode).filter(|d| d.id == id).collect()
    }
    fn workflow_version(&self, id: &str, version: u32) -> Outcome<WorkflowDefinitionView> {
        let mut versions = self.workflow_versions(id).into_iter().filter(|d| d.version == version);
        let value = versions.next().ok_or_else(|| not_found("Workflow definition version not found"))?;
        if versions.next().is_some() { return Err(err(WorkOutlineErrorCode::RevisionConflict, "Concurrent workflow versions conflict")); }
        Ok(value)
    }
    pub fn save_workflow_definition(&mut self, p: &SaveWorkflowDefinitionParams, actor: &WorkOutlineActor, now: i64) -> Outcome<(String,u32)> {
        check_operation_id(&p.operation_id)?;
        self.require_space(&p.space_id)?;
        if p.name.trim().is_empty() { return Err(invalid("A workflow definition needs a name")); }
        definition(&p.definition)?;
        let id = p.definition_id.clone().unwrap_or_else(|| derive_id(&p.operation_id, "workflowDefinition"));
        let row_id = derive_id(&p.operation_id, "workflowDefinitionVersion");
        if let Some(row) = self.overlay_row(KIND_WORKFLOW_DEFINITIONS, &row_id) {
            let prior = decode(&row).ok_or_else(|| invalid("Workflow definition row is malformed"))?;
            if prior.id == id && prior.space_id == p.space_id && prior.name == p.name.trim() && prior.definition == p.definition && prior.layout == p.layout {
                return Ok((id, prior.version));
            }
            return Err(err(WorkOutlineErrorCode::OperationConflict, "operationId was already used for a different workflow definition"));
        }
        let versions = self.workflow_versions(&id);
        if p.definition_id.is_some() && versions.is_empty() { return Err(not_found("Workflow definition not found")); }
        if versions.iter().any(|d| d.space_id != p.space_id) { return Err(err(WorkOutlineErrorCode::CrossSpace,"Workflow definition belongs to another Space")); }
        let version = versions.iter().map(|d| d.version).max().unwrap_or(0).checked_add(1).ok_or_else(|| invalid("Workflow version limit reached"))?;
        if self.row_state(KIND_WORKFLOW_DEFINITIONS, &row_id) != RowState::Absent { return Err(err(WorkOutlineErrorCode::RevisionConflict,"Workflow version already exists")); }
        let fields = BTreeMap::from([
            ("definitionId".into(),json!(id)), ("spaceId".into(),json!(p.space_id)), ("name".into(),json!(p.name.trim())),
            ("version".into(),json!(version)), ("definition".into(),p.definition.clone()), ("layout".into(),json!(p.layout)),
            ("updatedAt".into(),json!(now)), ("createdBy".into(),json!(actor)), ("operationId".into(),json!(p.operation_id)),
            ("v".into(),json!(WORK_OUTLINE_ROW_VERSION)),
        ]);
        self.commit(vec![Planned::upsert(KIND_WORKFLOW_DEFINITIONS,&row_id,fields)], &[])?;
        Ok((id,version))
    }
    pub fn set_project_workflow(&mut self, project_id: &str, workflow: Option<ProjectWorkflow>, operation_id: &str, now: i64) -> Outcome<()> {
        check_operation_id(operation_id)?;
        let item = self.live_item(project_id)?;
        if !item.is_project { return Err(invalid("Workflow attachment requires a project")); }
        if let Some(link) = &workflow {
            let base = self.workflow_version(&link.definition_id,link.version)?;
            if base.space_id != item.space_id { return Err(err(WorkOutlineErrorCode::CrossSpace,"Workflow definition belongs to another Space")); }
            effective(&base,link.overrides.as_ref())?;
        }
        self.commit(vec![Planned::update(KIND_WORK_ITEMS,project_id,BTreeMap::from([("workflow".into(),json!(workflow)),("updatedAt".into(),json!(now))]))], &[])
    }
    pub fn project_workflow(&self, project_id: &str) -> Outcome<ProjectWorkflow> {
        let item = self.live_item(project_id)?;
        if !item.is_project { return Err(invalid("Workflow attachment requires a project")); }
        item.workflow.ok_or_else(|| not_found("Project has no workflow"))
    }
}
