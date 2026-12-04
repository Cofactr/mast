use mast_proto::{AgentAccountsSnapshot, ManagedAccountsSnapshot, Chat, Session, SessionStatus, Space, WorkOutlineSnapshot};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn wire<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_value(value).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}
fn item_link(space: &str, item: &str) -> Option<String> {
    let valid = |value: &str| !value.is_empty() && value.bytes().all(|b|b.is_ascii_alphanumeric() || matches!(b,b'-' | b'_'));
    (valid(space) && valid(item)).then(||format!("mast-item:{space}/{item}"))
}

/// Rebuild a complete snapshot from the latest independent watch frames.
pub fn map_snapshot(spaces: &[Space], outlines: &[WorkOutlineSnapshot], chats: &[Chat], sessions: &[Session], accounts: &AgentAccountsSnapshot, managed: &ManagedAccountsSnapshot, locator:Option<&str>) -> Value {
    let status: HashMap<_, _> = sessions.iter().map(|s| (s.chat_id.as_str(), match s.status {
        SessionStatus::Working => "working", SessionStatus::AwaitingInput => "waiting",
        SessionStatus::Idle => "idle", SessionStatus::Errored => "errored",
    })).collect();
    let activity: HashMap<_, _> = sessions.iter().map(|s| (s.chat_id.as_str(), s.updated_at.timestamp_millis())).collect();
    let spaces = spaces.iter().map(|s| json!({"id":s.id,"name":s.display_name()})).collect::<Vec<_>>();
    let mut projects = Vec::new(); let mut items = Vec::new(); let mut decisions = Vec::new();
    for outline in outlines {
        let by_id: HashMap<_,_> = outline.items.iter().map(|i| (i.id.as_str(),i)).collect();
        let live_chats: HashMap<_,_> = chats.iter().filter(|c|!c.archived && c.space_id.as_deref()==Some(outline.space_id.as_str())).map(|c|(c.id.as_str(),c)).collect();
        for item in outline.items.iter().filter(|i| i.archived_at.is_none()) {
            if item.is_project { projects.push(json!({"id":item.id,"spaceId":item.space_id,"name":item.title})); }
            let mut ancestor = Some(item.id.as_str()); let mut seen = HashSet::new(); let mut project = None;
            while let Some(id) = ancestor {
                if !seen.insert(id) { break; }
                let Some(node) = by_id.get(id) else { break };
                if node.is_project { project = Some(node.id.clone()); break; }
                ancestor = node.parent_work_item_id.as_deref();
            }
            let refs = outline.external_references.iter().filter(|r| r.work_item_id == item.id).map(|r| json!({"kind":r.reference_type,"url":r.url,"label":r.cached_title})).collect::<Vec<_>>();
            let raw_status = wire(&item.effective_status);
            let label = match raw_status.as_str() {"active"=>"In progress","pending"=>"Not started","completed"=>"Done","userActionRequired"=>"Needs you",_=>"Unknown"};
            items.push(json!({"id":item.id,"spaceId":item.space_id,"projectId":project,"parentId":item.parent_work_item_id,"depth":item.depth,"isProject":item.is_project,"completedAt":null,"createdAt":item.created_at,"title":item.title,"status":raw_status,"statusLabel":label,"externalReferences":refs,"chatIds":item.chat_ids,"itemUrl":null,"itemRef":item_link(&item.space_id,&item.id)}));
        }
        for request in outline.user_action_requests.iter().filter(|r| r.is_unresolved()) {
            let mut selected = live_chats.get(request.chat_id.as_str()).map(|c|("originChat",c.id.as_str()));
            let mut ancestor = Some(request.work_item_id.as_str()); let mut seen = HashSet::new(); let mut project = None;
            while let Some(id) = ancestor {
                if !seen.insert(id) {break}
                let Some(item) = by_id.get(id).filter(|i|i.archived_at.is_none()) else {break};
                if item.is_project {project=Some(*item);break;}
                if selected.is_none() {selected=item.chat_ids.iter().find_map(|id|live_chats.get(id.as_str()).map(|c|("ancestorChat",c.id.as_str())));}
                ancestor = item.parent_work_item_id.as_deref();
            }
            if selected.is_none() {
                selected = project.and_then(|p|p.chat_ids.iter().filter_map(|id|live_chats.get(id.as_str()).copied()).min_by_key(|chat|chat.parent_chat_id.is_some()).map(|c|("projectCoordinator",c.id.as_str())));
            }
            let deep_link = match selected.and_then(|(kind,id)|super::links::chat_link(id,locator).map(|url|(kind,id,url))) {
                Some((kind,id,url))=>json!({"kind":kind,"chatId":id,"url":url,"note":null}),
                None=>json!({"kind":"unavailable","chatId":null,"url":null,"note":if selected.is_some(){"Workspace identity is unavailable."}else{"No associated chat is available."}}),
            };
            let options:Vec<_> = request.options.iter().map(|o|json!({"id":o.id,"label":o.label,"detail":o.detail})).collect();
            decisions.push(json!({"id":request.id,"itemId":request.work_item_id,"itemTitle":by_id.get(request.work_item_id.as_str()).map(|i|&i.title),"createdAt":request.created_at,"chatId":if request.chat_id.is_empty(){None}else{Some(&request.chat_id)},"kind":wire(&request.effective_kind()),"text":request.text,"info":request.info,"links":request.links,"facts":request.facts,"revision":super::actions::request_revision(request).expect("request is serializable"),"options":options,"deepLink":deep_link}));
        }
    }
    let chats = chats.iter().filter(|c| !c.archived).map(|c| { let current = status.get(c.id.as_str()).copied().unwrap_or("idle"); let last = c.last_message_at.map(|t|t.timestamp_millis()).into_iter().chain(activity.get(c.id.as_str()).copied()).max(); json!({"id":c.id,"title":c.title.as_deref().unwrap_or("Untitled chat"),"displayTitle":super::chat_titles::display_title(c.title.as_deref(),None),"status":current,"model":c.actual_model.as_ref().or_else(||c.config.as_ref().and_then(|v|v.model.as_ref())),"harness":c.config.as_ref().map(|v|wire(&v.harness)),"parentId":c.parent_chat_id,"lastActivityAt":last,"isActive":matches!(current,"working" | "waiting"),"deepLink":super::links::chat_link(&c.id,locator)}) }).collect::<Vec<_>>();
    // The engine supplies current windows, not usage history.
    let accounts = accounts.accounts.iter().map(|a| {let usage=a.usage_windows.first().map(|w|w.used_fraction * 100.0);json!({"id":a.id,"name":a.display_name.as_deref().unwrap_or("Account"),"harness":wire(&a.harness),"usagePercent":usage,"usage":usage,"usageUnavailableReason":if usage.is_none(){Some("Usage data is unavailable.")}else{None},"usageHistory":null})})
        .chain(managed.accounts.iter().map(|a| {let usage=a.usage_windows.first().map(|w|w.used_fraction * 100.0);json!({"id":a.id,"name":a.label,"harness":wire(&a.harness),"usagePercent":usage,"usage":usage,"usageUnavailableReason":if usage.is_none(){Some(a.usage_note.as_deref().unwrap_or("Usage data is unavailable."))}else{None},"usageHistory":null})})).collect::<Vec<_>>();
    json!({"spaces":spaces,"projects":projects,"items":items,"decisions":decisions,"chats":chats,"accounts":accounts})
}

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
