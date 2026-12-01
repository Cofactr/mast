//! Fixed wording for data-backed display tools.

use chrono::{DateTime, Utc};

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
}
