use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::{list_projects, project_items, ProjectCandidate, ProjectKind, Registry};
use crate::{
    Error, ImportPlan, LinearReference, Project, PullRequestRef, Result, Ticket, TicketDependency,
    TicketSource, TicketSourceKind, TicketStatus, Workflow, WorkflowVersion,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub provider: String,
    pub reference_type: String,
    pub external_id: String,
    pub url: String,
}

fn pull_request_number(reference: &Reference) -> Option<u64> {
    reference.external_id.rsplit('#').next()?.parse().ok()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTicket {
    pub source_id: String,
    pub title: String,
    pub status: String,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub parent_source_id: Option<String>,
    pub references: Vec<Reference>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub project: ProjectCandidate,
    #[serde(default)]
    pub execution_root: Option<String>,
    pub tickets: Vec<PreviewTicket>,
    pub dropped: Vec<String>,
}

/// Construct the exact transaction from a reviewed projection and a chosen workflow.
pub fn build_import_plan(
    preview: &Preview,
    definition: mast_workflow::Definition,
) -> Result<ImportPlan> {
    let project_id = format!(
        "mast-{}-{}",
        match preview.project.kind {
            ProjectKind::Space => "space",
            ProjectKind::WorkItem => "item",
        },
        preview.project.id
    );
    let workflow_id = format!("{project_id}-workflow");
    let project = Project {
        id: project_id.clone(),
        name: preview.project.name.clone(),
        workflow_id: workflow_id.clone(),
        execution_root: preview.execution_root.clone(),
        preset: None,
        source_workflow: None,
        ticket_prefix: None,
        state: None,
        space_id: None,
                last_start_config: None,
    };
    let workflow = Workflow {
        id: workflow_id.clone(),
        name: "Imported project".into(),
    };
    let version = WorkflowVersion {
        id: format!("{workflow_id}-version"),
        workflow_id,
        definition,
        layout: None,
    };
    let ticket_id = |id: &str| format!("{project_id}-ticket-{id}");
    let timestamp = |value: Option<i64>| -> Result<String> {
        value
            .and_then(chrono::DateTime::from_timestamp_millis)
            .map(|time| time.to_rfc3339())
            .ok_or_else(|| Error::Invalid("source work item has an invalid timestamp".into()))
    };
    let mut tickets = Vec::new();
    let mut dependencies = Vec::new();
    for item in &preview.tickets {
        let linear = item
            .references
            .iter()
            .find(|reference| reference.provider == "linear" && reference.reference_type == "issue")
            .map(|reference| LinearReference {
                id: (!reference.external_id.is_empty()).then(|| reference.external_id.clone()),
                url: (!reference.url.is_empty()).then(|| reference.url.clone()),
            });
        let pull_request = item
            .references
            .iter()
            .find(|reference| {
                reference.provider == "github" && reference.reference_type == "pullRequest"
            })
            .and_then(|reference| {
                pull_request_number(reference).map(|number| PullRequestRef {
                    number,
                    url: (!reference.url.is_empty()).then(|| reference.url.clone()),
                })
            });
        if let Some(parent) = &item.parent_source_id {
            dependencies.push(TicketDependency {
                ticket_id: ticket_id(&item.source_id),
                depends_on_ticket_id: ticket_id(parent),
            });
        }
        tickets.push(Ticket {
            id: ticket_id(&item.source_id),
            project_id: project_id.clone(),
            title: item.title.clone(),
            description: None,
            node_id: None,
            group: item.status.clone(),
            status: match item.status.as_str() {
                "pending" => TicketStatus::Queued,
                "active" => TicketStatus::Running,
                _ => return Err(Error::Invalid("unsupported status".into())),
            },
            skip_reason: None,
            created_at: timestamp(item.created_at)?,
            updated_at: timestamp(item.updated_at)?,
            chat_config: None,
            hold: None,
            flags: vec![],
            pull_request,
            side_gate: None,
            source: Some(TicketSource {
                kind: TicketSourceKind::MastWorkItem,
                id: item.source_id.clone(),
            }),
            linear,
        });
    }
    Ok(ImportPlan {
        project,
        workflow,
        version,
        tickets,
        dependencies,
    })
}

/// Project a registry snapshot without opening or mutating a store.
pub fn preview_project(registry: &Registry, kind: ProjectKind, id: &str) -> Result<Preview> {
    let project = list_projects(registry)?
        .into_iter()
        .find(|project| project.id == id && project.kind == kind)
        .ok_or_else(|| Error::Invalid("source project is unavailable".into()))?;
    let space_id = match kind {
        ProjectKind::Space => Some(id),
        ProjectKind::WorkItem => registry
            .rows
            .iter()
            .find(|row| !row.deleted && row.kind == "workItems" && row.id == id)
            .and_then(|row| row.fields.get("spaceId"))
            .and_then(|value| value.as_str()),
    };
    let execution_root = space_id
        .and_then(|id| {
            registry
                .rows
                .iter()
                .find(|row| !row.deleted && row.kind == "spaces" && row.id == id)
        })
        .and_then(|row| row.fields.get("path"))
        .and_then(|value| value.as_str())
        .filter(|path| std::path::Path::new(path).is_absolute())
        .map(str::to_owned);
    let selected_kind = kind.clone();
    let items = project_items(registry, kind, id)?;
    let open: HashSet<&str> = items
        .iter()
        .filter(|row| {
            row.fields["status"] != "completed"
                && row
                    .fields
                    .get("archivedAt")
                    .is_none_or(|value| value.is_null())
        })
        .map(|row| row.id.as_str())
        .collect();
    let mut tickets = Vec::new();
    let mut dropped = vec![
        "Chat history remains in Mast.app.".into(),
        "Work item instructions, requests and settings are not imported.".into(),
    ];
    if project.completed_count != 0 {
        dropped.push(format!("{} completed work items", project.completed_count));
    }
    for row in items {
        let fields = &row.fields;
        let status = fields["status"].as_str().unwrap_or("");
        if status == "completed" {
            continue;
        }
        if fields
            .get("archivedAt")
            .is_some_and(|value| !value.is_null())
        {
            dropped.push(format!("Archived work item {}", row.id));
            continue;
        }
        if !matches!(status, "pending" | "active") {
            return Err(Error::Invalid(
                "source has an unsupported work item status".into(),
            ));
        }
        let parent_source_id = fields["parentWorkItemId"].as_str().and_then(|parent| {
            if selected_kind == ProjectKind::WorkItem && parent == id {
                None
            } else if open.contains(parent) {
                Some(parent.to_owned())
            } else {
                dropped.push(format!(
                    "Parent dependency for {} is outside the imported open items",
                    row.id
                ));
                None
            }
        });
        let mut references: Vec<Reference> = registry
            .rows
            .iter()
            .filter(|reference| {
                !reference.deleted
                    && reference.kind == "workItemExternalReferences"
                    && reference.fields["workItemId"] == row.id
            })
            .map(|reference| {
                let field = |key: &str| reference.fields[key].as_str().unwrap_or("").to_owned();
                Reference {
                    provider: field("provider"),
                    reference_type: field("referenceType"),
                    external_id: field("externalId"),
                    url: field("url"),
                }
            })
            .collect();
        references.sort_by(|a, b| {
            (&a.provider, &a.reference_type, &a.external_id, &a.url).cmp(&(
                &b.provider,
                &b.reference_type,
                &b.external_id,
                &b.url,
            ))
        });
        let linear_count = references
            .iter()
            .filter(|reference| {
                reference.provider == "linear" && reference.reference_type == "issue"
            })
            .count();
        let pull_request_count = references
            .iter()
            .filter(|reference| {
                reference.provider == "github" && reference.reference_type == "pullRequest"
            })
            .count();
        if linear_count > 1 || pull_request_count > 1 {
            dropped.push(format!(
                "Multiple references on {}; the first is used",
                row.id
            ));
        }
        if references.iter().any(|reference| {
            reference.provider == "github"
                && reference.reference_type == "pullRequest"
                && pull_request_number(reference).is_none()
        }) {
            dropped.push(format!(
                "Pull request reference on {} has no valid number",
                row.id
            ));
        }
        if references.iter().any(|reference| {
            !((reference.provider == "linear" && reference.reference_type == "issue")
                || (reference.provider == "github" && reference.reference_type == "pullRequest"))
        }) {
            dropped.push(format!("Unsupported references on {}", row.id));
        }
        if fields
            .get("description")
            .and_then(|value| value.as_str())
            .is_some_and(|value| !value.is_empty())
        {
            dropped.push(format!("Description on {}", row.id));
        }
        tickets.push(PreviewTicket {
            source_id: row.id.clone(),
            title: fields["title"].as_str().unwrap_or("").into(),
            status: status.into(),
            created_at: fields["createdAt"].as_i64(),
            updated_at: fields["updatedAt"].as_i64(),
            parent_source_id,
            references,
        });
    }
    Ok(Preview {
        project,
        execution_root,
        tickets,
        dropped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn imports_the_containing_space_path_for_space_and_work_item() {
        let registry: Registry = serde_json::from_value(json!({"v":1,"rows":[
            {"id":"s","kind":"spaces","fields":{"path":"/workspace/project"}},
            {"id":"p","kind":"workItems","fields":{"spaceId":"s","title":"Project","status":"active","createdAt":1700000000000_i64,"updatedAt":1700000000000_i64}}
        ]})).unwrap();
        let definition = mast_workflow::parse_definition(include_str!(
            "../../../workflow/tests/fixtures/cofactr-project.json"
        ))
        .unwrap();
        for (kind, id) in [(ProjectKind::Space, "s"), (ProjectKind::WorkItem, "p")] {
            let preview = preview_project(&registry, kind, id).unwrap();
            assert_eq!(
                build_import_plan(&preview, definition.clone())
                    .unwrap()
                    .project
                    .execution_root
                    .as_deref(),
                Some("/workspace/project")
            );
        }
        let empty: Registry = serde_json::from_value(
            json!({"v":1,"rows":[{"id":"s","kind":"spaces","fields":{"path":""}}]}),
        )
        .unwrap();
        assert!(preview_project(&empty, ProjectKind::Space, "s")
            .unwrap()
            .execution_root
            .is_none());
    }

    #[test]
    fn plans_open_items_from_real_shaped_fixture() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/real/fixture.json")).unwrap();
        let project = fixture["projects"]
            .as_array()
            .unwrap()
            .iter()
            .max_by_key(|project| {
                fixture["tickets"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|ticket| ticket["projectId"] == project["id"])
                    .count()
            })
            .unwrap();
        let project_id = project["id"].as_str().unwrap();
        let mut rows =
            vec![json!({"id":project_id,"kind":"spaces","fields":{"path":project["name"]}})];
        for ticket in fixture["tickets"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|ticket| ticket["projectId"] == project_id)
        {
            let shape = fixture["ticketShape"]
                .as_array()
                .unwrap()
                .iter()
                .find(|shape| shape["ticketId"] == ticket["id"])
                .unwrap();
            rows.push(json!({"id":ticket["id"],"kind":"workItems","fields":{
                "spaceId":project_id,"title":ticket["title"],"status":shape["status"],"parentWorkItemId":shape["parentTicketId"],
                "createdAt":shape["createdOffsetMs"],"updatedAt":shape["updatedOffsetMs"]
            }}));
        }
        let source_id = rows
            .iter()
            .find(|row| row["kind"] == "workItems" && row["fields"]["status"] != "completed")
            .unwrap()["id"]
            .clone();
        rows.push(json!({"id":"reference","kind":"workItemExternalReferences","fields":{"workItemId":source_id,"provider":"github","referenceType":"pullRequest","externalId":"example/repository#42","url":"https://github.com/example/repository/pull/42"}}));
        rows.push(json!({"id":"source-chat","kind":"chats","fields":{"workItemId":source_id,"title":"Private chat"}}));
        rows.push(json!({"id":"source-message","kind":"messages","fields":{"chatId":"source-chat","text":"Private transcript"}}));
        let item_count = rows.iter().filter(|row| row["kind"] == "workItems").count();
        let registry: Registry = serde_json::from_value(json!({"v":1,"rows":rows})).unwrap();
        let plan = preview_project(&registry, ProjectKind::Space, project_id).unwrap();
        assert!(!plan.tickets.is_empty());
        assert_eq!(plan.tickets.len(), plan.project.open_count);
        assert!(plan
            .tickets
            .iter()
            .all(|ticket| ticket.status != "completed"));
        assert_eq!(
            plan.project.completed_count + plan.tickets.len(),
            item_count
        );
        for ticket in &plan.tickets {
            if let Some(parent) = &ticket.parent_source_id {
                assert!(plan
                    .tickets
                    .iter()
                    .any(|candidate| &candidate.source_id == parent));
            }
        }
        let definition = mast_workflow::parse_definition(include_str!(
            "../../../workflow/tests/fixtures/cofactr-project.json"
        ))
        .unwrap();
        let import = build_import_plan(&plan, definition).unwrap();
        assert!(import.tickets.iter().any(|ticket| {
            ticket
                .pull_request
                .as_ref()
                .is_some_and(|reference| reference.number == 42)
        }));
        let directory = tempfile::tempdir().unwrap();
        let mut store = crate::Store::open(directory.path()).unwrap();
        store
            .apply_project_import(import.clone(), "import-operation")
            .unwrap();
        let snapshot = store.project_snapshot(&import.project.id).unwrap();
        assert_eq!(snapshot.project.name, project["name"].as_str().unwrap());
        assert!(snapshot.chats.is_empty());
        assert!(snapshot.chat_sessions.is_empty());
        assert!(snapshot.runs.is_empty());
        assert!(snapshot.events.is_empty());
        let mut expected: Vec<_> = fixture["tickets"].as_array().unwrap().iter()
            .filter(|ticket| ticket["projectId"] == project_id)
            .filter_map(|ticket| {
                let shape = fixture["ticketShape"].as_array().unwrap().iter()
                    .find(|shape| shape["ticketId"] == ticket["id"]).unwrap();
                let status = match shape["status"].as_str().unwrap() {
                    "completed" => return None,
                    "pending" => TicketStatus::Queued,
                    "active" => TicketStatus::Running,
                    other => panic!("unexpected fixture status {other}"),
                };
                let timestamp = |field: &str| chrono::DateTime::from_timestamp_millis(shape[field].as_i64().unwrap()).unwrap().to_rfc3339();
                Some((ticket["id"].as_str().unwrap().to_owned(), ticket["title"].as_str().unwrap().to_owned(), status, timestamp("createdOffsetMs"), timestamp("updatedOffsetMs")))
            }).collect();
        let mut actual: Vec<_> = snapshot.tickets.iter().map(|ticket| (
            ticket.source.as_ref().unwrap().id.clone(), ticket.title.clone(), ticket.status.clone(), ticket.created_at.clone(), ticket.updated_at.clone()
        )).collect();
        expected.sort_by(|a, b| a.0.cmp(&b.0));
        actual.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(actual, expected, "imported ticket snapshot matches the T6 source");
        assert!(snapshot.tickets.iter().all(|ticket| ticket.flags.is_empty() && ticket.node_id.is_none() && ticket.hold.is_none() && ticket.side_gate.is_none()));
        assert_eq!(snapshot.dependencies.len(), import.dependencies.len());
        let first = store.global_snapshot().unwrap();
        store
            .apply_project_import(import.clone(), "import-operation")
            .unwrap();
        assert_eq!(first, store.global_snapshot().unwrap());
        store.apply_project_import(import.clone(), "same-import-new-operation").unwrap();
        assert_eq!(first, store.global_snapshot().unwrap());
        store
            .undo_project_import(&import.project.id, "undo-operation")
            .unwrap();
        assert!(store.global_snapshot().unwrap().map.projects.is_empty());
        store
            .apply_project_import(import.clone(), "import-again")
            .unwrap();
        let chat: crate::Chat = serde_json::from_value(json!({
            "id":"existing-chat", "projectId":import.project.id, "ticketId":null,
            "role":null, "name":"Existing chat", "harness":null, "model":null,
            "state":"idle", "startedAt":null, "waitingOnAskId":null
        })).unwrap();
        store.put_chat("preserve-existing-chat", chat.clone()).unwrap();
        let before = store.global_snapshot().unwrap();
        store.apply_project_import(import.clone(), "reimport-preserve-chat").unwrap();
        assert_eq!(before, store.global_snapshot().unwrap());
        assert_eq!(store.project_snapshot(&import.project.id).unwrap().chats, vec![chat]);
        let mut revised = import.clone();
        revised.tickets[0].id.push_str("-revised");
        let original_id = import.tickets[0].id.clone();
        for dependency in &mut revised.dependencies {
            if dependency.ticket_id == original_id {
                dependency.ticket_id = revised.tickets[0].id.clone();
            }
            if dependency.depends_on_ticket_id == original_id {
                dependency.depends_on_ticket_id = revised.tickets[0].id.clone();
            }
        }
        revised.tickets[0].title = "Revised mapping".into();
        store
            .apply_project_import(revised, "revised-import")
            .unwrap();
        let snapshot = store.project_snapshot(&import.project.id).unwrap();
        assert!(snapshot
            .tickets
            .iter()
            .any(|ticket| ticket.id == original_id && ticket.title == "Revised mapping"));
    }
}
