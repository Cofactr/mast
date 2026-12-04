use serde_json::{json, Value};
use std::collections::HashMap;

/// Preserve fields introduced after the linked mast-proto version.
pub fn apply_workflows(snapshot:&mut Value, frames:&HashMap<String,Value>) {
    for frame in frames.values() {
        let definitions = frame.get("workflowDefinitions").and_then(Value::as_array);
        for raw in frame.get("items").and_then(Value::as_array).into_iter().flatten() {
            let Some(id)=raw.get("id").and_then(Value::as_str) else {continue};
            if let Some(step)=raw.get("workflowStep") {
                if (step.is_null() || serde_json::from_value::<super::contract::WorkflowStep>(step.clone()).is_ok()) && let Some(item)=snapshot["items"].as_array_mut().and_then(|items|items.iter_mut().find(|i|i["id"]==id)) { item["workflowStep"]=step.clone(); }
            }
            let Some(attachment)=raw.get("workflow").and_then(Value::as_object) else {continue};
            let (Some(definition_id),Some(version),Some(effective))=(attachment.get("definitionId").and_then(Value::as_str),attachment.get("version").and_then(Value::as_u64),raw.get("effectiveWorkflowDefinition").filter(|v|!v.is_null())) else {continue};
            let Some(definitions)=definitions else {continue};
            let matching:Vec<_>=definitions.iter().filter(|d|d["id"]==definition_id).collect();
            let Some(attached)=matching.iter().find(|d|d["version"].as_u64()==Some(version)) else {continue};
            let Some(name)=attached.get("name").and_then(Value::as_str) else {continue};
            let latest=matching.iter().filter_map(|d|d["version"].as_u64()).max().unwrap_or(version);
            let problems=raw.get("workflowValidationProblems").and_then(Value::as_array).cloned().unwrap_or_default();
            let mut workflow=json!({"name":name,"definitionId":definition_id,"version":version,"latestVersion":latest,"hasOverrides":attachment.get("overrides").is_some_and(|v|!v.is_null()),"definition":effective,"problems":problems});
            if let Some(layout)=attached.get("layout").filter(|v|!v.is_null()) {workflow["layout"]=layout.clone();}
            if serde_json::from_value::<super::contract::ProjectWorkflow>(workflow.clone()).is_ok() && let Some(project)=snapshot["projects"].as_array_mut().and_then(|projects|projects.iter_mut().find(|p|p["id"]==id)) {project["workflow"]=workflow;}
        }
    }
}
