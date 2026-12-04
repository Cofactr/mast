use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::{ProjectCandidate, ProjectKind, Registry, list_projects, project_items};
use crate::{Error, Result};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub provider: String,
    pub reference_type: String,
    pub external_id: String,
    pub url: String,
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
    pub tickets: Vec<PreviewTicket>,
    pub dropped: Vec<String>,
}

/// Project a registry snapshot without opening or mutating a store.
pub fn preview_project(registry: &Registry, kind: ProjectKind, id: &str) -> Result<Preview> {
    let project = list_projects(registry)?
        .into_iter()
        .find(|project| project.id == id && project.kind == kind)
        .ok_or_else(|| Error::Invalid("source project is unavailable".into()))?;
    let items = project_items(registry, kind, id)?;
    let open: HashSet<&str> = items
        .iter()
        .filter(|row| row.fields["status"] != "completed")
        .map(|row| row.id.as_str())
        .collect();
    let mut tickets = Vec::new();
    let mut dropped = vec!["Chat history remains in Mast.app.".into()];
    if project.completed_count != 0 {
        dropped.push(format!("{} completed work items", project.completed_count));
    }
    for row in items {
        let fields = &row.fields;
        let status = fields["status"].as_str().unwrap_or("");
        if status == "completed" {
            continue;
        }
        if !matches!(status, "pending" | "active") {
            return Err(Error::Invalid(
                "source has an unsupported work item status".into(),
            ));
        }
        let parent_source_id = fields["parentWorkItemId"].as_str().and_then(|parent| {
            if open.contains(parent) {
                Some(parent.to_owned())
            } else {
                dropped.push(format!(
                    "Parent dependency for {} is outside the imported open items",
                    row.id
                ));
                None
            }
        });
        let references = registry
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
        tickets,
        dropped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn plans_open_items_from_real_shaped_fixture() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/real/fixture.json")).unwrap();
        let project = &fixture["projects"][0];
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
        let registry: Registry = serde_json::from_value(json!({"v":1,"rows":rows})).unwrap();
        let plan = preview_project(&registry, ProjectKind::Space, project_id).unwrap();
        assert_eq!(plan.tickets.len(), plan.project.open_count);
        assert!(
            plan.tickets
                .iter()
                .all(|ticket| ticket.status != "completed")
        );
        assert_eq!(
            plan.project.completed_count + plan.tickets.len(),
            registry.rows.len() - 1
        );
        for ticket in &plan.tickets {
            if let Some(parent) = &ticket.parent_source_id {
                assert!(
                    plan.tickets
                        .iter()
                        .any(|candidate| &candidate.source_id == parent)
                );
            }
        }
    }
}
