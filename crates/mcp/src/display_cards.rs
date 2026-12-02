//! Fixed wording for data-backed display tools.

use chrono::{DateTime, Local, Utc};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// Freeze the wording and links sent by a display tool alongside its text
/// fallback. A renderer consumes these rows directly, without a template.
pub(crate) fn card_payload(name: &str, text: &str) -> Value {
    let mut lines = text.lines();
    let state_line = lines.next().unwrap_or_default();
    let mut rows = Vec::new();
    let mut sections = Vec::new();
    let mut title = "Details";
    let mut as_of = "";
    for line in lines {
        if let Some(time) = line.strip_prefix("As of ") {
            as_of = time;
            continue;
        }
        if line.starts_with("Needs you:") || line == "Workers:" || line.starts_with("Not yet released:") || line.starts_with("Running long jobs:") {
            if !rows.is_empty() {
                sections.push(serde_json::json!({"title":title, "rows":rows}));
                rows = Vec::new();
            }
            title = line.split_once(':').map(|(label, _)| label).unwrap_or("Details");
        }
        let mut links = Vec::new();
        let mut remainder = line;
        while let Some(start) = remainder.find('[') {
            let candidate = &remainder[start + 1..];
            let Some((label, after_label)) = candidate.split_once("](") else { break };
            let Some((target, after_target)) = after_label.split_once(')') else { break };
            if target.starts_with("mast://") || target.starts_with("mast-item:") || target.starts_with("mast-artifact:") || target.starts_with("https://") {
                links.push(serde_json::json!({"label": label, "target": target}));
            }
            remainder = after_target;
        }
        rows.push(serde_json::json!({"text":line, "links":links}));
    }
    if !rows.is_empty() {
        sections.push(serde_json::json!({"title":title, "rows":rows}));
    }
    let mut card = serde_json::json!({
        "version": 1,
        "kind": name,
        "state": if state_line.contains("partial") { "partial" } else { "ok" },
        "stateLine": state_line,
        "sections": sections,
        "asOf": as_of,
        "capturedAtMillis": Utc::now().timestamp_millis(),
    });
    if name == "display_system" {
        if let Some(label) = state_line.strip_prefix("Disk: ").and_then(|line| line.split_once(" free").map(|(label, _)| label)) {
            card["diskFreeLabel"] = serde_json::json!(label);
        }
    }
    card
}

/// Convert the existing data-backed wording to typed rows while the fetchers
/// move to native typed snapshots. The original text remains the fallback.
pub(crate) fn typed_card_payload(name: &str, text: &str) -> Result<Value, String> {
    use mast_proto::display_card::{DisplayCard, DisplayLink, DisplayRow, DisplayState};
    fn clip(value: &str, max: usize) -> String {
        value.chars().take(max).collect::<String>().trim().to_owned()
    }
    let legacy = card_payload(name, text);
    let mut rows = Vec::new();
    let mut unavailable = 0u64;
    for section in legacy["sections"].as_array().into_iter().flatten() {
        let section_title = section["title"].as_str().unwrap_or_default();
        for row in section["rows"].as_array().into_iter().flatten() {
            let Some(original) = row["text"].as_str() else { continue };
            if original == "Workers:" { continue; }
            if original.split_once(':').is_some_and(|(_, value)| value.trim() == "unavailable") {
                unavailable += 1;
                continue;
            }
            let mut label = original.trim_start_matches("- ").to_owned();
            let link = row["links"].as_array().and_then(|links| links.first()).and_then(|link| {
                let title = link["label"].as_str()?;
                let target = link["target"].as_str()?;
                let marker = format!("[{title}]({target})");
                label = label.replace(&marker, if title == "Open" { "" } else { title });
                Some(DisplayLink { title: "Open".into(), target: target.to_owned() })
            });
            label = label.trim().trim_end_matches('·').trim().to_owned();
            if label.is_empty() { continue; }
            let state = if section_title == "Needs you" && original.starts_with("- ") { Some(DisplayState::Waiting) }
                else if label.contains(": idle") || label.contains(" · idle ·") { Some(DisplayState::Idle) }
                else if label.contains(": waiting on you") || label.contains(" · waiting on you ·") { Some(DisplayState::Waiting) }
                else if label.contains(": errored") || label.contains(" · errored ·") { Some(DisplayState::Failed) }
                else if label.contains(": working") || label.contains(" · working ·") { Some(DisplayState::Working) }
                else { None };
            if state.is_some() || link.is_some() {
                let state = state.unwrap_or(DisplayState::Neutral);
                for suffix in [": idle", ": waiting on you", ": errored", ": working"] {
                    label = label.replace(suffix, "");
                }
                for state in ["idle", "waiting on you", "errored", "working"] {
                    label = label.replace(&format!(" · {state} ·"), " ·");
                }
                rows.push(DisplayRow::Status { state, label: clip(&label, 200), detail: None, link });
            } else if let Some((key, value)) = label.split_once(':').filter(|(_, value)| !value.trim().is_empty()) {
                rows.push(DisplayRow::KeyValue { key: clip(key, 100), value: clip(value, 300) });
            } else {
                rows.push(DisplayRow::KeyValue { key: "Detail".into(), value: clip(&label, 300) });
            }
        }
    }
    let card = DisplayCard { version: 2, kind: name.into(), state_line: clip(legacy["stateLine"].as_str().unwrap_or_default(), 200), rows };
    card.validate()?;
    let mut value = serde_json::to_value(card).map_err(|error| error.to_string())?;
    for key in ["state", "asOf", "capturedAtMillis", "diskFreeLabel"] {
        if let Some(field) = legacy.get(key) { value[key] = field.clone(); }
    }
    value["unavailableCount"] = serde_json::json!(unavailable);
    Ok(value)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WorkerState {
    Working,
    Stale,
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
    pub started_at: Option<DateTime<Utc>>,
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
    include_item_subtree: bool,
    workspace_locator: Option<&str>,
    fetched_at: DateTime<Utc>,
) -> WorkerSnapshot {
    fn visit(
        node: &Value,
        ids: &mut HashSet<String>,
        requests: &mut HashMap<String, Vec<String>>,
        partial: &mut bool,
    ) {
        for field in [
            "chatsOmitted",
            "childrenOmitted",
            "openUserActionRequestsOmitted",
        ] {
            *partial |= node[field].as_u64().unwrap_or(0) > 0;
        }
        if let Some(chats) = node["chats"].as_array() {
            ids.extend(
                chats
                    .iter()
                    .filter_map(|chat| chat["id"].as_str().map(str::to_owned)),
            );
        }
        if let Some(open) = node["openUserActionRequests"].as_array() {
            for request in open {
                if let (Some(id), Some(text)) =
                    (request["originChatId"].as_str(), request["text"].as_str())
                {
                    requests
                        .entry(id.to_owned())
                        .or_default()
                        .push(text.to_owned());
                }
            }
        }
        if let Some(children) = node["children"].as_array() {
            for child in children {
                visit(child, ids, requests, partial);
            }
        }
    }
    let mut ids = HashSet::new();
    let mut requests = HashMap::new();
    let mut partial = false;
    visit(tree, &mut ids, &mut requests, &mut partial);
    if !include_item_subtree {
        ids.clear();
    }
    ids.extend(summaries.iter().filter(|summary| {
        summary["parentChatId"].as_str() == Some(caller)
    }).filter_map(|summary| summary["id"].as_str().map(str::to_owned)));
    ids.remove(caller);
    let mut workers = Vec::new();
    for summary in summaries {
        let Some(id) = summary["id"].as_str() else {
            continue;
        };
        if !ids.remove(id) || summary["archived"].as_bool().unwrap_or(false) {
            continue;
        }
        let open = requests.remove(id).unwrap_or_default();
        let status = summary["status"].as_str().unwrap_or("unknown");
        let state = if status == "working" {
            WorkerState::Working
        } else if status.starts_with("working (stale") {
            partial = true;
            WorkerState::Stale
        } else if status == "errored" {
            WorkerState::Errored
        } else if status == "awaitingInput" || (status == "idle" && !open.is_empty()) {
            WorkerState::Waiting
        } else if status == "idle" {
            WorkerState::Idle
        } else {
            partial = true;
            continue;
        };
        let text = |key: &str, fallback: &str| summary[key].as_str().unwrap_or(fallback).to_owned();
        let last_activity = summary["lastMessageAt"]
            .as_str()
            .or_else(|| summary["createdAt"].as_str())
            .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
            .map(|time| time.with_timezone(&Utc));
        let started_at = summary["startedAt"].as_str()
            .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
            .map(|time| time.with_timezone(&Utc));
        let url =
            workspace_locator.map(|locator| format!("mast://open/chat/{id}?workspace={locator}"));
        workers.push(Worker {
            title: text("title", ""),
            url,
            harness: text("harness", "harness unknown"),
            model: text("model", "default model"),
            state,
            started_at,
            last_activity,
            requests: open,
        });
    }
    partial |= !ids.is_empty();
    let priority = |state| match state {
        WorkerState::Waiting => 0,
        WorkerState::Errored => 1,
        WorkerState::Working => 2,
        WorkerState::Stale => 3,
        WorkerState::Idle => 4,
    };
    workers.sort_by(|a, b| priority(a.state).cmp(&priority(b.state)).then_with(|| a.title.cmp(&b.title)));
    WorkerSnapshot {
        workers,
        fetched_at,
        partial,
    }
}

fn single_line(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn reference(title: &str, url: Option<&str>) -> String {
    match url.filter(|url| !url.is_empty()) {
        Some(url) if !title.trim().is_empty() => {
            format!("[{}]({url})", single_line(title).replace(['[', ']'], ""))
        }
        _ if !title.trim().is_empty() && !title.chars().all(|c| c.is_ascii_hexdigit()) => single_line(title),
        _ => "Worker".into(),
    }
}

fn age(now: DateTime<Utc>, then: Option<DateTime<Utc>>) -> String {
    let Some(then) = then else {
        return "activity time unknown".into();
    };
    let seconds = (now - then).num_seconds().max(0);
    if seconds < 60 {
        "active less than a minute ago".into()
    } else if seconds < 3600 {
        format!("active {} min ago", seconds / 60)
    } else if seconds < 86400 {
        format!("active {} hr ago", seconds / 3600)
    } else {
        format!("active {} days ago", seconds / 86400)
    }
}

fn elapsed(now: DateTime<Utc>, then: Option<DateTime<Utc>>) -> String {
    let Some(then) = then else { return "elapsed time unknown".into(); };
    let seconds = (now - then).num_seconds().max(0);
    if seconds < 60 { "less than a minute elapsed".into() }
    else if seconds < 3600 { format!("{} min elapsed", seconds / 60) }
    else if seconds < 86400 { format!("{} hr elapsed", seconds / 3600) }
    else { format!("{} days elapsed", seconds / 86400) }
}

pub(crate) fn local_time(time: DateTime<Utc>) -> String {
    let local = time.with_timezone(&Local);
    let date = if local.date_naive() == Local::now().date_naive() {
        "today".to_owned()
    } else {
        local.format("%b %-d, %Y").to_string()
    };
    format!("{} {date}", local.format("%-I:%M %p"))
}

fn state_line(snapshot: &WorkerSnapshot) -> String {
    let (mut working, mut waiting, mut idle, mut errored, mut stale) = (0, 0, 0, 0, 0);
    for worker in &snapshot.workers {
        match worker.state {
            WorkerState::Working => working += 1,
            WorkerState::Waiting => waiting += 1,
            WorkerState::Idle => idle += 1,
            WorkerState::Errored => errored += 1,
            WorkerState::Stale => stale += 1,
        }
    }
    format!(
        "{} {}: {} working, {} waiting on you, {} idle, {} errored{}{}",
        snapshot.workers.len(),
        if snapshot.workers.len() == 1 {
            "worker"
        } else {
            "workers"
        },
        working,
        waiting,
        idle,
        errored,
        if stale > 0 { format!(", {stale} host may be offline") } else { String::new() },
        if snapshot.partial { " (partial)" } else { "" }
    )
}

pub(crate) fn workers(snapshot: &WorkerSnapshot, note: Option<&str>) -> String {
    let mut lines = vec![state_line(snapshot)];
    for worker in &snapshot.workers {
        let state = match worker.state {
            WorkerState::Working => "working",
            WorkerState::Stale => "host may be offline",
            WorkerState::Waiting => "waiting on you",
            WorkerState::Idle => "idle",
            WorkerState::Errored => "errored",
        };
        lines.push(format!(
            "- {} · {} · {} · {} · {}",
            reference(&worker.title, worker.url.as_deref()),
            single_line(&worker.harness),
            single_line(&worker.model),
            state,
            age(snapshot.fetched_at, worker.last_activity)
        ));
        if worker.state == WorkerState::Working {
            lines.push(format!("  {} · ETA unknown", elapsed(snapshot.fetched_at, worker.started_at)));
        }
        for request in &worker.requests {
            lines.push(format!("  Needs you: {}", single_line(request)));
        }
    }
    if snapshot.workers.is_empty() {
        lines.push("No workers found.".into());
    }
    if lines.len() > 20 {
        let omitted = lines.len() - 20;
        lines.truncate(20);
        lines.push(format!("{omitted} more rows omitted."));
    }
    lines.push(format!("As of {}", local_time(snapshot.fetched_at)));
    if let Some(note) = note.filter(|note| !note.trim().is_empty()) {
        lines.push(format!("Note: {}", single_line(note)));
    }
    lines.join("\n")
}

pub(crate) fn status(snapshot: &WorkerSnapshot, requests: &[String], note: Option<&str>) -> String {
    let mut headline = state_line(snapshot);
    if !snapshot.partial {
        headline.push_str(" (partial)");
    }
    let mut lines = vec![headline];
    lines.push(format!("Needs you: {} open", requests.len()));
    for request in requests.iter().take(6) {
        lines.push(format!("- {}", single_line(request)));
    }
    if requests.len() > 6 {
        lines.push(format!("- {} more", requests.len() - 6));
    }
    lines.push("Workers:".into());
    for worker in snapshot.workers.iter().take(6) {
        let state = match worker.state {
            WorkerState::Working => "working",
            WorkerState::Stale => "host may be offline",
            WorkerState::Waiting => "waiting on you",
            WorkerState::Idle => "idle",
            WorkerState::Errored => "errored",
        };
        let duration = if worker.state == WorkerState::Working {
            format!(" · {} · ETA unknown", elapsed(snapshot.fetched_at, worker.started_at))
        } else { String::new() };
        lines.push(format!("- {}: {state}{duration}", reference(&worker.title, worker.url.as_deref())));
    }
    if snapshot.workers.len() > 6 {
        lines.push(format!("- {} more workers", snapshot.workers.len() - 6));
    }
    let ready = requests
        .iter()
        .filter(|request| request.to_lowercase().starts_with("ready to merge:"))
        .count();
    lines.push(format!(
        "Not yet released: {ready} ready to merge; other work unavailable"
    ));
    // TODO: expose verified running processes from the engine journal.
    lines.push("Running long jobs: unavailable".into());
    lines.push(format!("As of {}", local_time(snapshot.fetched_at)));
    if let Some(note) = note.filter(|note| !note.trim().is_empty()) {
        lines.push(format!("Note: {}", single_line(note)));
    }
    lines.join("\n")
}

pub(crate) fn unavailable(name: &str, note: Option<&str>) -> String {
    let mut lines = match name {
        "display_workers" => vec!["Workers: unavailable (partial)".to_owned()],
        _ => vec![
            "Status: unavailable (partial)".to_owned(),
            "Workers and needs you: unavailable".to_owned(),
            "Not yet released: unavailable".to_owned(),
            "Running long jobs: unavailable".to_owned(),
        ],
    };
    lines.push(format!("As of {}", local_time(Utc::now())));
    if let Some(note) = note.filter(|note| !note.trim().is_empty()) {
        lines.push(format!("Note: {}", single_line(note)));
    }
    lines.join("\n")
}

pub(crate) fn system(
    free: Option<u64>,
    previous: Option<(String, DateTime<Utc>)>,
    sizes: &[crate::display_system::PathSize],
    fetched_at: DateTime<Utc>,
    note: Option<&str>,
) -> String {
    let gib = |bytes: u64| format!("{:.1} GiB", bytes as f64 / (1024.0 * 1024.0 * 1024.0));
    let mut lines = vec![match free {
        Some(bytes) => match previous {
            Some((before, at)) => format!("Disk: {} free (was {} at {}; partial)", gib(bytes), before, local_time(at)),
            None => format!("Disk: {} free (partial)", gib(bytes)),
        },
        None => "Disk: free space unavailable (partial)".into(),
    }];
    for size in sizes {
        let path = single_line(&size.path.to_string_lossy());
        let value = if size.unavailable {
            "unavailable".into()
        } else if size.incomplete {
            if size.bytes < 1024 * 1024 * 1024 {
                "still measuring".into()
            } else {
                format!("over {} GiB (still measuring)", (size.bytes - 1) / (1024 * 1024 * 1024))
            }
        } else {
            gib(size.bytes)
        };
        lines.push(format!("- {path}: {value}"));
    }
    lines.push("Running long jobs: unavailable".into());
    lines.push(format!("As of {}", local_time(fetched_at)));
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
    fn card_snapshot_retains_sections_links_and_time() {
        let text = "1 worker: working\nNeeds you: 1 open\n- [Review](mast-artifact:abc) · [Feature](mast-item:space/item)\nAs of 3:52 PM today";
        let card = card_payload("display_status", text);
        assert_eq!(card["stateLine"], "1 worker: working");
        assert_eq!(card["asOf"], "3:52 PM today");
        assert_eq!(card["sections"][0]["title"], "Needs you");
        assert_eq!(card["sections"][0]["rows"][1]["links"][0]["target"], "mast-artifact:abc");
        assert_eq!(card["sections"][0]["rows"][1]["links"][1]["target"], "mast-item:space/item");
    }

    #[test]
    fn typed_snapshot_keeps_links_and_classifies_attention() {
        let text = "2 workers: 1 working, 1 idle (partial)\nNeeds you: 1 open\n- Choose · [Open](mast-artifact:plan)\nWorkers:\n- [Build](mast://open/chat/build): working\n- [Review](mast://open/chat/review): idle\nRunning long jobs: unavailable\nAs of 3 PM";
        let card = typed_card_payload("display_status", text).unwrap();
        assert_eq!(card["version"], 2);
        assert_eq!(card["unavailableCount"], 1);
        let rows = card["rows"].as_array().unwrap();
        assert!(rows.iter().any(|row| row["state"] == "waiting" && row["link"]["target"] == "mast-artifact:plan"));
        assert!(rows.iter().any(|row| row["state"] == "working" && row["label"] == "Build"));
        assert!(rows.iter().any(|row| row["state"] == "idle" && row["label"] == "Review"));
        assert_eq!(card["asOf"], "3 PM");
    }

    #[test]
    fn worker_card_starts_with_counts_and_links_titles() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let snapshot = WorkerSnapshot {
            fetched_at: now,
            partial: false,
            workers: vec![Worker {
                title: "Compile worker".into(),
                url: Some("mast://open/chat/example?workspace=fixture".into()),
                harness: "codex".into(),
                model: "model".into(),
                state: WorkerState::Waiting,
                started_at: None,
                last_activity: Some(now - chrono::Duration::minutes(5)),
                requests: vec!["Choose a target".into()],
            }],
        };
        let card = workers(&snapshot, None);
        assert!(card.starts_with("1 worker: 0 working, 1 waiting on you"));
        assert!(card.contains("[Compile worker](mast://open/chat/example?workspace=fixture)"));
        assert!(card.contains("active 5 min ago"));
        assert!(card.contains("Needs you: Choose a target"));
    }

    #[test]
    fn unresolved_reference_does_not_reveal_a_hash() {
        assert_eq!(reference("123456789abcdef", None), "Worker");
        assert_eq!(reference("Build worker", None), "Build worker");
    }

    #[test]
    fn workers_needing_attention_precede_idle_workers() {
        let tree = serde_json::json!({"chats":[{"id":"idle"},{"id":"waiting"},{"id":"working"}],"children":[]});
        let summaries = vec![
            serde_json::json!({"id":"idle","title":"A idle","status":"idle"}),
            serde_json::json!({"id":"working","title":"B working","status":"working"}),
            serde_json::json!({"id":"waiting","title":"C waiting","status":"awaitingInput"}),
        ];
        let snapshot = gather_workers(&tree, &summaries, "self", true, None, Utc::now());
        assert_eq!(snapshot.workers.iter().map(|worker| worker.state).collect::<Vec<_>>(),
            [WorkerState::Waiting, WorkerState::Working, WorkerState::Idle]);
    }

    #[test]
    fn gathers_subtree_and_marks_missing_rows_partial() {
        let tree = serde_json::json!({"chats":[{"id":"self"},{"id":"worker"},{"id":"missing"}],
            "openUserActionRequests":[{"originChatId":"worker","text":"Choose"}], "children":[]});
        let summaries = vec![
            serde_json::json!({"id":"worker", "title":"Build", "status":"idle",
            "harness":"codex", "model":"model", "lastMessageAt":"2026-12-01T11:55:00Z"}),
        ];
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let snapshot = gather_workers(&tree, &summaries, "self", true, Some("fixture"), now);
        assert!(snapshot.partial);
        assert_eq!(snapshot.workers.len(), 1);
        assert_eq!(snapshot.workers[0].state, WorkerState::Waiting);
        assert_eq!(snapshot.workers[0].requests, ["Choose"]);
        assert!(
            workers(&snapshot, None).contains("[Build](mast://open/chat/worker?workspace=fixture)")
        );
    }

    #[test]
    fn space_scope_keeps_direct_workers_and_excludes_unrelated_chats() {
        let tree = serde_json::json!({"chats":[{"id":"unrelated"}],"children":[]});
        let summaries = vec![
            serde_json::json!({"id":"unrelated", "title":"Other", "status":"idle"}),
            serde_json::json!({"id":"child", "title":"Worker", "status":"idle", "parentChatId":"self"}),
        ];
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let snapshot = gather_workers(&tree, &summaries, "self", false, Some("fixture"), now);
        assert_eq!(snapshot.workers.len(), 1);
        assert_eq!(snapshot.workers[0].title, "Worker");
    }

    #[test]
    fn stale_worker_is_present_with_an_offline_warning() {
        let tree = serde_json::json!({"chats":[{"id":"worker"}],"children":[]});
        let summaries = vec![serde_json::json!({"id":"worker","title":"Build","status":"working (stale — host may be offline)"})];
        let snapshot = gather_workers(&tree, &summaries, "self", true, Some("fixture"), Utc::now());
        assert_eq!(snapshot.workers.len(), 1);
        assert_eq!(snapshot.workers[0].state, WorkerState::Stale);
        assert!(workers(&snapshot, None).contains("host may be offline"));
    }

    #[test]
    fn working_worker_shows_elapsed_time_and_unknown_eta() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let tree = serde_json::json!({"chats":[{"id":"worker"}],"children":[]});
        let summaries = vec![serde_json::json!({"id":"worker","title":"Build","status":"working","startedAt":"2026-12-01T11:45:00Z"})];
        let snapshot = gather_workers(&tree, &summaries, "self", true, Some("fixture"), now);
        assert!(workers(&snapshot, None).contains("15 min elapsed · ETA unknown"));
        assert!(status(&snapshot, &[], None).contains("15 min elapsed · ETA unknown"));
    }

    #[test]
    fn status_and_system_explain_unavailable_sources_and_compare_disk() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let snapshot = WorkerSnapshot {
            workers: vec![],
            fetched_at: now,
            partial: false,
        };
        let card = status(&snapshot, &["Ready to merge: feature".into()], None);
        assert!(card.starts_with("0 workers: "));
        assert!(card.contains("(partial)"));
        assert!(card.contains("1 ready to merge"));
        assert!(card.contains("Running long jobs: unavailable"));
        assert!(card.find("Needs you:").unwrap() < card.find("Workers:").unwrap());
        let payload = card_payload("display_status", &card);
        assert_eq!(payload["sections"][0]["title"], "Needs you");
        assert_eq!(payload["sections"][1]["title"], "Workers");
        let gib = 1024 * 1024 * 1024;
        let card = system(Some(3 * gib), Some(("2.0 GiB".into(), now)), &[], now, None);
        assert!(card.starts_with("Disk: 3.0 GiB free (was 2.0 GiB at "));
        assert!(!card.contains("2026-12-01T12:00:00"));
    }

    #[test]
    fn incomplete_disk_measurement_does_not_claim_zero_size() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let sizes = [crate::display_system::PathSize {
            path: ".worktrees".into(), bytes: 0, incomplete: true, unavailable: false,
        }];
        let card = system(None, None, &sizes, now, None);
        assert!(card.contains(".worktrees: still measuring"));
        assert!(!card.contains("0.0 GiB"));
    }

    #[test]
    fn worker_card_fits_detail_limit() {
        let now = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
        let workers = (0..30)
            .map(|i| Worker {
                title: format!("Worker {i}"),
                url: Some("mast://example".into()),
                harness: "codex".into(),
                model: "default".into(),
                state: WorkerState::Idle,
                started_at: None,
                last_activity: None,
                requests: vec![],
            })
            .collect();
        let card = super::workers(
            &WorkerSnapshot {
                workers,
                fetched_at: now,
                partial: false,
            },
            Some("context"),
        );
        assert!(card.lines().count() <= 24);
        assert!(card.contains("rows omitted"));
    }
}
