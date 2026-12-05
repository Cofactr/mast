use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{Registry, RegistryRow};
use crate::{Error, Result};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProjectKind {
    Space,
    WorkItem,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCandidate {
    pub id: String,
    pub kind: ProjectKind,
    pub name: String,
    #[serde(default)]
    pub space_id: Option<String>,
    pub open_count: usize,
    pub completed_count: usize,
}

fn field<'a>(row: &'a RegistryRow, name: &str) -> Option<&'a str> {
    row.fields.get(name).and_then(|value| value.as_str())
}

/// Return the selected Space's items or descendants of a selected work item.
pub fn project_items<'a>(
    registry: &'a Registry,
    kind: ProjectKind,
    id: &str,
) -> Result<Vec<&'a RegistryRow>> {
    let target_kind = match kind {
        ProjectKind::Space => "spaces",
        ProjectKind::WorkItem => "workItems",
    };
    let target = registry
        .rows
        .iter()
        .find(|row| !row.deleted && row.kind == target_kind && row.id == id)
        .ok_or_else(|| Error::Invalid("source project is unavailable".into()))?;
    let space = match kind {
        ProjectKind::Space => id,
        ProjectKind::WorkItem => field(target, "spaceId")
            .ok_or_else(|| Error::Invalid("source project has no Space".into()))?,
    };
    let items: HashMap<&str, &RegistryRow> = registry
        .rows
        .iter()
        .filter(|row| {
            !row.deleted && row.kind == "workItems" && field(row, "spaceId") == Some(space)
        })
        .map(|row| (row.id.as_str(), row))
        .collect();
    let mut selected = Vec::new();
    for row in items.values() {
        if matches!(kind, ProjectKind::Space) {
            selected.push(*row);
            continue;
        }
        let mut parent = field(row, "parentWorkItemId");
        let mut seen = HashSet::from([row.id.as_str()]);
        while let Some(parent_id) = parent {
            if parent_id == id {
                selected.push(*row);
                break;
            }
            if !seen.insert(parent_id) {
                break;
            }
            parent = items
                .get(parent_id)
                .and_then(|parent| field(parent, "parentWorkItemId"));
        }
    }
    selected.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(selected)
}

pub fn list_projects(registry: &Registry) -> Result<Vec<ProjectCandidate>> {
    let mut projects = Vec::new();
    for row in registry
        .rows
        .iter()
        .filter(|row| !row.deleted && matches!(row.kind.as_str(), "spaces" | "workItems"))
    {
        let kind = if row.kind == "spaces" {
            ProjectKind::Space
        } else {
            ProjectKind::WorkItem
        };
        let items = project_items(registry, kind.clone(), &row.id)?;
        let completed_count = items
            .iter()
            .filter(|item| field(item, "status") == Some("completed"))
            .count();
        let open_count = items
            .iter()
            .filter(|item| {
                field(item, "status") != Some("completed")
                    && item
                        .fields
                        .get("archivedAt")
                        .is_none_or(|value| value.is_null())
            })
            .count();
        projects.push(ProjectCandidate {
            id: row.id.clone(),
            kind,
            name: field(
                row,
                if row.kind == "spaces" {
                    "path"
                } else {
                    "title"
                },
            )
            .unwrap_or("")
            .into(),
            space_id: if row.kind == "spaces" { Some(row.id.clone()) } else { field(row, "spaceId").map(str::to_owned) },
            open_count,
            completed_count,
        });
    }
    projects.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    Ok(projects)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_spaces_and_nested_work_items_without_following_cycles() {
        let registry: Registry = serde_json::from_value(serde_json::json!({"v":1,"rows":[
            {"id":"s","kind":"spaces","fields":{"path":"Space"}},
            {"id":"a","kind":"workItems","fields":{"spaceId":"s","title":"Project","status":"active"}},
            {"id":"b","kind":"workItems","fields":{"spaceId":"s","title":"Ticket","parentWorkItemId":"a","status":"pending"}},
            {"id":"c","kind":"workItems","fields":{"spaceId":"s","title":"Done","parentWorkItemId":"b","status":"completed"}},
            {"id":"d","kind":"workItems","fields":{"spaceId":"s","title":"Archived","parentWorkItemId":"a","status":"pending","archivedAt":1}}
        ]})).unwrap();
        let projects = list_projects(&registry).unwrap();
        let project = projects.iter().find(|project| project.id == "a").unwrap();
        assert_eq!((project.open_count, project.completed_count), (1, 1));
        assert_eq!(project.space_id.as_deref(), Some("s"));
        assert_eq!(projects.iter().find(|project| project.kind == ProjectKind::Space).unwrap().space_id.as_deref(), Some("s"));
        assert_eq!(
            project_items(&registry, ProjectKind::Space, "s")
                .unwrap()
                .len(),
            4
        );
    }
}
