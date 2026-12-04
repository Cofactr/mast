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
pub fn map_snapshot(spaces: &[Space], outlines: &[WorkOutlineSnapshot], chats: &[Chat], sessions: &[Session], accounts: &AgentAccountsSnapshot, managed: &ManagedAccountsSnapshot) -> Value {
    let status: HashMap<_, _> = sessions.iter().map(|s| (s.chat_id.as_str(), match s.status {
        SessionStatus::Working => "working", SessionStatus::AwaitingInput => "waiting",
        SessionStatus::Idle => "idle", SessionStatus::Errored => "errored",
    })).collect();
    let spaces = spaces.iter().map(|s| json!({"id":s.id,"name":s.display_name()})).collect::<Vec<_>>();
    let mut projects = Vec::new(); let mut items = Vec::new(); let mut decisions = Vec::new();
    for outline in outlines {
        let by_id: HashMap<_,_> = outline.items.iter().map(|i| (i.id.as_str(),i)).collect();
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
            items.push(json!({"id":item.id,"spaceId":item.space_id,"projectId":project,"parentId":item.parent_work_item_id,"title":item.title,"status":wire(&item.effective_status),"externalReferences":refs,"chatIds":item.chat_ids,"itemUrl":item_link(&item.space_id,&item.id)}));
        }
        for request in outline.user_action_requests.iter().filter(|r| r.is_unresolved()) {
            decisions.push(json!({"id":request.id,"itemId":request.work_item_id,"chatId":if request.chat_id.is_empty(){None}else{Some(&request.chat_id)},"kind":wire(&request.effective_kind()),"text":request.text,"info":request.info,"links":request.links,"facts":request.facts}));
        }
    }
    let chats = chats.iter().filter(|c| !c.archived).map(|c| json!({"id":c.id,"title":c.title.as_deref().unwrap_or("Untitled chat"),"status":status.get(c.id.as_str()).copied().unwrap_or("idle"),"model":c.actual_model.as_ref().or_else(||c.config.as_ref().and_then(|v|v.model.as_ref())),"harness":c.config.as_ref().map(|v|wire(&v.harness)),"parentId":c.parent_chat_id})).collect::<Vec<_>>();
    // The engine supplies current windows, not usage history.
    let accounts = accounts.accounts.iter().map(|a| json!({"id":a.id,"name":a.display_name.as_deref().unwrap_or("Account"),"harness":wire(&a.harness),"usagePercent":a.usage_windows.first().map(|w|w.used_fraction * 100.0),"usageHistory":null}))
        .chain(managed.accounts.iter().map(|a| json!({"id":a.id,"name":a.label,"harness":wire(&a.harness),"usagePercent":a.usage_windows.first().map(|w|w.used_fraction * 100.0),"usageHistory":null}))).collect::<Vec<_>>();
    json!({"spaces":spaces,"projects":projects,"items":items,"decisions":decisions,"chats":chats,"accounts":accounts})
}
