//! Immutable workflow definition versions and project attachments.
use super::{
    KIND_WORK_ITEMS, Outcome, Planned, WORK_OUTLINE_ROW_VERSION, check_operation_id, err, invalid,
    not_found,
};
use crate::registry::{RegistryDoc, RegistryRow, RowState};
use mast_proto::work_outline::{WorkItemView, WorkOutlineActor, WorkOutlineErrorCode, derive_id};
use mast_proto::work_outline_workflows::*;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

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
    let mut error = err(
        WorkOutlineErrorCode::WorkflowValidation,
        "Workflow definition is invalid",
    );
    error.problems = problems
        .into_iter()
        .map(|p| WorkflowProblem {
            code: p.code,
            node: p.node,
            message: p.message,
        })
        .collect();
    error
}
fn definition(value: &Value) -> Outcome<mast_workflow::Definition> {
    let parsed = mast_workflow::parse_definition(&value.to_string())
        .map_err(|problem| validation_error(vec![problem]))?;
    let problems = mast_workflow::validate(&parsed);
    if !problems.is_empty() {
        return Err(validation_error(problems));
    }
    Ok(parsed)
}

fn effective(base: &WorkflowDefinitionView, overrides: Option<&Value>) -> Outcome<Value> {
    let base = definition(&base.definition)?;
    let result = match overrides {
        None => base,
        Some(value) => {
            let patch: Vec<mast_workflow::PatchOperation> =
                serde_json::from_value(value.clone())
                    .map_err(|e| err(WorkOutlineErrorCode::WorkflowConflict, e.to_string()))?;
            mast_workflow::apply_patch(&base, &patch).map_err(|e| {
                let mut result = err(WorkOutlineErrorCode::WorkflowConflict, e.to_string());
                if let mast_workflow::PatchError::Validation(problems) = e {
                    result.problems = validation_error(problems).problems;
                }
                result
            })?
        }
    };
    serde_json::to_value(result).map_err(|e| invalid(e.to_string()))
}

pub(crate) fn materialize(
    space_id: &str,
    rows: &[RegistryRow],
    items: &mut [WorkItemView],
) -> Vec<WorkflowDefinitionView> {
    let mut definitions: Vec<_> = rows
        .iter()
        .filter_map(decode)
        .filter(|d| d.space_id == space_id)
        .collect();
    definitions.sort_by(|a, b| (&a.id, a.version).cmp(&(&b.id, b.version)));
    let mut latest = BTreeMap::new();
    let mut counts = BTreeMap::new();
    for d in &definitions {
        latest.insert(d.id.clone(), d.version);
        *counts.entry((d.id.clone(), d.version)).or_insert(0usize) += 1;
    }
    let mut selected: BTreeSet<_> = latest.into_iter().collect();
    for item in items.iter_mut() {
        let Some(link) = &item.workflow else {
            continue;
        };
        selected.insert((link.definition_id.clone(), link.version));
        let start = definitions
            .partition_point(|d| (&d.id, d.version) < (&link.definition_id, link.version));
        let end = definitions
            .partition_point(|d| (&d.id, d.version) <= (&link.definition_id, link.version));
        if end - start > 1 {
            item.workflow_validation_problems.push(WorkflowProblem {
                code: "versionConflict".into(),
                node: None,
                message: "Concurrent workflow versions conflict".into(),
            });
            continue;
        }
        match definitions.get(start).filter(|_| start < end) {
            Some(base) => match effective(base, link.overrides.as_ref()) {
                Ok(value) => item.effective_workflow_definition = Some(value),
                Err(e) => {
                    if e.problems.is_empty() {
                        item.workflow_validation_problems.push(WorkflowProblem {
                            code: "workflowConflict".into(),
                            node: None,
                            message: e.message,
                        });
                    } else {
                        item.workflow_validation_problems = e.problems;
                    }
                }
            },
            None => item.workflow_validation_problems.push(WorkflowProblem {
                code: "definitionNotFound".into(),
                node: None,
                message: "Workflow definition version not found".into(),
            }),
        }
    }
    definitions.retain(|d| {
        let key = (d.id.clone(), d.version);
        selected.contains(&key) && counts.get(&key) == Some(&1)
    });
    definitions
}

impl RegistryDoc {
    fn workflow_versions(&self, id: &str) -> Vec<WorkflowDefinitionView> {
        self.overlay_rows(KIND_WORKFLOW_DEFINITIONS)
            .iter()
            .filter_map(decode)
            .filter(|d| d.id == id)
            .collect()
    }
    fn workflow_version(&self, id: &str, version: u32) -> Outcome<WorkflowDefinitionView> {
        let mut versions = self
            .workflow_versions(id)
            .into_iter()
            .filter(|d| d.version == version);
        let value = versions
            .next()
            .ok_or_else(|| not_found("Workflow definition version not found"))?;
        if versions.next().is_some() {
            return Err(err(
                WorkOutlineErrorCode::RevisionConflict,
                "Concurrent workflow versions conflict",
            ));
        }
        Ok(value)
    }
    pub fn save_workflow_definition(
        &mut self,
        p: &SaveWorkflowDefinitionParams,
        actor: &WorkOutlineActor,
        now: i64,
    ) -> Outcome<(String, u32)> {
        check_operation_id(&p.operation_id)?;
        self.require_space(&p.space_id)?;
        if p.name.trim().is_empty() {
            return Err(invalid("A workflow definition needs a name"));
        }
        definition(&p.definition)?;
        let id = p
            .definition_id
            .clone()
            .unwrap_or_else(|| derive_id(&p.operation_id, "workflowDefinition"));
        let row_id = derive_id(&p.operation_id, "workflowDefinitionVersion");
        if let Some(row) = self.overlay_row(KIND_WORKFLOW_DEFINITIONS, &row_id) {
            let prior =
                decode(&row).ok_or_else(|| invalid("Workflow definition row is malformed"))?;
            if prior.id == id
                && prior.space_id == p.space_id
                && prior.name == p.name.trim()
                && prior.definition == p.definition
                && prior.layout == p.layout
            {
                return Ok((id, prior.version));
            }
            return Err(err(
                WorkOutlineErrorCode::OperationConflict,
                "operationId was already used for a different workflow definition",
            ));
        }
        let versions = self.workflow_versions(&id);
        let mut seen = BTreeSet::new();
        if versions.iter().any(|entry| !seen.insert(entry.version)) {
            return Err(err(
                WorkOutlineErrorCode::WorkflowConflict,
                "Concurrent workflow versions conflict",
            ));
        }
        if p.definition_id.is_some() && versions.is_empty() {
            return Err(not_found("Workflow definition not found"));
        }
        if versions.iter().any(|d| d.space_id != p.space_id) {
            return Err(err(
                WorkOutlineErrorCode::CrossSpace,
                "Workflow definition belongs to another Space",
            ));
        }
        let version = versions
            .iter()
            .map(|d| d.version)
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or_else(|| invalid("Workflow version limit reached"))?;
        if self.row_state(KIND_WORKFLOW_DEFINITIONS, &row_id) != RowState::Absent {
            return Err(err(
                WorkOutlineErrorCode::RevisionConflict,
                "Workflow version already exists",
            ));
        }
        let fields = BTreeMap::from([
            ("definitionId".into(), json!(id)),
            ("spaceId".into(), json!(p.space_id)),
            ("name".into(), json!(p.name.trim())),
            ("version".into(), json!(version)),
            ("definition".into(), p.definition.clone()),
            ("layout".into(), json!(p.layout)),
            ("updatedAt".into(), json!(now)),
            ("createdBy".into(), json!(actor)),
            ("operationId".into(), json!(p.operation_id)),
            ("v".into(), json!(WORK_OUTLINE_ROW_VERSION)),
        ]);
        self.commit(
            vec![Planned::upsert(KIND_WORKFLOW_DEFINITIONS, &row_id, fields)],
            &[],
        )?;
        Ok((id, version))
    }
    pub fn set_project_workflow(
        &mut self,
        project_id: &str,
        workflow: Option<ProjectWorkflow>,
        operation_id: &str,
        now: i64,
    ) -> Outcome<()> {
        check_operation_id(operation_id)?;
        let item = self.live_item(project_id)?;
        if !item.is_project {
            return Err(invalid("Workflow attachment requires a project"));
        }
        if let Some(link) = &workflow {
            let base = self.workflow_version(&link.definition_id, link.version)?;
            if base.space_id != item.space_id {
                return Err(err(
                    WorkOutlineErrorCode::CrossSpace,
                    "Workflow definition belongs to another Space",
                ));
            }
            effective(&base, link.overrides.as_ref())?;
        }
        self.commit(
            vec![Planned::update(
                KIND_WORK_ITEMS,
                project_id,
                BTreeMap::from([
                    ("workflow".into(), json!(workflow)),
                    ("updatedAt".into(), json!(now)),
                ]),
            )],
            &[],
        )
    }
    pub fn set_item_workflow_step(
        &mut self,
        p: &SetItemWorkflowStepParams,
        actor: &WorkOutlineActor,
        now: i64,
    ) -> Outcome<()> {
        check_operation_id(&p.operation_id)?;
        let item = self.live_item(&p.work_item_id)?;
        let tree = self.outline_tree(&item.space_id);
        let mut cursor = Some(p.work_item_id.as_str());
        let mut project = None;
        while let Some(id) = cursor {
            let Some(candidate) = tree.items.get(id) else {
                break;
            };
            if candidate.is_project {
                project = Some(candidate);
                break;
            }
            cursor = tree.parent.get(id).and_then(|parent| parent.as_deref());
        }
        let project = project.ok_or_else(|| invalid("Work item is not in a project"))?;
        let link = project.workflow.as_ref().ok_or_else(|| {
            err(
                WorkOutlineErrorCode::WorkflowConflict,
                "Project has no workflow",
            )
        })?;
        let base = self.workflow_version(&link.definition_id, link.version)?;
        if base.space_id != item.space_id {
            return Err(err(
                WorkOutlineErrorCode::CrossSpace,
                "Workflow definition belongs to another Space",
            ));
        }
        let value = effective(&base, link.overrides.as_ref())?;
        let definition = definition(&value)?;
        if !definition.nodes.contains_key(&p.node_id) {
            return Err(err(
                WorkOutlineErrorCode::WorkflowUnknownNode,
                format!("Workflow node not found: {}", p.node_id),
            ));
        }
        let step = ItemWorkflowStep {
            node_id: p.node_id.clone(),
            updated_at: now,
            set_by: actor.clone(),
        };
        self.commit(
            vec![Planned::update(
                KIND_WORK_ITEMS,
                &p.work_item_id,
                BTreeMap::from([
                    ("workflowStep".into(), json!(step)),
                    ("updatedAt".into(), json!(now)),
                ]),
            )],
            &[],
        )
    }
    pub fn project_workflow(&self, project_id: &str) -> Outcome<ProjectWorkflow> {
        let item = self.live_item(project_id)?;
        if !item.is_project {
            return Err(invalid("Workflow attachment requires a project"));
        }
        item.workflow
            .ok_or_else(|| not_found("Project has no workflow"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::registry::tests::space;
    use mast_proto::work_outline::{
        CreateWorkItemParams, UpdateWorkItemParams, WorkItemChanges, WorkOutlineActorKind,
        WorkOutlineMutation, WorkOutlinePlacement,
    };

    #[test]
    fn versions_overrides_and_item_steps_are_materialized() {
        let mut doc = RegistryDoc::new("device");
        doc.upsert_space(&space("space", "device", "/tmp/workflow-test"))
            .unwrap();
        let actor = WorkOutlineActor {
            kind: WorkOutlineActorKind::User,
            device_id: "device".into(),
            chat_id: None,
            message_id: None,
        };
        let apply = |doc: &mut RegistryDoc, op: WorkOutlineMutation| {
            doc.apply_work_outline_mutation(&op, &actor, 10)
        };
        let project = apply(
            &mut doc,
            WorkOutlineMutation::CreateWorkItem(CreateWorkItemParams {
                space_id: "space".into(),
                parent_work_item_id: None,
                placement: WorkOutlinePlacement::Last,
                title: "Project".into(),
                description: None,
                status: None,
                operation_id: "project".into(),
            }),
        )
        .unwrap()
        .work_item_id
        .unwrap();
        apply(
            &mut doc,
            WorkOutlineMutation::UpdateWorkItem(UpdateWorkItemParams {
                work_item_id: project.clone(),
                changes: WorkItemChanges {
                    is_project: Some(true),
                    ..Default::default()
                },
                operation_id: "mark-project".into(),
            }),
        )
        .unwrap();
        let item = apply(
            &mut doc,
            WorkOutlineMutation::CreateWorkItem(CreateWorkItemParams {
                space_id: "space".into(),
                parent_work_item_id: Some(project.clone()),
                placement: WorkOutlinePlacement::Last,
                title: "Task".into(),
                description: None,
                status: None,
                operation_id: "item".into(),
            }),
        )
        .unwrap()
        .work_item_id
        .unwrap();
        let body: Value = serde_json::from_str(include_str!(
            "../../../../workflow/tests/fixtures/project.json"
        ))
        .unwrap();
        let save = SaveWorkflowDefinitionParams {
            space_id: "space".into(),
            name: "Project flow".into(),
            definition: body.clone(),
            layout: None,
            definition_id: None,
            operation_id: "save-one".into(),
        };
        let (id, version) = doc.save_workflow_definition(&save, &actor, 10).unwrap();
        assert_eq!(version, 1);
        assert_eq!(
            doc.save_workflow_definition(&save, &actor, 10).unwrap(),
            (id.clone(), 1)
        );
        doc.set_project_workflow(
            &project,
            Some(ProjectWorkflow {
                definition_id: id.clone(),
                version: 1,
                overrides: Some(json!([{"op":"replace","path":"/title","value":"Changed"}])),
            }),
            "attach",
            11,
        )
        .unwrap();
        let conflict = ProjectWorkflow {
            definition_id: id.clone(),
            version: 1,
            overrides: Some(json!([{"op":"replace","path":"/missing","value":"x"}])),
        };
        assert_eq!(
            doc.set_project_workflow(&project, Some(conflict), "conflict", 12)
                .unwrap_err()
                .code,
            WorkOutlineErrorCode::WorkflowConflict
        );
        assert_eq!(
            doc.project_workflow(&project).unwrap().overrides.unwrap()[0]["path"],
            "/title"
        );
        let second = SaveWorkflowDefinitionParams {
            definition_id: Some(id.clone()),
            operation_id: "save-two".into(),
            ..save.clone()
        };
        assert_eq!(
            doc.save_workflow_definition(&second, &actor, 12).unwrap().1,
            2
        );
        let snapshot = super::super::materialize_work_outline(
            "space",
            &doc.work_outline_inputs("space", true),
        );
        assert_eq!(snapshot.workflow_definitions.len(), 2);
        assert_eq!(
            snapshot
                .item(&project)
                .unwrap()
                .effective_workflow_definition
                .as_ref()
                .unwrap()["title"],
            "Changed"
        );
        let node = body["nodes"]
            .as_object()
            .unwrap()
            .keys()
            .next()
            .unwrap()
            .clone();
        let step = SetItemWorkflowStepParams {
            work_item_id: item.clone(),
            node_id: node.clone(),
            operation_id: "set-step".into(),
        };
        doc.set_item_workflow_step(&step, &actor, 13).unwrap();
        let bad = SetItemWorkflowStepParams {
            node_id: "not-a-node".into(),
            operation_id: "bad-step".into(),
            ..step
        };
        assert_eq!(
            doc.set_item_workflow_step(&bad, &actor, 14)
                .unwrap_err()
                .code,
            WorkOutlineErrorCode::WorkflowUnknownNode
        );
        let snapshot = super::super::materialize_work_outline(
            "space",
            &doc.work_outline_inputs("space", true),
        );
        let stored_step = snapshot
            .item(&item)
            .unwrap()
            .workflow_step
            .as_ref()
            .unwrap();
        assert_eq!(stored_step.node_id, node);
        assert_eq!(stored_step.updated_at, 13);
        assert_eq!(stored_step.set_by, actor);
        let wire = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(wire["workflowDefinitions"].as_array().unwrap().len(), 2);
        let wire_item = wire["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|value| value["id"] == item)
            .unwrap();
        assert_eq!(wire_item["workflowStep"]["nodeId"], node);
        let wire_project = wire["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|value| value["id"] == project)
            .unwrap();
        assert_eq!(wire_project["workflow"]["definitionId"], id);
        assert_eq!(
            wire_project["effectiveWorkflowDefinition"]["title"],
            "Changed"
        );
        apply(
            &mut doc,
            WorkOutlineMutation::SetProjectWorkflowOverrides(SetProjectWorkflowOverridesParams {
                project_work_item_id: project.clone(),
                overrides: Some(
                    json!([{"op":"replace","path":"/nodes/build/board/col","value":"Doing"}]),
                ),
                operation_id: "board-override".into(),
            }),
        )
        .unwrap();
        apply(
            &mut doc,
            WorkOutlineMutation::UpgradeProjectWorkflow(UpgradeProjectWorkflowParams {
                project_work_item_id: project.clone(),
                version: 2,
                operation_id: "upgrade-two".into(),
            }),
        )
        .unwrap();
        assert_eq!(doc.project_workflow(&project).unwrap().version, 2);
        let mut changed_body = body.clone();
        changed_body["nodes"]["build"]
            .as_object_mut()
            .unwrap()
            .remove("board");
        let third = SaveWorkflowDefinitionParams {
            definition: changed_body,
            definition_id: Some(id.clone()),
            operation_id: "save-three".into(),
            ..save.clone()
        };
        assert_eq!(
            doc.save_workflow_definition(&third, &actor, 20).unwrap().1,
            3
        );
        let conflict = apply(
            &mut doc,
            WorkOutlineMutation::UpgradeProjectWorkflow(UpgradeProjectWorkflowParams {
                project_work_item_id: project.clone(),
                version: 3,
                operation_id: "upgrade-three".into(),
            }),
        )
        .unwrap_err();
        assert_eq!(conflict.code, WorkOutlineErrorCode::WorkflowConflict);
        assert_eq!(doc.project_workflow(&project).unwrap().version, 2);
        let before = super::super::materialize_work_outline(
            "space",
            &doc.work_outline_inputs("space", true),
        );
        let restored = RegistryDoc::from_bytes(&doc.to_bytes().unwrap(), "device").unwrap();
        let after = super::super::materialize_work_outline(
            "space",
            &restored.work_outline_inputs("space", true),
        );
        assert_eq!(before, after);
        let invalid = SaveWorkflowDefinitionParams {
            definition: json!({}),
            operation_id: "invalid".into(),
            ..save
        };
        let error = doc
            .save_workflow_definition(&invalid, &actor, 15)
            .unwrap_err();
        assert_eq!(error.code, WorkOutlineErrorCode::WorkflowValidation);
        assert!(!error.problems.is_empty());
        let duplicate = doc
            .overlay_rows(KIND_WORKFLOW_DEFINITIONS)
            .into_iter()
            .find(|row| row.fields.get("version") == Some(&json!(2)))
            .unwrap();
        doc.commit(
            vec![Planned::upsert(
                KIND_WORKFLOW_DEFINITIONS,
                "concurrent-version",
                duplicate.fields,
            )],
            &[],
        )
        .unwrap();
        let snapshot = super::super::materialize_work_outline(
            "space",
            &doc.work_outline_inputs("space", true),
        );
        assert!(
            !snapshot
                .workflow_definitions
                .iter()
                .any(|entry| entry.id == id && entry.version == 2)
        );
        assert_eq!(
            snapshot
                .item(&project)
                .unwrap()
                .workflow_validation_problems[0]
                .code,
            "versionConflict"
        );
        assert_eq!(
            doc.save_workflow_definition(&second, &actor, 30).unwrap().1,
            2
        );
        let another = SaveWorkflowDefinitionParams {
            definition_id: Some(id),
            operation_id: "save-after-conflict".into(),
            ..second
        };
        assert_eq!(
            doc.save_workflow_definition(&another, &actor, 30)
                .unwrap_err()
                .code,
            WorkOutlineErrorCode::WorkflowConflict
        );
    }
}
