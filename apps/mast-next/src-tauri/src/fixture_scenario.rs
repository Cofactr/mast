//! Optional, isolated T6 scenario driven by the real workflow runner.
use crate::next_bridge::RunExecutor;
use mast_next_core::{Ask, AskResolution, ChatSession, PlanChange, PlanChangeState, Run, RunnerTransition, Store, TransitionResult, WorkflowVersion};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const PROJECT: &str = "project-00008";
const VERSION: &str = "fixture-cofactr-version";
const RUN: &str = "fixture-cofactr-run";
const MARKER: &str = "fixture-cofactr-scenario";
const EXAMPLE_FILE: &str = "example.txt";

/// Check before T6 seeding. A marker permits recovery of our own interrupted
/// setup, while any pre-existing store without one is left untouched.
pub fn prepare(directory: &Path) -> Result<bool, String> {
    let store = Store::open(directory).map_err(|e| e.to_string())?;
    let marker = directory.join(MARKER);
    match std::fs::read_to_string(&marker) {
        Ok(value) if value == "running" => return Ok(true),
        Ok(value) if value == "complete" => return Ok(false),
        Ok(_) => return Err("Invalid fixture scenario marker".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    if store.global_snapshot().map_err(|e| e.to_string())?.revision != 0 {
        return Ok(false);
    }
    std::fs::write(marker, "running").map_err(|e| e.to_string())?;
    Ok(true)
}

fn scenario_definition() -> Result<Value, String> {
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../../crates/workflow/tests/fixtures/cofactr-project.json"
    ))
    .map_err(|e| e.to_string())?;
    value["title"] = json!("Example project");
    value["trigger"]["source"] = json!("Example project");
    let nodes = value["nodes"]
        .as_object_mut()
        .ok_or("Invalid fixture workflow")?;
    for node in nodes.values_mut() {
        if node.get("kind").and_then(Value::as_str) == Some("agent") {
            node["harness"] = json!("mock");
            node["model"] = json!("mock-1");
            node["prompt"] = json!("Complete the example task.");
        }
        if node.get("kind").and_then(Value::as_str) == Some("review") {
            node["reviewer"]["harness"] = json!("mock");
            node["reviewer"]["model"] = json!("mock-1");
        }
        if let Some(text) = node.get_mut("ask").and_then(|ask| ask.get_mut("text")) {
            if let Some(old) = text.as_str() {
                *text = json!(old
                    .replace("Michael", "Reviewer")
                    .replace("Linear", "the tracker"));
            }
        }
    }
    nodes.get_mut("ready").ok_or("Missing merge gate")?["approve"] =
        json!({"by":"you","destructive":true});
    // This scenario exercises pre-existing fixture tickets. Plan-ticket specs
    // restore the planner key on their own workflow copy.
    nodes.get_mut("planning").ok_or("Missing planning node")?["chatKey"] = json!("fixture-planner");
    Ok(value)
}
fn git(directory: &Path, args: &[&str]) -> Result<(), String> {
    let output = mast_harness::git_command()
        .args(args)
        .current_dir(directory)
        .env("GIT_AUTHOR_NAME", "Example User")
        .env("GIT_AUTHOR_EMAIL", "example@example.invalid")
        .env("GIT_COMMITTER_NAME", "Example User")
        .env("GIT_COMMITTER_EMAIL", "example@example.invalid")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Fixture git failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ))
    }
}
fn fixture_repo(directory: &Path) -> Result<PathBuf, String> {
    let repo = directory.join("fixture-repo");
    std::fs::create_dir_all(&repo).map_err(|e| e.to_string())?;
    if !repo.join(".git").exists() {
        git(&repo, &["init", "-q", "-b", "main"])?;
    }
    if !repo.join(EXAMPLE_FILE).exists() {
        std::fs::write(repo.join(EXAMPLE_FILE), "Initial example\n").map_err(|e| e.to_string())?;
    }
    let head = mast_harness::git_command()
        .args(["rev-parse", "--verify", "HEAD"])
        .current_dir(&repo)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .map_err(|e| e.to_string())?;
    if !head.status.success() {
        git(&repo, &["add", "--", EXAMPLE_FILE])?;
        git(&repo, &["commit", "-q", "-m", "Initial example"])?;
    }
    std::fs::canonicalize(repo).map_err(|e| e.to_string())
}
fn commit_example(directory: &Path, checkout: &str, ticket: &str) -> Result<(), String> {
    let root =
        std::fs::canonicalize(directory.join("runtime/worktrees")).map_err(|e| e.to_string())?;
    let path = std::fs::canonicalize(checkout).map_err(|e| e.to_string())?;
    if !path.starts_with(&root) || path == root {
        return Err("Fixture checkout is outside its runtime worktree root".into());
    }
    std::fs::write(
        path.join(EXAMPLE_FILE),
        format!("Example change for {ticket}\n"),
    )
    .map_err(|e| e.to_string())?;
    git(&path, &["add", "--", EXAMPLE_FILE])?;
    let staged = mast_harness::git_command()
        .args(["diff", "--cached", "--quiet", "--", EXAMPLE_FILE])
        .current_dir(&path)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .status()
        .map_err(|e| e.to_string())?;
    match staged.code() {
        Some(0) => Ok(()),
        Some(1) => git(&path, &["commit", "-q", "-m", "Example change"]),
        _ => Err("Could not inspect fixture change".into()),
    }
}
fn answer(store: &mut Store, ask: &Ask, key: &str) -> Result<(), String> {
    let option = ask
        .options
        .iter()
        .find(|option| option.key == key)
        .ok_or_else(|| format!("Fixture outcome unavailable: {key}"))?;
    let op = format!(
        "{:x}",
        Sha256::digest(format!("fixture-answer:{}:{key}", ask.id).as_bytes())
    );
    store
        .resolve_ask(
            &op,
            &ask.id,
            AskResolution {
                key: option.key.clone(),
                label: option.label.clone(),
                by: "Fixture".into(),
            },
        )
        .map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioSummary {
    pub projects: usize,
    pub runs: usize,
    pub run_states: std::collections::BTreeMap<String, usize>,
    pub chats: usize,
    pub chat_states: std::collections::BTreeMap<String, usize>,
    pub executions: usize,
    pub evidence: usize,
    pub reviews: usize,
    pub approval: usize,
    pub review: usize,
    pub merge: usize,
}

pub async fn run(directory: &Path, runner: &dyn RunExecutor) -> Result<ScenarioSummary, String> {
    let repo = fixture_repo(directory)?;
    let mut store = Store::open(directory).map_err(|e| e.to_string())?;
    let snapshot = store.project_snapshot(PROJECT).map_err(|e| e.to_string())?;
    let version:WorkflowVersion=serde_json::from_value(json!({"id":VERSION,"workflowId":snapshot.project.workflow_id,"definition":scenario_definition()?,"layout":null})).map_err(|e|e.to_string())?;
    store
        .add_workflow_version("fixture-cofactr-version", PROJECT, version)
        .map_err(|e| e.to_string())?;
    let run:Run=serde_json::from_value(json!({"id":RUN,"projectId":PROJECT,"ticketId":null,"workflowVersionId":VERSION,"title":"Example workflow","state":"running","currentNode":"planning","cwd":repo})).map_err(|e|e.to_string())?;
    runner.start_run("fixture-cofactr-run", run).await?;
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let snapshot = store.project_snapshot(PROJECT).map_err(|e| e.to_string())?;
        let mut children: Vec<_> = snapshot
            .runs
            .iter()
            .filter(|run| run.parent_run_id.as_deref() == Some(RUN))
            .collect();
        children.sort_by(|a, b| a.ticket_id.cmp(&b.ticket_id));
        let selected: Vec<String> = children
            .iter()
            .take(3)
            .filter_map(|run| run.ticket_id.clone())
            .collect();
        if children.len() >= 4 && selected.len() >= 3 {
            for ask in snapshot.asks.iter().filter(|ask| ask.resolution.is_none()) {
                let Some(run_id) = ask.run_id.as_deref() else {
                    continue;
                };
                let related = run_id == RUN || children.iter().any(|run| run.id == run_id);
                if !related {
                    continue;
                }
                let role = ask
                    .ticket_id
                    .as_ref()
                    .and_then(|id| selected.iter().position(|selected| selected == id));
                let node = ask.node_id.as_deref().unwrap_or("");
                if node == "ask-pr" {
                    if let Some(ticket) = ask.ticket_id.as_deref() {
                        let child = children
                            .iter()
                            .find(|run| run.id == run_id)
                            .ok_or("Missing fixture run")?;
                        if let Some(checkout) = child.checkout.as_ref() {
                            commit_example(directory, &checkout.path, ticket)?;
                        }
                    }
                }
                let preserve = matches!(
                    (node, role),
                    ("ask-pr", Some(0)) | ("review", Some(1)) | ("ready", Some(2))
                ) || (node == "ask-pr" && role.is_none());
                if preserve {
                    continue;
                }
                let desired = match node {
                    "planning" => "plan_ready",
                    "implement" => "pushed",
                    "review" => "approved",
                    _ => ask
                        .options
                        .first()
                        .map(|option| option.key.as_str())
                        .ok_or("Fixture ask has no options")?,
                };
                answer(&mut store, ask, desired)?;
            }
        } else {
            // Wait for the full fan-out before assigning stable roles to tickets.
            for ask in snapshot
                .asks
                .iter()
                .filter(|ask| ask.run_id.as_deref() == Some(RUN) && ask.resolution.is_none())
            {
                let desired = if ask.node_id.as_deref() == Some("planning") {
                    "plan_ready"
                } else {
                    ask.options
                        .first()
                        .map(|option| option.key.as_str())
                        .ok_or("Fixture ask has no options")?
                };
                answer(&mut store, ask, desired)?;
            }
        }
        let count = |node: &str, role: usize| {
            snapshot
                .asks
                .iter()
                .filter(|ask| {
                    ask.resolution.is_none()
                        && ask.node_id.as_deref() == Some(node)
                        && ask.ticket_id.as_ref() == selected.get(role)
                })
                .count()
        };
        let (approval, review, merge) = (count("ask-pr", 0), count("review", 1), count("ready", 2));
        let evidence = snapshot
            .evidence
            .iter()
            .filter(|item| {
                item.ticket_id.as_ref() == selected.get(1)
                    && matches!(&item.details, Some(mast_next_core::EvidenceDetails::Diff { files }) if files.iter().any(|file| file.path == EXAMPLE_FILE && !file.lines.is_empty()))
            })
            .count();
        let findings = snapshot.evidence.iter().filter(|item| {
            item.ticket_id.as_ref() == selected.get(1)
                && matches!(&item.details, Some(mast_next_core::EvidenceDetails::Findings { findings }) if !findings.is_empty())
        }).count();
        let dangerous = snapshot.asks.iter().any(|ask| {
            ask.resolution.is_none()
                && ask.node_id.as_deref() == Some("ready")
                && ask.ticket_id.as_ref() == selected.get(2)
                && ask.options.iter().any(|option| option.danger)
        });
        if approval > 0 && review > 0 && merge > 0 && evidence > 0 && findings > 0 && dangerous {
            // Give the review fixture a known finding anchored to its committed diff.
            let mut finding_evidence = snapshot.evidence.iter().find(|item| item.ticket_id.as_ref() == selected.get(1) && matches!(item.details, Some(mast_next_core::EvidenceDetails::Findings { .. }))).cloned().ok_or("Missing fixture finding")?;
            finding_evidence.details = Some(mast_next_core::EvidenceDetails::Findings { findings: vec![mast_next_core::Finding { id: "fixture-finding".into(), file: Some(EXAMPLE_FILE.into()), line: Some(1), text: "Check the example change.".into(), severity: None }, mast_next_core::Finding { id: "fixture-general-finding".into(), file: Some("outside-diff.txt".into()), line: Some(3), text: "Check the related behavior.".into(), severity: None }] });
            store.put_evidence("fixture-anchored-finding", finding_evidence).map_err(|error| error.to_string())?;
            let ticket_run = |ticket: &str| -> Result<String, String> {
                children.iter().find(|run| run.ticket_id.as_deref() == Some(ticket))
                    .map(|run| run.id.clone()).ok_or_else(|| "Missing fixture ticket run".into())
            };
            store.hold_ticket("fixture-planner-hold", &selected[0], "Waiting for the planner's API decision")
                .map_err(|error| error.to_string())?;
            for (id, ticket, summary) in [
                ("fixture-plan-change-filed", &selected[0], "Clarify the API contract"),
                ("fixture-plan-change-routed", &selected[1], "Revise the data model"),
                ("fixture-plan-change-resolved", &selected[1], "Confirm the test strategy"),
            ] {
                store.file_plan_change(id, PlanChange {
                    id: id.into(), project_id: PROJECT.into(), ticket_id: ticket.clone(), run_id: ticket_run(ticket)?,
                    summary: summary.into(), details: "Example plan-change details.".into(),
                    state: PlanChangeState::Filed, planner_response: None,
                }).map_err(|error| error.to_string())?;
            }
            store.route_plan_change("fixture-plan-change-route", "fixture-plan-change-routed")
                .map_err(|error| error.to_string())?;
            store.resolve_plan_change("fixture-plan-change-resolve", "fixture-plan-change-resolved", "The planner updated the test plan.")
                .map_err(|error| error.to_string())?;
            let planner_chat = snapshot.node_executions.iter().filter(|execution| execution.run_id == RUN)
                .filter_map(|execution| execution.chat.as_ref())
                .find(|reference| snapshot.chats.iter().any(|chat| chat.id == reference.chat_id))
                .ok_or("Missing fixture planner chat")?;
            store.put_chat_session("fixture-planner-chat-session", ChatSession {
                run_id: RUN.into(), chat_key: "planner".into(), chat_id: planner_chat.chat_id.clone(), ended: false,
            }).map_err(|error| error.to_string())?;
            // T13 will reuse chats at runtime; seed the corresponding shared records in this mock scenario now.
            let shared_run_id = ticket_run(&selected[1])?;
            let mut recorded = false;
            for _ in 0..5 {
                let current = store.runner_snapshot(&shared_run_id).map_err(|error| error.to_string())?;
                let shared_chat = current.executions.iter().find(|execution| execution.node_id == "implement")
                    .and_then(|execution| execution.chat.clone()).ok_or("Missing fixture build chat")?;
                let mut open_pr = current.executions.iter().find(|execution| execution.node_id == "open-pr")
                    .cloned().ok_or("Missing fixture open-PR execution")?;
                if open_pr.chat.as_ref() != Some(&shared_chat) {
                    open_pr.chat = Some(shared_chat.clone());
                    let expected = current.run.generation;
                    let mut run = current.run;
                    run.generation = expected.checked_add(1).ok_or("Fixture run generation overflow")?;
                    let transition = RunnerTransition { run, executions: vec![open_pr], asks: vec![], child_runs: vec![], chats: vec![], tickets: vec![], reviews: vec![], evidence: vec![] };
                    let operation = format!("fixture-shared-chat-{expected}");
                    if store.apply_runner_transition(&operation, expected, transition).map_err(|error| error.to_string())? == TransitionResult::Conflict { continue; }
                }
                store.put_chat_session("fixture-ticket-chat-session", ChatSession {
                    run_id: shared_run_id.clone(), chat_key: "ticket".into(), chat_id: shared_chat.chat_id, ended: false,
                }).map_err(|error| error.to_string())?;
                recorded = true;
                break;
            }
            if !recorded { return Err("Fixture shared chat update conflicted repeatedly".into()); }
            let global = store.global_snapshot().map_err(|e| e.to_string())?;
            let mut run_states = std::collections::BTreeMap::new();
            for run in &snapshot.runs {
                *run_states
                    .entry(
                        serde_json::to_value(run.state)
                            .map_err(|e| e.to_string())?
                            .as_str()
                            .unwrap_or("unknown")
                            .to_owned(),
                    )
                    .or_insert(0) += 1;
            }
            let mut chat_states = std::collections::BTreeMap::new();
            let chats: Vec<_> = global
                .chats
                .iter()
                .filter(|chat| chat.project_id.as_deref() == Some(PROJECT))
                .collect();
            for chat in &chats {
                *chat_states
                    .entry(
                        serde_json::to_value(&chat.state)
                            .map_err(|e| e.to_string())?
                            .as_str()
                            .unwrap_or("unknown")
                            .to_owned(),
                    )
                    .or_insert(0) += 1;
            }
            let summary = ScenarioSummary {
                projects: global.map.projects.len(),
                runs: snapshot.runs.len(),
                run_states,
                chats: chats.len(),
                chat_states,
                executions: snapshot.node_executions.len(),
                evidence: snapshot.evidence.len(),
                reviews: snapshot.reviews.len(),
                approval,
                review,
                merge,
            };
            std::fs::write(directory.join(MARKER), "complete").map_err(|e| e.to_string())?;
            return Ok(summary);
        }
        if Instant::now() >= deadline {
            return Err(format!("Fixture scenario timed out: approval={approval}, review={review}, merge={merge}, diff={evidence}, findings={findings}, dangerous={dangerous}"));
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn cofactr_scenario_reaches_review_and_merge_with_event_scheduler() {
        use mast_next_runtime::runtime::Runtime;
        assert!(std::env::var_os("MAST_NO_LOGIN_SHELL").is_some());
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let mut store = Store::open(&root).unwrap();
        let project: mast_next_core::Project = serde_json::from_value(json!({"id":PROJECT,"name":"Example","workflowId":"workflow"})).unwrap();
        let workflow = mast_next_core::Workflow { id:"workflow".into(), name:"Example".into() };
        let definition = serde_json::from_value(scenario_definition().unwrap()).unwrap();
        let version = WorkflowVersion { id:"initial".into(), workflow_id:"workflow".into(), definition, layout:None };
        store.create_project("project", project, workflow, version).unwrap();
        for index in 0..4 {
            let ticket = serde_json::from_value(json!({"id":format!("ticket-{index}"),"projectId":PROJECT,"title":"Example","group":"queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
            store.add_ticket(&format!("ticket-{index}"), ticket, vec![]).unwrap();
        }
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let runtime = std::sync::Arc::new(mast_next_runtime::embedded::EmbeddedRuntime::start_fixture(root.join("runtime"), port).await.unwrap());
        let runner = crate::next_bridge::RunnerAdapter(mast_next_runner::runner::Runner::new(
            std::sync::Arc::new(mast_next_runner::store::CoreStore::new(store)), runtime.clone()));
        let outcome = run(&root, &runner).await;
        runtime.shutdown().await;
        let summary = outcome.unwrap();
        assert!(summary.approval > 0 && summary.review > 0 && summary.merge > 0);
        let snapshot = Store::open(&root).unwrap().project_snapshot(PROJECT).unwrap();
        assert!(snapshot.evidence.iter().any(|item| matches!(&item.details, Some(mast_next_core::EvidenceDetails::Diff { files }) if files.iter().any(|file| file.path == EXAMPLE_FILE && !file.lines.is_empty()))));
        assert!(snapshot.evidence.iter().any(|item| matches!(&item.details, Some(mast_next_core::EvidenceDetails::Findings { findings }) if !findings.is_empty())));
        assert_eq!(snapshot.tickets.iter().filter(|ticket| ticket.hold.is_some()).count(), 1);
        assert_eq!(snapshot.board.open_plan_change_count, 2);
        // The event scheduler may route the filed change before this snapshot.
        let filed = snapshot.plan_changes.iter().find(|change| change.id == "fixture-plan-change-filed").unwrap();
        assert!(matches!(filed.state, PlanChangeState::Filed | PlanChangeState::Routed));
        assert!(filed.planner_response.is_none());
        let routed = snapshot.plan_changes.iter().find(|change| change.id == "fixture-plan-change-routed").unwrap();
        assert_eq!(routed.state, PlanChangeState::Routed);
        assert!(routed.planner_response.is_none());
        assert_eq!(snapshot.plan_changes.iter().filter(|change| change.state == PlanChangeState::Resolved && change.planner_response.is_some()).count(), 1);
        assert!(snapshot.chat_sessions.iter().any(|session| session.chat_key == "planner" && snapshot.chats.iter().any(|chat| chat.id == session.chat_id)));
        let session = snapshot.chat_sessions.iter().find(|session| session.chat_key == "ticket").unwrap();
        let shared_nodes: std::collections::BTreeSet<_> = snapshot.node_executions.iter().filter(|execution| execution.run_id == session.run_id && execution.chat.as_ref().is_some_and(|chat| chat.chat_id == session.chat_id)).map(|execution| execution.node_id.as_str()).collect();
        assert!(shared_nodes.contains("implement") && shared_nodes.contains("open-pr"));
    }

    #[test]
    fn scenario_preserves_preset_and_uses_only_mock_agents() {
        let definition = scenario_definition().unwrap();
        let nodes = definition["nodes"].as_object().unwrap();
        assert_eq!(definition["name"], "cofactr-project");
        assert_eq!(nodes["ready"]["approve"]["destructive"], true);
        for node in nodes.values() {
            if node["kind"] == "agent" {
                assert_eq!(node["harness"], "mock");
                assert_eq!(node["model"], "mock-1");
            }
            if node["kind"] == "review" {
                assert_eq!(node["reviewer"]["harness"], "mock");
            }
        }
    }
    #[test]
    fn scenario_skips_existing_stores_and_resumes_its_own_marker() {
        let existing = tempfile::tempdir().unwrap();
        let mut store = Store::open(existing.path()).unwrap();
        store
            .put_space(
                "space",
                mast_next_core::Space {
                    id: "space".into(),
                    name: "Example".into(),
                },
            )
            .unwrap();
        drop(store);
        assert!(!prepare(existing.path()).unwrap());
        assert!(!existing.path().join(MARKER).exists());
        let fresh = tempfile::tempdir().unwrap();
        assert!(prepare(fresh.path()).unwrap());
        assert!(prepare(fresh.path()).unwrap());
        std::fs::write(fresh.path().join(MARKER), "complete").unwrap();
        assert!(!prepare(fresh.path()).unwrap());
    }

    #[test]
    fn fixture_change_refuses_a_checkout_outside_the_runtime() {
        let fixture = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(fixture.path().join("runtime/worktrees")).unwrap();
        let error = commit_example(fixture.path(), outside.path().to_str().unwrap(), "ticket")
            .unwrap_err();
        assert!(error.contains("outside its runtime worktree root"));
        assert!(!outside.path().join(EXAMPLE_FILE).exists());
    }
}
