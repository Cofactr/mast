//! Fixed wording for data-backed display tools.

use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WorkerState {
    Working,
    Waiting,
    Idle,
    Errored,
}

pub(crate) struct Worker {
    pub title: String,
    pub url: Option<String>,
    pub harness: String,
    pub model: String,
    pub state: WorkerState,
    pub last_activity: Option<DateTime<Utc>>,
    pub requests: Vec<String>,
}

pub(crate) struct WorkerSnapshot {
    pub workers: Vec<Worker>,
    pub fetched_at: DateTime<Utc>,
    pub partial: bool,
}

/// Join one outline snapshot with the engine's chat summaries. A missing row
/// stays missing rather than becoming an invented idle worker.
pub(crate) fn gather_workers(
    tree: &Value,
    summaries: &[Value],
    caller: &str,
    workspace_locator: Option<&str>,
    fetched_at: DateTime<Utc>,
) -> WorkerSnapshot {
    fn visit(node: &Value, ids: &mut HashSet<String>, requests: &mut HashMap<String, Vec<String>>, partial: &mut bool) {
        for field in ["chatsOmitted", "childrenOmitted", "openUserActionRequestsOmitted"] {
            *partial |= node[field].as_u64().unwrap_or(0) > 0;
        }
        if let Some(chats) = node["chats"].as_array() {
            ids.extend(chats.iter().filter_map(|chat| chat["id"].as_str().map(str::to_owned)));
        }
        if let Some(open) = node["openUserActionRequests"].as_array() {
            for request in open {
                if let (Some(id), Some(text)) = (request["originChatId"].as_str(), request["text"].as_str()) {
                    requests.entry(id.to_owned()).or_default().push(text.to_owned());
                }
            }
        }
        if let Some(children) = node["children"].as_array() {
            for child in children { visit(child, ids, requests, partial); }
        }
    }
    let mut ids = HashSet::new();
    let mut requests = HashMap::new();
    let mut partial = false;
    visit(tree, &mut ids, &mut requests, &mut partial);
    ids.remove(caller);
    let mut workers = Vec::new();
    for summary in summaries {
        let Some(id) = summary["id"].as_str() else { continue };
        if !ids.remove(id) || summary["archived"].as_bool().unwrap_or(false) { continue; }
        let open = requests.remove(id).unwrap_or_default();
        let status = summary["status"].as_str().unwrap_or("unknown");
        let state = if status == "awaitingInput" || !open.is_empty() { WorkerState::Waiting }
            else if status == "working" { WorkerState::Working }
            else if status == "errored" { WorkerState::Errored }
            else if status == "idle" { WorkerState::Idle }
            else { partial = true; continue };
        let text = |key: &str, fallback: &str| summary[key].as_str().unwrap_or(fallback).to_owned();
        let last_activity = summary["lastMessageAt"].as_str().or_else(|| summary["createdAt"].as_str())
            .and_then(|time| DateTime::parse_from_rfc3339(time).ok()).map(|time| time.with_timezone(&Utc));
        let url = workspace_locator.map(|locator| format!("mast://open/chat/{id}?workspace={locator}"));
        workers.push(Worker { title: text("title", ""), url, harness: text("harness", "harness unknown"),
            model: text("model", "default model"), state, last_activity, requests: open });
    }
    partial |= !ids.is_empty();
    workers.sort_by(|a, b| a.title.cmp(&b.title));
    WorkerSnapshot { workers, fetched_at, partial }
}

fn single_line(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn reference(title: &str, url: Option<&str>) -> String {
    match url.filter(|url| !url.is_empty()) {
        Some(url) if !title.trim().is_empty() => {
            format!("[{}]({url})", single_line(title).replace(['[', ']'], ""))
        }
        _ => "unknown reference".into(),
    }
}

fn age(now: DateTime<Utc>, then: Option<DateTime<Utc>>) -> String {
    let Some(then) = then else { return "activity time unknown".into() };
    let seconds = (now - then).num_seconds().max(0);
    if seconds < 60 { "active less than a minute ago".into() }
    else if seconds < 3600 { format!("active {} min ago", seconds / 60) }
    else if seconds < 86400 { format!("active {} hr ago", seconds / 3600) }
    else { format!("active {} days ago", seconds / 86400) }
}

fn state_line(snapshot: &WorkerSnapshot) -> String {
    let count = |state| snapshot.workers.iter().filter(|w| w.state == state).count();
    format!("{} workers: {} working, {} waiting on you, {} idle, {} errored{}",
        snapshot.workers.len(), count(WorkerState::Working), count(WorkerState::Waiting),
        count(WorkerState::Idle), count(WorkerState::Errored),
        if snapshot.partial { " (partial)" } else { "" })
}

pub(crate) fn workers(snapshot: &WorkerSnapshot, note: Option<&str>) -> String {
    let mut lines = vec![state_line(snapshot)];
    for worker in &snapshot.workers {
        let state = match worker.state {
            WorkerState::Working => "working", WorkerState::Waiting => "waiting on you",
            WorkerState::Idle => "idle", WorkerState::Errored => "errored",
        };
        lines.push(format!("- {} · {} · {} · {} · {}",
            reference(&worker.title, worker.url.as_deref()), single_line(&worker.harness),
            single_line(&worker.model), state, age(snapshot.fetched_at, worker.last_activity)));
        for request in &worker.requests {
            lines.push(format!("  Needs you: {}", single_line(request)));
        }
    }
    if snapshot.workers.is_empty() { lines.push("No workers found.".into()); }
    lines.push(format!("As of {}", snapshot.fetched_at.to_rfc3339()));
    if let Some(note) = note.filter(|note| !note.trim().is_empty()) {
        lines.push(format!("Note: {}", single_line(note)));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn worker_card_starts_with_counts_and_links_titles() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let snapshot = WorkerSnapshot { fetched_at: now, partial: false, workers: vec![Worker {
            title: "Compile worker".into(), url: Some("mast://open/chat/example?workspace=fixture".into()),
            harness: "codex".into(), model: "model".into(), state: WorkerState::Waiting,
            last_activity: Some(now - chrono::Duration::minutes(5)), requests: vec!["Choose a target".into()],
        }] };
        let card = workers(&snapshot, None);
        assert!(card.starts_with("1 workers: 0 working, 1 waiting on you"));
        assert!(card.contains("[Compile worker](mast://open/chat/example?workspace=fixture)"));
        assert!(card.contains("active 5 min ago"));
        assert!(card.contains("Needs you: Choose a target"));
    }

    #[test]
    fn unresolved_reference_does_not_reveal_a_hash() {
        assert_eq!(reference("123456789abcdef", None), "unknown reference");
    }

    #[test]
    fn gathers_subtree_and_marks_missing_rows_partial() {
        let tree = serde_json::json!({"chats":[{"id":"self"},{"id":"worker"},{"id":"missing"}],
            "openUserActionRequests":[{"originChatId":"worker","text":"Choose"}], "children":[]});
        let summaries = vec![serde_json::json!({"id":"worker", "title":"Build", "status":"working",
            "harness":"codex", "model":"model", "lastMessageAt":"2026-12-01T11:55:00Z"})];
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let snapshot = gather_workers(&tree, &summaries, "self", Some("fixture"), now);
        assert!(snapshot.partial);
        assert_eq!(snapshot.workers.len(), 1);
        assert_eq!(snapshot.workers[0].state, WorkerState::Waiting);
        assert_eq!(snapshot.workers[0].requests, ["Choose"]);
        assert!(workers(&snapshot, None).contains("[Build](mast://open/chat/worker?workspace=fixture)"));
    }
}
