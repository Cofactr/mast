//! Workflow execution against a durable store and an agent runtime.

use crate::{evidence, routing, store::RunnerStore};
use mast_next_core::{
    Ask, AskKind, AskOption, Chat as StoredChat, ChatRef, ChatState, Evidence, NodeExecution,
    NodeState, Review, ReviewerKind, ReviewerRef, Run, RunCheckout, RunPanel, RunState,
    RunnerSnapshot, RunnerTransition, TicketStatus, TransitionResult,
};
use mast_next_runtime::runtime::{ChatId, CommandStatus, Runtime};
use mast_proto::{AgentEvent, ChatConfig, DoneStatus, HarnessId, RunRequest, SandboxLevel};
use mast_workflow::{Definition, Node};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

const COMMAND_ACCEPTANCE_WAIT_MS: i64 = 60_000;

#[derive(Debug, thiserror::Error)]
pub enum RunnerError {
    #[error("store: {0}")]
    Store(String),
    #[error("runtime: {0}")]
    Runtime(String),
    #[error("workflow: {0}")]
    Workflow(String),
}

fn stable_id(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    let hash = hash.finalize();
    let mut result = String::from("next-");
    for byte in &hash[..24] {
        use std::fmt::Write;
        let _ = write!(result, "{byte:02x}");
    }
    result
}

fn checkout_branch(ticket_id: &str, run_id: &str, node_id: &str) -> String {
    fn slug(value: &str, limit: usize) -> String {
        let mut result = String::new();
        for c in value
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        {
            if result.len() == limit {
                break;
            }
            result.push(c.to_ascii_lowercase());
        }
        let result = result.trim_matches('-');
        if result.is_empty() {
            "work".into()
        } else {
            result.into()
        }
    }
    let hash = stable_id(&["checkout-branch", ticket_id, run_id]);
    format!(
        "mast-next/{}-{}-{}",
        slug(ticket_id, 24),
        slug(node_id, 16),
        &hash[5..13]
    )
}

fn duration_ms(value: &str) -> Option<i64> {
    let value = value.trim();
    let split = value.find(|c: char| !c.is_ascii_digit())?;
    let number: i64 = value[..split].parse().ok()?;
    let multiplier = match value[split..].trim() {
        "ms" => 1,
        "s" | "sec" | "seconds" => 1_000,
        "m" | "min" | "minutes" => 60_000,
        "h" | "hours" => 3_600_000,
        "d" | "days" => 86_400_000,
        _ => return None,
    };
    number.checked_mul(multiplier).filter(|n| *n > 0)
}

fn empty_transition(snapshot: &RunnerSnapshot) -> RunnerTransition {
    let mut run = snapshot.run.clone();
    run.generation += 1;
    if run.started_at.is_none() {
        run.started_at = Some(chrono::Utc::now().to_rfc3339());
    }
    RunnerTransition {
        run,
        executions: vec![],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    }
}

fn elapsed_ms(started_at: Option<&str>) -> Option<u64> {
    let start = chrono::DateTime::parse_from_rfc3339(started_at?).ok()?;
    u64::try_from(
        chrono::Utc::now()
            .signed_duration_since(start)
            .num_milliseconds(),
    )
    .ok()
}

fn outcomes(node: &Node) -> &[String] {
    node.outcomes.as_deref().unwrap_or(&[])
}

/// Extract the final structured response from an agent's prose.
pub(crate) fn response_object(text: &str) -> Option<serde_json::Value> {
    let mut fenced = None;
    let mut rest = text;
    while let Some(start) = rest.find("```json") {
        rest = &rest[start + 7..];
        let Some(end) = rest.find("```") else { break };
        if let Ok(value @ serde_json::Value::Object(_)) = serde_json::from_str(rest[..end].trim()) {
            fenced = Some(value);
        }
        rest = &rest[end + 3..];
    }
    if fenced.is_some() {
        return fenced;
    }
    if let Ok(value @ serde_json::Value::Object(_)) = serde_json::from_str(text.trim()) {
        return Some(value);
    }
    let mut stack = Vec::new();
    let mut in_string = false;
    let mut escaped = false;
    let mut result = None;
    for (i, ch) in text.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' if !stack.is_empty() => in_string = true,
            '{' => stack.push(i),
            '}' => {
                if let Some(start) = stack.pop() {
                    if let Ok(value @ serde_json::Value::Object(_)) =
                        serde_json::from_str::<serde_json::Value>(&text[start..=i])
                    {
                        if value.get("outcome").is_some() {
                            result = Some(value);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    result
}

fn selected_outcome(node: &Node, result: Option<&str>) -> Option<String> {
    let choices = outcomes(node);
    if choices.len() == 1 {
        return Some(choices[0].clone());
    }
    let parsed = response_object(result?)?;
    let selected = parsed.get("outcome")?.as_str()?;
    choices
        .iter()
        .find(|value| value.as_str() == selected)
        .cloned()
}

fn agent_config(
    node: &Node,
    default: Option<&mast_next_core::ChatConfig>,
) -> Result<ChatConfig, RunnerError> {
    let reviewer = node.reviewer.as_ref().filter(|_| node.kind == "review");
    let harness = match reviewer
        .and_then(|r| r.harness.as_deref())
        .or(node.harness.as_deref())
        .or_else(|| default.and_then(|config| config.harness.as_deref()))
    {
        None | Some("claude") | Some("claude-code") => HarnessId::ClaudeCode,
        Some("codex") => HarnessId::Codex,
        Some("mock") => HarnessId::Mock,
        Some(other) => serde_json::from_value(serde_json::Value::String(other.into()))
            .map_err(|_| RunnerError::Workflow(format!("unsupported harness {other}")))?,
    };
    let reasoning = node
        .extra
        .get("reasoning")
        .map(|value| {
            serde_json::from_value(value.clone())
                .map_err(|error| RunnerError::Workflow(format!("invalid reasoning: {error}")))
        })
        .or_else(|| {
            default
                .and_then(|config| config.reasoning.as_ref())
                .map(|value| {
                    serde_json::from_value(serde_json::Value::String(value.clone())).map_err(
                        |error| RunnerError::Workflow(format!("invalid reasoning: {error}")),
                    )
                })
        })
        .transpose()?;
    let model_options = node
        .extra
        .get("modelOptions")
        .map(|value| {
            value
                .as_object()
                .cloned()
                .ok_or_else(|| RunnerError::Workflow("modelOptions must be an object".into()))
        })
        .transpose()?
        .unwrap_or_else(|| {
            default
                .map(|config| config.model_options.clone().into_iter().collect())
                .unwrap_or_default()
        });
    Ok(ChatConfig {
        harness,
        model: mast_proto::resolve_model(
            harness,
            reviewer
                .and_then(|r| r.model.as_deref())
                .or(node.model.as_deref())
                .or_else(|| default.and_then(|config| config.model.as_deref())),
        ),
        reasoning,
        model_options,
        sandbox: SandboxLevel::WorkspaceWrite,
        auto_approve: node.perm.as_deref() == Some("auto"),
    })
}

fn selected_agent_config(
    snapshot: &RunnerSnapshot,
    node: &Node,
) -> Result<ChatConfig, RunnerError> {
    let mut resolved = node.clone();
    let project = snapshot.run.default_chat_config.as_ref();
    let ticket = snapshot
        .run
        .ticket_id
        .as_ref()
        .and_then(|id| snapshot.tickets.iter().find(|ticket| &ticket.id == id))
        .and_then(|ticket| ticket.chat_config.as_ref());
    let harness_choice = ticket
        .and_then(|value| value.harness.as_deref())
        .or_else(|| project.and_then(|value| value.harness.as_deref()));
    let model_choice = ticket
        .and_then(|value| value.model.as_deref())
        .or_else(|| project.and_then(|value| value.model.as_deref()));
    if node.kind == "agent" {
        resolved.harness = match node.harness.as_deref() {
            Some(value) => Some(
                mast_workflow::resolve_parameter(
                    &snapshot.definition.definition,
                    value,
                    harness_choice,
                )
                .map_err(RunnerError::Workflow)?
                .to_owned(),
            ),
            None => harness_choice.map(str::to_owned),
        };
        resolved.model = match node.model.as_deref() {
            Some(value) => Some(
                mast_workflow::resolve_parameter(
                    &snapshot.definition.definition,
                    value,
                    model_choice,
                )
                .map_err(RunnerError::Workflow)?
                .to_owned(),
            ),
            None => model_choice.map(str::to_owned),
        };
    }

    let defaults = mast_next_core::ChatConfig {
        harness: harness_choice.map(str::to_owned),
        model: model_choice.map(str::to_owned),
        reasoning: ticket.and_then(|value| value.reasoning.clone())
            .or_else(|| project.and_then(|value| value.reasoning.clone())),
        model_options: ticket.filter(|value| !value.model_options.is_empty())
            .or(project).map(|value| value.model_options.clone()).unwrap_or_default(),
    };
    agent_config(&resolved, Some(&defaults))
}

fn persisted_agent_config(
    snapshot: &RunnerSnapshot,
    execution: &NodeExecution,
    node: &Node,
) -> Result<ChatConfig, RunnerError> {
    let chat = execution.chat.as_ref().and_then(|reference| {
        snapshot
            .chats
            .iter()
            .find(|chat| chat.id == reference.chat_id)
    });
    let Some(chat) = chat else {
        return selected_agent_config(snapshot, node);
    };
    let mut saved = node.clone();
    saved.harness = chat.harness.clone();
    saved.model = chat.model.clone();
    saved.reviewer = None;
    saved.extra.remove("reasoning");
    saved.extra.remove("modelOptions");
    let default = mast_next_core::ChatConfig {
        harness: chat.harness.clone(),
        model: chat.model.clone(),
        reasoning: chat.reasoning.clone(),
        model_options: chat.model_options.clone(),
    };
    agent_config(&saved, Some(&default))
}

fn stored_chat(
    snapshot: &RunnerSnapshot,
    execution: &NodeExecution,
    node: &Node,
    state: ChatState,
) -> Result<StoredChat, RunnerError> {
    if let Some(mut existing) = execution
        .chat
        .as_ref()
        .and_then(|reference| {
            snapshot
                .chats
                .iter()
                .find(|chat| chat.id == reference.chat_id)
        })
        .cloned()
    {
        existing.state = state;
        existing.waiting_on_ask_id = None;
        return Ok(existing);
    }
    let config = selected_agent_config(snapshot, node)?;
    let harness = serde_json::to_value(config.harness)
        .map_err(|error| RunnerError::Workflow(error.to_string()))?;
    let reasoning = config
        .reasoning
        .map(|value| {
            serde_json::to_value(value)
                .ok()
                .and_then(|value| value.as_str().map(str::to_owned))
        })
        .flatten();
    Ok(StoredChat {
        id: execution
            .chat
            .as_ref()
            .ok_or_else(|| RunnerError::Workflow("agent execution missing chat".into()))?
            .chat_id
            .clone(),
        project_id: Some(snapshot.run.project_id.clone()),
        ticket_id: snapshot.run.ticket_id.clone(),
        role: Some(
            if node.kind == "review" {
                "reviewer"
            } else {
                "agent"
            }
            .into(),
        ),
        name: node.title.clone(),
        harness: harness.as_str().map(str::to_owned),
        model: config.model,
        reasoning,
        model_options: config.model_options.into_iter().collect(),
        state,
        started_at: execution.started_at.clone(),
        waiting_on_ask_id: None,
        archived: false,
    })
}

fn ask_choices(node: &Node, outcome_question: bool) -> Vec<(String, String)> {
    if outcome_question {
        outcomes(node)
            .iter()
            .map(|value| (value.clone(), value.clone()))
            .collect()
    } else if let Some(options) = node.ask.as_ref().and_then(|ask| ask.options.as_ref()) {
        options
            .iter()
            .map(|option| (option.id.clone(), option.label.clone()))
            .collect()
    } else {
        outcomes(node)
            .iter()
            .map(|value| (value.clone(), value.clone()))
            .collect()
    }
}

fn make_ask(
    snapshot: &RunnerSnapshot,
    execution: &NodeExecution,
    node: &Node,
    outcome_question: bool,
) -> Ask {
    let destructive = !outcome_question
        && node
            .approve
            .as_ref()
            .is_some_and(|approval| approval.destructive == Some(true));
    let choices = ask_choices(node, outcome_question);
    Ask {
        id: stable_id(&[
            "ask",
            &execution.id,
            if outcome_question { "outcome" } else { "gate" },
        ]),
        project_id: snapshot.run.project_id.clone(),
        ticket_id: snapshot.run.ticket_id.clone(),
        run_id: Some(snapshot.run.id.clone()),
        node_id: Some(execution.node_id.clone()),
        kind: if outcome_question {
            AskKind::Question
        } else {
            match node
                .ask
                .as_ref()
                .map(|ask| ask.kind.as_str())
                .unwrap_or(node.kind.as_str())
            {
                "approve" | "review" => AskKind::Approval,
                "handoff" => AskKind::ReadyToMerge,
                _ => AskKind::Question,
            }
        },
        title: if outcome_question {
            "Which outcome?".into()
        } else {
            node.title.clone()
        },
        detail: if outcome_question {
            "The agent did not select a declared outcome.".into()
        } else {
            node.ask
                .as_ref()
                .map(|ask| ask.text.clone())
                .unwrap_or_else(|| node.title.clone())
        },
        proposed_tickets: None,
        proposal_turn_id: None,
        plan_feedback: None,
        proposal_error: None,
        options: choices
            .into_iter()
            .map(|(key, label)| AskOption {
                danger: destructive
                    && !matches!(
                        key.to_ascii_lowercase().as_str(),
                        "rejected"
                            | "reject"
                            | "denied"
                            | "deny"
                            | "cancel"
                            | "cancelled"
                            | "no"
                            | "changes_requested"
                    ),
                key,
                label,
                primary: false,
            })
            .collect(),
        owner_chat_id: None,
        owner_role: None,
        raised_at: None,
        category: None,
        destructive,
        round: None,
        inputs: node.inputs.clone().unwrap_or_default(),
        batch_label: None,
        resolution: None,
    }
}

fn acceptance_ask(
    snapshot: &RunnerSnapshot,
    execution: &NodeExecution,
    node: &Node,
    pending: bool,
) -> Ask {
    let mut ask = make_ask(snapshot, execution, node, true);
    ask.id = stable_id(&[
        "command-acceptance",
        &execution.id,
        &execution.deadline_ms.unwrap_or(0).to_string(),
    ]);
    ask.title = "The engine didn't accept the command".into();
    ask.detail = if pending {
        "The command is still pending or its status is unavailable. Check again; no new attempt will be started while its status is uncertain.".into()
    } else {
        "The engine rejected or expired the command. Retry to start a new attempt.".into()
    };
    ask.category = Some("command-acceptance".into());
    ask.options = vec![AskOption {
        key: "retry".into(),
        label: "Retry".into(),
        danger: false,
        primary: true,
    }];
    ask
}

fn execution(snapshot: &RunnerSnapshot, node_id: &str) -> NodeExecution {
    let visit = snapshot
        .executions
        .iter()
        .filter(|entry| entry.node_id == node_id)
        .map(|entry| entry.visit)
        .max()
        .map_or(0, |v| v + 1);
    let id = stable_id(&["execution", &snapshot.run.id, node_id, &visit.to_string()]);
    NodeExecution {
        id,
        run_id: snapshot.run.id.clone(),
        node_id: node_id.into(),
        state: NodeState::Planned,
        chat: None,
        visit,
        command_id: None,
        checkout_base: None,
        outcome: None,
        proposed_tickets: None,
        proposal_turn_id: None,
        proposal_error: None,
        started_at: Some(chrono::Utc::now().to_rfc3339()),
        deadline_ms: None,
        child_run_ids: vec![],
        elapsed_ms: None,
        panels: vec![],
    }
}

fn complete(
    snapshot: &RunnerSnapshot,
    execution: &NodeExecution,
    outcome: &str,
) -> Result<RunnerTransition, RunnerError> {
    let mut transition = empty_transition(snapshot);
    let target = routing::route(
        &snapshot.definition.definition,
        &execution.node_id,
        outcome,
        &mut transition.run.loop_counts,
    )
    .map_err(|error| RunnerError::Workflow(error.to_string()))?;
    let mut done = execution.clone();
    done.state = NodeState::Completed;
    done.outcome = Some(outcome.into());
    done.elapsed_ms = elapsed_ms(done.started_at.as_deref());
    transition.executions.push(done);
    transition.run.current_node = Some(target);
    transition.run.state = RunState::Running;
    Ok(transition)
}

fn complete_agent_result(
    snapshot: &RunnerSnapshot,
    current: &NodeExecution,
    node: &Node,
    outcome: &str,
    result: Option<&str>,
    turn_id: Option<&str>,
) -> Result<(RunnerTransition, bool), RunnerError> {
    let mut transition = complete(snapshot, current, outcome)?;
    let definition = &snapshot.definition.definition;
    let target = transition.run.current_node.as_deref().unwrap_or("");
    let plan_gate = snapshot.run.ticket_id.is_none()
        && node.chat_key.as_deref() == Some("planner")
        && definition
            .nodes
            .get(target)
            .is_some_and(|next| next.kind == "gate")
        && definition.edges.iter().any(|edge| {
            edge.from == target
                && definition
                    .nodes
                    .get(&edge.to)
                    .is_some_and(|next| next.kind == "fanout")
        });
    if !plan_gate {
        return Ok((transition, false));
    }
    match result
        .ok_or_else(|| "The planner response is missing tickets.".to_owned())
        .and_then(|text| {
            let value = response_object(text)
                .ok_or_else(|| "The planner response must be a JSON object.".to_owned())?;
            if value.get("outcome").and_then(|outcome| outcome.as_str()) != Some(outcome) {
                return Err("The planner did not declare the selected outcome.".into());
            }
            let no_proposal = match value.get("tickets") {
                None => true,
                Some(serde_json::Value::Array(tickets)) => tickets.is_empty(),
                _ => false,
            };
            if no_proposal {
                if snapshot
                    .tickets
                    .iter()
                    .any(|ticket| ticket.status != TicketStatus::Done)
                {
                    return Ok(None);
                }
                return Err(
                    "The planner response is missing tickets, and the project has no open tickets."
                        .into(),
                );
            }
            mast_next_core::ticket_proposal::parse_ticket_proposal(&value.to_string()).map(Some)
        }) {
        Ok(Some(tickets)) => {
            transition.executions[0].proposed_tickets = Some(tickets);
            transition.executions[0].proposal_turn_id = turn_id.map(str::to_owned);
            Ok((transition, false))
        }
        Ok(None) => {
            transition.executions[0].proposal_turn_id = turn_id.map(str::to_owned);
            Ok((transition, false))
        }
        Err(error) => {
            transition.executions[0].proposed_tickets = Some(vec![]);
            transition.executions[0].proposal_turn_id = turn_id.map(str::to_owned);
            transition.executions[0].proposal_error = Some(error);
            Ok((transition, false))
        }
    }
}

fn update_ticket(snapshot: &RunnerSnapshot, transition: &mut RunnerTransition) {
    if let Some(ticket_id) = &transition.run.ticket_id {
        if let Some(ticket) = snapshot
            .tickets
            .iter()
            .find(|ticket| &ticket.id == ticket_id)
        {
            let mut ticket = ticket.clone();
            ticket.node_id = transition.run.current_node.clone();
            let execution = transition.executions.iter()
                .filter(|execution| Some(&execution.node_id) == transition.run.current_node.as_ref())
                .max_by_key(|execution| execution.visit)
                .or_else(|| current_execution(snapshot).filter(|execution| Some(&execution.node_id) == transition.run.current_node.as_ref()));
            ticket.status = match transition.run.state {
                RunState::Queued => TicketStatus::Queued,
                RunState::Waiting if execution.is_some_and(|execution| execution.state == NodeState::Stopped) => TicketStatus::Stopped,
                RunState::Waiting => TicketStatus::Waiting,
                RunState::Done | RunState::Completed => TicketStatus::Done,
                RunState::Failed => TicketStatus::Failed,
                RunState::Stopped => TicketStatus::Stopped,
                RunState::Running => TicketStatus::Running,
            };
            if let Some(node) = ticket
                .node_id
                .as_ref()
                .and_then(|id| snapshot.definition.definition.nodes.get(id))
            {
                ticket.group = node
                    .board
                    .as_ref()
                    .and_then(|board| board.group.clone())
                    .unwrap_or_else(|| node.title.clone());
            }
            ticket.updated_at = chrono::Utc::now().to_rfc3339();
            transition.tickets.push(ticket);
        }
    }
}

/// A runner owns no authoritative progress: all claims, deadlines and routes
/// are persisted before dispatch, so another instance can resume them.
#[derive(Default)]
struct RuntimeWatches {
    key: Option<(String, String, bool, bool, bool)>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
    planner: Option<(String, tokio::task::JoinHandle<()>)>,
}

impl Drop for RuntimeWatches {
    fn drop(&mut self) {
        for task in self.tasks.drain(..) {
            task.abort();
        }
        if let Some((_, task)) = self.planner.take() {
            task.abort();
        }
    }
}

fn current_execution(snapshot: &RunnerSnapshot) -> Option<&NodeExecution> {
    let node_id = snapshot.run.current_node.as_ref()?;
    snapshot
        .executions
        .iter()
        .filter(|execution| {
            &execution.node_id == node_id && execution.state != NodeState::Completed
        })
        .max_by_key(|execution| execution.visit)
}

// A user can continue a stopped step with a later message in the same chat.
// Persist that message's identity so a restart still correlates its result.
fn execution_message_id(execution: &NodeExecution, command: &str) -> String {
    execution.outcome.as_deref().and_then(|value| value.strip_prefix("continued-message:"))
        .map(str::to_owned).unwrap_or_else(|| stable_id(&["message", &execution.id, command]))
}

fn completed_turn_text(
    entries: &[mast_doc::SessionMessageEntry],
    message_id: &str,
) -> Option<String> {
    completed_turn(entries, message_id)
        .and_then(|(_, text)| (!text.trim().is_empty()).then_some(text))
}

fn completed_turn(
    entries: &[mast_doc::SessionMessageEntry],
    message_id: &str,
) -> Option<(String, String)> {
    let start = entries
        .iter()
        .position(|entry| entry.id == message_id && entry.role == mast_doc::MessageRole::User)?;
    let message = entries[start + 1..]
        .iter()
        .take_while(|entry| entry.role != mast_doc::MessageRole::User)
        .filter(|entry| entry.role == mast_doc::MessageRole::Assistant)
        .last()?;
    if message.status != Some(mast_doc::MessageStatus::Complete) {
        return None;
    }
    let text: String = message
        .parts
        .iter()
        .filter_map(|part| match part {
            mast_doc::MessagePart::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    Some((message.id.clone(), text))
}

fn turn_entries<'a>(
    entries: &'a [mast_doc::SessionMessageEntry],
    message_id: &str,
) -> Option<(&'a [mast_doc::SessionMessageEntry], bool)> {
    let start = entries
        .iter()
        .position(|entry| entry.id == message_id && entry.role == mast_doc::MessageRole::User)?;
    let tail = &entries[start + 1..];
    let end = tail
        .iter()
        .position(|entry| entry.role == mast_doc::MessageRole::User)
        .unwrap_or(tail.len());
    Some((&tail[..end], end < tail.len()))
}

fn set_agent_summary(run: &mut Run, execution: &NodeExecution, summary: Option<&str>) -> bool {
    let panel_id = stable_id(&["panel", &execution.id]);
    let Some(RunPanel::Agent {
        summary: current, ..
    }) = run
        .panels
        .iter_mut()
        .find(|panel| matches!(panel, RunPanel::Agent { id, .. } if *id == panel_id))
    else {
        return false;
    };
    let next = summary.map(str::to_owned);
    if *current == next {
        false
    } else {
        *current = next;
        true
    }
}

fn keyed_turn_error(
    entries: &[mast_doc::SessionMessageEntry],
    message_id: &str,
    session: &mast_proto::Session,
) -> Option<String> {
    let (turn, later_user) = turn_entries(entries, message_id)?;
    if later_user {
        return None;
    }
    if completed_turn(entries, message_id).is_some_and(|(assistant, _)| {
        session.last_completed_turn.as_deref() == Some(assistant.as_str())
    }) {
        return None;
    }
    let terminal = turn.last().is_some_and(|entry| {
        matches!(
            entry.status,
            Some(mast_doc::MessageStatus::Complete | mast_doc::MessageStatus::Aborted)
        )
    });
    let no_success_after_message = session.last_completed_turn.as_ref().is_none_or(|marker| {
        let marker_position = entries.iter().position(|entry| &entry.id == marker);
        let message_position = entries.iter().position(|entry| entry.id == message_id);
        matches!((marker_position, message_position), (Some(marker), Some(message)) if marker < message)
    });
    if !matches!(
        session.status,
        mast_proto::SessionStatus::Errored | mast_proto::SessionStatus::Idle
    ) || (session.status != mast_proto::SessionStatus::Errored
        && !terminal
        && !(turn.is_empty() && no_success_after_message))
    {
        return None;
    }
    Some(
        turn.iter()
            .rev()
            .flat_map(|entry| entry.parts.iter().rev())
            .find_map(|part| match part {
                mast_doc::MessagePart::Error { message, .. } => Some(message.as_str()),
                _ => None,
            })
            .unwrap_or("The engine ended the turn without reporting success.")
            .to_owned(),
    )
}

fn keyed_turn_stopped(entries: &[mast_doc::SessionMessageEntry], message_id: &str) -> bool {
    let Some((turn, later_user)) = turn_entries(entries, message_id) else { return false; };
    !later_user && turn.last().is_some_and(|entry| {
        entry.status == Some(mast_doc::MessageStatus::Aborted)
            && !entry.parts.iter().any(|part| matches!(part, mast_doc::MessagePart::Error { .. }))
    })
}

fn next_deadline(snapshot: &RunnerSnapshot) -> Option<i64> {
    let execution = current_execution(snapshot)?;
    let node = snapshot
        .definition
        .definition
        .nodes
        .get(&execution.node_id)?;
    if execution.state == NodeState::Waiting && execution.chat.is_some() {
        let acceptance = acceptance_ask(snapshot, execution, node, true).id;
        if snapshot.asks.iter().any(|ask| ask.id == acceptance) {
            return None;
        }
    }
    if execution.state == NodeState::Running
        || (execution.state == NodeState::Waiting
            && node.timeout.is_some()
            && matches!(node.kind.as_str(), "gate" | "review" | "ask"))
    {
        execution.deadline_ms
    } else {
        None
    }
}

impl RuntimeWatches {
    fn update(
        &mut self,
        snapshot: &RunnerSnapshot,
        runtime: Arc<dyn Runtime>,
        sender: tokio::sync::mpsc::Sender<()>,
    ) {
        let planner_chat = snapshot
            .run
            .ticket_id
            .is_none()
            .then(|| {
                snapshot
                    .chat_sessions
                    .iter()
                    .find(|session| session.chat_key == "planner" && !session.ended)
                    .map(|session| session.chat_id.clone())
            })
            .flatten();
        if self
            .planner
            .as_ref()
            .is_some_and(|(id, task)| Some(id) != planner_chat.as_ref() || task.is_finished())
        {
            if let Some((_, task)) = self.planner.take() {
                task.abort();
            }
        }
        if self.planner.is_none() {
            if let Some(id) = planner_chat {
                let chat_id = ChatId(id.clone());
                let runtime = runtime.clone();
                let sender = sender.clone();
                let task = tokio::spawn(async move {
                    let mut backoff = Duration::from_millis(200);
                    while !sender.is_closed() {
                        if let Ok(mut changes) = runtime.watch_transcript(&chat_id).await {
                            let mut first = true;
                            while changes.recv().await.is_some() {
                                if first {
                                    first = false;
                                } else {
                                    let _ = sender.try_send(());
                                }
                            }
                        }
                        tokio::time::sleep(backoff).await;
                        backoff = backoff.saturating_mul(2).min(Duration::from_secs(5));
                    }
                });
                self.planner = Some((id, task));
            }
        }
        let spec = current_execution(snapshot).and_then(|execution| {
            if !matches!(execution.state, NodeState::Running | NodeState::Failed | NodeState::Stopped) {
                return None;
            }
            let node = snapshot
                .definition
                .definition
                .nodes
                .get(&execution.node_id)?;
            if node.kind != "agent" && node.kind != "review" {
                return None;
            }
            let chat = execution.chat.as_ref()?.chat_id.clone();
            let command = execution.command_id.clone()?;
            let checkout = execution
                .command_id
                .as_ref()
                .is_some_and(|id| id.starts_with("checkout-"))
                && snapshot.run.checkout.is_none();
            Some((
                execution.id.clone(),
                chat,
                command,
                execution.deadline_ms.is_some(),
                checkout,
                node.kind == "review" || node.chat_key.is_some(),
            ))
        });
        let key = spec
            .as_ref()
            .map(|(execution, chat, command, acceptance, checkout, review)| {
                (
                    format!("{execution}:{chat}"),
                    command.clone(),
                    *acceptance,
                    *checkout,
                    *review,
                )
            });
        if self.tasks.iter().any(|task| task.is_finished()) {
            self.key = None;
        }
        if self.key == key {
            return;
        }
        for task in self.tasks.drain(..) {
            task.abort();
        }
        self.key = key;
        let Some((execution, chat, command, acceptance, checkout, review)) = spec else {
            return;
        };
        let chat_id = ChatId(chat.clone());
        let review_message = review.then(|| stable_id(&["message", &execution, &command]));
        {
            let runtime = runtime.clone();
            let sender = sender.clone();
            let id = chat_id.clone();
            self.tasks.push(tokio::spawn(async move {
                let mut after = 0;
                let mut backoff = Duration::from_millis(200);
                while !sender.is_closed() {
                    if let Ok(mut events) = runtime.watch_events(&id, after).await {
                        while let Some(event) = events.recv().await {
                            match event {
                                Ok(event) => {
                                    after = after.max(event.sequence);
                                    if matches!(event.event, AgentEvent::Done { .. }) {
                                        let _ = sender.try_send(());
                                    }
                                }
                                Err(_) => break,
                            }
                        }
                    }
                    tokio::time::sleep(backoff).await;
                    backoff = backoff.saturating_mul(2).min(Duration::from_secs(5));
                }
            }));
        }
        if acceptance {
            let runtime = runtime.clone();
            let sender = sender.clone();
            let id = chat_id.clone();
            self.tasks.push(tokio::spawn(async move {
                let mut previous = None;
                let mut backoff = Duration::from_millis(200);
                while !sender.is_closed() {
                    if let Ok(mut changes) = runtime.watch_command_status(&id, &command).await {
                        while let Some(status) = changes.recv().await {
                            let Ok(status) = status else { break };
                            if previous.as_ref() != Some(&status)
                                && !matches!(status, CommandStatus::Pending)
                            {
                                let _ = sender.try_send(());
                            }
                            previous = Some(status);
                        }
                    }
                    tokio::time::sleep(backoff).await;
                    backoff = backoff.saturating_mul(2).min(Duration::from_secs(5));
                }
            }));
        }
        if checkout {
            let runtime = runtime.clone();
            let sender = sender.clone();
            let cwd = snapshot.run.cwd.clone();
            self.tasks.push(tokio::spawn(async move {
                let mut ready = false;
                let mut backoff = Duration::from_millis(200);
                while !sender.is_closed() {
                    if let Ok(mut changes) = runtime.watch_chats().await {
                        while let Some(chats) = changes.recv().await {
                            let current = chats.iter().any(|row| {
                                row.id == chat
                                    && row
                                        .cwd
                                        .as_ref()
                                        .is_some_and(|path| Some(path) != cwd.as_ref())
                                    && row.branch.is_some()
                            });
                            if current && !ready {
                                let _ = sender.try_send(());
                            }
                            ready = current;
                        }
                    }
                    tokio::time::sleep(backoff).await;
                    backoff = backoff.saturating_mul(2).min(Duration::from_secs(5));
                }
            }));
        }
        if let Some(message_id) = review_message {
            let session_runtime = runtime.clone();
            let session_sender = sender.clone();
            let session_chat = chat_id.clone();
            self.tasks.push(tokio::spawn(async move {
                let mut previous = None;
                let mut backoff = Duration::from_millis(200);
                while !session_sender.is_closed() {
                    if let Ok(mut changes) = session_runtime.watch_sessions().await {
                        while let Some(rows) = changes.recv().await {
                            let current = rows
                                .into_iter()
                                .find(|row| row.chat_id == session_chat.0)
                                .map(|row| (row.status, row.last_completed_turn));
                            if current != previous {
                                previous = current;
                                let _ = session_sender.try_send(());
                            }
                        }
                    }
                    tokio::time::sleep(backoff).await;
                    backoff = backoff.saturating_mul(2).min(Duration::from_secs(5));
                }
            }));
            self.tasks.push(tokio::spawn(async move {
                let mut last_text = None;
                let mut backoff = Duration::from_millis(200);
                while !sender.is_closed() {
                    if let Ok(mut changes) = runtime.watch_transcript(&chat_id).await {
                        let mut entries = Vec::new();
                        while let Some(frame) = changes.recv().await {
                            let Ok(update) =
                                serde_json::from_value::<mast_doc::TranscriptUpdate>(frame)
                            else {
                                break;
                            };
                            if mast_doc::apply_transcript_frame(&mut entries, update.frame).is_err()
                            {
                                break;
                            }
                            if let Some(text) = completed_turn_text(&entries, &message_id) {
                                if last_text.as_ref() != Some(&text) {
                                    last_text = Some(text);
                                    let _ = sender.try_send(());
                                }
                            }
                        }
                    }
                    tokio::time::sleep(backoff).await;
                    backoff = backoff.saturating_mul(2).min(Duration::from_secs(5));
                }
            }));
        }
    }
}

pub struct Runner {
    store: Arc<dyn RunnerStore>,
    runtime: Arc<dyn Runtime>,
    active: Mutex<HashMap<String, tokio::sync::mpsc::Sender<()>>>,
    notifications: tokio::sync::Mutex<bool>,
    reported_branch_changes: Mutex<HashSet<String>>,
}

impl Runner {
    pub fn new(store: Arc<dyn RunnerStore>, runtime: Arc<dyn Runtime>) -> Arc<Self> {
        Arc::new(Self {
            store,
            runtime,
            active: Mutex::new(HashMap::new()),
            notifications: tokio::sync::Mutex::new(false),
            reported_branch_changes: Mutex::new(HashSet::new()),
        })
    }

    pub async fn start_run(
        self: &Arc<Self>,
        operation_id: &str,
        run: Run,
    ) -> Result<(), RunnerError> {
        self.ensure_notifications().await?;
        if operation_id.is_empty() {
            return Err(RunnerError::Workflow("operation id is empty".into()));
        }
        let project = self
            .store
            .project_snapshot(&run.project_id)
            .await
            .map_err(RunnerError::Store)?;
        let version = project
            .workflow_versions
            .iter()
            .find(|version| {
                version.id == run.workflow_version_id
                    && version.workflow_id == project.project.workflow_id
            })
            .ok_or_else(|| {
                RunnerError::Workflow("workflow version does not belong to project".into())
            })?;
        let definition = &version.definition;
        self.validate(definition)?;
        let start = run
            .current_node
            .as_deref()
            .ok_or_else(|| RunnerError::Workflow("run has no start node".into()))?;
        let valid_start = start == definition.start
            || (run.ticket_id.is_some()
                && definition.nodes.values().any(|node| {
                    node.kind == "fanout"
                        && node.body.as_ref().is_some_and(|body| body.entry == start)
                }));
        if !valid_start {
            return Err(RunnerError::Workflow("invalid start node".into()));
        }
        let cwd = run
            .cwd
            .as_deref()
            .ok_or_else(|| RunnerError::Workflow("run missing cwd".into()))?;
        let cwd = std::path::Path::new(cwd);
        if !cwd.is_absolute()
            || cwd
                .components()
                .any(|component| matches!(component, std::path::Component::ParentDir))
        {
            return Err(RunnerError::Workflow(
                "cwd must be an absolute directory without parent components".into(),
            ));
        }
        if let Some(home) = std::env::var_os("HOME") {
            if cwd.starts_with(PathBuf::from(home).join(".zeron")) {
                return Err(RunnerError::Workflow(
                    "cwd must not use Mast.app's data directory".into(),
                ));
            }
        }
        let mut component_path = PathBuf::new();
        for component in cwd.components() {
            component_path.push(component);
            let metadata = std::fs::symlink_metadata(&component_path)
                .map_err(|_| RunnerError::Workflow("cwd is not a directory".into()))?;
            if metadata.file_type().is_symlink() {
                return Err(RunnerError::Workflow(
                    "cwd must not contain symbolic links".into(),
                ));
            }
        }
        if !cwd.is_dir() {
            return Err(RunnerError::Workflow("cwd is not a directory".into()));
        }
        if run.generation != 0 || !matches!(run.state, RunState::Queued | RunState::Running) {
            return Err(RunnerError::Workflow(
                "new run must be queued or running at generation zero".into(),
            ));
        }
        if project
            .tickets
            .iter()
            .any(|ticket| ticket.flags.iter().any(|flag| flag.trim().is_empty()))
        {
            return Err(RunnerError::Workflow("ticket has an empty flag".into()));
        }
        if let Some(ticket_id) = &run.ticket_id {
            let ticket = project
                .tickets
                .iter()
                .find(|ticket| &ticket.id == ticket_id)
                .ok_or_else(|| RunnerError::Workflow("ticket does not belong to project".into()))?;
            if ticket.flags.iter().any(|flag| flag.trim().is_empty()) {
                return Err(RunnerError::Workflow("ticket has an empty flag".into()));
            }
        }
        for node in definition.nodes.values() {
            if node
                .when
                .as_ref()
                .is_some_and(|condition| condition.flag.trim().is_empty())
            {
                return Err(RunnerError::Workflow(
                    "conditional node has an empty flag".into(),
                ));
            }
            if node.kind == "agent"
                || (node.kind == "review"
                    && node
                        .reviewer
                        .as_ref()
                        .is_some_and(|reviewer| reviewer.kind != "human"))
            {
                let mut resolved = node.clone();
                if let Some(value) = node.harness.as_deref() {
                    resolved.harness = Some(
                        mast_workflow::resolve_parameter(
                            definition,
                            value,
                            run.default_chat_config
                                .as_ref()
                                .and_then(|config| config.harness.as_deref()),
                        )
                        .map_err(RunnerError::Workflow)?
                        .to_owned(),
                    );
                }
                if let Some(value) = node.model.as_deref() {
                    resolved.model = Some(
                        mast_workflow::resolve_parameter(
                            definition,
                            value,
                            run.default_chat_config
                                .as_ref()
                                .and_then(|config| config.model.as_deref()),
                        )
                        .map_err(RunnerError::Workflow)?
                        .to_owned(),
                    );
                }
                agent_config(&resolved, run.default_chat_config.as_ref())?;
            }
        }
        self.store
            .start_run(&stable_id(&["start", operation_id]), run.clone())
            .await
            .map_err(RunnerError::Store)?;
        self.schedule(run.id);
        Ok(())
    }

    pub async fn resume_all(self: &Arc<Self>) -> Result<(), RunnerError> {
        self.ensure_notifications().await?;
        for run in self
            .store
            .resumable_runs()
            .await
            .map_err(RunnerError::Store)?
        {
            self.schedule(run.id);
        }
        Ok(())
    }

    async fn ensure_notifications(self: &Arc<Self>) -> Result<(), RunnerError> {
        let mut started = self.notifications.lock().await;
        if *started {
            return Ok(());
        }
        // Subscribe before scanning so a concurrent commit remains queued.
        let mut changes = self
            .store
            .subscribe_runs()
            .await
            .map_err(RunnerError::Store)?;
        for run in self
            .store
            .resumable_runs()
            .await
            .map_err(RunnerError::Store)?
        {
            self.schedule(run.id);
        }
        let runner = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut subscribed = true;
            let mut sweep = tokio::time::interval_at(
                tokio::time::Instant::now() + Duration::from_secs(30),
                Duration::from_secs(30),
            );
            loop {
                tokio::select! {
                    change = changes.recv(), if subscribed => {
                        let Some(change) = change else { subscribed = false; continue };
                        let Some(runner) = runner.upgrade() else { break };
                        let missing = {
                            let active = runner.active.lock().unwrap_or_else(|e| e.into_inner());
                            change.run_ids.into_iter().filter(|id| {
                                if let Some(sender) = active.get(id) {
                                    let _ = sender.try_send(());
                                    false
                                } else { true }
                            }).collect::<Vec<_>>()
                        };
                        for id in missing {
                            if let Ok(snapshot) = runner.store.snapshot(&id).await {
                                if matches!(snapshot.run.state, RunState::Queued | RunState::Running | RunState::Waiting) {
                                    runner.schedule(id);
                                }
                            }
                        }
                    },
                    _ = sweep.tick() => {
                        let Some(runner) = runner.upgrade() else { break };
                        if let Ok(runs) = runner.store.resumable_runs().await {
                            for run in runs { runner.schedule(run.id); }
                        }
                    }
                }
            }
        });
        *started = true;
        Ok(())
    }

    fn validate(&self, definition: &Definition) -> Result<(), RunnerError> {
        if definition.nodes.values().any(|node| {
            node.approve
                .as_ref()
                .is_some_and(|approval| approval.destructive == Some(true) && approval.by != "you")
        }) {
            return Err(RunnerError::Workflow(
                "destructive approvals must be approved by you".into(),
            ));
        }
        let problems = mast_workflow::validate(definition);
        if !problems.is_empty() {
            return Err(RunnerError::Workflow(format!(
                "invalid definition: {problems:?}"
            )));
        }
        routing::validate_loops(definition)
            .map_err(|error| RunnerError::Workflow(error.to_string()))
    }

    fn schedule(self: &Arc<Self>, id: String) {
        let (sender, mut wake) = tokio::sync::mpsc::channel(1);
        {
            let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if active.contains_key(&id) {
                return;
            }
            active.insert(id.clone(), sender.clone());
        }
        let runner = self.clone();
        tokio::spawn(async move {
            let mut watches = RuntimeWatches::default();
            loop {
                match runner.advance(&id).await {
                    Ok(Advance::Finished) => break,
                    Ok(Advance::Continue(children)) => {
                        for child in children {
                            runner.schedule(child);
                        }
                    }
                    Err(_) => {
                        if let Ok(snapshot) = runner.store.snapshot(&id).await {
                            let mut transition = empty_transition(&snapshot);
                            transition.run.state = RunState::Failed;
                            let _ = runner.commit(&snapshot, transition).await;
                        }
                        break;
                    }
                }
                let snapshot = match runner.store.snapshot(&id).await {
                    Ok(snapshot) => snapshot,
                    Err(_) => break,
                };
                if matches!(
                    snapshot.run.state,
                    RunState::Done | RunState::Completed | RunState::Failed | RunState::Stopped
                ) {
                    break;
                }
                watches.update(&snapshot, runner.runtime.clone(), sender.clone());
                let deadline = next_deadline(&snapshot);
                let wait = deadline
                    .map(|deadline| {
                        Duration::from_millis(
                            deadline
                                .saturating_sub(chrono::Utc::now().timestamp_millis())
                                .max(0) as u64,
                        )
                    })
                    .unwrap_or(Duration::from_secs(30))
                    .min(Duration::from_secs(30));
                tokio::select! {
                    _ = wake.recv() => {},
                    _ = tokio::time::sleep(wait) => {},
                }
            }
            runner
                .active
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
        });
    }

    async fn commit(
        &self,
        snapshot: &RunnerSnapshot,
        mut transition: RunnerTransition,
    ) -> Result<(), RunnerError> {
        if matches!(
            transition.run.state,
            RunState::Done | RunState::Completed | RunState::Failed | RunState::Stopped
        ) {
            let chat_keys = snapshot
                .chat_sessions
                .iter()
                .filter(|session| {
                    !session.ended
                        && snapshot.definition.definition.nodes.values().any(|node| {
                            node.stay_open == Some(true)
                                && node.chat_key.as_deref() == Some(session.chat_key.as_str())
                        })
                })
                .map(|session| session.chat_key.clone())
                .collect::<Vec<_>>();
            if !chat_keys.is_empty() {
                return self.commit_end(snapshot, transition, chat_keys).await;
            }
        }
        update_ticket(snapshot, &mut transition);
        let payload = serde_json::to_string(&transition)
            .map_err(|error| RunnerError::Store(error.to_string()))?;
        let op = stable_id(&[
            "transition",
            &snapshot.run.id,
            &snapshot.run.generation.to_string(),
            &payload,
        ]);
        match self
            .store
            .transition(&op, snapshot.run.generation, transition)
            .await
            .map_err(RunnerError::Store)?
        {
            TransitionResult::Applied | TransitionResult::Replayed | TransitionResult::Conflict => {
                Ok(())
            }
        }
    }

    async fn commit_end(
        &self,
        snapshot: &RunnerSnapshot,
        mut transition: RunnerTransition,
        chat_keys: Vec<String>,
    ) -> Result<(), RunnerError> {
        update_ticket(snapshot, &mut transition);
        let payload = serde_json::to_string(&(&transition, &chat_keys))
            .map_err(|error| RunnerError::Store(error.to_string()))?;
        let operation = stable_id(&[
            "end-sessions",
            &snapshot.run.id,
            &snapshot.run.generation.to_string(),
            &payload,
        ]);
        match self
            .store
            .end_sessions_and_transition(&operation, snapshot.run.generation, transition, chat_keys)
            .await
            .map_err(RunnerError::Store)?
        {
            TransitionResult::Applied | TransitionResult::Replayed | TransitionResult::Conflict => {
                Ok(())
            }
        }
    }

    /// Advance one durable step; useful for deterministic drivers and tests.
    pub async fn advance(&self, run_id: &str) -> Result<Advance, RunnerError> {
        let snapshot = self
            .store
            .snapshot(run_id)
            .await
            .map_err(RunnerError::Store)?;
        if matches!(
            snapshot.run.state,
            RunState::Done | RunState::Completed | RunState::Failed | RunState::Stopped
        ) {
            return Ok(Advance::Finished);
        }
        if snapshot.run.ticket_id.is_none() {
            self.deliver_plan_change(&snapshot).await?;
        }
        self.validate(&snapshot.definition.definition)?;
        let node_id = snapshot
            .run
            .current_node
            .as_ref()
            .ok_or_else(|| RunnerError::Workflow("run has no current node".into()))?;
        let node = snapshot
            .definition
            .definition
            .nodes
            .get(node_id)
            .ok_or_else(|| RunnerError::Workflow(format!("missing node {node_id}")))?;
        if node.kind == "end"
            && snapshot.run.ticket_id.is_none()
            && snapshot
                .plan_changes
                .iter()
                .any(|change| change.state != mast_next_core::PlanChangeState::Resolved)
        {
            return Ok(Advance::Continue(vec![]));
        }
        let current = snapshot
            .executions
            .iter()
            .filter(|entry| &entry.node_id == node_id && entry.state != NodeState::Completed)
            .max_by_key(|entry| entry.visit);
        let held = snapshot.run.ticket_id.as_ref().is_some_and(|id| {
            snapshot
                .tickets
                .iter()
                .any(|ticket| &ticket.id == id && ticket.hold.is_some())
        });
        if held {
            match current {
                None => return Ok(Advance::Continue(vec![])),
                Some(execution) if execution.state == NodeState::Planned => {
                    return Ok(Advance::Continue(vec![]));
                }
                Some(execution) if execution.state == NodeState::Running => {
                    // A persisted execution can precede sending its command. Do not
                    // dispatch it while held; an accepted command is replay-safe
                    // and must still be observed until the current turn finishes.
                    let started = match (&execution.chat, &execution.command_id) {
                        (Some(chat), Some(command)) => matches!(
                            self.runtime
                                .command_status(&ChatId(chat.chat_id.clone()), command)
                                .await,
                            Ok(CommandStatus::Accepted)
                        ),
                        _ => false,
                    };
                    if !started {
                        return Ok(Advance::Continue(vec![]));
                    }
                }
                _ => {}
            }
        }
        let Some(current) = current else {
            let mut transition = empty_transition(&snapshot);
            transition.executions.push(execution(&snapshot, node_id));
            self.commit(&snapshot, transition).await?;
            return Ok(Advance::Continue(vec![]));
        };
        if current.state == NodeState::Planned {
            if let Some(condition) = &node.when {
                let ticket = snapshot
                    .run
                    .ticket_id
                    .as_ref()
                    .and_then(|id| snapshot.tickets.iter().find(|ticket| &ticket.id == id))
                    .ok_or_else(|| {
                        RunnerError::Workflow("conditional node requires a ticket".into())
                    })?;
                if !ticket.flags.contains(&condition.flag) {
                    let outcome = format!("no_{}", condition.flag);
                    self.commit(&snapshot, complete(&snapshot, current, &outcome)?)
                        .await?;
                    return Ok(Advance::Continue(vec![]));
                }
            }
        }
        match node.kind.as_str() {
            "agent" => self.agent(&snapshot, current, node).await?,
            "review" if node.reviewer.as_ref().is_some_and(|r| r.kind != "human") => {
                self.agent(&snapshot, current, node).await?
            }
            "gate" | "review" | "ask" => self.gate(&snapshot, current, node).await?,
            "fanout" => return self.fanout(&snapshot, current, node).await,
            "end" => {
                let mut transition = empty_transition(&snapshot);
                let mut done = current.clone();
                done.state = NodeState::Completed;
                done.outcome = node.result.clone();
                done.elapsed_ms = elapsed_ms(done.started_at.as_deref());
                transition.executions.push(done);
                transition.run.state = if node.result.as_deref() == Some("failure") {
                    RunState::Failed
                } else {
                    RunState::Completed
                };
                transition.run.elapsed_ms = elapsed_ms(transition.run.started_at.as_deref());
                self.commit(&snapshot, transition).await?;
                return Ok(Advance::Continue(vec![]));
            }
            other => {
                return Err(RunnerError::Workflow(format!(
                    "unsupported node kind {other}"
                )));
            }
        }
        Ok(Advance::Continue(vec![]))
    }

    async fn deliver_plan_change(&self, snapshot: &RunnerSnapshot) -> Result<(), RunnerError> {
        let Some(session) = snapshot
            .chat_sessions
            .iter()
            .find(|session| session.chat_key == "planner" && !session.ended)
        else {
            return Ok(());
        };
        let changes: Vec<_> = snapshot.plan_changes.iter().collect();
        if let Some(change) = changes
            .iter()
            .find(|change| change.state == mast_next_core::PlanChangeState::Routed)
        {
            return self
                .review_plan_change(snapshot, change, &ChatId(session.chat_id.clone()))
                .await;
        }
        let Some(change) = changes
            .into_iter()
            .find(|change| change.state == mast_next_core::PlanChangeState::Filed)
        else {
            return Ok(());
        };
        let chat_id = ChatId(session.chat_id.clone());
        let message = stable_id(&["plan-change-message", &change.id]);
        let text = format!("Ticket {} filed a plan change. Summary: {}\nProposed change: {}\nAssess the change. If it changes scope or a decided sheet row, do not revise anything; finish with JSON {{\"decision\":\"approval_required\",\"question\":\"...\"}}. Otherwise revise the plan and sheet and finish with JSON {{\"decision\":\"applied\",\"summary\":\"...\",\"holds\":[{{\"ticketId\":\"...\",\"reason\":\"...\"}}],\"resumes\":[\"...\"],\"flags\":[{{\"ticketId\":\"...\",\"flag\":\"...\"}}]}}. List affected tickets only; the runner applies holds, resumes and flags.", change.ticket_id, change.summary, change.details);
        if self
            .runtime
            .queue_message_with_id(&chat_id, &message, &text)
            .await
            .is_err()
        {
            return Ok(());
        }
        self.store
            .route_plan_change(&stable_id(&["route-plan-change", &change.id]), &change.id)
            .await
            .map_err(RunnerError::Store)
    }

    async fn review_plan_change(
        &self,
        snapshot: &RunnerSnapshot,
        change: &mast_next_core::PlanChange,
        chat_id: &ChatId,
    ) -> Result<(), RunnerError> {
        let Some(entries) = self.transcript_entries(chat_id).await? else {
            return Ok(());
        };
        let message = stable_id(&["plan-change-message", &change.id]);
        let Some((assistant, text)) = completed_turn(&entries, &message) else {
            return Ok(());
        };
        let Some(session) = self
            .runtime
            .session(chat_id)
            .await
            .map_err(|e| RunnerError::Runtime(e.to_string()))?
        else {
            return Ok(());
        };
        let response: serde_json::Value = match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(_) => return Ok(()),
        };
        if response.get("decision").and_then(|v| v.as_str()) == Some("approval_required") {
            let ask_id = stable_id(&["plan-change-approval", &change.id]);
            let Some(ask) = snapshot.asks.iter().find(|ask| ask.id == ask_id) else {
                if session.last_completed_turn.as_deref() != Some(&assistant) {
                    return Ok(());
                }
                let question = response
                    .get("question")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("The plan change needs a decision.");
                let mut transition = empty_transition(snapshot);
                transition.asks.push(Ask {
                    id: ask_id,
                    project_id: change.project_id.clone(),
                    ticket_id: Some(change.ticket_id.clone()),
                    run_id: Some(snapshot.run.id.clone()),
                    node_id: None,
                    kind: AskKind::Approval,
                    title: "Approve plan change?".into(),
                    detail: question.into(),
                    proposed_tickets: None,
                    proposal_turn_id: None,
                    plan_feedback: None,
                    proposal_error: None,
                    owner_chat_id: Some(chat_id.0.clone()),
                    owner_role: Some("planner".into()),
                    raised_at: Some(chrono::Utc::now().to_rfc3339()),
                    category: Some("planChange".into()),
                    destructive: false,
                    round: None,
                    inputs: vec![],
                    batch_label: None,
                    options: vec![
                        AskOption {
                            key: "approve".into(),
                            label: "Approve".into(),
                            danger: false,
                            primary: true,
                        },
                        AskOption {
                            key: "reject".into(),
                            label: "Reject".into(),
                            danger: false,
                            primary: false,
                        },
                    ],
                    resolution: None,
                });
                return self.commit(snapshot, transition).await;
            };
            let Some(resolution) = &ask.resolution else {
                return Ok(());
            };
            let confirmation_message = stable_id(&["plan-change-decision-message", &change.id]);
            let Some((confirmed_assistant, confirmed_text)) =
                completed_turn(&entries, &confirmation_message)
            else {
                return self
                    .send_plan_decision(
                        snapshot,
                        change,
                        chat_id,
                        &resolution.key,
                        confirmation_message,
                    )
                    .await;
            };
            if session.last_completed_turn.as_deref() != Some(&confirmed_assistant) {
                return Ok(());
            }
            if resolution.key == "reject" {
                return self
                    .store
                    .resolve_plan_change(
                        &stable_id(&["resolve-plan-change", &change.id]),
                        &change.id,
                        "Rejected by Michael; no changes approved.",
                    )
                    .await
                    .map_err(RunnerError::Store);
            }
            if resolution.key != "approve" {
                return Ok(());
            }
            let confirmed: serde_json::Value = match serde_json::from_str(&confirmed_text) {
                Ok(value) => value,
                Err(_) => return Ok(()),
            };
            return self
                .apply_plan_decision(snapshot, change, &confirmed, &confirmed_text)
                .await;
        }
        if session.last_completed_turn.as_deref() != Some(&assistant) {
            return Ok(());
        }
        self.apply_plan_decision(snapshot, change, &response, &text)
            .await
    }

    async fn send_plan_decision(
        &self,
        snapshot: &RunnerSnapshot,
        change: &mast_next_core::PlanChange,
        chat_id: &ChatId,
        decision: &str,
        message: String,
    ) -> Result<(), RunnerError> {
        let _ = snapshot;
        let text = if decision == "reject" {
            format!("Michael rejected plan change {}. Do not revise the plan or sheet or change any tickets. Acknowledge the rejection.", change.id)
        } else {
            format!("Michael approved plan change {}. Apply only the approved change. Finish with JSON {{\"decision\":\"applied\",\"summary\":\"...\",\"holds\":[{{\"ticketId\":\"...\",\"reason\":\"...\"}}],\"resumes\":[\"...\"],\"flags\":[{{\"ticketId\":\"...\",\"flag\":\"...\"}}]}}.", change.id)
        };
        let _ = self
            .runtime
            .queue_message_with_id(chat_id, &message, &text)
            .await;
        Ok(())
    }

    async fn apply_plan_decision(
        &self,
        snapshot: &RunnerSnapshot,
        change: &mast_next_core::PlanChange,
        response: &serde_json::Value,
        text: &str,
    ) -> Result<(), RunnerError> {
        if response.get("decision").and_then(|v| v.as_str()) != Some("applied") {
            return Ok(());
        }
        let mut holds = Vec::new();
        let mut resumes = Vec::new();
        let mut flags = Vec::new();
        let mut tickets = HashSet::new();
        if response.get("holds").is_some_and(|value| !value.is_array())
            || response
                .get("resumes")
                .is_some_and(|value| !value.is_array())
            || response.get("flags").is_some_and(|value| !value.is_array())
        {
            return Ok(());
        }
        for hold in response
            .get("holds")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let (Some(ticket), Some(reason)) = (
                hold.get("ticketId").and_then(|v| v.as_str()),
                hold.get("reason").and_then(|v| v.as_str()),
            ) else {
                return Ok(());
            };
            if !snapshot
                .tickets
                .iter()
                .any(|candidate| candidate.id == ticket)
                || reason.trim().is_empty()
                || !tickets.insert(ticket)
            {
                return Ok(());
            }
            holds.push((ticket, reason));
        }
        for resume in response
            .get("resumes")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let Some(ticket) = resume.as_str() else {
                return Ok(());
            };
            if !snapshot
                .tickets
                .iter()
                .any(|candidate| candidate.id == ticket)
                || !tickets.insert(ticket)
            {
                return Ok(());
            }
            resumes.push(ticket);
        }
        for flag in response
            .get("flags")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let (Some(ticket), Some(value)) = (
                flag.get("ticketId").and_then(|v| v.as_str()),
                flag.get("flag").and_then(|v| v.as_str()),
            ) else {
                return Ok(());
            };
            if !snapshot
                .tickets
                .iter()
                .any(|candidate| candidate.id == ticket)
                || value.trim().is_empty()
            {
                return Ok(());
            }
            flags.push((ticket, value));
        }
        for (ticket, reason) in holds {
            let reason = format!(
                "{reason} Plan change: {}. {}",
                change.summary,
                response
                    .get("summary")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&change.details)
            );
            self.store
                .hold_ticket(
                    &stable_id(&["plan-hold", &change.id, ticket]),
                    ticket,
                    &reason,
                )
                .await
                .map_err(RunnerError::Store)?;
        }
        for ticket in resumes {
            self.store
                .resume_ticket(&stable_id(&["plan-resume", &change.id, ticket]), ticket)
                .await
                .map_err(RunnerError::Store)?;
        }
        for (ticket, flag) in flags {
            let text = format!(
                "Flagged {flag}. Plan change: {}. {}",
                change.summary,
                response
                    .get("summary")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&change.details)
            );
            self.store
                .flag_ticket(
                    &stable_id(&["plan-flag", &change.id, ticket, flag]),
                    ticket,
                    flag,
                    &text,
                )
                .await
                .map_err(RunnerError::Store)?;
        }
        self.store
            .resolve_plan_change(
                &stable_id(&["resolve-plan-change", &change.id]),
                &change.id,
                text,
            )
            .await
            .map_err(RunnerError::Store)
    }

    async fn agent(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
    ) -> Result<(), RunnerError> {
        if current.state == NodeState::Planned {
            let mut transition = empty_transition(snapshot);
            let mut next = current.clone();
            if node.chat_key.as_ref().is_some_and(|key| {
                snapshot
                    .chat_sessions
                    .iter()
                    .any(|session| &session.chat_key == key && session.ended)
            }) {
                return Err(RunnerError::Workflow("chat session has ended".into()));
            }
            if node.kind == "review" && snapshot.run.checkout.is_none() {
                return Err(RunnerError::Workflow(
                    "agent review requires a ticket checkout".into(),
                ));
            }
            if node.workspace.as_deref() == Some("worktree") && snapshot.run.checkout.is_none() {
                let cwd = snapshot
                    .run
                    .cwd
                    .as_deref()
                    .ok_or_else(|| RunnerError::Workflow("run missing cwd".into()))?;
                let base = evidence::git_text(
                    std::path::Path::new(cwd),
                    &["rev-parse", "--verify", "HEAD"],
                )
                .map_err(RunnerError::Workflow)?;
                next.checkout_base = Some(base.trim().to_owned());
            }
            next.state = NodeState::Running;
            next.deadline_ms = Some(
                chrono::Utc::now()
                    .timestamp_millis()
                    .saturating_add(COMMAND_ACCEPTANCE_WAIT_MS),
            );
            let chat_id = node
                .chat_key
                .as_ref()
                .map(|key| {
                    snapshot
                        .chat_sessions
                        .iter()
                        .find(|session| &session.chat_key == key)
                        .map(|session| session.chat_id.clone())
                        .unwrap_or_else(|| stable_id(&["session-chat", &snapshot.run.id, key]))
                })
                .unwrap_or_else(|| stable_id(&["chat", &current.id]));
            next.chat = Some(ChatRef { chat_id });
            let command = stable_id(&["command", &current.id]);
            // Persist whether this command creates the checkout, so replay
            // keeps the same payload after the checkout is recorded.
            next.command_id = Some(
                if node.workspace.as_deref() == Some("worktree") && snapshot.run.checkout.is_none()
                {
                    format!("checkout-{}", command.trim_start_matches("next-"))
                } else {
                    command
                },
            );
            if node.kind == "agent" && node.chat_key.is_some() {
                if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
                    let command_id = next.command_id.as_deref().expect("command assigned");
                    self.store
                        .claim_ticket_notices(
                            &stable_id(&["claim-ticket-notices", &current.id]),
                            ticket_id,
                            command_id,
                        )
                        .await
                        .map_err(RunnerError::Store)?;
                }
            }
            transition
                .chats
                .push(stored_chat(snapshot, &next, node, ChatState::Working)?);
            transition.run.panels.push(RunPanel::Agent {
                id: stable_id(&["panel", &current.id]),
                node_id: current.node_id.clone(),
                title: node.title.clone(),
                summary: None,
                verbs: vec![],
                state: None,
                progress: None,
            });
            transition.executions.push(next);
            return self.commit(snapshot, transition).await;
        }
        if current.state == NodeState::Waiting {
            if current.deadline_ms.is_some() {
                let ask_id = acceptance_ask(snapshot, current, node, true).id;
                if snapshot.asks.iter().any(|ask| ask.id == ask_id) {
                    return self
                        .resolve_acceptance_ask(snapshot, current, node, &ask_id)
                        .await;
                }
            }
            if node.kind == "review" {
                return self.gate(snapshot, current, node).await;
            }
            return self.resolve_ask(snapshot, current, node, true).await;
        }
        if current.state == NodeState::Stopped || (current.state == NodeState::Failed && node.chat_key.is_some()) {
            return self.recover_failed_turn(snapshot, current, node).await;
        }
        self.report_checkout_branch_change(snapshot).await;
        let chat_id = ChatId(
            current
                .chat
                .as_ref()
                .ok_or_else(|| RunnerError::Workflow("agent execution missing chat".into()))?
                .chat_id
                .clone(),
        );
        let command = current
            .command_id
            .as_ref()
            .ok_or_else(|| RunnerError::Workflow("agent execution missing command".into()))?;
        if let Some(key) = &node.chat_key {
            let session = snapshot
                .chat_sessions
                .iter()
                .find(|session| &session.chat_key == key);
            match session {
                Some(session) if session.chat_id != chat_id.0 => {
                    return Err(RunnerError::Workflow(
                        "chat session does not match execution".into(),
                    ));
                }
                Some(_) => {}
                None => {
                    self.store
                        .put_chat_session(
                            &stable_id(&["chat-session", &snapshot.run.id, key]),
                            mast_next_core::ChatSession {
                                run_id: snapshot.run.id.clone(),
                                chat_key: key.clone(),
                                chat_id: chat_id.0.clone(),
                                ended: false,
                            },
                        )
                        .await
                        .map_err(RunnerError::Store)?;
                }
            }
        }
        let cwd = snapshot
            .run
            .cwd
            .as_ref()
            .ok_or_else(|| RunnerError::Workflow("run missing cwd".into()))?;
        let worktree_node = node.workspace.as_deref() == Some("worktree");
        if worktree_node && snapshot.run.ticket_id.is_none() {
            return Err(RunnerError::Workflow(
                "worktree execution requires a ticket run".into(),
            ));
        }
        let create_checkout = worktree_node && command.starts_with("checkout-");
        let branch = create_checkout.then(|| {
            checkout_branch(
                snapshot
                    .run
                    .ticket_id
                    .as_deref()
                    .expect("ticket required for worktree"),
                &snapshot.run.id,
                &current.node_id,
            )
        });
        if let Some(checkout) = &snapshot.run.checkout {
            let path = std::path::Path::new(&checkout.path);
            if !path.is_absolute()
                || path
                    .components()
                    .any(|part| matches!(part, std::path::Component::ParentDir))
                || checkout.path == *cwd
                || checkout.branch.trim().is_empty()
            {
                return Err(RunnerError::Workflow("invalid ticket checkout".into()));
            }
        } else if worktree_node && !create_checkout {
            return Err(RunnerError::Workflow("ticket checkout is missing".into()));
        }
        let chat_cwd = snapshot
            .run
            .checkout
            .as_ref()
            .map(|checkout| checkout.path.as_str())
            .unwrap_or(cwd);
        let config = persisted_agent_config(snapshot, current, node)?;
        self.runtime
            .create_chat(&chat_id, PathBuf::from(chat_cwd), Some(config.clone()))
            .await
            .map_err(|error| RunnerError::Runtime(error.to_string()))?;
        // A hold can arrive after this execution was prepared but before its
        // command was submitted. On resume, attach notices created in that
        // interval before the first submission, while keeping replays fixed.
        if node.kind == "agent" && node.chat_key.is_some() {
            if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
                if matches!(self.runtime.command_status(&chat_id, command).await, Err(error) if error.to_string() == "command not found")
                {
                    let hold = self
                        .store
                        .hold_notice(ticket_id)
                        .await
                        .map_err(RunnerError::Store)?;
                    let notices = self
                        .store
                        .ticket_notices(ticket_id)
                        .await
                        .map_err(RunnerError::Store)?;
                    let mut keys = notices
                        .iter()
                        .filter(|notice| !notice.delivered && notice.command_id.is_none())
                        .map(|notice| notice.id.as_str())
                        .collect::<Vec<_>>();
                    if let Some(notice) = hold.as_ref().filter(|notice| {
                        !notice.notice_delivered && notice.delivered_command_id.is_none()
                    }) {
                        if let Some(resumed_at) = notice.resumed_at.as_deref() {
                            keys.push(resumed_at);
                        }
                    }
                    if !keys.is_empty() {
                        keys.sort_unstable();
                        let key = keys.join("\0");
                        self.store
                            .claim_ticket_notices(
                                &stable_id(&["claim-late-notices", &current.id, command, &key]),
                                ticket_id,
                                command,
                            )
                            .await
                            .map_err(RunnerError::Store)?;
                    }
                }
            }
        }
        let mut chats = if create_checkout && snapshot.run.checkout.is_none() {
            Some(
                self.runtime
                    .watch_chats()
                    .await
                    .map_err(|error| RunnerError::Runtime(error.to_string()))?,
            )
        } else {
            None
        };
        let mut events = self
            .runtime
            .watch_events(&chat_id, 0)
            .await
            .map_err(|error| RunnerError::Runtime(error.to_string()))?;
        let choices = outcomes(node).join(", ");
        // Projects do not currently have a configured Human Doc. Apply this only
        // to the built-in Cofactr planner prompt, leaving custom prompts intact.
        let node_prompt = node.prompt.as_deref().unwrap_or("");
        let adjusted_prompt = if node_prompt.starts_with("Read the Human Doc. Own the plan and decision sheet") {
            Some(node_prompt.replacen("Read the Human Doc.", "No Human Doc is configured for this project. Plan from Michael's task below.", 1)
                .replace(", and run the Storybook design loop during planning", ""))
        } else if node_prompt.starts_with("Read the Human Doc. Keep a plan artifact and a decision sheet.") {
            Some(node_prompt.replacen("Read the Human Doc.", "No Human Doc is configured for this project. Plan from Michael's task below.", 1)
                .replace("Put product questions in the Human Doc’s “Open questions (planning agent)” block; Michael answers there in Linear.", "Ask Michael product questions.")
                .replace("At the start of each chat, fold new answers into the plan, publish a revision and sync the Planning Specification.", "At the start of each chat, fold new answers into the plan and publish a revision."))
        } else { None };
        let node_prompt = adjusted_prompt.as_deref().unwrap_or(node_prompt);
        let mut prompt = if node.kind == "review" {
            format!(
                "Review the ticket checkout. {}\n{}\nReturn JSON with outcome (choose one of: {}) and findings, each with file, line, severity and text.",
                node.prompt.as_deref().unwrap_or(""),
                node.reviewer
                    .as_ref()
                    .and_then(|r| r.skill.as_deref())
                    .map(|s| format!("Review skill: {s}"))
                    .unwrap_or_default(),
                choices
            )
        } else {
            format!(
                "{}\n\nFinish with a JSON object containing an outcome field. Choose exactly one of: {}.",
                node_prompt,
                choices
            )
        };
        if let Some(ticket) = snapshot.run.ticket_id.as_ref().and_then(|id| {
            snapshot.tickets.iter().find(|ticket| &ticket.id == id)
        }) {
            prompt.push_str(&format!("\n\nYour task from Michael:\n{}\n{}", ticket.title, ticket.description.as_deref().unwrap_or("")));
        }
        if let Some(task) = snapshot.run.task.as_deref().filter(|task| !task.trim().is_empty()) {
            prompt.push_str(&format!("\n\nYour task from Michael:\n{task}"));
        }
        if snapshot.run.ticket_id.is_some()
            && snapshot
                .definition
                .definition
                .signals
                .as_ref()
                .is_some_and(|signals| {
                    signals.iter().any(|signal| {
                        signal.from == current.node_id && signal.payload.kind == "planChange"
                    })
                })
        {
            prompt.push_str(" If the plan needs to change, include planChanges in that same JSON object: an array of objects with summary and proposedChange strings. Omit it when no change is needed.");
        }
        let hold_notice = if node.kind == "agent" && node.chat_key.is_some() {
            if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
                self.store
                    .hold_notice(ticket_id)
                    .await
                    .map_err(RunnerError::Store)?
                    .filter(|notice| {
                        notice.resumed_at.is_some()
                            && notice.delivered_command_id.as_deref() == Some(command.as_str())
                    })
            } else {
                None
            }
        } else {
            None
        };
        let notices = if node.kind == "agent" && node.chat_key.is_some() {
            if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
                self.store
                    .ticket_notices(ticket_id)
                    .await
                    .map_err(RunnerError::Store)?
                    .into_iter()
                    .filter(|notice| notice.command_id.as_deref() == Some(command.as_str()))
                    .collect::<Vec<_>>()
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        if let Some(notice) = &hold_notice {
            prompt.push_str(&format!(
                "\n\nThis ticket was held because: {}. It has now resumed.",
                notice.reason
            ));
        }
        for notice in &notices {
            prompt.push_str(&format!("\n\nPlan update: {}", notice.text));
        }
        if node.chat_key.is_some() {
            let review = snapshot
                .executions
                .iter()
                .filter(|execution| {
                    execution.state == NodeState::Completed
                        && snapshot
                            .definition
                            .definition
                            .nodes
                            .get(&execution.node_id)
                            .is_some_and(|node| node.kind == "review")
                        && execution.outcome.as_deref() == Some("changes_requested")
                        && snapshot.definition.definition.edges.iter().any(|edge| {
                            edge.from == execution.node_id
                                && edge.to == current.node_id
                                && edge.on == "changes_requested"
                        })
                })
                .max_by(|a, b| a.started_at.cmp(&b.started_at).then(a.visit.cmp(&b.visit)));
            if let Some(review) = review {
                let project = self
                    .store
                    .project_snapshot(&snapshot.run.project_id)
                    .await
                    .map_err(RunnerError::Store)?;
                let evidence_id = stable_id(&["review-findings", &review.id]);
                if let Some(findings) = project
                    .evidence
                    .iter()
                    .find(|entry| entry.id == evidence_id)
                {
                    prompt.push_str("\n\nReview feedback (changes requested):\n");
                    prompt.push_str(&findings.content);
                }
            }
        }
        let request = RunRequest {
            prompt,
            harness: Some(config.harness),
            model: config.model,
            reasoning: config.reasoning,
            model_options: config.model_options,
            // Keep the worktree command identical on retry, even after the
            // checkout is recorded. The engine reuses the chat's checkout.
            cwd: if create_checkout {
                cwd.clone()
            } else {
                chat_cwd.to_owned()
            },
            sandbox: config.sandbox,
            auto_approve: config.auto_approve,
            attachments: vec![],
            worktree: create_checkout.then(|| mast_proto::WorktreeSpec {
                repo_path: cwd.clone(),
                base: current
                    .checkout_base
                    .clone()
                    .expect("checkout base persisted"),
                branch: branch.clone(),
                space_id: None,
            }),
            resume: None,
            instructions: None,
        };
        // Re-read after chat creation; a hold may have arrived while it ran.
        if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
            let latest = self
                .store
                .snapshot(&snapshot.run.id)
                .await
                .map_err(RunnerError::Store)?;
            if latest
                .tickets
                .iter()
                .any(|ticket| ticket.id == ticket_id && ticket.hold.is_some())
                && !matches!(
                    self.runtime.command_status(&chat_id, command).await,
                    Ok(CommandStatus::Accepted)
                )
            {
                return Ok(());
            }
        }
        // A lost reply can follow a successful enqueue. Check the durable
        // command status even when the send call errors; never infer rejection
        // from a transport failure.
        let _ = self
            .runtime
            .run(
                &chat_id,
                command,
                request,
                stable_id(&["message", &current.id, command]),
            )
            .await;
        if let Some(deadline) = current.deadline_ms {
            match self.runtime.command_status(&chat_id, command).await {
                Ok(CommandStatus::Accepted) => {
                    for notice in &notices {
                        self.store
                            .mark_ticket_notice_delivered(
                                &stable_id(&["deliver-ticket-notice", &notice.id]),
                                &notice.id,
                                command,
                            )
                            .await
                            .map_err(RunnerError::Store)?;
                    }
                    if let Some(notice) = &hold_notice {
                        let resumed_at = notice
                            .resumed_at
                            .as_deref()
                            .expect("filtered resumed notice");
                        self.store
                            .mark_hold_notice_delivered(
                                &stable_id(&["hold-notice", &notice.ticket_id, resumed_at]),
                                &notice.ticket_id,
                                resumed_at,
                                command,
                            )
                            .await
                            .map_err(RunnerError::Store)?;
                    }
                    let mut transition = empty_transition(snapshot);
                    let mut accepted = current.clone();
                    accepted.deadline_ms = None;
                    transition.executions.push(accepted);
                    return self.commit(snapshot, transition).await;
                }
                Ok(CommandStatus::Rejected { .. }) | Ok(CommandStatus::Expired) => {
                    return self
                        .pause_for_acceptance(snapshot, current, node, false)
                        .await;
                }
                Ok(CommandStatus::Pending) | Err(_)
                    if chrono::Utc::now().timestamp_millis() >= deadline =>
                {
                    return self
                        .pause_for_acceptance(snapshot, current, node, true)
                        .await;
                }
                Ok(CommandStatus::Pending) | Err(_) => return Ok(()),
            }
        }
        if create_checkout && snapshot.run.checkout.is_none() && node.chat_key.is_some() {
            let message = execution_message_id(current, command);
            if let (Some(entries), Some(session)) = (
                self.transcript_entries(&chat_id).await?,
                self.runtime
                    .session(&chat_id)
                    .await
                    .map_err(|e| RunnerError::Runtime(e.to_string()))?,
            ) {
                if keyed_turn_stopped(&entries, &message) {
                    return self.stop_turn(snapshot, current, node).await;
                }
                if let Some(reason) = keyed_turn_error(&entries, &message, &session) {
                    return self.fail_keyed_turn(snapshot, current, node, &reason).await;
                }
            }
        }
        if let Some(chats) = &mut chats {
            let deadline = tokio::time::Instant::now() + Duration::from_millis(100);
            while let Ok(Some(rows)) = tokio::time::timeout_at(deadline, chats.recv()).await {
                if let Some((path, reported_branch)) = rows
                    .into_iter()
                    .find(|chat| chat.id == chat_id.0)
                    .and_then(|chat| Some((chat.cwd?, chat.branch?)))
                    .filter(|(path, branch)| {
                        std::path::Path::new(path).is_absolute()
                            && path != cwd
                            && !branch.trim().is_empty()
                    })
                {
                    let expected_branch = branch.as_ref().expect("checkout branch");
                    if &reported_branch != expected_branch {
                        eprintln!(
                            "Mast Next: engine reported a different checkout branch; continuing with the stored path"
                        );
                    }
                    let mut transition = empty_transition(snapshot);
                    transition.run.checkout = Some(RunCheckout {
                        path,
                        branch: expected_branch.clone(),
                        base_commit: current.checkout_base.clone(),
                    });
                    return self.commit(snapshot, transition).await;
                }
            }
            // The engine may not have published the checkout yet. Replay the
            // same command on the next pass; never dispatch later nodes here.
            return Ok(());
        }
        if node.chat_key.is_some() {
            let message_id = execution_message_id(current, command);
            let Some(entries) = self.transcript_entries(&chat_id).await? else {
                return Ok(());
            };
            let Some((turn, later_user)) = turn_entries(&entries, &message_id) else {
                return Ok(());
            };
            let Some(session) = self
                .runtime
                .session(&chat_id)
                .await
                .map_err(|e| RunnerError::Runtime(e.to_string()))?
            else {
                return Ok(());
            };
            let finished = completed_turn(&entries, &message_id);
            if let Some((assistant_id, result)) = finished.as_ref() {
                if session.last_completed_turn.as_deref() == Some(assistant_id.as_str()) {
                    if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
                        if snapshot
                            .definition
                            .definition
                            .signals
                            .as_ref()
                            .is_some_and(|signals| {
                                signals.iter().any(|signal| {
                                    signal.from == current.node_id
                                        && signal.payload.kind == "planChange"
                                })
                            })
                        {
                            let requests = crate::plan_changes::parse_requests(
                                result,
                                ticket_id,
                                &snapshot.run.id,
                            )
                            .map_err(|error| {
                                RunnerError::Workflow(format!("invalid plan change: {error}"))
                            })?;
                            for request in requests {
                                let id = stable_id(&[
                                    "plan-change",
                                    &snapshot.run.id,
                                    &request.summary,
                                    &request.proposed_change,
                                ]);
                                let change = mast_next_core::PlanChange {
                                    id: id.clone(),
                                    project_id: snapshot.run.project_id.clone(),
                                    ticket_id: ticket_id.to_owned(),
                                    run_id: snapshot.run.id.clone(),
                                    summary: request.summary,
                                    details: request.proposed_change,
                                    state: mast_next_core::PlanChangeState::Filed,
                                    planner_response: None,
                                };
                                self.store
                                    .file_plan_change(
                                        &stable_id(&["file-plan-change", &id]),
                                        change,
                                    )
                                    .await
                                    .map_err(RunnerError::Store)?;
                            }
                        }
                    }
                    if let Some(outcome) = selected_outcome(node, Some(result)) {
                        let (mut transition, invalid) = complete_agent_result(snapshot, current, node, &outcome, Some(result), Some(assistant_id))?;
                        set_agent_summary(&mut transition.run, current, None);
                        let mut chat = stored_chat(
                            snapshot,
                            current,
                            node,
                            if invalid { ChatState::Needs } else { ChatState::Idle },
                        )?;
                        if invalid { chat.waiting_on_ask_id = transition.asks.first().map(|ask| ask.id.clone()); }
                        transition.chats.push(chat);
                        return self.commit(snapshot, transition).await;
                    }
                    let mut transition = empty_transition(snapshot);
                    let mut waiting = current.clone();
                    waiting.state = NodeState::Waiting;
                    let mut chat = stored_chat(snapshot, current, node, ChatState::Needs)?;
                    chat.waiting_on_ask_id = Some(make_ask(snapshot, current, node, true).id);
                    transition.chats.push(chat);
                    transition.executions.push(waiting);
                    let mut ask = make_ask(snapshot, current, node, true);
                    let excerpt: String = result.chars().take(600).collect();
                    if !excerpt.trim().is_empty() { ask.detail.push_str(&format!("\n\nAgent reply:\n{excerpt}")); }
                    transition.asks.push(ask);
                    transition.run.state = RunState::Waiting;
                    return self.commit(snapshot, transition).await;
                }
            }
            let terminal = turn.last().is_some_and(|entry| {
                matches!(
                    entry.status,
                    Some(mast_doc::MessageStatus::Complete | mast_doc::MessageStatus::Aborted)
                )
            });
            let settled = matches!(
                session.status,
                mast_proto::SessionStatus::Errored | mast_proto::SessionStatus::Idle
            );
            if keyed_turn_stopped(&entries, &message_id) {
                return self.stop_turn(snapshot, current, node).await;
            }
            if let Some(reason) = keyed_turn_error(&entries, &message_id, &session) {
                return self.fail_keyed_turn(snapshot, current, node, &reason).await;
            }
            if later_user || (settled && (terminal || turn.is_empty())) {
                let mut transition = empty_transition(snapshot);
                if set_agent_summary(
                    &mut transition.run,
                    current,
                    Some("Waiting to confirm the last turn"),
                ) || transition.run.state != RunState::Waiting
                {
                    transition.run.state = RunState::Waiting;
                    return self.commit(snapshot, transition).await;
                }
            }
            return Ok(());
        }
        let deadline = tokio::time::Instant::now() + Duration::from_millis(100);
        while let Ok(Some(event)) = tokio::time::timeout_at(deadline, events.recv()).await {
            let event = event.map_err(|error| RunnerError::Runtime(error.to_string()))?;
            if let AgentEvent::Done { status, result, .. } = event.event {
                if status == DoneStatus::Interrupted {
                    return self.stop_turn(snapshot, current, node).await;
                }
                if status != DoneStatus::Completed {
                    let mut transition = empty_transition(snapshot);
                    let mut failed = current.clone();
                    failed.state = NodeState::Failed;
                    transition
                        .chats
                        .push(stored_chat(snapshot, current, node, ChatState::Error)?);
                    transition.executions.push(failed);
                    transition.run.state = RunState::Failed;
                    return self.commit(snapshot, transition).await;
                }
                if node.kind == "review" {
                    let result = match result.filter(|text| !text.trim().is_empty()) {
                        Some(text) => text,
                        None => {
                            let message_id = stable_id(&["message", &current.id, command]);
                            let Some(text) = self.review_transcript(&chat_id, &message_id).await?
                            else {
                                return Ok(());
                            };
                            text
                        }
                    };
                    return self
                        .complete_review(snapshot, current, node, Some(&result))
                        .await;
                }
                if let Some(outcome) = selected_outcome(node, result.as_deref()) {
                    let (mut transition, invalid) = complete_agent_result(snapshot, current, node, &outcome, result.as_deref(), None)?;
                    let mut chat = stored_chat(snapshot, current, node, if invalid { ChatState::Needs } else { ChatState::Idle })?;
                    if invalid { chat.waiting_on_ask_id = transition.asks.first().map(|ask| ask.id.clone()); }
                    transition.chats.push(chat);
                    return self.commit(snapshot, transition).await;
                }
                let mut transition = empty_transition(snapshot);
                let mut waiting = current.clone();
                waiting.state = NodeState::Waiting;
                let mut chat = stored_chat(snapshot, current, node, ChatState::Needs)?;
                chat.waiting_on_ask_id = Some(make_ask(snapshot, current, node, true).id);
                transition.chats.push(chat);
                transition.executions.push(waiting);
                let mut ask = make_ask(snapshot, current, node, true);
                if let Some(text) = result.as_deref().filter(|text| !text.trim().is_empty()) {
                    let excerpt: String = text.chars().take(600).collect();
                    ask.detail.push_str(&format!("\n\nAgent reply:\n{excerpt}"));
                }
                transition.asks.push(ask);
                transition.run.state = RunState::Waiting;
                return self.commit(snapshot, transition).await;
            }
        }
        Ok(())
    }

    async fn report_checkout_branch_change(&self, snapshot: &RunnerSnapshot) {
        let Some(checkout) = &snapshot.run.checkout else {
            return;
        };
        let creator = snapshot.executions.iter().find(|execution| {
            execution
                .command_id
                .as_deref()
                .is_some_and(|id| id.starts_with("checkout-"))
        });
        let Some(chat_id) = creator
            .and_then(|execution| execution.chat.as_ref())
            .map(|chat| &chat.chat_id)
        else {
            return;
        };
        let Ok(mut chats) = self.runtime.watch_chats().await else {
            return;
        };
        let Ok(Some(rows)) = tokio::time::timeout(Duration::from_millis(50), chats.recv()).await
        else {
            return;
        };
        let changed = rows
            .iter()
            .find(|chat| &chat.id == chat_id)
            .and_then(|chat| chat.branch.as_deref())
            .is_some_and(|branch| branch != checkout.branch);
        if changed
            && self
                .reported_branch_changes
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .insert(snapshot.run.id.clone())
        {
            eprintln!(
                "Mast Next: engine reported a different checkout branch; continuing with the stored path"
            );
        }
    }

    async fn pause_for_acceptance(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
        pending: bool,
    ) -> Result<(), RunnerError> {
        let mut transition = empty_transition(snapshot);
        let mut waiting = current.clone();
        waiting.state = NodeState::Waiting;
        let ask = acceptance_ask(snapshot, &waiting, node, pending);
        let mut chat = stored_chat(snapshot, current, node, ChatState::Needs)?;
        chat.waiting_on_ask_id = Some(ask.id.clone());
        transition.chats.push(chat);
        transition.executions.push(waiting);
        transition.asks.push(ask);
        transition.run.state = RunState::Waiting;
        self.commit(snapshot, transition).await
    }

    async fn resolve_acceptance_ask(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
        ask_id: &str,
    ) -> Result<(), RunnerError> {
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.id == ask_id)
            .ok_or_else(|| RunnerError::Workflow("missing command acceptance ask".into()))?;
        let Some(answer) = &ask.resolution else {
            return Ok(());
        };
        let mut transition = empty_transition(snapshot);
        let mut next = current.clone();
        if answer.key == "retry" {
            let chat = ChatId(
                current
                    .chat
                    .as_ref()
                    .ok_or_else(|| RunnerError::Workflow("agent execution missing chat".into()))?
                    .chat_id
                    .clone(),
            );
            let command = current
                .command_id
                .as_deref()
                .ok_or_else(|| RunnerError::Workflow("agent execution missing command".into()))?;
            match self.runtime.command_status(&chat, command).await {
                Ok(CommandStatus::Accepted) => {
                    next.state = NodeState::Running;
                    next.deadline_ms = None;
                    transition.run.state = RunState::Running;
                    transition.chats.push(stored_chat(
                        snapshot,
                        current,
                        node,
                        ChatState::Working,
                    )?);
                }
                Ok(CommandStatus::Rejected { .. }) | Ok(CommandStatus::Expired) => {
                    let fresh = stable_id(&[
                        "command-retry",
                        &current.id,
                        &snapshot.run.generation.to_string(),
                    ]);
                    next.command_id = Some(if command.starts_with("checkout-") {
                        format!("checkout-{}", fresh.trim_start_matches("next-"))
                    } else {
                        fresh
                    });
                    if node.kind == "agent" && node.chat_key.is_some() {
                        if let Some(ticket_id) = snapshot.run.ticket_id.as_deref() {
                            let next_command =
                                next.command_id.as_deref().expect("retry command assigned");
                            self.store
                                .reassign_ticket_notices(
                                    &stable_id(&[
                                        "reassign-ticket-notices",
                                        &current.id,
                                        next_command,
                                    ]),
                                    ticket_id,
                                    command,
                                    next_command,
                                )
                                .await
                                .map_err(RunnerError::Store)?;
                        }
                    }
                    next.state = NodeState::Running;
                    next.deadline_ms = Some(
                        chrono::Utc::now()
                            .timestamp_millis()
                            .saturating_add(COMMAND_ACCEPTANCE_WAIT_MS),
                    );
                    transition.run.state = RunState::Running;
                    transition.chats.push(stored_chat(
                        snapshot,
                        current,
                        node,
                        ChatState::Working,
                    )?);
                }
                Ok(CommandStatus::Pending) | Err(_) => {
                    let deadline = chrono::Utc::now()
                        .timestamp_millis()
                        .saturating_add(COMMAND_ACCEPTANCE_WAIT_MS)
                        .max(current.deadline_ms.unwrap_or(0).saturating_add(1));
                    next.deadline_ms = Some(deadline);
                    let ask = acceptance_ask(snapshot, &next, node, true);
                    let mut chat = stored_chat(snapshot, current, node, ChatState::Needs)?;
                    chat.waiting_on_ask_id = Some(ask.id.clone());
                    transition.chats.push(chat);
                    transition.asks.push(ask);
                }
            }
        } else {
            return Err(RunnerError::Workflow(
                "invalid command acceptance answer".into(),
            ));
        }
        transition.executions.push(next);
        self.commit(snapshot, transition).await
    }

    async fn review_transcript(
        &self,
        chat_id: &ChatId,
        message_id: &str,
    ) -> Result<Option<String>, RunnerError> {
        Ok(self
            .turn_transcript(chat_id, message_id)
            .await?
            .and_then(|(_, text)| (!text.trim().is_empty()).then_some(text)))
    }

    async fn transcript_entries(
        &self,
        chat_id: &ChatId,
    ) -> Result<Option<Vec<mast_doc::SessionMessageEntry>>, RunnerError> {
        let mut watch = self
            .runtime
            .watch_transcript(chat_id)
            .await
            .map_err(|e| RunnerError::Runtime(e.to_string()))?;
        let Some(frame) = tokio::time::timeout(Duration::from_millis(500), watch.recv())
            .await
            .ok()
            .flatten()
        else {
            return Ok(None);
        };
        let update: mast_doc::TranscriptUpdate =
            serde_json::from_value(frame).map_err(|e| RunnerError::Runtime(e.to_string()))?;
        let mut entries = Vec::new();
        mast_doc::apply_transcript_frame(&mut entries, update.frame)
            .map_err(|e| RunnerError::Runtime(e.to_string()))?;
        Ok(Some(entries))
    }

    /// Record an explicit user stop against the execution captured before interrupting its chat.
    pub async fn stop_execution(&self, run_id: &str, execution_id: &str, chat_id: &str) -> Result<(), RunnerError> {
        for _ in 0..3 {
            let snapshot = self.store.snapshot(run_id).await.map_err(RunnerError::Store)?;
            let Some(current) = snapshot.executions.iter().find(|entry| entry.id == execution_id && entry.chat.as_ref().is_some_and(|chat| chat.chat_id == chat_id)) else { return Ok(()); };
            if current.state == NodeState::Stopped { return Ok(()); }
            if !matches!(current.state, NodeState::Running | NodeState::Failed) { return Ok(()); }
            let Some(node) = snapshot.definition.definition.nodes.get(&current.node_id) else { return Ok(()); };
            self.stop_turn(&snapshot, current, node).await?;
        }
        Err(RunnerError::Store("Could not record the stopped execution after concurrent changes".into()))
    }

    async fn stop_turn(&self, snapshot: &RunnerSnapshot, current: &NodeExecution, node: &Node) -> Result<(), RunnerError> {
        let mut transition = empty_transition(snapshot);
        let mut stopped = current.clone();
        stopped.state = NodeState::Stopped;
        if !stopped.outcome.as_deref().is_some_and(|value| value.starts_with("continued-message:")) { stopped.outcome = None; }
        set_agent_summary(&mut transition.run, current, Some("Stopped by you"));
        transition.executions.push(stopped);
        transition.chats.push(stored_chat(snapshot, current, node, ChatState::Idle)?);
        transition.run.state = RunState::Waiting;
        self.commit(snapshot, transition).await
    }

    async fn fail_keyed_turn(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
        reason: &str,
    ) -> Result<(), RunnerError> {
        let mut transition = empty_transition(snapshot);
        let mut failed = current.clone();
        failed.state = NodeState::Failed;
        failed.outcome = Some(reason.to_owned());
        set_agent_summary(&mut transition.run, current, Some(reason));
        transition.executions.push(failed);
        transition
            .chats
            .push(stored_chat(snapshot, current, node, ChatState::Error)?);
        transition.run.state = RunState::Waiting;
        self.commit(snapshot, transition).await
    }

    async fn recover_failed_turn(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
    ) -> Result<(), RunnerError> {
        let chat = ChatId(
            current
                .chat
                .as_ref()
                .ok_or_else(|| RunnerError::Workflow("failed execution missing chat".into()))?
                .chat_id
                .clone(),
        );
        let command = current
            .command_id
            .as_deref()
            .ok_or_else(|| RunnerError::Workflow("failed execution missing command".into()))?;
        let mut continued_message = None;
        if current.state == NodeState::Stopped {
            let message = execution_message_id(current, command);
            let Some(entries) = self.transcript_entries(&chat).await? else { return Ok(()); };
            let Some(index) = entries.iter().position(|entry| entry.id == message && entry.role == mast_doc::MessageRole::User) else { return Ok(()); };
            continued_message = entries[index + 1..].iter().find(|entry| entry.role == mast_doc::MessageRole::User).map(|entry| entry.id.clone());
            if continued_message.is_none() { return Ok(()); }
        }
        let Some(session) = self
            .runtime
            .session(&chat)
            .await
            .map_err(|e| RunnerError::Runtime(e.to_string()))?
        else {
            return Ok(());
        };
        let mut resumed = matches!(
            session.status,
            mast_proto::SessionStatus::Working | mast_proto::SessionStatus::AwaitingInput
        );
        if !resumed && session.status == mast_proto::SessionStatus::Idle {
            if let Some(entries) = self.transcript_entries(&chat).await? {
                let message = continued_message.clone().unwrap_or_else(|| execution_message_id(current, command));
                resumed = completed_turn(&entries, &message).is_some_and(|(assistant, _)| {
                    session.last_completed_turn.as_deref() == Some(assistant.as_str())
                });
            }
        }
        if resumed {
            let mut transition = empty_transition(snapshot);
            let mut next = current.clone();
            next.state = NodeState::Running;
            next.outcome = continued_message.map(|id| format!("continued-message:{id}"));
            set_agent_summary(&mut transition.run, current, None);
            transition.executions.push(next);
            transition.run.state = RunState::Running;
            transition
                .chats
                .push(stored_chat(snapshot, current, node, ChatState::Working)?);
            return self.commit(snapshot, transition).await;
        }
        Ok(())
    }

    async fn turn_transcript(
        &self,
        chat_id: &ChatId,
        message_id: &str,
    ) -> Result<Option<(String, String)>, RunnerError> {
        let mut watch = self
            .runtime
            .watch_transcript(chat_id)
            .await
            .map_err(|e| RunnerError::Runtime(e.to_string()))?;
        let mut entries = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(500);
        while let Ok(Some(value)) = tokio::time::timeout_at(deadline, watch.recv()).await {
            let update: mast_doc::TranscriptUpdate =
                serde_json::from_value(value).map_err(|e| RunnerError::Runtime(e.to_string()))?;
            mast_doc::apply_transcript_frame(&mut entries, update.frame)
                .map_err(|e| RunnerError::Runtime(e.to_string()))?;
            if let Some(turn) = completed_turn(&entries, message_id) {
                return Ok(Some(turn));
            }
        }
        Ok(None)
    }

    async fn complete_review(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
        result: Option<&str>,
    ) -> Result<(), RunnerError> {
        let reviewer = node
            .reviewer
            .as_ref()
            .ok_or_else(|| RunnerError::Workflow("reviewer is missing".into()))?;
        let outcome = if reviewer.kind == "agent" {
            selected_outcome(node, result)
        } else {
            None
        };
        let mut transition = if let Some(outcome) = &outcome {
            complete(snapshot, current, outcome)?
        } else {
            let mut transition = empty_transition(snapshot);
            let mut waiting = current.clone();
            waiting.state = NodeState::Waiting;
            waiting.deadline_ms = node
                .timeout
                .as_ref()
                .map(|timeout| {
                    let duration = duration_ms(&timeout.after).ok_or_else(|| {
                        RunnerError::Workflow(format!("invalid timeout {}", timeout.after))
                    })?;
                    chrono::Utc::now()
                        .timestamp_millis()
                        .checked_add(duration)
                        .ok_or_else(|| RunnerError::Workflow("timeout overflow".into()))
                })
                .transpose()?;
            transition.executions.push(waiting);
            let mut ask = make_ask(snapshot, current, node, false);
            ask.round = Some(current.visit + 1);
            transition.run.panels.push(RunPanel::Gate {
                id: stable_id(&["panel-review", &current.id]),
                node_id: current.node_id.clone(),
                ask_id: ask.id.clone(),
                title: ask.title.clone(),
                detail: ask.detail.clone(),
            });
            transition.asks.push(ask);
            transition.run.state = RunState::Waiting;
            transition
        };
        let review_id = stable_id(&["review", &current.id]);
        transition.reviews.push(Review {
            id: review_id.clone(),
            project_id: snapshot.run.project_id.clone(),
            ticket_id: snapshot.run.ticket_id.clone(),
            state: if outcome.is_some() {
                "completed".into()
            } else {
                "pending".into()
            },
            title: node.title.clone(),
            comments: vec![],
            drafts: vec![],
            round: current.visit + 1,
            post: None,
            reviewer: Some(ReviewerRef {
                kind: if reviewer.kind == "human" {
                    ReviewerKind::Human
                } else {
                    ReviewerKind::Agent
                },
                chat_id: current.chat.as_ref().map(|chat| chat.chat_id.clone()),
                role: reviewer.skill.clone(),
            }),
        });
        if node
            .inputs
            .as_ref()
            .is_some_and(|inputs| inputs.iter().any(|input| input == "diff"))
        {
            let checkout = snapshot.run.checkout.as_ref().ok_or_else(|| {
                RunnerError::Workflow("review diff requires a ticket checkout".into())
            })?;
            let base = checkout.base_commit.as_deref().ok_or_else(|| {
                RunnerError::Workflow("review checkout has no base commit".into())
            })?;
            let (content, details) = evidence::diff(std::path::Path::new(&checkout.path), base)
                .map_err(RunnerError::Workflow)?;
            transition.evidence.push(Evidence {
                id: stable_id(&["review-diff", &current.id]),
                project_id: snapshot.run.project_id.clone(),
                ticket_id: snapshot.run.ticket_id.clone(),
                kind: "diff".into(),
                title: "Ticket diff".into(),
                content,
                details: Some(details),
            });
        }
        if let Some(result) = result {
            transition.evidence.push(Evidence {
                id: stable_id(&["review-findings", &current.id]),
                project_id: snapshot.run.project_id.clone(),
                ticket_id: snapshot.run.ticket_id.clone(),
                kind: "findings".into(),
                title: "Review findings".into(),
                content: result.into(),
                details: Some(evidence::findings(result, &review_id)),
            });
            let mut chat = stored_chat(
                snapshot,
                current,
                node,
                if outcome.is_some() {
                    ChatState::Idle
                } else {
                    ChatState::Needs
                },
            )?;
            if let Some(ask) = transition.asks.last() {
                chat.waiting_on_ask_id = Some(ask.id.clone());
            }
            transition.chats.push(chat);
        }
        self.commit(snapshot, transition).await
    }

    async fn gate(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
    ) -> Result<(), RunnerError> {
        if current.state == NodeState::Planned {
            if node.kind == "review" {
                return self.complete_review(snapshot, current, node, None).await;
            }
            let mut transition = empty_transition(snapshot);
            let mut waiting = current.clone();
            waiting.state = NodeState::Waiting;
            if let Some(timeout) = &node.timeout {
                let duration = duration_ms(&timeout.after).ok_or_else(|| {
                    RunnerError::Workflow(format!("invalid timeout {}", timeout.after))
                })?;
                waiting.deadline_ms = Some(
                    chrono::Utc::now()
                        .timestamp_millis()
                        .checked_add(duration)
                        .ok_or_else(|| RunnerError::Workflow("timeout overflow".into()))?,
                );
            }
            transition.executions.push(waiting);
            let mut ask = make_ask(snapshot, current, node, false);
            ask.proposed_tickets = snapshot.executions.iter()
                .filter(|previous| previous.state == NodeState::Completed && previous.proposed_tickets.is_some())
                .filter(|previous| snapshot.definition.definition.edges.iter().any(|edge| edge.from == previous.node_id && edge.to == current.node_id && previous.outcome.as_deref() == Some(edge.on.as_str())))
                .max_by_key(|previous| previous.visit)
                .and_then(|previous| previous.proposed_tickets.clone());
            ask.proposal_turn_id = snapshot.executions.iter()
                .filter(|previous| previous.state == NodeState::Completed && previous.proposed_tickets.is_some())
                .filter(|previous| snapshot.definition.definition.edges.iter().any(|edge| edge.from == previous.node_id && edge.to == current.node_id && previous.outcome.as_deref() == Some(edge.on.as_str())))
                .max_by_key(|previous| previous.visit)
                .and_then(|previous| previous.proposal_turn_id.clone());
            ask.proposal_error = snapshot.executions.iter()
                .filter(|previous| previous.state == NodeState::Completed && previous.proposed_tickets.is_some())
                .filter(|previous| snapshot.definition.definition.edges.iter().any(|edge| edge.from == previous.node_id && edge.to == current.node_id && previous.outcome.as_deref() == Some(edge.on.as_str())))
                .max_by_key(|previous| previous.visit)
                .and_then(|previous| previous.proposal_error.clone());
            if ask.proposed_tickets.is_none()
                && snapshot.executions.iter().any(|previous| {
                    previous.state == NodeState::Completed
                        && snapshot.definition.definition.nodes.get(&previous.node_id).is_some_and(|node| node.chat_key.as_deref() == Some("planner"))
                        && snapshot.definition.definition.edges.iter().any(|edge| edge.from == previous.node_id && edge.to == current.node_id && previous.outcome.as_deref() == Some(edge.on.as_str()))
                })
                && snapshot.definition.definition.edges.iter().any(|edge| edge.from == current.node_id && snapshot.definition.definition.nodes.get(&edge.to).is_some_and(|node| node.kind == "fanout"))
            {
                ask.category = Some("existingTickets".into());
                ask.proposal_turn_id = snapshot.executions.iter()
                    .filter(|previous| previous.state == NodeState::Completed
                        && snapshot.definition.definition.nodes.get(&previous.node_id).is_some_and(|node| node.chat_key.as_deref() == Some("planner"))
                        && snapshot.definition.definition.edges.iter().any(|edge| edge.from == previous.node_id && edge.to == current.node_id && previous.outcome.as_deref() == Some(edge.on.as_str())))
                    .max_by_key(|previous| previous.visit)
                    .and_then(|previous| previous.proposal_turn_id.clone());
            }
            transition.asks.push(ask);
            if let Some(ask) = transition.asks.last() {
                transition.run.panels.push(RunPanel::Gate {
                    id: stable_id(&["panel", &current.id]),
                    node_id: current.node_id.clone(),
                    ask_id: ask.id.clone(),
                    title: ask.title.clone(),
                    detail: ask.detail.clone(),
                });
            }
            transition.run.state = RunState::Waiting;
            return self.commit(snapshot, transition).await;
        }
        let ask_id = make_ask(snapshot, current, node, false).id;
        if let Some(ask) = snapshot.asks.iter().find(|ask| ask.id == ask_id && ask.resolution.is_none() && (ask.proposed_tickets.is_some() || ask.category.as_deref() == Some("existingTickets"))) {
            if ask.plan_feedback.is_none()
                && ask.proposed_tickets.as_ref().is_some_and(Vec::is_empty)
                && ask.proposal_error.as_deref().is_some_and(mast_next_core::ticket_proposal::is_missing_proposal)
                && snapshot.tickets.iter().any(|ticket| ticket.status != TicketStatus::Done)
            {
                let op = stable_id(&["use-existing-plan-tickets", &ask.id, &snapshot.run.generation.to_string()]);
                return self.store.use_existing_plan_tickets(&op, &ask.id, snapshot.run.generation).await.map_err(RunnerError::Store);
            }
            return self.refresh_plan_proposal(snapshot, ask).await;
        }
        self.resolve_ask(snapshot, current, node, false).await
    }

    async fn refresh_plan_proposal(
        &self,
        snapshot: &RunnerSnapshot,
        ask: &Ask,
    ) -> Result<(), RunnerError> {
        let Some(planner) = snapshot
            .chat_sessions
            .iter()
            .find(|session| session.chat_key == "planner" && !session.ended)
        else {
            return Ok(());
        };
        let chat = ChatId(planner.chat_id.clone());
        let Ok(Some(session)) = self.runtime.session(&chat).await else {
            return Ok(());
        };
        if ask.plan_feedback.is_none() && session.last_completed_turn == ask.proposal_turn_id {
            return Ok(());
        }
        let Ok(Some(entries)) = self.transcript_entries(&chat).await else {
            return Ok(());
        };
        let completed = if let Some(feedback) = &ask.plan_feedback {
            let message_id = stable_id(&["plan-feedback", &ask.id, &feedback.id]);
            let note = format!(
                "Michael {} the plan. Note: {}\nRevise the plan and return JSON with outcome plan_ready and tickets containing key, title, description and dependsOn.",
                if feedback.action == "reject" {
                    "rejected"
                } else {
                    "requested changes to"
                },
                feedback.note
            );
            let _ = self
                .runtime
                .queue_message_with_id(&chat, &message_id, &note)
                .await;
            let start = entries.iter().position(|entry| {
                entry.id == message_id && entry.role == mast_doc::MessageRole::User
            });
            start.and_then(|start| {
                session.last_completed_turn.as_deref().and_then(|turn| {
                    let entry = entries.iter().skip(start + 1).find(|entry| {
                        entry.id == turn
                            && entry.role == mast_doc::MessageRole::Assistant
                            && entry.status == Some(mast_doc::MessageStatus::Complete)
                    })?;
                    let text = entry
                        .parts
                        .iter()
                        .filter_map(|part| match part {
                            mast_doc::MessagePart::Text { text, .. } => Some(text.as_str()),
                            _ => None,
                        })
                        .collect::<String>();
                    Some((entry.id.clone(), text))
                })
            })
        } else {
            session
                .last_completed_turn
                .as_deref()
                .filter(|turn| Some(*turn) != ask.proposal_turn_id.as_deref())
                .and_then(|turn| {
                    let entry = entries.iter().find(|entry| {
                        entry.id == turn
                            && entry.role == mast_doc::MessageRole::Assistant
                            && entry.status == Some(mast_doc::MessageStatus::Complete)
                    })?;
                    let text = entry
                        .parts
                        .iter()
                        .filter_map(|part| match part {
                            mast_doc::MessagePart::Text { text, .. } => Some(text.as_str()),
                            _ => None,
                        })
                        .collect::<String>();
                    let value = response_object(&text)?;
                    (value.get("outcome").and_then(|outcome| outcome.as_str())
                        == Some("plan_ready"))
                    .then(|| (entry.id.clone(), text))
                })
        };
        let Some((turn, text)) = completed else {
            return Ok(());
        };
        if session.last_completed_turn.as_deref() != Some(turn.as_str()) {
            return Ok(());
        }
        let parsed = response_object(&text)
            .and_then(|value| {
                (value.get("outcome").and_then(|outcome| outcome.as_str()) == Some("plan_ready"))
                    .then_some(value)
            })
            .ok_or_else(|| "The planner response must declare outcome plan_ready.".to_owned())
            .and_then(|value| mast_next_core::ticket_proposal::parse_ticket_proposal(&value.to_string()));
        let (tickets, error) = match parsed {
            Ok(tickets) => (Some(tickets), None),
            Err(error) => (None, Some(error)),
        };
        self.store
            .revise_plan_proposal(
                &stable_id(&["revise-plan-proposal", &ask.id, &turn]),
                &ask.id,
                snapshot.run.generation,
                ask.proposal_turn_id.clone(),
                ask.plan_feedback
                    .as_ref()
                    .map(|feedback| feedback.id.clone()),
                turn,
                tickets,
                error,
            )
            .await
            .map_err(RunnerError::Store)
    }

    async fn resolve_ask(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
        outcome_question: bool,
    ) -> Result<(), RunnerError> {
        let ask_id = make_ask(snapshot, current, node, outcome_question).id;
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.id == ask_id)
            .ok_or_else(|| RunnerError::Workflow("waiting execution has no ask".into()))?;
        if let Some(answer) = &ask.resolution {
            let outcome = if outcomes(node).len() == 1 {
                &outcomes(node)[0]
            } else {
                &answer.key
            };
            let mut transition = if outcome_question {
                let turn = if let Some(chat) = current.chat.as_ref().filter(|_| node.chat_key.as_deref() == Some("planner")) {
                    self.runtime.session(&ChatId(chat.chat_id.clone())).await.ok().flatten().and_then(|session| session.last_completed_turn)
                } else { None };
                complete_agent_result(snapshot, current, node, outcome, None, turn.as_deref())?.0
            } else {
                complete(snapshot, current, outcome)?
            };
            if outcome_question {
                transition
                    .chats
                    .push(stored_chat(snapshot, current, node, ChatState::Idle)?);
            }
            return self.commit(snapshot, transition).await;
        }
        if let (Some(deadline), Some(timeout)) = (current.deadline_ms, node.timeout.as_ref()) {
            if chrono::Utc::now().timestamp_millis() >= deadline {
                let mut transition = complete(snapshot, current, &timeout.outcome)?;
                update_ticket(snapshot, &mut transition);
                let op = stable_id(&["expire", &snapshot.run.id, &current.id]);
                self.store
                    .expire_ask(&op, &ask_id, snapshot.run.generation, transition)
                    .await
                    .map_err(RunnerError::Store)?;
            }
        }
        Ok(())
    }

    async fn fanout(
        &self,
        snapshot: &RunnerSnapshot,
        current: &NodeExecution,
        node: &Node,
    ) -> Result<Advance, RunnerError> {
        let approved = snapshot.executions.iter()
            .filter(|execution| execution.state == NodeState::Completed && execution.outcome.as_deref() == Some("approved"))
            .filter(|execution| snapshot.definition.definition.edges.iter().any(|edge| edge.from == execution.node_id && edge.to == current.node_id && edge.on == "approved"))
            .max_by_key(|execution| execution.visit)
            .and_then(|execution| snapshot.asks.iter().find(|ask| ask.id == stable_id(&["ask", &execution.id, "gate"])));
        let approved_ids = approved.and_then(|ask| ask.proposed_tickets.as_ref().map(|proposed| proposed.iter().map(|ticket| mast_next_core::ticket_proposal::plan_ticket_id(&ask.id, &ticket.key)).collect::<HashSet<_>>()));
        let existing_only = approved.is_some_and(|ask| ask.category.as_deref() == Some("existingTickets"));
        let tickets: Vec<_> = snapshot.tickets.iter().filter(|ticket| approved_ids.as_ref().is_none_or(|ids| ids.contains(&ticket.id)) && (!existing_only || ticket.status != TicketStatus::Done)).collect();
        let entry = node
            .body
            .as_ref()
            .ok_or_else(|| RunnerError::Workflow("fan-out missing body entry".into()))?
            .entry
            .clone();
        if current.state == NodeState::Planned {
            let mut transition = empty_transition(snapshot);
            let mut waiting = current.clone();
            waiting.state = NodeState::Waiting;
            waiting.child_run_ids = tickets
                .iter()
                .map(|ticket| stable_id(&["child", &current.id, &ticket.id]))
                .collect();
            transition.executions.push(waiting);
            transition.run.state = RunState::Waiting;
            self.commit(snapshot, transition).await?;
            return Ok(Advance::Continue(vec![]));
        }
        let completed: HashSet<&str> = snapshot
            .child_runs
            .iter()
            .filter(|run| current.child_run_ids.contains(&run.id))
            .filter(|run| matches!(run.state, RunState::Completed | RunState::Done))
            .filter_map(|run| run.ticket_id.as_deref())
            .collect();
        let active = snapshot
            .child_runs
            .iter()
            .filter(|run| {
                current.child_run_ids.contains(&run.id)
                    && !matches!(
                        run.state,
                        RunState::Completed | RunState::Done | RunState::Failed | RunState::Stopped
                    )
            })
            .count();
        let states = current.child_run_ids.iter().map(|id| {
            snapshot.child_runs.iter().find(|run| &run.id == id).map(|run| run.state)
        });
        if let Some(partial) = fanout_finished(states) {
            let outcome = outcomes(node)
                .get(if partial { 1 } else { 0 })
                .ok_or_else(|| RunnerError::Workflow("fan-out missing outcome".into()))?;
            self.commit(snapshot, complete(snapshot, current, outcome)?)
                .await?;
            return Ok(Advance::Continue(vec![]));
        }
        let slots = node.concurrency.unwrap_or(1).max(1) as usize;
        let mut transition = empty_transition(snapshot);
        for ticket in tickets {
            if transition.child_runs.len() + active >= slots {
                break;
            }
            let child_id = stable_id(&["child", &current.id, &ticket.id]);
            if !current.child_run_ids.contains(&child_id)
                || snapshot.child_runs.iter().any(|run| run.id == child_id)
            {
                continue;
            }
            let failed_prerequisite = snapshot.dependencies.iter()
                .filter(|dependency| dependency.ticket_id == ticket.id)
                .find_map(|dependency| {
                    let prerequisite = snapshot.tickets.iter().find(|item| item.id == dependency.depends_on_ticket_id)?;
                    let child = snapshot.child_runs.iter().find(|run| current.child_run_ids.contains(&run.id) && run.ticket_id.as_deref() == Some(prerequisite.id.as_str()))?;
                    matches!(child.state, RunState::Failed | RunState::Stopped).then_some(prerequisite)
                });
            if failed_prerequisite.is_none() && snapshot.dependencies.iter().any(|dependency| {
                dependency.ticket_id == ticket.id
                    && !completed.contains(dependency.depends_on_ticket_id.as_str())
            }) {
                continue;
            }
            let mut child = snapshot.run.clone();
            child.id = child_id;
            child.ticket_id = Some(ticket.id.clone());
            child.task = None;
            child.parent_run_id = Some(snapshot.run.id.clone());
            child.parent_execution_id = Some(current.id.clone());
            child.current_node = Some(entry.clone());
            child.state = if failed_prerequisite.is_some() { RunState::Stopped } else { RunState::Running };
            if let Some(prerequisite) = failed_prerequisite {
                let mut skipped = ticket.clone();
                skipped.status = TicketStatus::Skipped;
                skipped.skip_reason = Some(format!("{} failed", prerequisite.title));
                skipped.node_id = Some(entry.clone());
                skipped.updated_at = chrono::Utc::now().to_rfc3339();
                transition.tickets.push(skipped);
            }
            child.generation = 0;
            child.loop_counts = BTreeMap::new();
            child.checkout = None;
            child.started_at = None;
            child.elapsed_ms = None;
            child.panels.clear();
            transition.child_runs.push(child);
        }
        let children: Vec<String> = transition
            .child_runs
            .iter()
            .map(|run| run.id.clone())
            .collect();
        if children.is_empty() && active == 0 {
            return Err(RunnerError::Workflow(
                "fan-out dependencies cannot make progress".into(),
            ));
        }
        if !children.is_empty() {
            self.commit(snapshot, transition).await?;
        }
        Ok(Advance::Continue(children))
    }
}

// None means at least one child has yet to finish. Otherwise the boolean selects partial.
fn fanout_finished(states: impl Iterator<Item = Option<RunState>>) -> Option<bool> {
    let mut partial = false;
    for state in states {
        match state {
            Some(RunState::Completed | RunState::Done) => {},
            Some(RunState::Failed | RunState::Stopped) => partial = true,
            _ => return None,
        }
    }
    Some(partial)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Advance {
    Continue(Vec<String>),
    Finished,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::CoreStore;
    use async_trait::async_trait;
    use mast_next_core::{AskResolution, Project, Store, Workflow, WorkflowVersion};
    use mast_next_runtime::runtime::{RuntimeError, RuntimeEvent, SendOutcome};
    use mast_proto::{Chat, ChatConfig, Session};
    use std::collections::{HashMap, HashSet};
    use tokio::sync::mpsc;

    #[test]
    fn choose_gate_uses_named_options_for_the_ask() {
        let definition = mast_workflow::parse_definition(r#"{"version":1,"name":"choices","title":"Choices","trigger":{"kind":"manual"},"start":"gate","nodes":{"gate":{"kind":"gate","title":"Pick","tp":"choose","ask":{"kind":"choose","text":"Pick one","options":[{"id":"red","label":"Red"},{"id":"blue","label":"Blue"}]},"outcomes":["red","blue"]},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"gate","on":"red","to":"done"},{"from":"gate","on":"blue","to":"done"}]}"#).unwrap();
        let node = &definition.nodes["gate"];
        assert_eq!(ask_choices(node, false), vec![("red".into(), "Red".into()), ("blue".into(), "Blue".into())]);
    }

    #[test]
    fn fanout_joins_after_all_children_complete() {
        assert_eq!(fanout_finished([Some(RunState::Completed), Some(RunState::Done)].into_iter()), Some(false));
        assert_eq!(fanout_finished([Some(RunState::Completed), None].into_iter()), None);
    }

    #[test]
    fn fanout_waits_for_other_children_before_partial() {
        for failed in [RunState::Failed, RunState::Stopped] {
            assert_eq!(fanout_finished([Some(failed), Some(RunState::Running)].into_iter()), None);
            assert_eq!(fanout_finished([Some(failed), Some(RunState::Completed)].into_iter()), Some(true));
        }
    }

    struct MeteredStore {
        inner: Arc<CoreStore>,
        snapshots: std::sync::atomic::AtomicUsize,
        snapshot_ids: Mutex<HashSet<String>>,
        transition_total_ns: std::sync::atomic::AtomicU64,
        transition_samples: Mutex<Vec<u64>>,
    }
    #[async_trait]
    impl RunnerStore for MeteredStore {
        async fn use_existing_plan_tickets(&self, op: &str, id: &str, generation: u64) -> Result<(), String> {
            self.inner.use_existing_plan_tickets(op, id, generation).await
        }
        async fn revise_plan_proposal(&self, op: &str, id: &str, generation: u64, expected_turn: Option<String>, expected_feedback: Option<String>, turn: String, tickets: Option<Vec<mast_next_core::ticket_proposal::ProposedTicket>>, error: Option<String>) -> Result<(), String> {
            self.inner.revise_plan_proposal(op, id, generation, expected_turn, expected_feedback, turn, tickets, error).await
        }
        async fn project_snapshot(
            &self,
            id: &str,
        ) -> Result<mast_next_core::ProjectSnapshot, String> {
            self.inner.project_snapshot(id).await
        }
        async fn snapshot(&self, id: &str) -> Result<RunnerSnapshot, String> {
            self.snapshots
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.snapshot_ids.lock().unwrap().insert(id.to_owned());
            self.inner.snapshot(id).await
        }
        async fn subscribe_runs(
            &self,
        ) -> Result<mpsc::Receiver<mast_next_core::RunChange>, String> {
            self.inner.subscribe_runs().await
        }
        async fn resumable_runs(&self) -> Result<Vec<Run>, String> {
            self.inner.resumable_runs().await
        }
        async fn start_run(&self, op: &str, run: Run) -> Result<(), String> {
            self.inner.start_run(op, run).await
        }
        async fn put_chat_session(
            &self,
            op: &str,
            session: mast_next_core::ChatSession,
        ) -> Result<(), String> {
            self.inner.put_chat_session(op, session).await
        }
        async fn file_plan_change(
            &self,
            op: &str,
            change: mast_next_core::PlanChange,
        ) -> Result<(), String> {
            self.inner.file_plan_change(op, change).await
        }
        async fn route_plan_change(&self, op: &str, change_id: &str) -> Result<(), String> {
            self.inner.route_plan_change(op, change_id).await
        }
        async fn resolve_plan_change(
            &self,
            op: &str,
            change_id: &str,
            response: &str,
        ) -> Result<(), String> {
            self.inner
                .resolve_plan_change(op, change_id, response)
                .await
        }
        async fn hold_ticket(&self, op: &str, ticket_id: &str, reason: &str) -> Result<(), String> {
            self.inner.hold_ticket(op, ticket_id, reason).await
        }
        async fn resume_ticket(&self, op: &str, ticket_id: &str) -> Result<(), String> {
            self.inner.resume_ticket(op, ticket_id).await
        }
        async fn flag_ticket(
            &self,
            op: &str,
            ticket_id: &str,
            flag: &str,
            text: &str,
        ) -> Result<(), String> {
            self.inner.flag_ticket(op, ticket_id, flag, text).await
        }
        async fn ticket_notices(
            &self,
            ticket_id: &str,
        ) -> Result<Vec<mast_next_core::TicketNotice>, String> {
            self.inner.ticket_notices(ticket_id).await
        }
        async fn claim_ticket_notices(
            &self,
            op: &str,
            ticket_id: &str,
            command_id: &str,
        ) -> Result<(), String> {
            self.inner
                .claim_ticket_notices(op, ticket_id, command_id)
                .await
        }
        async fn mark_ticket_notice_delivered(
            &self,
            op: &str,
            notice_id: &str,
            command_id: &str,
        ) -> Result<(), String> {
            self.inner
                .mark_ticket_notice_delivered(op, notice_id, command_id)
                .await
        }
        async fn reassign_ticket_notices(
            &self,
            op: &str,
            ticket_id: &str,
            previous: &str,
            next: &str,
        ) -> Result<(), String> {
            self.inner
                .reassign_ticket_notices(op, ticket_id, previous, next)
                .await
        }
        async fn hold_notice(
            &self,
            ticket_id: &str,
        ) -> Result<Option<mast_next_core::HoldNotice>, String> {
            self.inner.hold_notice(ticket_id).await
        }
        async fn mark_hold_notice_delivered(
            &self,
            op: &str,
            ticket_id: &str,
            resumed_at: &str,
            command_id: &str,
        ) -> Result<(), String> {
            self.inner
                .mark_hold_notice_delivered(op, ticket_id, resumed_at, command_id)
                .await
        }
        async fn transition(
            &self,
            op: &str,
            generation: u64,
            transition: RunnerTransition,
        ) -> Result<TransitionResult, String> {
            let start = std::time::Instant::now();
            let result = self.inner.transition(op, generation, transition).await;
            let elapsed = start.elapsed().as_nanos() as u64;
            self.transition_total_ns
                .fetch_add(elapsed, std::sync::atomic::Ordering::Relaxed);
            self.transition_samples.lock().unwrap().push(elapsed);
            result
        }
        async fn end_sessions_and_transition(
            &self,
            op: &str,
            generation: u64,
            transition: RunnerTransition,
            chat_keys: Vec<String>,
        ) -> Result<TransitionResult, String> {
            self.inner
                .end_sessions_and_transition(op, generation, transition, chat_keys)
                .await
        }
        async fn expire_ask(
            &self,
            op: &str,
            id: &str,
            generation: u64,
            transition: RunnerTransition,
        ) -> Result<TransitionResult, String> {
            self.inner.expire_ask(op, id, generation, transition).await
        }
    }

    #[cfg(unix)]
    fn process_cpu_time() -> Duration {
        let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
        assert_eq!(
            unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) },
            0
        );
        let usage = unsafe { usage.assume_init() };
        let micros = |time: libc::timeval| time.tv_sec as u64 * 1_000_000 + time.tv_usec as u64;
        Duration::from_micros(micros(usage.ru_utime) + micros(usage.ru_stime))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn five_waiting_fixture_runs_do_not_poll_and_wake_on_answer() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        initialize_repository(directory.path());
        let mut core = Store::open(directory.path()).unwrap();
        let definition = mast_workflow::parse_definition(include_str!(
            "../../workflow/tests/fixtures/cofactr-project.json"
        ))
        .unwrap();
        let project: Project = serde_json::from_value(
            serde_json::json!({"id":"project","name":"Fixture","workflowId":"workflow"}),
        )
        .unwrap();
        core.create_project(
            "project",
            project,
            Workflow {
                id: "workflow".into(),
                name: "Cofactr".into(),
            },
            WorkflowVersion {
                id: "version".into(),
                workflow_id: "workflow".into(),
                definition,
                layout: None,
            },
        )
        .unwrap();
        for index in 0..4 {
            let ticket = serde_json::from_value(serde_json::json!({"id":format!("ticket-{index}"),"projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
            core.add_ticket(&format!("ticket-{index}"), ticket, vec![])
                .unwrap();
        }
        let run: Run = serde_json::from_value(serde_json::json!({"id":"root","projectId":"project","workflowVersionId":"version","title":"Fixture run","state":"running","currentNode":"tickets","cwd":directory.path()})).unwrap();
        core.start_run("start", run).unwrap();
        let core = Arc::new(CoreStore::new(core));
        let meter = Arc::new(MeteredStore {
            inner: core.clone(),
            snapshots: std::sync::atomic::AtomicUsize::new(0),
            snapshot_ids: Mutex::new(HashSet::new()),
            transition_total_ns: std::sync::atomic::AtomicU64::new(0),
            transition_samples: Mutex::new(Vec::new()),
        });
        let runner = Runner::new(meter.clone(), Arc::new(FakeRuntime::default()));
        runner.resume_all().await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let project = core.0.lock().unwrap().project_snapshot("project").unwrap();
                if project.runs.len() == 5
                    && project
                        .runs
                        .iter()
                        .all(|run| run.state == RunState::Waiting)
                    && project
                        .asks
                        .iter()
                        .filter(|ask| ask.resolution.is_none())
                        .count()
                        == 4
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let before = meter.snapshots.load(Ordering::SeqCst);
        let cpu = process_cpu_time();
        let wall = std::time::Instant::now();
        let seconds = std::env::var("MAST_NEXT_IDLE_MEASURE_SECONDS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|value| (1..=120).contains(value))
            .unwrap_or(2);
        tokio::time::sleep(Duration::from_secs(seconds)).await;
        let cpu = process_cpu_time().saturating_sub(cpu);
        let elapsed = wall.elapsed();
        let after = meter.snapshots.load(Ordering::SeqCst);
        println!(
            "Cofactr fixture (one fan-out, four gated tickets): cpu={cpu:?}, wall={elapsed:?}, cpu_percent={:.3}, snapshots={}",
            100.0 * cpu.as_secs_f64() / elapsed.as_secs_f64(),
            after - before
        );
        if seconds < 30 {
            assert_eq!(after, before, "waiting runs must not poll the store");
        } else {
            assert!(
                after - before <= 10 * (seconds / 30 + 1) as usize,
                "only the slow safety sweep may read waiting runs"
            );
        }
        let ask = core
            .0
            .lock()
            .unwrap()
            .project_snapshot("project")
            .unwrap()
            .asks[0]
            .clone();
        let choice = ask.options[0].clone();
        core.0
            .lock()
            .unwrap()
            .resolve_ask(
                "answer",
                &ask.id,
                AskResolution {
                    key: choice.key,
                    label: choice.label,
                    by: "test".into(),
                },
            )
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let run = core
                    .0
                    .lock()
                    .unwrap()
                    .runner_snapshot(ask.run_id.as_deref().unwrap())
                    .unwrap()
                    .run;
                if run.current_node.as_deref() != Some("ask-pr") {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("answer should wake the runner");
    }

    #[derive(Default)]
    struct FakeRuntime {
        commands: Mutex<HashSet<String>>,
        events: Mutex<HashMap<String, Vec<RuntimeEvent>>>,
        watchers: Mutex<HashMap<String, Vec<mpsc::Sender<Result<RuntimeEvent, RuntimeError>>>>>,
        configs: Mutex<HashMap<String, ChatConfig>>,
        chats: Mutex<HashMap<String, Chat>>,
        chat_watchers: Mutex<Vec<mpsc::Sender<Vec<Chat>>>>,
        dispatches: Mutex<Vec<(String, String, bool)>>,
        command_total_ns: std::sync::atomic::AtomicU64,
        requests: Mutex<HashMap<String, serde_json::Value>>,
        retries: std::sync::atomic::AtomicUsize,
        command_status_override: std::sync::atomic::AtomicU8,
        status_watchers: Mutex<Vec<mpsc::Sender<Result<CommandStatus, RuntimeError>>>>,
        defer_done: std::sync::atomic::AtomicBool,
        deferred_events: Mutex<HashMap<String, RuntimeEvent>>,
        require_chat_for_watch: std::sync::atomic::AtomicBool,
        missing_watch_attempts: std::sync::atomic::AtomicUsize,
        closed_event_streams: std::sync::atomic::AtomicUsize,
        pause_chat_creation: std::sync::atomic::AtomicBool,
        creation_started: tokio::sync::Notify,
        creation_release: tokio::sync::Notify,
        pause_submission: std::sync::atomic::AtomicBool,
        submission_started: tokio::sync::Notify,
        submission_release: tokio::sync::Notify,
        lost_send_reply: std::sync::atomic::AtomicBool,
        invalid_result: std::sync::atomic::AtomicBool,
        review_result: Mutex<Option<String>>,
        message_ids: Mutex<HashMap<String, String>>,
        message_history: Mutex<HashMap<String, Vec<String>>>,
        transcript_results: Mutex<HashMap<String, String>>,
        turn_error: Mutex<Option<String>>,
        session_override: Mutex<Option<mast_proto::SessionStatus>>,
        later_user: std::sync::atomic::AtomicBool,
        suppress_completion_marker: std::sync::atomic::AtomicBool,
        suppress_chat_updates: std::sync::atomic::AtomicBool,
        session_watch_count: std::sync::atomic::AtomicUsize,
        transcript_watch_count: std::sync::atomic::AtomicUsize,
    }
    #[async_trait]
    impl Runtime for FakeRuntime {
        async fn shutdown(&self) {}
        async fn retry_errored_turn(&self, _: &ChatId, _: &str) -> Result<bool, RuntimeError> {
            *self.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Working);
            Ok(true)
        }
        async fn create_chat(
            &self,
            id: &ChatId,
            cwd: PathBuf,
            config: Option<ChatConfig>,
        ) -> Result<(), RuntimeError> {
            if self
                .pause_chat_creation
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                self.creation_started.notify_one();
                self.creation_release.notified().await;
            }
            self.configs.lock().unwrap().insert(
                id.0.clone(),
                config.ok_or_else(|| RuntimeError::Engine("missing chat config".into()))?,
            );
            self.chats.lock().unwrap().entry(id.0.clone()).or_insert_with(|| serde_json::from_value(serde_json::json!({
                "id":id.0,"deviceId":"fake","archived":false,"cwd":cwd.to_string_lossy(),"createdAt":"2026-01-01T00:00:00Z"
            })).unwrap());
            Ok(())
        }
        async fn send_message(
            &self,
            id: &ChatId,
            operation_id: &str,
            request: RunRequest,
            message_id: String,
        ) -> Result<SendOutcome, RuntimeError> {
            self.command(
                id,
                operation_id,
                mast_doc::SessionCommandPayload::Run {
                    request,
                    message_id,
                },
            )
            .await?;
            Ok(SendOutcome::Started)
        }
        async fn queue_message_with_id(
            &self,
            id: &ChatId,
            message_id: &str,
            text: &str,
        ) -> Result<(), RuntimeError> {
            let request: RunRequest = serde_json::from_value(serde_json::json!({"prompt":text,"harness":"mock","model":null,"reasoning":null,"modelOptions":{},"cwd":"/tmp","sandbox":"workspace-write","autoApprove":false,"resume":null})).unwrap();
            self.command(
                id,
                message_id,
                mast_doc::SessionCommandPayload::Run {
                    request,
                    message_id: message_id.to_owned(),
                },
            )
            .await
            .map(|_| ())
        }
        async fn command(
            &self,
            id: &ChatId,
            operation_id: &str,
            command: mast_doc::SessionCommandPayload,
        ) -> Result<String, RuntimeError> {
            let command_started = std::time::Instant::now();
            if self
                .pause_submission
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                self.submission_started.notify_one();
                self.submission_release.notified().await;
            }
            if let mast_doc::SessionCommandPayload::Run {
                request,
                message_id,
            } = &command
            {
                let previous = self
                    .message_ids
                    .lock()
                    .unwrap()
                    .insert(id.0.clone(), message_id.clone());
                if let Some(previous) = previous.filter(|previous| previous != message_id) {
                    let mut histories = self.message_history.lock().unwrap();
                    let history = histories.entry(id.0.clone()).or_default();
                    if !history.contains(&previous) {
                        history.push(previous);
                    }
                }
                let value = serde_json::to_value(request).unwrap();
                let mut requests = self.requests.lock().unwrap();
                if let Some(previous) = requests.get(operation_id) {
                    assert_eq!(
                        previous, &value,
                        "a replay must keep the same worktree command"
                    );
                    self.retries
                        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                } else {
                    requests.insert(operation_id.into(), value);
                }
            }
            if self.commands.lock().unwrap().insert(operation_id.into()) {
                let outcome = match command {
                    mast_doc::SessionCommandPayload::Run { request, .. } => {
                        let mut chats = self.chats.lock().unwrap();
                        let chat = chats.get_mut(&id.0).unwrap();
                        if let Some(spec) = &request.worktree {
                            if chat.cwd.as_deref() == Some(spec.repo_path.as_str()) {
                                let path = format!("{}/.fake-worktrees/{}", spec.repo_path, id.0);
                                std::fs::create_dir_all(
                                    std::path::Path::new(&path).parent().unwrap(),
                                )
                                .unwrap();
                                evidence::git_text(
                                    std::path::Path::new(&spec.repo_path),
                                    &[
                                        "worktree",
                                        "add",
                                        "-b",
                                        spec.branch.as_deref().unwrap(),
                                        &path,
                                        &spec.base,
                                    ],
                                )
                                .unwrap();
                                chat.cwd = Some(path);
                                chat.branch = spec.branch.clone();
                            }
                        }
                        let effective = if request.worktree.is_some() {
                            chat.cwd.clone().unwrap()
                        } else {
                            request.cwd.clone()
                        };
                        self.dispatches.lock().unwrap().push((
                            id.0.clone(),
                            effective,
                            request.worktree.is_some(),
                        ));
                        let rows: Vec<_> = chats.values().cloned().collect();
                        if !self
                            .suppress_chat_updates
                            .load(std::sync::atomic::Ordering::SeqCst)
                        {
                            let mut watchers = self.chat_watchers.lock().unwrap();
                            watchers.retain(|watcher| !watcher.is_closed());
                            for watcher in watchers.iter() {
                                let _ = watcher.try_send(rows.clone());
                            }
                        }
                        request
                            .prompt
                            .rsplit_once("Choose exactly one of: ")
                            .and_then(|(_, choices)| {
                                choices.trim_end_matches('.').split(", ").next()
                            })
                            .unwrap_or("ready")
                            .to_string()
                    }
                    _ => "ready".into(),
                };
                let result = if self
                    .invalid_result
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    None
                } else if let Some(result) = self
                    .review_result
                    .lock()
                    .unwrap()
                    .clone()
                    .filter(|_| outcome == "ready")
                {
                    Some(result)
                } else {
                    Some(serde_json::json!({"outcome":outcome}).to_string())
                };
                let event = RuntimeEvent {
                    sequence: self
                        .events
                        .lock()
                        .unwrap()
                        .get(&id.0)
                        .map_or(1, |events| events.len() as u64 + 1),
                    event: AgentEvent::Done {
                        status: DoneStatus::Completed,
                        result: result.clone(),
                        error: None,
                        session_id: None,
                    },
                };
                if self.defer_done.load(std::sync::atomic::Ordering::SeqCst) {
                    self.deferred_events
                        .lock()
                        .unwrap()
                        .insert(id.0.clone(), event);
                } else {
                    if let Some(text) = result {
                        if let Some(message) = self.message_ids.lock().unwrap().get(&id.0) {
                            self.transcript_results
                                .lock()
                                .unwrap()
                                .insert(message.clone(), text);
                        }
                    }
                    self.events
                        .lock()
                        .unwrap()
                        .entry(id.0.clone())
                        .or_default()
                        .push(event.clone());
                    if let Some(watchers) = self.watchers.lock().unwrap().get(&id.0) {
                        for watcher in watchers {
                            let _ = watcher.try_send(Ok(event.clone()));
                        }
                    }
                }
            }
            self.command_total_ns.fetch_add(
                command_started.elapsed().as_nanos() as u64,
                std::sync::atomic::Ordering::Relaxed,
            );
            if self
                .lost_send_reply
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                Err(RuntimeError::Engine("mock lost reply".into()))
            } else {
                Ok(operation_id.into())
            }
        }
        async fn command_status(
            &self,
            _: &ChatId,
            command: &str,
        ) -> Result<CommandStatus, RuntimeError> {
            if self
                .command_status_override
                .load(std::sync::atomic::Ordering::SeqCst)
                == 0
                && !self.commands.lock().unwrap().contains(command)
            {
                return Err(RuntimeError::Engine("command not found".into()));
            }
            Ok(
                match self
                    .command_status_override
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    1 => CommandStatus::Pending,
                    2 => CommandStatus::Rejected {
                        reason: "mock rejection".into(),
                    },
                    3 => CommandStatus::Expired,
                    _ => CommandStatus::Accepted,
                },
            )
        }
        async fn watch_queue(
            &self,
            _: &ChatId,
        ) -> Result<mpsc::Receiver<serde_json::Value>, RuntimeError> {
            let (tx, rx) = mpsc::channel(1);
            let _ = tx.send(serde_json::json!({"items":[]})).await;
            Ok(rx)
        }
        async fn watch_command_status(
            &self,
            id: &ChatId,
            command: &str,
        ) -> Result<mpsc::Receiver<Result<CommandStatus, RuntimeError>>, RuntimeError> {
            let (tx, rx) = mpsc::channel(1);
            let _ = tx.send(self.command_status(id, command).await).await;
            self.status_watchers.lock().unwrap().push(tx);
            Ok(rx)
        }
        async fn watch_chats(&self) -> Result<mpsc::Receiver<Vec<Chat>>, RuntimeError> {
            let (tx, rx) = mpsc::channel(16);
            let rows = self.chats.lock().unwrap().values().cloned().collect();
            let _ = tx.try_send(rows);
            self.chat_watchers.lock().unwrap().push(tx);
            Ok(rx)
        }
        async fn watch_sessions(&self) -> Result<mpsc::Receiver<Vec<Session>>, RuntimeError> {
            self.session_watch_count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let (tx, rx) = mpsc::channel(1);
            let messages = self.message_ids.lock().unwrap();
            let results = self.transcript_results.lock().unwrap();
            let override_status = *self.session_override.lock().unwrap();
            let later = self.later_user.load(std::sync::atomic::Ordering::SeqCst);
            let no_marker = self
                .suppress_completion_marker
                .load(std::sync::atomic::Ordering::SeqCst);
            let rows = messages.iter().filter(|(_, message)| results.contains_key(*message) || override_status.is_some()).map(|(chat, message)| {
                serde_json::from_value(serde_json::json!({
                    "chatId": chat, "deviceId": "fake", "status": override_status.unwrap_or(mast_proto::SessionStatus::Idle), "updatedAt": "2026-01-01T00:00:00Z",
                    "lastCompletedTurn": if no_marker { None } else if later { Some("later-assistant".to_owned()) } else if results.contains_key(message) { Some(format!("assistant-{message}")) } else { None }
                })).unwrap()
            }).collect();
            let _ = tx.try_send(rows);
            Ok(rx)
        }
        async fn last_completed_turn(&self, id: &ChatId) -> Result<Option<String>, RuntimeError> {
            let message = self.message_ids.lock().unwrap().get(&id.0).cloned();
            Ok(message
                .filter(|message| {
                    self.transcript_results
                        .lock()
                        .unwrap()
                        .contains_key(message)
                })
                .map(|message| format!("assistant-{message}")))
        }
        async fn watch_transcript(
            &self,
            id: &ChatId,
        ) -> Result<mpsc::Receiver<serde_json::Value>, RuntimeError> {
            self.transcript_watch_count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self
                .require_chat_for_watch
                .load(std::sync::atomic::Ordering::SeqCst)
                && !self.chats.lock().unwrap().contains_key(&id.0)
            {
                self.missing_watch_attempts
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                return Err(RuntimeError::Engine("chat not yet created".into()));
            }
            let (tx, rx) = mpsc::channel(1);
            let message_id = self.message_ids.lock().unwrap().get(&id.0).cloned();
            let error = self.turn_error.lock().unwrap().clone();
            let result = message_id
                .as_ref()
                .and_then(|id| self.transcript_results.lock().unwrap().get(id).cloned())
                .or_else(|| self.review_result.lock().unwrap().clone());
            if let (Some(message_id), Some(result)) = (message_id, result.or_else(|| error.clone()))
            {
                let entries = vec![
                    mast_doc::SessionMessageEntry {
                        id: message_id.clone(),
                        role: mast_doc::MessageRole::User,
                        parts: vec![],
                        created_at: 0,
                        device_id: "fake".into(),
                        status: None,
                        continuation_of: None,
                    },
                    mast_doc::SessionMessageEntry {
                        id: format!("assistant-{message_id}"),
                        role: mast_doc::MessageRole::Assistant,
                        parts: vec![if let Some(message) = error {
                            mast_doc::MessagePart::Error {
                                id: "error".into(),
                                message,
                            }
                        } else {
                            mast_doc::MessagePart::Text {
                                id: "text".into(),
                                text: result,
                            }
                        }],
                        created_at: 1,
                        device_id: "fake".into(),
                        status: Some(mast_doc::MessageStatus::Complete),
                        continuation_of: None,
                    },
                ];
                let history = self
                    .message_history
                    .lock()
                    .unwrap()
                    .get(&id.0)
                    .cloned()
                    .unwrap_or_default();
                let results = self.transcript_results.lock().unwrap();
                let mut earlier = Vec::new();
                for previous in history {
                    if let Some(text) = results.get(&previous) {
                        earlier.push(mast_doc::SessionMessageEntry {
                            id: previous.clone(),
                            role: mast_doc::MessageRole::User,
                            parts: vec![],
                            created_at: 0,
                            device_id: "fake".into(),
                            status: None,
                            continuation_of: None,
                        });
                        earlier.push(mast_doc::SessionMessageEntry {
                            id: format!("assistant-{previous}"),
                            role: mast_doc::MessageRole::Assistant,
                            parts: vec![mast_doc::MessagePart::Text {
                                id: "text".into(),
                                text: text.clone(),
                            }],
                            created_at: 1,
                            device_id: "fake".into(),
                            status: Some(mast_doc::MessageStatus::Complete),
                            continuation_of: None,
                        });
                    }
                }
                earlier.extend(entries);
                let mut entries = earlier;
                if self.later_user.load(std::sync::atomic::Ordering::SeqCst) {
                    entries.push(mast_doc::SessionMessageEntry {
                        id: "later-user".into(),
                        role: mast_doc::MessageRole::User,
                        parts: vec![],
                        created_at: 2,
                        device_id: "fake".into(),
                        status: None,
                        continuation_of: None,
                    });
                    entries.push(mast_doc::SessionMessageEntry {
                        id: "later-assistant".into(),
                        role: mast_doc::MessageRole::Assistant,
                        parts: vec![],
                        created_at: 3,
                        device_id: "fake".into(),
                        status: Some(mast_doc::MessageStatus::Complete),
                        continuation_of: None,
                    });
                }
                let update = mast_doc::TranscriptUpdate {
                    frame: mast_doc::TranscriptFrame::reset(&entries),
                    context_usage: None,
                    replay_baseline: None,
                };
                let _ = tx.try_send(serde_json::to_value(update).unwrap());
            }
            Ok(rx)
        }
        async fn watch_events(
            &self,
            id: &ChatId,
            after: u64,
        ) -> Result<mpsc::Receiver<Result<RuntimeEvent, RuntimeError>>, RuntimeError> {
            if self
                .require_chat_for_watch
                .load(std::sync::atomic::Ordering::SeqCst)
                && !self.chats.lock().unwrap().contains_key(&id.0)
            {
                self.missing_watch_attempts
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                return Err(RuntimeError::Engine("chat not yet created".into()));
            }
            if self
                .closed_event_streams
                .fetch_update(
                    std::sync::atomic::Ordering::SeqCst,
                    std::sync::atomic::Ordering::SeqCst,
                    |count| count.checked_sub(1),
                )
                .is_ok()
            {
                return Ok(mpsc::channel(1).1);
            }
            let (tx, rx) = mpsc::channel(16);
            for event in self
                .events
                .lock()
                .unwrap()
                .get(&id.0)
                .into_iter()
                .flatten()
                .filter(|event| event.sequence > after)
            {
                let _ = tx.try_send(Ok(event.clone()));
            }
            self.watchers
                .lock()
                .unwrap()
                .entry(id.0.clone())
                .or_default()
                .push(tx);
            Ok(rx)
        }
    }

    fn definition() -> Definition {
        mast_workflow::parse_definition(r#"{"version":1,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"agent","nodes":{"agent":{"kind":"agent","title":"Agent","harness":"mock","model":"mock-1","reasoning":"high","modelOptions":{"context":"test"},"prompt":"Plan","outcomes":["ready"]},"gate":{"kind":"gate","title":"Approve","tp":"approve","outcomes":["approved"]},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"agent","on":"ready","to":"gate"},{"from":"gate","on":"approved","to":"done"}]}"#).unwrap()
    }

    #[test]
    fn node_configuration_inherits_defaults_and_explicit_values_override_them() {
        let mut agent = definition().nodes.remove("agent").unwrap();
        let default = mast_next_core::ChatConfig {
            harness: Some("codex".into()),
            model: Some("run-model".into()),
            reasoning: Some("high".into()),
            model_options: [("source".into(), serde_json::json!("run"))]
                .into_iter()
                .collect(),
        };
        agent.harness = None;
        agent.model = None;
        agent.extra.remove("reasoning");
        agent.extra.remove("modelOptions");
        let config = agent_config(&agent, Some(&default)).unwrap();
        assert_eq!(config.harness, HarnessId::Codex);
        assert_eq!(config.model.as_deref(), Some("run-model"));
        assert_eq!(config.reasoning, Some(mast_proto::ReasoningLevel::High));
        assert_eq!(config.model_options["source"], "run");
        agent.harness = Some("mock".into());
        let config = agent_config(&agent, Some(&default)).unwrap();
        assert_eq!(config.harness, HarnessId::Mock);
        assert_eq!(config.model.as_deref(), Some("run-model"));
        agent.harness = None;
        agent.model = Some("node-model".into());
        let config = agent_config(&agent, Some(&default)).unwrap();
        assert_eq!(config.harness, HarnessId::Codex);
        assert_eq!(config.model.as_deref(), Some("node-model"));
        agent.harness = Some("mock".into());
        let config = agent_config(&agent, Some(&default)).unwrap();
        assert_eq!(config.harness, HarnessId::Mock);
        assert_eq!(config.model.as_deref(), Some("node-model"));
        assert_eq!(config.reasoning, Some(mast_proto::ReasoningLevel::High));
        let mut reviewer: Node = serde_json::from_value(serde_json::json!({
            "kind":"review","title":"Review","reviewer":{"type":"agent-then-human"}
        }))
        .unwrap();
        let config = agent_config(&reviewer, Some(&default)).unwrap();
        assert_eq!(config.harness, HarnessId::Codex);
        assert_eq!(config.model, default.model);
        reviewer.reviewer.as_mut().unwrap().harness = Some("mock".into());
        reviewer.reviewer.as_mut().unwrap().model = Some("review-model".into());
        let config = agent_config(&reviewer, Some(&default)).unwrap();
        assert_eq!(config.harness, HarnessId::Mock);
        assert_eq!(config.model.as_deref(), Some("review-model"));
    }

    fn initialize_repository(path: &std::path::Path) {
        evidence::git_text(path, &["init"]).unwrap();
        std::fs::write(path.join("seed.txt"), "seed\n").unwrap();
        evidence::git_text(path, &["add", "seed.txt"]).unwrap();
        evidence::git_text(
            path,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-m",
                "seed",
            ],
        )
        .unwrap();
    }

    fn setup_workflow(directory: &std::path::Path, definition: Definition) -> Arc<CoreStore> {
        let mut store = Store::open(directory).unwrap();
        let project: Project = serde_json::from_value(
            serde_json::json!({"id":"project","name":"Project","workflowId":"workflow"}),
        )
        .unwrap();
        let start = definition.start.clone();
        store
            .create_project(
                "project",
                project,
                Workflow {
                    id: "workflow".into(),
                    name: "Workflow".into(),
                },
                WorkflowVersion {
                    id: "version".into(),
                    workflow_id: "workflow".into(),
                    definition,
                    layout: None,
                },
            )
            .unwrap();
        let run: Run = serde_json::from_value(serde_json::json!({"id":"run","projectId":"project","workflowVersionId":"version","title":"Run","state":"running","currentNode":start,"cwd":directory.to_str().unwrap()})).unwrap();
        store.start_run("start", run).unwrap();
        Arc::new(CoreStore::new(store))
    }

    #[tokio::test]
    async fn ticket_choice_precedes_project_and_shared_chat_remains_pinned() {
        let directory = tempfile::tempdir().unwrap();
        let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"choices","title":"Choices","trigger":{"kind":"manual"},"start":"first","parameters":{"ticketHarness":{"choices":["mock","codex"],"default":"codex"},"ticketModel":{"choices":["workflow-model"],"default":"workflow-model"}},"nodes":{"first":{"kind":"agent","title":"First","harness":"${ticketHarness}","model":"${ticketModel}","outcomes":["ready"],"chatKey":"ticket"},"second":{"kind":"agent","title":"Second","harness":"${ticketHarness}","model":"${ticketModel}","outcomes":["ready"],"chatKey":"ticket"},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"first","on":"ready","to":"second"},{"from":"second","on":"ready","to":"done"}]}"#).unwrap();
        let store = setup_workflow(directory.path(), workflow);
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut run = core.runner_snapshot("run").unwrap().run;
            run.id = "ticket-run".into();
            run.ticket_id = Some("ticket".into());
            run.default_chat_config = Some(mast_next_core::ChatConfig {
                harness: Some("codex".into()),
                model: Some("project-model".into()),
                ..Default::default()
            });
            core.start_run("ticket-run", run).unwrap();
        }
        let snapshot = store.snapshot("ticket-run").await.unwrap();
        let first = snapshot.definition.definition.nodes.get("first").unwrap();
        let mut explicit = first.clone();
        explicit.harness = Some("mock".into());
        explicit.model = Some("step-model".into());
        let chosen = selected_agent_config(&snapshot, &explicit).unwrap();
        assert_eq!(chosen.harness, HarnessId::Mock);
        assert_eq!(chosen.model.as_deref(), Some("step-model"));
        assert_eq!(selected_agent_config(&snapshot, first).unwrap().harness, HarnessId::Codex);
        assert_eq!(
            selected_agent_config(&snapshot, first)
                .unwrap()
                .model
                .as_deref(),
            Some("project-model")
        );
        let mut without_project = snapshot.clone();
        without_project.run.default_chat_config = None;
        let first = without_project
            .definition
            .definition
            .nodes
            .get("first")
            .unwrap();
        let default = selected_agent_config(&without_project, first).unwrap();
        assert_eq!(default.harness, HarnessId::Codex);
        assert_eq!(default.model.as_deref(), Some("workflow-model"));
        store
            .0
            .lock()
            .unwrap()
            .set_ticket_chat_config(
                "first-choice",
                "ticket",
                Some(mast_next_core::ChatConfig {
                    harness: Some("mock".into()),
                    model: Some("ticket-model".into()),
                    ..Default::default()
                }),
            )
            .unwrap();
        let runtime = Arc::new(FakeRuntime::default());
        for _ in 0..20 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
            if store
                .snapshot("ticket-run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref()
                == Some("second")
            {
                break;
            }
        }
        store
            .0
            .lock()
            .unwrap()
            .set_ticket_chat_config(
                "second-choice",
                "ticket",
                Some(mast_next_core::ChatConfig {
                    harness: Some("codex".into()),
                    model: Some("later-model".into()),
                    ..Default::default()
                }),
            )
            .unwrap();
        drop(store);
        let store = Arc::new(CoreStore::new(Store::open(directory.path()).unwrap()));
        assert_eq!(
            store.snapshot("ticket-run").await.unwrap().tickets[0]
                .chat_config
                .as_ref()
                .unwrap()
                .model
                .as_deref(),
            Some("later-model")
        );
        for _ in 0..20 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
            if store.snapshot("ticket-run").await.unwrap().run.state == RunState::Completed {
                break;
            }
        }
        assert_eq!(
            store.snapshot("ticket-run").await.unwrap().run.state,
            RunState::Completed
        );
        assert_eq!(runtime.configs.lock().unwrap().len(), 1);
        let configs = runtime.configs.lock().unwrap();
        assert_eq!(configs.values().next().unwrap().harness, HarnessId::Mock);
        assert_eq!(
            configs.values().next().unwrap().model.as_deref(),
            Some("ticket-model")
        );
        assert!(runtime
            .requests
            .lock()
            .unwrap()
            .values()
            .all(|request| request["model"] == "ticket-model"));
    }

    #[tokio::test]
    async fn held_ticket_does_not_start_a_planned_node() {
        let directory = tempfile::tempdir().unwrap();
        let mut definition = definition();
        definition.nodes.get_mut("agent").unwrap().chat_key = Some("ticket".into());
        let store = setup_workflow(directory.path(), definition);
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut run = core.runner_snapshot("run").unwrap().run;
            run.id = "ticket-run".into();
            run.ticket_id = Some("ticket".into());
            core.start_run("ticket-run", run).unwrap();
            core.hold_ticket("hold", "ticket", "Waiting for a decision")
                .unwrap();
        }
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("ticket-run").await.unwrap();
        assert!(store
            .snapshot("ticket-run")
            .await
            .unwrap()
            .executions
            .is_empty());
        assert!(runtime.dispatches.lock().unwrap().is_empty());
        store
            .0
            .lock()
            .unwrap()
            .resume_ticket("resume", "ticket")
            .unwrap();
        runner.advance("ticket-run").await.unwrap();
        assert_eq!(
            store.snapshot("ticket-run").await.unwrap().executions.len(),
            1
        );
        for _ in 0..4 {
            runner.advance("ticket-run").await.unwrap();
        }
        let notice = store.0.lock().unwrap().hold_notice("ticket").unwrap();
        assert!(notice.notice_delivered);
        let requests = runtime.requests.lock().unwrap();
        assert!(requests.values().any(|request| request["prompt"]
            .as_str()
            .unwrap()
            .contains("Waiting for a decision")));
    }

    #[tokio::test]
    async fn held_ticket_finishes_current_turn_before_waiting() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"first","nodes":{"first":{"kind":"agent","title":"First","harness":"mock","outcomes":["ready"],"chatKey":"ticket"},"second":{"kind":"agent","title":"Second","harness":"mock","outcomes":["ready"],"chatKey":"ticket"},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"first","on":"ready","to":"second"},{"from":"second","on":"ready","to":"done"}]}"#).unwrap();
        let store = setup_workflow(directory.path(), workflow);
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut run = core.runner_snapshot("run").unwrap().run;
            run.id = "ticket-run".into();
            run.ticket_id = Some("ticket".into());
            core.start_run("ticket-run", run).unwrap();
        }
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
        }
        let snapshot = store.snapshot("ticket-run").await.unwrap();
        let execution = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "first")
            .unwrap();
        let message = stable_id(&[
            "message",
            &execution.id,
            execution.command_id.as_deref().unwrap(),
        ]);
        let hold_started = std::time::Instant::now();
        store
            .0
            .lock()
            .unwrap()
            .hold_ticket("hold", "ticket", "API decision")
            .unwrap();
        println!("T13 hold store write: {:?}", hold_started.elapsed());
        store
            .0
            .lock()
            .unwrap()
            .flag_ticket("flag", "ticket", "api-change", "API changed")
            .unwrap();
        drop(store);
        let restart = std::time::Instant::now();
        let store = Arc::new(CoreStore::new(Store::open(directory.path()).unwrap()));
        assert!(store.snapshot("ticket-run").await.unwrap().tickets[0]
            .hold
            .is_some());
        println!("T13 held-ticket restart recovery: {:?}", restart.elapsed());
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, r#"{"outcome":"ready"}"#.into());
        runtime.defer_done.store(false, Ordering::SeqCst);
        for _ in 0..5 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
        }
        assert_eq!(
            store
                .snapshot("ticket-run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref(),
            Some("second")
        );
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
        assert!(!store.0.lock().unwrap().ticket_notices("ticket")[0].delivered);
        let resume_started = std::time::Instant::now();
        store
            .0
            .lock()
            .unwrap()
            .resume_ticket("resume", "ticket")
            .unwrap();
        for _ in 0..5 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
        }
        assert_eq!(runtime.commands.lock().unwrap().len(), 2);
        println!(
            "T13 resume through next mock turn: {:?}",
            resume_started.elapsed()
        );
        assert!(runtime
            .requests
            .lock()
            .unwrap()
            .values()
            .any(|request| request["prompt"].as_str().unwrap().contains("API decision")));
        assert!(runtime
            .requests
            .lock()
            .unwrap()
            .values()
            .any(|request| request["prompt"].as_str().unwrap().contains("API changed")));
        assert!(store.0.lock().unwrap().ticket_notices("ticket")[0].delivered);
    }

    #[tokio::test]
    async fn hold_during_chat_creation_prevents_dispatch() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("ticket".into());
        let store = setup_workflow(directory.path(), workflow);
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut run = core.runner_snapshot("run").unwrap().run;
            run.id = "ticket-run".into();
            run.ticket_id = Some("ticket".into());
            core.start_run("ticket-run", run).unwrap();
        }
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("ticket-run").await.unwrap();
        runner.advance("ticket-run").await.unwrap();
        runtime.pause_chat_creation.store(true, Ordering::SeqCst);
        let notified = runtime.creation_started.notified();
        let task = tokio::spawn(async move { runner.advance("ticket-run").await });
        notified.await;
        store
            .0
            .lock()
            .unwrap()
            .hold_ticket("hold", "ticket", "Decision needed")
            .unwrap();
        runtime.creation_release.notify_one();
        task.await.unwrap().unwrap();
        assert!(runtime.commands.lock().unwrap().is_empty());
        runtime.pause_chat_creation.store(false, Ordering::SeqCst);
        store
            .0
            .lock()
            .unwrap()
            .resume_ticket("resume", "ticket")
            .unwrap();
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
        }
        assert!(runtime
            .requests
            .lock()
            .unwrap()
            .values()
            .any(|request| request["prompt"]
                .as_str()
                .unwrap()
                .contains("Decision needed")));
    }

    #[tokio::test]
    async fn hold_after_dispatch_check_allows_only_current_turn() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"first","nodes":{"first":{"kind":"agent","title":"First","harness":"mock","outcomes":["ready"],"chatKey":"ticket"},"second":{"kind":"agent","title":"Second","harness":"mock","outcomes":["ready"],"chatKey":"ticket"},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"first","on":"ready","to":"second"},{"from":"second","on":"ready","to":"done"}]}"#).unwrap();
        let store = setup_workflow(directory.path(), workflow);
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut run = core.runner_snapshot("run").unwrap().run;
            run.id = "ticket-run".into();
            run.ticket_id = Some("ticket".into());
            core.start_run("ticket-run", run).unwrap();
        }
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("ticket-run").await.unwrap();
        runner.advance("ticket-run").await.unwrap();
        runtime.pause_submission.store(true, Ordering::SeqCst);
        let notified = runtime.submission_started.notified();
        let task = tokio::spawn(async move { runner.advance("ticket-run").await });
        notified.await;
        store
            .0
            .lock()
            .unwrap()
            .hold_ticket("hold", "ticket", "API decision changed")
            .unwrap();
        runtime.pause_submission.store(false, Ordering::SeqCst);
        runtime.submission_release.notify_one();
        task.await.unwrap().unwrap();
        for _ in 0..5 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
        }
        let snapshot = store.snapshot("ticket-run").await.unwrap();
        assert_eq!(
            snapshot
                .executions
                .iter()
                .find(|execution| execution.node_id == "first")
                .unwrap()
                .outcome
                .as_deref(),
            Some("ready")
        );
        assert_eq!(snapshot.run.current_node.as_deref(), Some("second"));
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
        store
            .0
            .lock()
            .unwrap()
            .resume_ticket("resume", "ticket")
            .unwrap();
        for _ in 0..5 {
            Runner::new(store.clone(), runtime.clone())
                .advance("ticket-run")
                .await
                .unwrap();
        }
        assert_eq!(runtime.commands.lock().unwrap().len(), 2);
        assert!(runtime
            .requests
            .lock()
            .unwrap()
            .values()
            .any(|request| request["prompt"]
                .as_str()
                .unwrap()
                .contains("API decision changed")));
    }

    #[tokio::test]
    async fn scheduled_ticket_wakes_after_resume() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut run = core.runner_snapshot("run").unwrap().run;
            run.id = "ticket-run".into();
            run.ticket_id = Some("ticket".into());
            core.start_run("ticket-run", run).unwrap();
            core.hold_ticket("hold", "ticket", "API decision").unwrap();
        }
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime);
        runner.resume_all().await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(store
            .snapshot("ticket-run")
            .await
            .unwrap()
            .executions
            .is_empty());
        let started = std::time::Instant::now();
        store
            .0
            .lock()
            .unwrap()
            .resume_ticket("resume", "ticket")
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if !store
                    .snapshot("ticket-run")
                    .await
                    .unwrap()
                    .executions
                    .is_empty()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .expect("resume notification must wake the held run");
        println!("T13 scheduler resume notification: {:?}", started.elapsed());
    }

    #[tokio::test]
    async fn destructive_approval_marks_approving_option_and_requires_you() {
        let directory = tempfile::tempdir().unwrap();
        let mut definition = definition();
        definition.start = "gate".into();
        definition.nodes.remove("agent");
        definition.edges.retain(|edge| edge.from != "agent");
        let gate = definition.nodes.get_mut("gate").unwrap();
        gate.approve = Some(mast_workflow::Approval {
            by: "you".into(),
            destructive: Some(true),
            extra: Default::default(),
        });
        let store = setup_workflow(directory.path(), definition.clone());
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.first().unwrap();
        assert!(ask.destructive);
        assert!(
            ask.options
                .iter()
                .find(|option| option.key == "approved")
                .unwrap()
                .danger
        );
        definition
            .nodes
            .get_mut("gate")
            .unwrap()
            .approve
            .as_mut()
            .unwrap()
            .by = "agent".into();
        assert!(runner.validate(&definition).is_err());
    }

    #[tokio::test]
    async fn agent_review_records_checkout_diff_and_findings_with_ask() {
        let directory = tempfile::tempdir().unwrap();
        let repository = directory.path().join("repository");
        let checkout_path = directory.path().join("checkout");
        let data = directory.path().join("store");
        std::fs::create_dir(&repository).unwrap();
        std::fs::create_dir(&data).unwrap();
        initialize_repository(&repository);
        let base = evidence::git_text(&repository, &["rev-parse", "HEAD"])
            .unwrap()
            .trim()
            .to_owned();
        evidence::git_text(
            &repository,
            &[
                "worktree",
                "add",
                "-b",
                "review-test",
                checkout_path.to_str().unwrap(),
                &base,
            ],
        )
        .unwrap();
        std::fs::write(
            checkout_path.join("seed.txt"),
            "seed\nchanged in checkout\n",
        )
        .unwrap();
        evidence::git_text(&checkout_path, &["add", "seed.txt"]).unwrap();
        evidence::git_text(
            &checkout_path,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-m",
                "change",
            ],
        )
        .unwrap();
        let definition = mast_workflow::parse_definition(r#"{"version":1,"name":"review","title":"Review","trigger":{"kind":"manual"},"start":"review","nodes":{"review":{"kind":"review","title":"Review","inputs":["diff"],"reviewer":{"type":"agent-then-human","harness":"mock","model":"mock-1","skill":"security"},"outcomes":["approved","changes_requested"]},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"review","on":"approved","to":"done"},{"from":"review","on":"changes_requested","to":"done"}]}"#).unwrap();
        let store = setup_workflow(&data, definition);
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        store
            .0
            .lock()
            .unwrap()
            .add_ticket("ticket", ticket, vec![])
            .unwrap();
        let mut run = store.snapshot("run").await.unwrap().run;
        run.id = "ticket-run".into();
        run.ticket_id = Some("ticket".into());
        run.cwd = Some(repository.to_string_lossy().into_owned());
        store
            .0
            .lock()
            .unwrap()
            .start_run("ticket-run", run)
            .unwrap();
        let snapshot = store.snapshot("ticket-run").await.unwrap();
        let mut transition = empty_transition(&snapshot);
        transition.run.checkout = Some(RunCheckout {
            path: checkout_path.to_string_lossy().into_owned(),
            branch: "review-test".into(),
            base_commit: Some(base),
        });
        store
            .transition("checkout", snapshot.run.generation, transition)
            .await
            .unwrap();
        let runtime = Arc::new(FakeRuntime::default());
        *runtime.review_result.lock().unwrap() = Some(r#"{"outcome":"approved","findings":[{"file":"seed.txt","line":2,"severity":"major","text":"Check this line"}]}"#.into());
        runtime
            .invalid_result
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..10 {
            runner.advance("ticket-run").await.unwrap();
            if !store.snapshot("ticket-run").await.unwrap().asks.is_empty() {
                break;
            }
        }
        let project = store.0.lock().unwrap().project_snapshot("project").unwrap();
        assert_eq!(project.reviews.len(), 1);
        assert_eq!(project.reviews[0].round, 1);
        assert_eq!(project.asks.len(), 1);
        let diff = project
            .evidence
            .iter()
            .find(|item| item.kind == "diff")
            .unwrap();
        assert!(diff.content.contains("+changed in checkout"));
        assert!(
            matches!(&diff.details, Some(mast_next_core::EvidenceDetails::Diff { files }) if files.iter().any(|file| file.path == "seed.txt"))
        );
        let findings = project
            .evidence
            .iter()
            .find(|item| item.kind == "findings")
            .unwrap();
        assert!(
            matches!(&findings.details, Some(mast_next_core::EvidenceDetails::Findings { findings }) if findings.len() == 1 && findings[0].text == "Check this line" && findings[0].severity == Some(mast_next_core::FindingSeverity::Major))
        );
        let dispatched = runtime.dispatches.lock().unwrap();
        assert_eq!(dispatched.len(), 1);
        assert_eq!(dispatched[0].1, checkout_path.to_string_lossy());
        assert!(!dispatched[0].2);
        let configs = runtime.configs.lock().unwrap();
        assert_eq!(configs.values().next().unwrap().harness, HarnessId::Mock);
    }

    #[tokio::test]
    async fn start_run_persists_defaults_and_uses_them_for_chat() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let mut definition = definition();
        let agent = definition.nodes.get_mut("agent").unwrap();
        agent.harness = None;
        agent.model = None;
        agent.extra.remove("reasoning");
        agent.extra.remove("modelOptions");
        let store = setup_workflow(&root, definition);
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        let default = mast_next_core::ChatConfig {
            harness: Some("mock".into()),
            model: Some("dialog-model".into()),
            reasoning: Some("high".into()),
            model_options: BTreeMap::new(),
        };
        let mut run = store.snapshot("run").await.unwrap().run;
        run.id = "with-default".into();
        run.task = Some("Plan the requested change".into());
        run.default_chat_config = Some(default.clone());
        runner.start_run("start-with-default", run).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if store
                    .snapshot("with-default")
                    .await
                    .unwrap()
                    .run
                    .current_node
                    .as_deref()
                    == Some("gate")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            store
                .snapshot("with-default")
                .await
                .unwrap()
                .run
                .default_chat_config,
            Some(default)
        );
        let project = store.0.lock().unwrap().project_snapshot("project").unwrap();
        let execution = store
            .snapshot("with-default")
            .await
            .unwrap()
            .executions
            .into_iter()
            .find(|execution| execution.node_id == "agent")
            .unwrap();
        let chat_id = execution.chat.unwrap().chat_id;
        let chat = project
            .chats
            .iter()
            .find(|chat| chat.id == chat_id)
            .unwrap();
        assert_eq!(chat.harness.as_deref(), Some("mock"));
        assert_eq!(chat.model.as_deref(), Some("dialog-model"));
        assert_eq!(chat.reasoning.as_deref(), Some("high"));
        let configs = runtime.configs.lock().unwrap();
        let config = configs.get(&chat_id).unwrap();
        assert_eq!(config.harness, HarnessId::Mock);
        assert_eq!(config.model.as_deref(), Some("dialog-model"));
        let requests = runtime.requests.lock().unwrap();
        let prompt = requests.values().filter_map(|request| request["prompt"].as_str())
            .find(|prompt| prompt.contains("Your task from Michael:\nPlan the requested change"))
            .expect("the run's task reaches its agent");
        assert_eq!(prompt.matches("Choose exactly one of:").count(), 1);
    }

    #[tokio::test]
    async fn invalid_start_is_rejected_before_persisting_a_run() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let store = setup_workflow(&root, definition());
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        let mut run = store.snapshot("run").await.unwrap().run;
        run.id = "invalid".into();
        run.current_node = Some("missing".into());
        assert!(runner.start_run("bad-start", run.clone()).await.is_err());
        run.current_node = Some("agent".into());
        run.cwd = Some("relative".into());
        assert!(runner.start_run("bad-cwd", run).await.is_err());
        assert!(store
            .0
            .lock()
            .unwrap()
            .project_snapshot("project")
            .unwrap()
            .runs
            .iter()
            .all(|run| run.id != "invalid"));
    }

    #[tokio::test]
    async fn start_and_resume_schedule_persisted_runs() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let store = setup_workflow(&root, definition());
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        let mut run = store.snapshot("run").await.unwrap().run;
        run.id = "second".into();
        runner.start_run("start-second", run).await.unwrap();
        runner.resume_all().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if store
                    .snapshot("run")
                    .await
                    .unwrap()
                    .run
                    .current_node
                    .as_deref()
                    == Some("gate")
                    && store
                        .snapshot("second")
                        .await
                        .unwrap()
                        .run
                        .current_node
                        .as_deref()
                        == Some("gate")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(runtime.commands.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn review_transcript_watch_reconnects_after_chat_is_created() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        let node = workflow.nodes.get_mut("agent").unwrap();
        node.kind = "review".into();
        node.reviewer = Some(
            serde_json::from_value(serde_json::json!({"type":"agent-then-human","harness":"mock"}))
                .unwrap(),
        );
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.require_chat_for_watch.store(true, Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let mut execution = snapshot.executions[0].clone();
        execution.state = NodeState::Running;
        execution.chat = Some(ChatRef {
            chat_id: "late-review".into(),
        });
        execution.command_id = Some("command".into());
        execution.deadline_ms = None;
        let message_id = stable_id(&["message", &execution.id, "command"]);
        let mut transition = empty_transition(&snapshot);
        transition.executions.push(execution);
        store
            .transition("running-review", snapshot.run.generation, transition)
            .await
            .unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let mut watches = RuntimeWatches::default();
        let (sender, mut wake) = mpsc::channel(1);
        watches.update(&snapshot, runtime.clone(), sender);
        tokio::time::timeout(Duration::from_secs(3), async {
            while runtime.missing_watch_attempts.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("event and transcript watches must first fail before chat creation");
        let node = snapshot.definition.definition.nodes.get("agent").unwrap();
        runtime
            .message_ids
            .lock()
            .unwrap()
            .insert("late-review".into(), message_id);
        *runtime.review_result.lock().unwrap() = Some("Review notes".into());
        runtime
            .create_chat(
                &ChatId("late-review".into()),
                directory.path().into(),
                Some(agent_config(node, None).unwrap()),
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), wake.recv())
            .await
            .expect("transcript watch must reconnect and wake")
            .expect("watch channel should stay open");
    }

    #[tokio::test]
    async fn running_watch_reconnects_after_chat_is_created() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime.require_chat_for_watch.store(true, Ordering::SeqCst);
        runtime.closed_event_streams.store(1, Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let mut execution = snapshot.executions[0].clone();
        execution.state = NodeState::Running;
        execution.chat = Some(ChatRef {
            chat_id: "late-chat".into(),
        });
        execution.command_id = Some("command".into());
        execution.deadline_ms = None;
        let mut transition = empty_transition(&snapshot);
        transition.executions.push(execution);
        store
            .transition("running", snapshot.run.generation, transition)
            .await
            .unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let mut watches = RuntimeWatches::default();
        let (sender, mut wake) = mpsc::channel(1);
        watches.update(&snapshot, runtime.clone(), sender);
        tokio::time::timeout(Duration::from_secs(3), async {
            while runtime.missing_watch_attempts.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let node = snapshot.definition.definition.nodes.get("agent").unwrap();
        runtime
            .create_chat(
                &ChatId("late-chat".into()),
                directory.path().into(),
                Some(agent_config(node, None).unwrap()),
            )
            .await
            .unwrap();
        let event = RuntimeEvent {
            sequence: 1,
            event: AgentEvent::Done {
                status: DoneStatus::Completed,
                result: Some("done".into()),
                error: None,
                session_id: None,
            },
        };
        runtime
            .events
            .lock()
            .unwrap()
            .insert("late-chat".into(), vec![event]);
        tokio::time::timeout(Duration::from_secs(3), wake.recv())
            .await
            .expect("watch must retry after the chat is created")
            .expect("watch channel should stay open");
    }

    #[tokio::test]
    async fn watches_retry_when_armed_before_chat_exists() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime.require_chat_for_watch.store(true, Ordering::SeqCst);
        runtime.pause_chat_creation.store(true, Ordering::SeqCst);
        runtime.defer_done.store(true, Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.resume_all().await.unwrap();
        tokio::time::timeout(Duration::from_secs(3), runtime.creation_started.notified())
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while runtime.missing_watch_attempts.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("a watch must be armed before chat creation");
        runtime.pause_chat_creation.store(false, Ordering::SeqCst);
        runtime.creation_release.notify_one();
        let (chat_id, event) = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some(found) = runtime
                    .deferred_events
                    .lock()
                    .unwrap()
                    .iter()
                    .next()
                    .map(|(id, event)| (id.clone(), event.clone()))
                {
                    break found;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(250)).await;
        runtime
            .events
            .lock()
            .unwrap()
            .entry(chat_id.clone())
            .or_default()
            .push(event.clone());
        if let Some(watchers) = runtime.watchers.lock().unwrap().get(&chat_id) {
            for watcher in watchers {
                let _ = watcher.try_send(Ok(event.clone()));
            }
        }
        tokio::time::timeout(Duration::from_secs(3), async {
            while store
                .snapshot("run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref()
                != Some("gate")
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("retried watch must deliver Done without waiting for the safety sweep");
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn scheduled_run_wakes_on_delayed_done_without_duplicate_command() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .defer_done
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.resume_all().await.unwrap();
        let (chat_id, event) = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let found = runtime
                    .deferred_events
                    .lock()
                    .unwrap()
                    .iter()
                    .next()
                    .map(|(id, event)| (id.clone(), event.clone()));
                if let Some(found) = found {
                    break found;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(250)).await;
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if runtime
                    .watchers
                    .lock()
                    .unwrap()
                    .get(&chat_id)
                    .is_some_and(|watchers| watchers.iter().any(|watcher| !watcher.is_closed()))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        runtime
            .events
            .lock()
            .unwrap()
            .entry(chat_id.clone())
            .or_default()
            .push(event.clone());
        if let Some(watchers) = runtime.watchers.lock().unwrap().get(&chat_id) {
            for watcher in watchers {
                let _ = watcher.try_send(Ok(event.clone()));
            }
        }
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if store
                    .snapshot("run")
                    .await
                    .unwrap()
                    .run
                    .current_node
                    .as_deref()
                    == Some("gate")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("Done should wake the runner");
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn scheduled_run_wakes_when_command_is_accepted() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .command_status_override
            .store(1, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.resume_all().await.unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if runtime
                    .status_watchers
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|watcher| watcher.capacity() > 0)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            store
                .snapshot("run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref(),
            Some("agent")
        );
        runtime
            .command_status_override
            .store(0, std::sync::atomic::Ordering::SeqCst);
        for watcher in runtime.status_watchers.lock().unwrap().iter() {
            let _ = watcher.try_send(Ok(CommandStatus::Accepted));
        }
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if store
                    .snapshot("run")
                    .await
                    .unwrap()
                    .run
                    .current_node
                    .as_deref()
                    == Some("gate")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("accepted command should wake the runner");
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn scheduled_gate_timeout_wakes_without_store_changes() {
        let directory = tempfile::tempdir().unwrap();
        let definition = mast_workflow::parse_definition(r#"{"version":1,"name":"timeout","title":"Timeout","trigger":{"kind":"manual"},"start":"gate","nodes":{"gate":{"kind":"gate","title":"Approve","tp":"approve","outcomes":["approved","expired"],"timeout":{"after":"50ms","outcome":"expired"}},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"gate","on":"approved","to":"done"},{"from":"gate","on":"expired","to":"done"}]}"#).unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        runner.resume_all().await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if store.snapshot("run").await.unwrap().run.state == RunState::Completed {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("deadline should wake the runner");
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.asks[0].resolution.as_ref().unwrap().key, "expired");
    }

    #[tokio::test]
    async fn timeout_routes_and_records_system_resolution() {
        let definition = mast_workflow::parse_definition(r#"{"version":1,"name":"timeout","title":"Timeout","trigger":{"kind":"manual"},"start":"gate","nodes":{"gate":{"kind":"gate","title":"Approve","tp":"approve","outcomes":["approved","expired"],"timeout":{"after":"1ms","outcome":"expired"}},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"gate","on":"approved","to":"done"},{"from":"gate","on":"expired","to":"done"}]}"#).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let resolution = snapshot.asks[0].resolution.as_ref().unwrap();
        assert_eq!((&*resolution.key, &*resolution.by), ("expired", "system"));
        assert_eq!(snapshot.run.current_node.as_deref(), Some("done"));
    }

    #[tokio::test]
    async fn review_loop_routes_to_cap_after_two_retries() {
        let definition = mast_workflow::parse_definition(r#"{"version":1,"name":"review","title":"Review","trigger":{"kind":"manual"},"start":"review","nodes":{"review":{"kind":"review","title":"Review","reviewer":{"type":"human"},"outcomes":["approved","changes_requested"]},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"review","on":"approved","to":"done"},{"from":"review","on":"changes_requested","to":"review","loop":{"cap":2,"onCap":"done"}}]}"#).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        for _ in 0..16 {
            runner.advance("run").await.unwrap();
            let snapshot = store.snapshot("run").await.unwrap();
            for ask in snapshot.asks.iter().filter(|ask| ask.resolution.is_none()) {
                let option = ask
                    .options
                    .iter()
                    .find(|option| option.key == "changes_requested")
                    .unwrap();
                store
                    .0
                    .lock()
                    .unwrap()
                    .resolve_ask(
                        &format!("answer-{}", ask.id),
                        &ask.id,
                        AskResolution {
                            key: option.key.clone(),
                            label: option.label.clone(),
                            by: "test".into(),
                        },
                    )
                    .unwrap();
            }
            if snapshot.run.state == RunState::Completed {
                break;
            }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.state, RunState::Completed);
        assert_eq!(snapshot.asks.len(), 3);
        assert_eq!(
            snapshot
                .run
                .loop_counts
                .values()
                .copied()
                .collect::<Vec<_>>(),
            vec![2]
        );
    }

    #[tokio::test]
    async fn existing_ticket_approval_shows_a_later_planner_proposal() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let ticket = serde_json::from_value(serde_json::json!({"id":"existing","projectId":"project","title":"Existing","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        store.0.lock().unwrap().add_ticket("existing", ticket, vec![]).unwrap();
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().asks.iter().any(|ask| ask.category.as_deref() == Some("existingTickets")) { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask_id = snapshot.asks.iter().find(|ask| ask.category.as_deref() == Some("existingTickets")).unwrap().id.clone();
        let chat = ChatId(snapshot.chat_sessions.iter().find(|session| session.chat_key == "planner").unwrap().chat_id.clone());
        let sessions = runtime.session_watch_count.load(std::sync::atomic::Ordering::SeqCst);
        let transcripts = runtime.transcript_watch_count.load(std::sync::atomic::Ordering::SeqCst);
        for _ in 0..3 { runner.advance("run").await.unwrap(); }
        assert!(runtime.session_watch_count.load(std::sync::atomic::Ordering::SeqCst) - sessions <= 3, "at most one session read per safety sweep");
        assert_eq!(runtime.transcript_watch_count.load(std::sync::atomic::Ordering::SeqCst), transcripts, "unchanged proposals do not reread transcripts");
        *runtime.review_result.lock().unwrap() = Some(r#"{"outcome":"plan_ready","tickets":[{"key":"new","title":"Proposed","description":"Details","dependsOn":[]}]}"#.into());
        runtime.queue_message_with_id(&chat, "later-proposal", "Propose a ticket").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.id == ask_id).unwrap();
        assert_eq!(ask.proposed_tickets.as_ref().unwrap()[0].title, "Proposed");
        assert!(ask.category.is_none());
        assert_eq!(snapshot.run.state, RunState::Waiting);
    }

    #[tokio::test]
    async fn adding_ticket_to_empty_plan_ask_enables_existing_ticket_approval() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().asks.iter().any(|ask| ask.proposal_error.is_some()) { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.proposal_error.is_some()).unwrap();
        let id = ask.id.clone();
        assert!(ask.proposal_error.as_deref().unwrap().contains("no open tickets"));
        let ticket = serde_json::from_value(serde_json::json!({"id":"added","projectId":"project","title":"Added","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        store.0.lock().unwrap().add_ticket("add-ticket", ticket, vec![]).unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.id == id).unwrap();
        assert_eq!(ask.category.as_deref(), Some("existingTickets"));
        assert!(ask.proposed_tickets.is_none());
        assert!(ask.proposal_error.is_none());
        let option = ask.options.iter().find(|option| option.key == "approved").unwrap();
        let generation = snapshot.run.generation;
        runner.advance("run").await.unwrap();
        assert_eq!(store.snapshot("run").await.unwrap().run.generation, generation, "the conversion is not repeated on an idle pass");
        store.0.lock().unwrap().resolve_ask("approve-existing", &ask.id, AskResolution { key: option.key.clone(), label: option.label.clone(), by: "you".into() }).unwrap();
    }

    #[tokio::test]
    async fn no_ticket_proposal_approves_and_fans_out_existing_open_tickets() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        for (id, status) in [("open-ticket", "queued"), ("completed-ticket", "done")] {
            let ticket = serde_json::from_value(serde_json::json!({"id":id,"projectId":"project","title":id,"group":"Queued","status":status,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
            store.0.lock().unwrap().add_ticket(id, ticket, vec![]).unwrap();
        }
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().asks.iter().any(|ask| ask.category.as_deref() == Some("existingTickets")) { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.category.as_deref() == Some("existingTickets")).unwrap();
        assert!(ask.proposed_tickets.is_none());
        assert!(ask.proposal_error.is_none());
        let planning = snapshot.executions.iter().find(|execution| execution.node_id == "planning").unwrap();
        let node = &snapshot.definition.definition.nodes["planning"];
        let (invalid, _) = complete_agent_result(&snapshot, planning, node, "plan_ready", Some(r#"{"outcome":"plan_ready","tickets":null}"#), Some("invalid-turn")).unwrap();
        assert!(invalid.executions[0].proposal_error.is_some());
        let mut completed_only = snapshot.clone();
        completed_only.tickets.retain(|ticket| ticket.status == TicketStatus::Done);
        let (empty, _) = complete_agent_result(&completed_only, planning, node, "plan_ready", Some(r#"{"outcome":"plan_ready"}"#), Some("empty-turn")).unwrap();
        assert!(empty.executions[0].proposal_error.as_deref().unwrap().contains("no open tickets"));
        let option = ask.options.iter().find(|option| option.key == "approved").unwrap();
        store.0.lock().unwrap().resolve_ask("approve-existing", &ask.id, AskResolution { key: option.key.clone(), label: option.label.clone(), by: "you".into() }).unwrap();
        for _ in 0..5 {
            runner.advance("run").await.unwrap();
            let snapshot = store.snapshot("run").await.unwrap();
            if let Some(fanout) = snapshot.executions.iter().find(|execution| execution.node_id == "tickets" && execution.state == NodeState::Waiting) {
                assert_eq!(fanout.child_run_ids, vec![stable_id(&["child", &fanout.id, "open-ticket"])]);
                return;
            }
        }
        panic!("existing tickets did not reach fan-out");
    }

    #[tokio::test]
    async fn choosing_a_missing_planning_outcome_still_requires_tickets() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if let Some(message) = runtime.message_ids.lock().unwrap().values().next().cloned() {
                runtime.transcript_results.lock().unwrap().insert(message, "No outcome".into());
                break;
            }
        }
        for _ in 0..20 { runner.advance("run").await.unwrap(); if !store.snapshot("run").await.unwrap().asks.is_empty() { break; } }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.title == "Which outcome?").unwrap();
        let option = ask.options.iter().find(|option| option.key == "plan_ready").unwrap();
        store.0.lock().unwrap().resolve_ask("choose-outcome", &ask.id, AskResolution { key: option.key.clone(), label: option.label.clone(), by: "you".into() }).unwrap();
        for _ in 0..10 { runner.advance("run").await.unwrap(); }
        let snapshot = store.snapshot("run").await.unwrap();
        assert!(snapshot.asks.iter().any(|ask| ask.proposal_error.as_deref().is_some_and(|error| error.contains("missing tickets"))));
        assert!(snapshot.tickets.is_empty());
        assert_eq!(snapshot.run.state, RunState::Waiting);
        let ticket = serde_json::from_value(serde_json::json!({"id":"later","projectId":"project","title":"Later","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        store.0.lock().unwrap().add_ticket("later", ticket, vec![]).unwrap();
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        assert!(store.snapshot("run").await.unwrap().asks.iter().any(|ask| ask.resolution.is_none() && ask.category.as_deref() == Some("existingTickets")));
    }

    #[tokio::test]
    async fn invalid_ticket_list_raises_an_ask_and_accepts_a_revision() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().asks.iter().any(|ask| ask.proposal_error.is_some()) { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.proposal_error.is_some()).unwrap();
        assert!(ask.proposal_error.as_ref().unwrap().contains("missing tickets"));
        let ask_id = ask.id.clone();
        store.0.lock().unwrap().request_plan_revision("repair", &ask_id, ask.proposed_tickets.clone().unwrap(), ask.proposal_turn_id.clone(), "changes", "Please provide the tickets").unwrap();
        *runtime.review_result.lock().unwrap() = Some(r#"{"outcome":"plan_ready","tickets":[{"key":"a","title":"Repaired","description":"Details","dependsOn":[]}]}"#.into());
        for _ in 0..10 { runner.advance("run").await.unwrap(); }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.id == ask_id).unwrap();
        assert!(ask.proposal_error.is_none());
        assert_eq!(ask.proposed_tickets.as_ref().unwrap()[0].title, "Repaired");
        assert_eq!(snapshot.run.state, RunState::Waiting);
    }

    #[tokio::test]
    async fn plan_feedback_is_sent_and_revised_proposal_replaces_the_card() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if let Some(message) = runtime.message_ids.lock().unwrap().values().next().cloned() {
                runtime.transcript_results.lock().unwrap().insert(message, r#"{"outcome":"plan_ready","tickets":[{"key":"a","title":"Original","description":"Details","dependsOn":[]}]}"#.into());
                break;
            }
        }
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().asks.iter().any(|ask| ask.proposed_tickets.is_some()) { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.proposed_tickets.is_some()).unwrap();
        let ask_id = ask.id.clone();
        let chat = ChatId(snapshot.chat_sessions.iter().find(|session| session.chat_key == "planner").unwrap().chat_id.clone());
        *runtime.review_result.lock().unwrap() = Some(r#"{"outcome":"plan_ready","tickets":[{"key":"a","title":"Updated","description":"Details","dependsOn":[]}]}"#.into());
        runtime.queue_message_with_id(&chat, "manual-revision", "Please reconsider").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot.asks.iter().find(|ask| ask.id == ask_id).unwrap();
        assert_eq!(ask.proposed_tickets.as_ref().unwrap()[0].title, "Updated");
        store.0.lock().unwrap().request_plan_revision("feedback", &ask_id, ask.proposed_tickets.clone().unwrap(), ask.proposal_turn_id.clone(), "reject", "Please narrow the scope").unwrap();
        *runtime.review_result.lock().unwrap() = Some(r#"{"outcome":"plan_ready","tickets":[{"key":"b","title":"Revised","description":"Narrower","dependsOn":[]}]}"#.into());
        for _ in 0..10 {
            runner.advance("run").await.unwrap();
            let snapshot = store.snapshot("run").await.unwrap();
            if snapshot.asks.iter().find(|ask| ask.id == ask_id).unwrap().proposed_tickets.as_ref().unwrap()[0].title == "Revised" { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let revised = snapshot.asks.iter().find(|ask| ask.id == ask_id).unwrap();
        assert_eq!(revised.proposed_tickets.as_ref().unwrap()[0].title, "Revised");
        assert!(revised.plan_feedback.is_none());
        assert_eq!(snapshot.run.state, RunState::Waiting);
        assert!(snapshot.tickets.is_empty());
        assert!(runtime.requests.lock().unwrap().values().any(|request| request["prompt"].as_str().is_some_and(|prompt| prompt.contains("Please narrow the scope"))));
        let sessions = runtime.session_watch_count.load(std::sync::atomic::Ordering::SeqCst);
        let transcripts = runtime.transcript_watch_count.load(std::sync::atomic::Ordering::SeqCst);
        for _ in 0..3 { runner.advance("run").await.unwrap(); }
        assert!(runtime.session_watch_count.load(std::sync::atomic::Ordering::SeqCst) - sessions <= 3, "at most one session read per safety sweep");
        assert_eq!(runtime.transcript_watch_count.load(std::sync::atomic::Ordering::SeqCst), transcripts, "unchanged proposals do not reread transcripts");
    }

    #[tokio::test]
    async fn planning_outcome_requires_a_valid_ticket_proposal() {
        let definition = mast_workflow::parse_definition(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let snapshot = store.snapshot("run").await.unwrap();
        let current = execution(&snapshot, "planning");
        let node = &snapshot.definition.definition.nodes["planning"];
        let payload = r#"{"outcome":"plan_ready","tickets":[{"key":"a","title":"First","description":"Details","dependsOn":[]}]}"#;
        let (completed, invalid) = complete_agent_result(&snapshot, &current, node, "plan_ready", Some(payload), Some("turn")).unwrap();
        assert!(!invalid);
        assert_eq!(completed.executions[0].proposed_tickets.as_ref().unwrap()[0].key, "a");
        let (waiting, invalid) = complete_agent_result(&snapshot, &current, node, "plan_ready", Some(r#"{"outcome":"plan_ready"}"#), Some("turn")).unwrap();
        assert!(!invalid);
        assert_eq!(waiting.run.current_node.as_deref(), Some("approve-plan"));
        assert!(waiting.executions[0].proposal_error.as_ref().unwrap().contains("missing tickets"));
        let (missing_outcome, _) = complete_agent_result(&snapshot, &current, node, "plan_ready", Some(r#"{"tickets":[{"key":"a","title":"First","description":"Details","dependsOn":[]}]}"#), Some("turn")).unwrap();
        assert!(missing_outcome.executions[0].proposal_error.as_ref().unwrap().contains("outcome"));
    }

    #[tokio::test]
    async fn missing_agent_outcome_raises_a_choice() {
        let definition = mast_workflow::parse_definition(r#"{"version":1,"name":"choice","title":"Choice","trigger":{"kind":"manual"},"start":"agent","nodes":{"agent":{"kind":"agent","title":"Agent","harness":"mock","outcomes":["yes","no"]},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"agent","on":"yes","to":"done"},{"from":"agent","on":"no","to":"done"}]}"#).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition);
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .invalid_result
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime);
        for _ in 0..4 {
            runner.advance("run").await.unwrap();
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.asks[0].title, "Which outcome?");
        assert_eq!(
            snapshot.asks[0]
                .options
                .iter()
                .map(|option| option.key.as_str())
                .collect::<Vec<_>>(),
            vec!["yes", "no"]
        );
        assert_eq!(snapshot.run.state, RunState::Waiting);
    }

    #[tokio::test]
    async fn pending_command_waits_and_only_rejection_creates_a_new_attempt() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .command_status_override
            .store(1, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let mut execution = snapshot.executions[0].clone();
        let original = execution.command_id.clone().unwrap();
        execution.deadline_ms = Some(0);
        let mut transition = empty_transition(&snapshot);
        transition.executions.push(execution);
        store
            .transition("expire-wait", snapshot.run.generation, transition)
            .await
            .unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.resolution.is_none())
            .unwrap();
        assert_eq!(ask.title, "The engine didn't accept the command");
        assert!(ask.detail.contains("pending"));
        let mut review_wait = snapshot.clone();
        let review = review_wait
            .definition
            .definition
            .nodes
            .get_mut("agent")
            .unwrap();
        review.kind = "review".into();
        review.timeout = Some(
            serde_json::from_value(serde_json::json!({"after":"1ms","outcome":"expired"})).unwrap(),
        );
        assert_eq!(
            next_deadline(&review_wait),
            None,
            "an acceptance Ask must not repeatedly fire a review timeout"
        );
        let answer = AskResolution {
            key: "retry".into(),
            label: "Retry".into(),
            by: "test".into(),
        };
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask("retry-pending", &ask.id, answer.clone())
            .unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.state, RunState::Waiting);
        assert_eq!(
            snapshot.executions[0].command_id.as_deref(),
            Some(original.as_str())
        );
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.resolution.is_none())
            .unwrap();
        assert!(ask.detail.contains("pending"));
        runtime
            .command_status_override
            .store(2, std::sync::atomic::Ordering::SeqCst);
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask("retry-rejected", &ask.id, answer)
            .unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.state, RunState::Running);
        assert_ne!(
            snapshot.executions[0].command_id.as_deref(),
            Some(original.as_str())
        );
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn pending_command_that_was_accepted_resumes_without_new_attempt() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .command_status_override
            .store(1, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let mut execution = snapshot.executions[0].clone();
        let original = execution.command_id.clone().unwrap();
        execution.deadline_ms = Some(0);
        let mut transition = empty_transition(&snapshot);
        transition.executions.push(execution);
        store
            .transition("expire-wait", snapshot.run.generation, transition)
            .await
            .unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.resolution.is_none())
            .unwrap();
        runtime
            .command_status_override
            .store(0, std::sync::atomic::Ordering::SeqCst);
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask(
                "retry-accepted",
                &ask.id,
                AskResolution {
                    key: "retry".into(),
                    label: "Retry".into(),
                    by: "test".into(),
                },
            )
            .unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(
            snapshot.executions[0].command_id.as_deref(),
            Some(original.as_str())
        );
        assert_eq!(snapshot.executions[0].deadline_ms, None);
        runner.advance("run").await.unwrap();
        assert_eq!(
            store
                .snapshot("run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref(),
            Some("gate")
        );
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn lost_send_reply_checks_durable_acceptance() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .lost_send_reply
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..5 {
            runner.advance("run").await.unwrap();
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.current_node.as_deref(), Some("gate"));
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn expired_command_can_create_a_new_attempt_after_confirmation() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .command_status_override
            .store(3, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..3 {
            runner.advance("run").await.unwrap();
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let original = snapshot.executions[0].command_id.clone().unwrap();
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.resolution.is_none())
            .unwrap();
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask(
                "retry-expired",
                &ask.id,
                AskResolution {
                    key: "retry".into(),
                    label: "Retry".into(),
                    by: "test".into(),
                },
            )
            .unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert_ne!(
            snapshot.executions[0].command_id.as_deref(),
            Some(original.as_str())
        );
        assert_eq!(snapshot.run.state, RunState::Running);
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn mock_harness_runs_through_embedded_runtime() {
        assert_eq!(
            std::env::var("MAST_NO_LOGIN_SHELL").as_deref(),
            Ok("1"),
            "disable login-shell discovery for this isolated test"
        );
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let runtime = Arc::new(
            mast_next_runtime::embedded::EmbeddedRuntime::start(root.join("engine"), port)
                .await
                .unwrap(),
        );
        let store = setup_workflow(&root.join("store"), definition());
        let runner = Runner::new(store.clone(), runtime.clone());
        let mut run = store.snapshot("run").await.unwrap().run;
        run.id = "explicit-run".into();
        run.default_chat_config = Some(mast_next_core::ChatConfig { harness: Some("mock".into()), model: Some("dialog-model".into()), ..Default::default() });
        runner.start_run("explicit-start", run).await.unwrap();
        for _ in 0..80 {
            runner.advance("explicit-run").await.unwrap();
            if store
                .snapshot("explicit-run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref()
                == Some("gate")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let snapshot = store.snapshot("explicit-run").await.unwrap();
        assert_eq!(snapshot.run.current_node.as_deref(), Some("gate"));
        let execution = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        assert_eq!(execution.outcome.as_deref(), Some("ready"));
        let chat_id = execution.chat.as_ref().unwrap().chat_id.clone();
        let project = store.0.lock().unwrap().project_snapshot("project").unwrap();
        assert_eq!(project.chats.iter().find(|chat| chat.id == chat_id).unwrap().model.as_deref(), Some("mock-1"));
        println!("mock harness through embedded runtime: completed, outcome=ready");
        runtime.shutdown().await;
        drop(runner); drop(store);
        let reopened = Store::open(&root.join("store")).unwrap();
        let project = reopened.project_snapshot("project").unwrap();
        assert_eq!(project.chats.iter().find(|chat| chat.id == chat_id).unwrap().model.as_deref(), Some("mock-1"));
    }

    #[tokio::test]
    async fn mock_outcome_marker_advances_keyed_chat_to_gate() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let runtime = Arc::new(
            mast_next_runtime::embedded::EmbeddedRuntime::start_fixture(root.join("engine"), port)
                .await.unwrap(),
        );
        let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"planning","nodes":{"planning":{"kind":"agent","title":"Planning","harness":"mock","prompt":"[mock:outcome=ready]","outcomes":["ready"],"chatKey":"planner"},"gate":{"kind":"gate","title":"Approve","tp":"approve","outcomes":["approved"]},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"planning","on":"ready","to":"gate"},{"from":"gate","on":"approved","to":"done"}]}"#).unwrap();
        let store = setup_workflow(&root.join("store"), workflow);
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..150 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().run.current_node.as_deref() == Some("gate") { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.current_node.as_deref(), Some("gate"));
        assert_eq!(snapshot.executions.iter().find(|entry| entry.node_id == "planning").unwrap().outcome.as_deref(), Some("ready"));
        runtime.shutdown().await;
    }

    #[tokio::test]
    async fn shared_chat_continues_through_embedded_mock_runtime() {
        if std::env::var_os("MAST_NEXT_DELAYED_RESTART_TEST").is_none() {
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "runner::tests::shared_chat_continues_through_embedded_mock_runtime",
                    "--nocapture",
                ])
                .env("MAST_NEXT_DELAYED_RESTART_TEST", "1")
                .env("MAST_MOCK_DELAY_MS", "150")
                .status()
                .unwrap();
            assert!(result.success(), "delayed restart subprocess failed");
            return;
        }
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let mut runtime = Arc::new(
            mast_next_runtime::embedded::EmbeddedRuntime::start_fixture(root.join("engine"), port)
                .await
                .unwrap(),
        );
        let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"first","nodes":{"first":{"kind":"agent","title":"First","harness":"mock","prompt":"First turn","outcomes":["ready"],"chatKey":"ticket"},"second":{"kind":"agent","title":"Second","harness":"mock","prompt":"Second turn","outcomes":["ready"],"chatKey":"ticket"},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"first","on":"ready","to":"second"},{"from":"second","on":"ready","to":"done"}]}"#).unwrap();
        let store = setup_workflow(&root.join("store"), workflow);
        let mut restarted = false;
        for _ in 0..150 {
            let runner = Runner::new(store.clone(), runtime.clone());
            runner.advance("run").await.unwrap();
            let snapshot = store.snapshot("run").await.unwrap();
            if !restarted {
                if let Some(execution) = snapshot.executions.iter().find(|entry| {
                    entry.node_id == "second"
                        && entry.state == NodeState::Running
                        && entry.deadline_ms.is_none()
                }) {
                    let chat = ChatId(execution.chat.as_ref().unwrap().chat_id.clone());
                    let command = execution.command_id.as_ref().unwrap();
                    let message = stable_id(&["message", &execution.id, command]);
                    let mut watch = runtime.watch_transcript(&chat).await.unwrap();
                    let frame = tokio::time::timeout(Duration::from_secs(1), watch.recv())
                        .await
                        .unwrap()
                        .unwrap();
                    let update: mast_doc::TranscriptUpdate = serde_json::from_value(frame).unwrap();
                    let mut before = Vec::new();
                    mast_doc::apply_transcript_frame(&mut before, update.frame).unwrap();
                    assert!(
                        completed_turn(&before, &message).is_none(),
                        "second turn must still be running when the runner stops"
                    );
                    drop(runner);
                    let mut completed_while_stopped = false;
                    for _ in 0..100 {
                        let mut watch = runtime.watch_transcript(&chat).await.unwrap();
                        let frame = tokio::time::timeout(Duration::from_millis(100), watch.recv())
                            .await
                            .ok()
                            .flatten();
                        let mut entries = Vec::new();
                        if let Some(frame) = frame {
                            let update: mast_doc::TranscriptUpdate =
                                serde_json::from_value(frame).unwrap();
                            mast_doc::apply_transcript_frame(&mut entries, update.frame).unwrap();
                        }
                        if let Some((assistant, _)) = completed_turn(&entries, &message) {
                            if runtime.last_completed_turn(&chat).await.unwrap().as_deref()
                                == Some(&assistant)
                            {
                                completed_while_stopped = true;
                                break;
                            }
                        }
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    assert!(
                        completed_while_stopped,
                        "the second turn completed while the runner was stopped"
                    );
                    runtime.shutdown().await;
                    drop(runtime);
                    runtime = Arc::new(
                        mast_next_runtime::embedded::EmbeddedRuntime::start_fixture(
                            root.join("engine"),
                            port,
                        )
                        .await
                        .unwrap(),
                    );
                    assert!(
                        runtime.last_completed_turn(&chat).await.unwrap().is_some(),
                        "completion marker survives runtime restart"
                    );
                    restarted = true;
                    continue;
                }
            }
            if snapshot.run.state == RunState::Completed {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert!(restarted);
        assert_eq!(snapshot.run.state, RunState::Completed);
        assert_eq!(snapshot.chat_sessions.len(), 1);
        let chat_id = &snapshot.chat_sessions[0].chat_id;
        assert_eq!(
            snapshot
                .executions
                .iter()
                .filter(|entry| entry
                    .chat
                    .as_ref()
                    .is_some_and(|chat| &chat.chat_id == chat_id))
                .count(),
            2
        );
        let mut transcript = runtime
            .watch_transcript(&ChatId(chat_id.clone()))
            .await
            .unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(2), transcript.recv())
            .await
            .unwrap()
            .unwrap();
        let update: mast_doc::TranscriptUpdate = serde_json::from_value(frame).unwrap();
        let mut entries = Vec::new();
        mast_doc::apply_transcript_frame(&mut entries, update.frame).unwrap();
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry.role == mast_doc::MessageRole::User)
                .count(),
            2,
            "restart must not dispatch either turn twice"
        );
        runtime.shutdown().await;
    }

    #[tokio::test]
    async fn continued_turn_does_not_consume_previous_turns_done_after_restart() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"first","nodes":{"first":{"kind":"agent","title":"First","harness":"mock","prompt":"First","outcomes":["ready"],"chatKey":"ticket"},"second":{"kind":"agent","title":"Second","harness":"mock","prompt":"Second","outcomes":["pass","retry"],"chatKey":"ticket"},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"first","on":"ready","to":"second"},{"from":"second","on":"pass","to":"done"},{"from":"second","on":"retry","to":"done"}]}"#).unwrap();
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        for _ in 0..20 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
            if store
                .snapshot("run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref()
                == Some("second")
            {
                break;
            }
        }
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..5 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        let pending = store.snapshot("run").await.unwrap();
        assert_eq!(pending.run.current_node.as_deref(), Some("second"));
        let current = pending
            .executions
            .iter()
            .find(|entry| entry.node_id == "second")
            .unwrap();
        assert_eq!(current.state, NodeState::Running);
        let chat = current.chat.as_ref().unwrap().chat_id.clone();
        let message = stable_id(&["message", &current.id, current.command_id.as_ref().unwrap()]);
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, r#"{"outcome":"pass"}"#.into());
        runtime.defer_done.store(false, Ordering::SeqCst);
        for _ in 0..5 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        assert_eq!(
            store.snapshot("run").await.unwrap().run.state,
            RunState::Completed
        );
        assert_eq!(runtime.chats.lock().unwrap().len(), 1);
        assert_eq!(runtime.commands.lock().unwrap().len(), 2);
        assert_eq!(pending.chat_sessions[0].chat_id, chat);
    }

    #[tokio::test]
    async fn first_shared_turn_ignores_interrupted_event_during_recovery() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("planner".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let current = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        let chat = current.chat.as_ref().unwrap().chat_id.clone();
        runtime
            .events
            .lock()
            .unwrap()
            .entry(chat)
            .or_default()
            .push(RuntimeEvent {
                sequence: 1,
                event: AgentEvent::Done {
                    status: DoneStatus::Interrupted,
                    result: None,
                    error: None,
                    session_id: None,
                },
            });
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        assert_eq!(
            store.snapshot("run").await.unwrap().run.state,
            RunState::Running
        );
        let message = stable_id(&["message", &current.id, current.command_id.as_ref().unwrap()]);
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, r#"{"outcome":"ready"}"#.into());
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        assert_eq!(
            store
                .snapshot("run")
                .await
                .unwrap()
                .run
                .current_node
                .as_deref(),
            Some("gate")
        );
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn keyed_error_marks_step_failed_and_retry_continues_same_chat() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("ticket".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        let before = store.snapshot("run").await.unwrap();
        let execution = before
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        let chat = ChatId(execution.chat.as_ref().unwrap().chat_id.clone());
        let message = stable_id(&[
            "message",
            &execution.id,
            execution.command_id.as_ref().unwrap(),
        ]);
        *runtime.turn_error.lock().unwrap() = Some("Rate limit: try again later".into());
        *runtime.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Errored);
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        let failed = store.snapshot("run").await.unwrap();
        let execution = failed
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        assert_eq!(execution.state, NodeState::Failed);
        assert_eq!(
            execution.outcome.as_deref(),
            Some("Rate limit: try again later")
        );
        assert_eq!(failed.run.state, RunState::Waiting);
        assert!(failed.run.panels.iter().any(|panel| matches!(panel, RunPanel::Agent { summary: Some(text), .. } if text == "Rate limit: try again later")));
        assert!(runtime
            .retry_errored_turn(&chat, "error-entry")
            .await
            .unwrap());
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        assert_eq!(
            store.snapshot("run").await.unwrap().run.state,
            RunState::Running
        );
        *runtime.turn_error.lock().unwrap() = None;
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, r#"{"outcome":"ready"}"#.into());
        *runtime.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Idle);
        for _ in 0..3 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        let after = store.snapshot("run").await.unwrap();
        assert_eq!(after.run.current_node.as_deref(), Some("gate"));
        assert_eq!(after.chat_sessions[0].chat_id, chat.0);
        assert_eq!(runtime.chats.lock().unwrap().len(), 1);
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn later_turn_leaves_visible_confirmation_wait() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("planner".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        let before = store.snapshot("run").await.unwrap();
        let execution = before
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        let message = stable_id(&[
            "message",
            &execution.id,
            execution.command_id.as_ref().unwrap(),
        ]);
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, r#"{"outcome":"ready"}"#.into());
        runtime.later_user.store(true, Ordering::SeqCst);
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        let waiting = store.snapshot("run").await.unwrap();
        assert_eq!(waiting.run.state, RunState::Waiting);
        assert!(waiting.run.panels.iter().any(|panel| matches!(panel, RunPanel::Agent { summary: Some(text), .. } if text == "Waiting to confirm the last turn")));
        assert_eq!(
            waiting
                .executions
                .iter()
                .find(|entry| entry.node_id == "agent")
                .unwrap()
                .state,
            NodeState::Running
        );
    }

    #[tokio::test]
    async fn idle_errored_turn_keeps_the_engine_reason() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("ticket".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        *runtime.turn_error.lock().unwrap() = Some("Harness crashed".into());
        *runtime.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Idle);
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let execution = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        assert_eq!(execution.state, NodeState::Failed);
        assert_eq!(execution.outcome.as_deref(), Some("Harness crashed"));
    }

    #[tokio::test]
    async fn idle_turn_without_success_marker_is_failed() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("ticket".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..4 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let current = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        let message = stable_id(&["message", &current.id, current.command_id.as_ref().unwrap()]);
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, "No outcome".into());
        runtime
            .suppress_completion_marker
            .store(true, Ordering::SeqCst);
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let execution = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        assert_eq!(execution.state, NodeState::Failed);
        assert_eq!(
            execution.outcome.as_deref(),
            Some("The engine ended the turn without reporting success.")
        );
    }

    #[test]
    fn idle_user_only_turn_without_success_marker_reports_failure() {
        let entries = vec![mast_doc::SessionMessageEntry {
            id: "message".into(),
            role: mast_doc::MessageRole::User,
            parts: vec![],
            created_at: 0,
            device_id: "fake".into(),
            status: None,
            continuation_of: None,
        }];
        let mut session: Session = serde_json::from_value(serde_json::json!({"chatId":"chat","deviceId":"fake","status":"idle","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        assert_eq!(
            keyed_turn_error(&entries, "message", &session).as_deref(),
            Some("The engine ended the turn without reporting success.")
        );
        session.status = mast_proto::SessionStatus::Working;
        assert!(keyed_turn_error(&entries, "message", &session).is_none());
        session.status = mast_proto::SessionStatus::Idle;
        session.last_completed_turn = Some("another-turn".into());
        assert!(keyed_turn_error(&entries, "message", &session).is_none());
        let mut old = entries[0].clone();
        old.id = "another-turn".into();
        old.role = mast_doc::MessageRole::Assistant;
        old.status = Some(mast_doc::MessageStatus::Complete);
        let mut with_previous = vec![old];
        with_previous.extend(entries);
        assert_eq!(
            keyed_turn_error(&with_previous, "message", &session).as_deref(),
            Some("The engine ended the turn without reporting success.")
        );
    }

    #[test]
    fn interrupted_turn_is_distinct_from_an_error_or_a_later_turn() {
        let user = mast_doc::SessionMessageEntry { id: "message".into(), role: mast_doc::MessageRole::User, parts: vec![], created_at: 0, device_id: "test".into(), status: None, continuation_of: None };
        let mut assistant = mast_doc::SessionMessageEntry { id: "reply".into(), role: mast_doc::MessageRole::Assistant, parts: vec![], created_at: 1, device_id: "test".into(), status: Some(mast_doc::MessageStatus::Aborted), continuation_of: None };
        assert!(keyed_turn_stopped(&[user.clone(), assistant.clone()], "message"));
        assistant.parts.push(mast_doc::MessagePart::Error { id: "error".into(), message: "failed".into() });
        assert!(!keyed_turn_stopped(&[user.clone(), assistant.clone()], "message"));
        assistant.parts.clear();
        assert!(!keyed_turn_stopped(&[user.clone(), assistant, user], "message"));
    }

    #[tokio::test]
    async fn stopped_ticket_remains_stopped_until_the_execution_continues() {
        let directory = tempfile::tempdir().unwrap();
        let store = setup_workflow(directory.path(), definition());
        let mut snapshot = store.snapshot("run").await.unwrap();
        snapshot.run.ticket_id = Some("ticket".into());
        snapshot.run.current_node = Some("agent".into());
        snapshot.tickets.push(serde_json::from_value(serde_json::json!({
            "id":"ticket", "projectId":"project", "title":"Ticket", "group":"Queued",
            "status":"running", "createdAt":"2026-01-01T00:00:00Z", "updatedAt":"2026-01-01T00:00:00Z"
        })).unwrap());
        let mut stopped = execution(&snapshot, "agent");
        stopped.state = NodeState::Stopped;
        let mut transition = empty_transition(&snapshot);
        transition.run.state = RunState::Waiting;
        transition.executions.push(stopped.clone());
        update_ticket(&snapshot, &mut transition);
        assert_eq!(transition.tickets[0].status, TicketStatus::Stopped);

        snapshot.executions.push(stopped.clone());
        let mut continued = empty_transition(&snapshot);
        continued.run.state = RunState::Running;
        stopped.state = NodeState::Running;
        continued.executions.push(stopped);
        update_ticket(&snapshot, &mut continued);
        assert_eq!(continued.tickets[0].status, TicketStatus::Running);
    }

    #[tokio::test]
    async fn keyed_failure_is_reported_before_checkout_is_recorded() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        initialize_repository(directory.path());
        let mut workflow = definition();
        workflow.version = 2;
        let node = workflow.nodes.get_mut("agent").unwrap();
        node.chat_key = Some("ticket".into());
        node.workspace = Some("worktree".into());
        let mut core = Store::open(directory.path().join("store")).unwrap();
        core.create_project(
            "project",
            serde_json::from_value(
                serde_json::json!({"id":"project","name":"Project","workflowId":"workflow"}),
            )
            .unwrap(),
            Workflow {
                id: "workflow".into(),
                name: "Workflow".into(),
            },
            WorkflowVersion {
                id: "version".into(),
                workflow_id: "workflow".into(),
                definition: workflow,
                layout: None,
            },
        )
        .unwrap();
        core.add_ticket("ticket", serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap(), vec![]).unwrap();
        let run: Run = serde_json::from_value(serde_json::json!({"id":"run","projectId":"project","ticketId":"ticket","workflowVersionId":"version","title":"Run","state":"running","currentNode":"agent","cwd":directory.path()})).unwrap();
        core.start_run("start", run).unwrap();
        let store = Arc::new(CoreStore::new(core));
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        for _ in 0..3 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
        }
        assert!(store.snapshot("run").await.unwrap().run.checkout.is_none());
        *runtime.turn_error.lock().unwrap() = Some("Checkout failed".into());
        *runtime.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Errored);
        Runner::new(store.clone(), runtime.clone())
            .advance("run")
            .await
            .unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert!(snapshot.run.checkout.is_none());
        let execution = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        assert_eq!(execution.state, NodeState::Failed);
        assert_eq!(execution.outcome.as_deref(), Some("Checkout failed"));
    }

    #[tokio::test]
    async fn scheduler_wakes_failed_step_after_retry() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        workflow.nodes.get_mut("agent").unwrap().chat_key = Some("ticket".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        runtime.defer_done.store(true, Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.resume_all().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snapshot = store.snapshot("run").await.unwrap();
                if snapshot.executions.iter().any(|entry| {
                    entry.node_id == "agent"
                        && entry.deadline_ms.is_none()
                        && entry.state == NodeState::Running
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let current = snapshot
            .executions
            .iter()
            .find(|entry| entry.node_id == "agent")
            .unwrap();
        let chat = ChatId(current.chat.as_ref().unwrap().chat_id.clone());
        let message = stable_id(&["message", &current.id, current.command_id.as_ref().unwrap()]);
        *runtime.turn_error.lock().unwrap() = Some("Harness crashed".into());
        *runtime.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Errored);
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if store
                    .snapshot("run")
                    .await
                    .unwrap()
                    .executions
                    .iter()
                    .any(|entry| entry.node_id == "agent" && entry.state == NodeState::Failed)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert!(runtime
            .retry_errored_turn(&chat, "error-entry")
            .await
            .unwrap());
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if store
                    .snapshot("run")
                    .await
                    .unwrap()
                    .executions
                    .iter()
                    .any(|entry| entry.node_id == "agent" && entry.state == NodeState::Running)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        *runtime.turn_error.lock().unwrap() = None;
        runtime
            .transcript_results
            .lock()
            .unwrap()
            .insert(message, r#"{"outcome":"ready"}"#.into());
        *runtime.session_override.lock().unwrap() = Some(mast_proto::SessionStatus::Idle);
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if store
                    .snapshot("run")
                    .await
                    .unwrap()
                    .run
                    .current_node
                    .as_deref()
                    == Some("gate")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(runtime.chats.lock().unwrap().len(), 1);
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn process_restart_recovers_shared_turn_completed_while_runner_stopped() {
        let phase = std::env::var("MAST_NEXT_RESTART_PHASE").ok();
        if phase.is_none() {
            let directory = tempfile::tempdir().unwrap();
            for phase in ["write", "recover"] {
                let status = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "runner::tests::process_restart_recovers_shared_turn_completed_while_runner_stopped", "--nocapture"])
                    .env("MAST_NEXT_RESTART_PHASE", phase)
                    .env("MAST_NEXT_RESTART_PROFILE", directory.path())
                    .env("MAST_MOCK_DELAY_MS", "150")
                    .status().unwrap();
                assert!(status.success(), "restart phase {phase} failed");
            }
            return;
        }
        let root = PathBuf::from(std::env::var_os("MAST_NEXT_RESTART_PROFILE").unwrap())
            .canonicalize()
            .unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let runtime = Arc::new(
            mast_next_runtime::embedded::EmbeddedRuntime::start_fixture(root.join("engine"), port)
                .await
                .unwrap(),
        );
        let store = if phase.as_deref() == Some("write") {
            let workflow = mast_workflow::parse_definition(r#"{"version":2,"name":"test","title":"Test","trigger":{"kind":"manual"},"start":"first","nodes":{"first":{"kind":"agent","title":"First","harness":"mock","prompt":"First","outcomes":["ready"],"chatKey":"planner"},"second":{"kind":"agent","title":"Second","harness":"mock","prompt":"Second","outcomes":["ready"],"chatKey":"planner"},"done":{"kind":"end","title":"Done","result":"success"}},"edges":[{"from":"first","on":"ready","to":"second"},{"from":"second","on":"ready","to":"done"}]}"#).unwrap();
            setup_workflow(&root.join("store"), workflow)
        } else {
            Arc::new(CoreStore::new(Store::open(&root.join("store")).unwrap()))
        };
        if phase.as_deref() == Some("write") {
            for _ in 0..200 {
                let runner = Runner::new(store.clone(), runtime.clone());
                runner.advance("run").await.unwrap();
                let snapshot = store.snapshot("run").await.unwrap();
                if let Some(execution) = snapshot.executions.iter().find(|entry| {
                    entry.node_id == "second"
                        && entry.state == NodeState::Running
                        && entry.deadline_ms.is_none()
                }) {
                    let chat = ChatId(execution.chat.as_ref().unwrap().chat_id.clone());
                    let message = stable_id(&[
                        "message",
                        &execution.id,
                        execution.command_id.as_ref().unwrap(),
                    ]);
                    let mut watch = runtime.watch_transcript(&chat).await.unwrap();
                    let frame = tokio::time::timeout(Duration::from_secs(1), watch.recv())
                        .await
                        .unwrap()
                        .unwrap();
                    let update: mast_doc::TranscriptUpdate = serde_json::from_value(frame).unwrap();
                    let mut entries = Vec::new();
                    mast_doc::apply_transcript_frame(&mut entries, update.frame).unwrap();
                    assert!(
                        completed_turn(&entries, &message).is_none(),
                        "second turn must still be active when the runner stops"
                    );
                    drop(runner);
                    let mut complete = false;
                    for _ in 0..100 {
                        let mut watch = runtime.watch_transcript(&chat).await.unwrap();
                        let frame = tokio::time::timeout(Duration::from_secs(1), watch.recv())
                            .await
                            .unwrap()
                            .unwrap();
                        let update: mast_doc::TranscriptUpdate =
                            serde_json::from_value(frame).unwrap();
                        let mut entries = Vec::new();
                        mast_doc::apply_transcript_frame(&mut entries, update.frame).unwrap();
                        if let Some((assistant, _)) = completed_turn(&entries, &message) {
                            if runtime.last_completed_turn(&chat).await.unwrap().as_deref()
                                == Some(&assistant)
                            {
                                complete = true;
                                break;
                            }
                        }
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    assert!(complete);
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    // Simulate process loss: do not run destructors or shut the engine down.
                    std::process::exit(0);
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("second turn was not dispatched");
        }
        for _ in 0..150 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
            if store.snapshot("run").await.unwrap().run.state == RunState::Completed {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.state, RunState::Completed);
        assert_eq!(snapshot.chat_sessions.len(), 1);
        let chat = ChatId(snapshot.chat_sessions[0].chat_id.clone());
        let mut watch = runtime.watch_transcript(&chat).await.unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(2), watch.recv())
            .await
            .unwrap()
            .unwrap();
        let update: mast_doc::TranscriptUpdate = serde_json::from_value(frame).unwrap();
        let mut entries = Vec::new();
        mast_doc::apply_transcript_frame(&mut entries, update.frame).unwrap();
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry.role == mast_doc::MessageRole::User)
                .count(),
            2
        );
        runtime.shutdown().await;
    }

    #[tokio::test]
    async fn restart_after_each_step_preserves_agent_and_gate() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let project: Project = serde_json::from_value(
            serde_json::json!({"id":"project","name":"Project","workflowId":"workflow"}),
        )
        .unwrap();
        store
            .create_project(
                "project",
                project,
                Workflow {
                    id: "workflow".into(),
                    name: "Workflow".into(),
                },
                WorkflowVersion {
                    id: "version".into(),
                    workflow_id: "workflow".into(),
                    definition: definition(),
                    layout: None,
                },
            )
            .unwrap();
        let run: Run = serde_json::from_value(serde_json::json!({"id":"run","projectId":"project","workflowVersionId":"version","title":"Run","state":"running","currentNode":"agent","cwd":directory.path().to_str().unwrap()})).unwrap();
        store.start_run("start", run).unwrap();
        let store = Arc::new(CoreStore::new(store));
        let runtime = Arc::new(FakeRuntime::default());
        for _ in 0..16 {
            let runner = Runner::new(store.clone(), runtime.clone());
            let result = runner.advance("run").await.unwrap();
            let snapshot = store.snapshot("run").await.unwrap();
            if let Some(ask) = snapshot.asks.iter().find(|ask| ask.resolution.is_none()) {
                let choice = &ask.options[0];
                store
                    .0
                    .lock()
                    .unwrap()
                    .resolve_ask(
                        "answer",
                        &ask.id,
                        AskResolution {
                            key: choice.key.clone(),
                            label: choice.label.clone(),
                            by: "test".into(),
                        },
                    )
                    .unwrap();
            }
            if result == Advance::Finished {
                break;
            }
        }
        assert_eq!(
            store.snapshot("run").await.unwrap().run.state,
            RunState::Completed
        );
        assert_eq!(runtime.commands.lock().unwrap().len(), 1);
        let configs = runtime.configs.lock().unwrap();
        let config = configs.values().next().unwrap();
        assert_eq!(config.harness, HarnessId::Mock);
        assert_eq!(config.model.as_deref(), Some("mock-1"));
        assert_eq!(config.reasoning, Some(mast_proto::ReasoningLevel::High));
        assert_eq!(config.model_options["context"], "test");
        let snapshot = store.0.lock().unwrap().project_snapshot("project").unwrap();
        let chat = &snapshot.chats[0];
        assert_eq!(chat.harness.as_deref(), Some("mock"));
        assert_eq!(chat.model.as_deref(), Some("mock-1"));
        assert_eq!(chat.reasoning.as_deref(), Some("high"));
        assert_eq!(chat.model_options["context"], "test");
    }

    #[tokio::test]
    async fn project_end_records_planner_session_without_interrupting_active_chat() {
        use std::sync::atomic::Ordering;
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        let planner = workflow.nodes.get_mut("agent").unwrap();
        planner.chat_key = Some("planner".into());
        planner.stay_open = Some(true);
        planner.chat_lifetime = Some("project".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        for _ in 0..20 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
            if store
                .snapshot("run")
                .await
                .unwrap()
                .asks
                .iter()
                .any(|ask| ask.resolution.is_none())
            {
                break;
            }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let planner = snapshot
            .chat_sessions
            .iter()
            .find(|session| session.chat_key == "planner")
            .unwrap()
            .clone();
        assert!(!planner.ended);
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.resolution.is_none())
            .unwrap();
        let option = &ask.options[0];
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask(
                "approve",
                &ask.id,
                AskResolution {
                    key: option.key.clone(),
                    label: option.label.clone(),
                    by: "test".into(),
                },
            )
            .unwrap();
        runtime.defer_done.store(true, Ordering::SeqCst);
        let chat = ChatId(planner.chat_id.clone());
        runtime
            .run(
                &chat,
                "external-turn",
                RunRequest {
                    prompt: "Continue after the project".into(),
                    harness: Some(HarnessId::Mock),
                    model: None,
                    reasoning: None,
                    model_options: Default::default(),
                    cwd: directory.path().to_string_lossy().into(),
                    sandbox: SandboxLevel::WorkspaceWrite,
                    auto_approve: false,
                    attachments: vec![],
                    worktree: None,
                    resume: None,
                    instructions: None,
                },
                "external-message".into(),
            )
            .await
            .unwrap();
        for _ in 0..10 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
            if store.snapshot("run").await.unwrap().run.state == RunState::Completed {
                break;
            }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.run.state, RunState::Completed);
        assert!(snapshot.chat_sessions[0].ended);
        assert_eq!(snapshot.chat_sessions[0].chat_id, chat.0);
        assert!(
            runtime
                .deferred_events
                .lock()
                .unwrap()
                .contains_key(&chat.0),
            "the running turn was not interrupted"
        );
        assert_eq!(
            runtime.commands.lock().unwrap().len(),
            2,
            "ending the run dispatched no new command"
        );
        assert!(store
            .0
            .lock()
            .unwrap()
            .project_snapshot("project")
            .unwrap()
            .chats
            .iter()
            .any(|row| row.id == chat.0));
        drop(store);
        let reopened = Store::open(directory.path()).unwrap();
        assert!(reopened.runner_snapshot("run").unwrap().chat_sessions[0].ended);
    }

    #[tokio::test]
    async fn filed_plan_changes_are_delivered_one_at_a_time() {
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        let planner = workflow.nodes.get_mut("agent").unwrap();
        planner.chat_key = Some("planner".into());
        planner.stay_open = Some(true);
        planner.chat_lifetime = Some("project".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(store.clone(), runtime.clone());
        for _ in 0..20 {
            runner.advance("run").await.unwrap();
            if !store.snapshot("run").await.unwrap().asks.is_empty() {
                break;
            }
        }
        let ticket = serde_json::from_value(serde_json::json!({"id":"ticket","projectId":"project","title":"Ticket","group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        {
            let mut core = store.0.lock().unwrap();
            core.add_ticket("ticket", ticket, vec![]).unwrap();
            let mut child = core.runner_snapshot("run").unwrap().run;
            child.id = "child".into();
            child.ticket_id = Some("ticket".into());
            child.parent_run_id = Some("run".into());
            child.generation = 0;
            core.start_run("child", child).unwrap();
            for id in ["change-a", "change-b"] {
                let change = mast_next_core::PlanChange {
                    id: id.into(),
                    project_id: "project".into(),
                    ticket_id: "ticket".into(),
                    run_id: "child".into(),
                    summary: id.into(),
                    details: "change".into(),
                    state: mast_next_core::PlanChangeState::Filed,
                    planner_response: None,
                };
                core.file_plan_change(id, change.clone()).unwrap();
                core.file_plan_change(id, change).unwrap();
            }
        }
        drop(runner);
        drop(store);
        let restart_started = std::time::Instant::now();
        let store = Arc::new(CoreStore::new(Store::open(directory.path()).unwrap()));
        let runner = Runner::new(store.clone(), runtime.clone());
        assert!(store
            .snapshot("run")
            .await
            .unwrap()
            .plan_changes
            .iter()
            .all(|change| change.state == mast_next_core::PlanChangeState::Filed));
        println!(
            "T13 restart and recover filed changes: {:?}",
            restart_started.elapsed()
        );
        *runtime.review_result.lock().unwrap() =
            Some(r#"{"decision":"applied","summary":"Revised","holds":[],"resumes":[]}"#.into());
        runtime
            .lost_send_reply
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let delivery_started = std::time::Instant::now();
        runner.advance("run").await.unwrap();
        assert!(store
            .snapshot("run")
            .await
            .unwrap()
            .plan_changes
            .iter()
            .all(|change| change.state == mast_next_core::PlanChangeState::Filed));
        runtime
            .lost_send_reply
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let runner = Runner::new(store.clone(), runtime.clone());
        runner.advance("run").await.unwrap();
        println!(
            "T13 delivery with one lost acknowledgement: {:?}",
            delivery_started.elapsed()
        );
        let changes = store.snapshot("run").await.unwrap().plan_changes;
        assert_eq!(
            changes
                .iter()
                .filter(|change| change.state == mast_next_core::PlanChangeState::Routed)
                .count(),
            1
        );
        assert_eq!(
            changes
                .iter()
                .filter(|change| change.state == mast_next_core::PlanChangeState::Filed)
                .count(),
            1
        );
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let changes = store.snapshot("run").await.unwrap().plan_changes;
        assert!(changes
            .iter()
            .all(|change| change.state == mast_next_core::PlanChangeState::Resolved));
        *runtime.review_result.lock().unwrap() =
            Some(r#"{"decision":"approval_required","question":"Change the decided API?"}"#.into());
        let change = mast_next_core::PlanChange {
            id: "change-c".into(),
            project_id: "project".into(),
            ticket_id: "ticket".into(),
            run_id: "child".into(),
            summary: "API decision".into(),
            details: "Different API".into(),
            state: mast_next_core::PlanChangeState::Filed,
            planner_response: None,
        };
        store
            .0
            .lock()
            .unwrap()
            .file_plan_change("change-c", change)
            .unwrap();
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.category.as_deref() == Some("planChange"))
            .expect("scope change must ask Michael");
        assert_eq!(ask.detail, "Change the decided API?");
        assert!(ask.resolution.is_none());
        assert!(snapshot.tickets.iter().all(|ticket| ticket.hold.is_none()));
        assert_eq!(
            snapshot
                .plan_changes
                .iter()
                .find(|change| change.id == "change-c")
                .unwrap()
                .state,
            mast_next_core::PlanChangeState::Routed
        );
        runner.advance("run").await.unwrap();
        assert_eq!(
            runtime.commands.lock().unwrap().len(),
            4,
            "an unanswered decision must not send another turn"
        );
        let ask_id = ask.id.clone();
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask(
                "approve-plan-change",
                &ask_id,
                AskResolution {
                    key: "approve".into(),
                    label: "Approve".into(),
                    by: "you".into(),
                },
            )
            .unwrap();
        *runtime.review_result.lock().unwrap() = Some(r#"{"decision":"applied","summary":"API updated","holds":[{"ticketId":"ticket","reason":"Depends on API"}],"resumes":[]}"#.into());
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert!(snapshot.tickets[0]
            .hold
            .as_ref()
            .unwrap()
            .reason
            .contains("API updated"));
        assert_eq!(
            snapshot
                .plan_changes
                .iter()
                .find(|change| change.id == "change-c")
                .unwrap()
                .state,
            mast_next_core::PlanChangeState::Resolved
        );
        let existing_hold = snapshot.tickets[0].hold.clone();
        let change = mast_next_core::PlanChange {
            id: "change-d".into(),
            project_id: "project".into(),
            ticket_id: "ticket".into(),
            run_id: "child".into(),
            summary: "Scope change".into(),
            details: "Additional work".into(),
            state: mast_next_core::PlanChangeState::Filed,
            planner_response: None,
        };
        store
            .0
            .lock()
            .unwrap()
            .file_plan_change("change-d", change)
            .unwrap();
        *runtime.review_result.lock().unwrap() =
            Some(r#"{"decision":"approval_required","question":"Expand scope?"}"#.into());
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        let ask = snapshot
            .asks
            .iter()
            .find(|ask| ask.category.as_deref() == Some("planChange") && ask.resolution.is_none())
            .unwrap();
        store
            .0
            .lock()
            .unwrap()
            .resolve_ask(
                "reject-plan-change",
                &ask.id,
                AskResolution {
                    key: "reject".into(),
                    label: "Reject".into(),
                    by: "you".into(),
                },
            )
            .unwrap();
        *runtime.review_result.lock().unwrap() =
            Some(r#"{"decision":"applied","summary":"unexpected","resumes":["ticket"]}"#.into());
        runner.advance("run").await.unwrap();
        runner.advance("run").await.unwrap();
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.tickets[0].hold, existing_hold);
        assert_eq!(
            snapshot
                .plan_changes
                .iter()
                .find(|change| change.id == "change-d")
                .unwrap()
                .state,
            mast_next_core::PlanChangeState::Resolved
        );
    }

    #[tokio::test]
    async fn failed_project_ends_planner_session_atomically() {
        let directory = tempfile::tempdir().unwrap();
        let mut workflow = definition();
        workflow.version = 2;
        let planner = workflow.nodes.get_mut("agent").unwrap();
        planner.chat_key = Some("planner".into());
        planner.stay_open = Some(true);
        planner.chat_lifetime = Some("project".into());
        let store = setup_workflow(directory.path(), workflow);
        let runtime = Arc::new(FakeRuntime::default());
        for _ in 0..20 {
            Runner::new(store.clone(), runtime.clone())
                .advance("run")
                .await
                .unwrap();
            if store
                .snapshot("run")
                .await
                .unwrap()
                .asks
                .iter()
                .any(|ask| ask.resolution.is_none())
            {
                break;
            }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert!(!snapshot.chat_sessions[0].ended);
        let mut transition = empty_transition(&snapshot);
        transition.run.state = RunState::Failed;
        Runner::new(store.clone(), runtime.clone())
            .commit(&snapshot, transition)
            .await
            .unwrap();
        let ended = store.snapshot("run").await.unwrap();
        assert_eq!(ended.run.state, RunState::Failed);
        assert!(ended.chat_sessions[0].ended);
        assert_eq!(
            runtime.commands.lock().unwrap().len(),
            1,
            "failure does not interrupt the chat"
        );
    }

    #[tokio::test]
    async fn failed_prerequisite_skips_dependent_and_joins_partial_after_independent() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let mut json: serde_json::Value = serde_json::from_str(include_str!("../../workflow/tests/fixtures/cofactr-project.json")).unwrap();
        json["nodes"]["tickets"]["outcomes"] = serde_json::json!(["joined", "partial"]);
        let edges = json["edges"].as_array_mut().unwrap();
        edges.iter_mut().find(|edge| edge["from"] == "tickets").unwrap()["on"] = serde_json::json!("joined");
        edges.push(serde_json::json!({"from":"tickets", "on":"partial", "to":"done"}));
        let definition = mast_workflow::parse_definition(&json.to_string()).unwrap();
        let project: Project = serde_json::from_value(serde_json::json!({"id":"project","name":"Project","workflowId":"workflow"})).unwrap();
        store.create_project("project", project, Workflow { id: "workflow".into(), name: "Workflow".into() }, WorkflowVersion { id: "version".into(), workflow_id: "workflow".into(), definition, layout: None }).unwrap();
        for (id, title) in [("a", "Foundation"), ("b", "Dependent"), ("c", "Independent")] {
            let ticket = serde_json::from_value(serde_json::json!({"id":id,"projectId":"project","title":title,"group":"Queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
            store.add_ticket(id, ticket, vec![]).unwrap();
        }
        store.add_dependency("dependency", mast_next_core::TicketDependency { ticket_id: "b".into(), depends_on_ticket_id: "a".into() }).unwrap();
        let run: Run = serde_json::from_value(serde_json::json!({"id":"run","projectId":"project","workflowVersionId":"version","title":"Run","state":"running","currentNode":"tickets"})).unwrap();
        store.start_run("start", run).unwrap();
        let store = Arc::new(CoreStore::new(store));
        let runner = Runner::new(store.clone(), Arc::new(FakeRuntime::default()));
        for _ in 0..6 {
            runner.advance("run").await.unwrap();
            if store.snapshot("run").await.unwrap().child_runs.len() == 2 { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(snapshot.child_runs.len(), 2);
        assert!(!snapshot.child_runs.iter().any(|child| child.ticket_id.as_deref() == Some("b")));
        for (ticket, state) in [("a", RunState::Failed), ("c", RunState::Completed)] {
            let child = snapshot.child_runs.iter().find(|run| run.ticket_id.as_deref() == Some(ticket)).unwrap();
            let child_snapshot = store.snapshot(&child.id).await.unwrap();
            let mut transition = empty_transition(&child_snapshot);
            transition.run.state = state;
            runner.commit(&child_snapshot, transition).await.unwrap();
        }
        for _ in 0..6 {
            runner.advance("run").await.unwrap();
            let snapshot = store.snapshot("run").await.unwrap();
            if snapshot.executions.iter().any(|execution| execution.node_id == "tickets" && execution.outcome.as_deref() == Some("partial")) { break; }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        let skipped = snapshot.tickets.iter().find(|ticket| ticket.id == "b").unwrap();
        assert_eq!(skipped.status, TicketStatus::Skipped);
        assert_eq!(skipped.skip_reason.as_deref(), Some("Foundation failed"));
        assert!(snapshot.executions.iter().any(|execution| execution.node_id == "tickets" && execution.outcome.as_deref() == Some("partial")));
    }

    #[tokio::test]
    async fn cofactr_fanout_runs_tickets_and_waits_for_humans() {
        let directory = tempfile::tempdir().unwrap();
        initialize_repository(directory.path());
        let mut store = Store::open(directory.path()).unwrap();
        let project: Project = serde_json::from_value(
            serde_json::json!({"id":"project","name":"Project","workflowId":"workflow"}),
        )
        .unwrap();
        let definition = mast_workflow::parse_definition(include_str!(
            "../../workflow/tests/fixtures/cofactr-project.json"
        ))
        .unwrap();
        store
            .create_project(
                "project",
                project,
                Workflow {
                    id: "workflow".into(),
                    name: "Workflow".into(),
                },
                WorkflowVersion {
                    id: "version".into(),
                    workflow_id: "workflow".into(),
                    definition,
                    layout: None,
                },
            )
            .unwrap();
        for index in 0..6 {
            let ticket = serde_json::from_value(serde_json::json!({"id":format!("ticket-{index}"),"projectId":"project","title":"Ticket","group":"Queued","status":"queued","flags":if index == 0 { vec!["ui"] } else { vec![] },"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
            store
                .add_ticket(&format!("ticket-{index}"), ticket, vec![])
                .unwrap();
        }
        store
            .add_dependency(
                "dependency",
                mast_next_core::TicketDependency {
                    ticket_id: "ticket-1".into(),
                    depends_on_ticket_id: "ticket-0".into(),
                },
            )
            .unwrap();
        let run: Run = serde_json::from_value(serde_json::json!({"id":"run","projectId":"project","workflowVersionId":"version","title":"Run","state":"running","currentNode":"tickets","cwd":directory.path().to_str().unwrap(),"defaultChatConfig":{"harness":"mock","model":"dialog-model"}})).unwrap();
        store.start_run("start", run).unwrap();
        let store = Arc::new(CoreStore::new(store));
        let runtime = Arc::new(FakeRuntime::default());
        runtime
            .suppress_chat_updates
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let mut restarted_before_checkout_commit = false;
        let mut review_requested_changes = false;
        for _ in 0..120 {
            // Constructing a runner for each pass exercises recovery without
            // retaining in-memory execution state.
            let runner = Runner::new(store.clone(), runtime.clone());
            for active in store.resumable_runs().await.unwrap() {
                runner.advance(&active.id).await.unwrap();
            }
            if !restarted_before_checkout_commit
                && runtime
                    .dispatches
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(_, _, worktree)| *worktree)
            {
                // The engine has materialized the checkout, but its chat
                // notification was lost before the runner could commit it.
                // The next loop constructs a fresh runner and replays the
                // stable command against the existing chat.
                restarted_before_checkout_commit = true;
                runtime
                    .suppress_chat_updates
                    .store(false, std::sync::atomic::Ordering::SeqCst);
            }
            let snapshot = store.0.lock().unwrap().project_snapshot("project").unwrap();
            for ask in snapshot.asks.iter().filter(|ask| ask.resolution.is_none()) {
                let option = if !review_requested_changes
                    && ask.node_id.as_deref() == Some("review")
                    && ask.ticket_id.as_deref() == Some("ticket-0")
                {
                    review_requested_changes = true;
                    ask.options
                        .iter()
                        .find(|option| option.key == "changes_requested")
                        .unwrap()
                } else {
                    &ask.options[0]
                };
                store
                    .0
                    .lock()
                    .unwrap()
                    .resolve_ask(
                        &format!("answer-{}", ask.id),
                        &ask.id,
                        AskResolution {
                            key: option.key.clone(),
                            label: option.label.clone(),
                            by: "test".into(),
                        },
                    )
                    .unwrap();
            }
            let parent = store.snapshot("run").await.unwrap();
            assert!(
                parent
                    .child_runs
                    .iter()
                    .filter(|run| !matches!(
                        run.state,
                        RunState::Completed | RunState::Done | RunState::Failed | RunState::Stopped
                    ))
                    .count()
                    <= 4
            );
            if parent
                .child_runs
                .iter()
                .any(|run| run.ticket_id.as_deref() == Some("ticket-1"))
            {
                assert!(parent
                    .child_runs
                    .iter()
                    .any(|run| run.ticket_id.as_deref() == Some("ticket-0")
                        && run.state == RunState::Completed));
            }
            if parent.run.state == RunState::Completed {
                break;
            }
        }
        let snapshot = store.snapshot("run").await.unwrap();
        assert_eq!(
            snapshot.run.state,
            RunState::Completed,
            "children: {:?}",
            snapshot
                .child_runs
                .iter()
                .map(|run| (&run.ticket_id, &run.current_node, run.state))
                .collect::<Vec<_>>()
        );
        assert_eq!(snapshot.child_runs.len(), 6);
        assert!(snapshot.chat_sessions.is_empty());
        assert!(snapshot
            .child_runs
            .iter()
            .all(|child| child.default_chat_config == snapshot.run.default_chat_config));
        assert!(snapshot
            .child_runs
            .iter()
            .all(|run| run.state == RunState::Completed));
        assert!(review_requested_changes);
        assert!(restarted_before_checkout_commit);
        assert!(runtime.retries.load(std::sync::atomic::Ordering::SeqCst) > 0);
        assert_eq!(runtime.commands.lock().unwrap().len(), 22);
        let dispatches = runtime.dispatches.lock().unwrap().clone();
        assert_eq!(
            dispatches.iter().filter(|(_, _, creates)| *creates).count(),
            6
        );
        for child in &snapshot.child_runs {
            let checkout = child.checkout.as_ref().expect("ticket has a checkout");
            assert_ne!(checkout.path, directory.path().to_string_lossy());
            let child_snapshot = store.snapshot(&child.id).await.unwrap();
            assert_eq!(child_snapshot.chat_sessions.len(), 1);
            let session = &child_snapshot.chat_sessions[0];
            assert_eq!(session.chat_key, "ticket");
            assert!(!session.ended);
            for execution in child_snapshot.executions.iter().filter(|execution| {
                child_snapshot.definition.definition.nodes[&execution.node_id]
                    .chat_key
                    .as_deref()
                    == Some("ticket")
                    && execution.chat.is_some()
            }) {
                assert_eq!(execution.chat.as_ref().unwrap().chat_id, session.chat_id);
            }
            if child.ticket_id.as_deref() == Some("ticket-0") {
                assert!(child_snapshot.executions.iter().any(|execution| {
                    execution.node_id == "design"
                        && execution
                            .chat
                            .as_ref()
                            .is_some_and(|chat| chat.chat_id == session.chat_id)
                }));
                assert!(
                    child_snapshot
                        .executions
                        .iter()
                        .filter(|execution| {
                            execution.node_id == "implement"
                                && execution
                                    .chat
                                    .as_ref()
                                    .is_some_and(|chat| chat.chat_id == session.chat_id)
                        })
                        .count()
                        >= 2
                );
                assert!(child_snapshot
                    .executions
                    .iter()
                    .filter(|execution| execution.node_id == "implement")
                    .filter_map(|execution| execution.command_id.as_ref())
                    .any(|command| runtime
                        .requests
                        .lock()
                        .unwrap()
                        .get(command)
                        .and_then(|request| request["prompt"].as_str())
                        .is_some_and(
                            |prompt| prompt.contains("Review feedback (changes requested):")
                        )));
            }
            let creator = child_snapshot
                .executions
                .iter()
                .find(|execution| {
                    execution
                        .command_id
                        .as_deref()
                        .is_some_and(|id| id.starts_with("checkout-"))
                })
                .expect("ticket has a checkout creator");
            assert_eq!(
                checkout.branch,
                checkout_branch(
                    child.ticket_id.as_deref().unwrap(),
                    &child.id,
                    &creator.node_id
                )
            );
            for execution in child_snapshot
                .executions
                .iter()
                .filter(|execution| execution.chat.is_some())
            {
                let chat_id = &execution.chat.as_ref().unwrap().chat_id;
                let dispatch = dispatches.iter().find(|(id, _, _)| id == chat_id).unwrap();
                assert_eq!(
                    dispatch.1, checkout.path,
                    "later nodes must reuse the ticket checkout"
                );
            }
        }
    }

    #[tokio::test]
    #[ignore = "fixture-scale timing run; no performance threshold"]
    async fn fixture_scale_run_records_timing() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../next-core/tests/fixtures/real/fixture.json"
        ))
        .unwrap();
        let projects = fixture["projects"].as_array().unwrap();
        let source_tickets = fixture["tickets"].as_array().unwrap();
        let directory = tempfile::tempdir().unwrap();
        initialize_repository(directory.path());
        let mut store = Store::open(directory.path()).unwrap();
        let definition = mast_workflow::parse_definition(include_str!(
            "../../workflow/tests/fixtures/cofactr-project.json"
        ))
        .unwrap();
        let started = std::time::Instant::now();
        let mut root_ids = Vec::new();
        let mut ticket_total = 0;
        for (index, value) in projects.iter().enumerate() {
            let project: Project = serde_json::from_value(value.clone()).unwrap();
            let version = format!("version-{index}");
            store
                .create_project(
                    &format!("project-{index}"),
                    project.clone(),
                    Workflow {
                        id: project.workflow_id.clone(),
                        name: "Workflow".into(),
                    },
                    WorkflowVersion {
                        id: version.clone(),
                        workflow_id: project.workflow_id.clone(),
                        definition: definition.clone(),
                        layout: None,
                    },
                )
                .unwrap();
            for item in 0..(30 + index) {
                let mut ticket = source_tickets[(index * 45 + item) % source_tickets.len()].clone();
                let id = format!("scale-{index}-{item}");
                ticket["id"] = id.clone().into();
                ticket["projectId"] = project.id.clone().into();
                ticket["status"] = "queued".into();
                ticket["nodeId"] = serde_json::Value::Null;
                ticket["flags"] = serde_json::json!([]);
                store
                    .add_ticket(
                        &format!("add-{id}"),
                        serde_json::from_value(ticket).unwrap(),
                        vec![],
                    )
                    .unwrap();
                ticket_total += 1;
            }
            let id = format!("root-{index}");
            let run: Run = serde_json::from_value(serde_json::json!({"id":id,"projectId":project.id,"workflowVersionId":version,"title":"Scale run","state":"running","currentNode":"planning","cwd":directory.path().to_str().unwrap()})).unwrap();
            store
                .start_run(&format!("start-{index}"), run.clone())
                .unwrap();
            root_ids.push(run.id);
        }
        let setup_elapsed = started.elapsed();
        let store = Arc::new(CoreStore::new(store));
        let meter = Arc::new(MeteredStore {
            inner: store.clone(),
            snapshots: std::sync::atomic::AtomicUsize::new(0),
            snapshot_ids: Mutex::new(HashSet::new()),
            transition_total_ns: std::sync::atomic::AtomicU64::new(0),
            transition_samples: Mutex::new(Vec::new()),
        });
        let runtime = Arc::new(FakeRuntime::default());
        let runner = Runner::new(meter.clone(), runtime.clone());
        let execute_started = std::time::Instant::now();
        let mut overhead_samples = Vec::new();
        let mut advance_total_ns = 0_u64;
        let mut resume_measurement = None;
        for _ in 0..500 {
            let resumable = store.resumable_runs().await.unwrap();
            if resume_measurement.is_none() && resumable.len() >= 24 {
                let store = store.clone();
                let runtime = runtime.clone();
                resume_measurement = Some(
                    std::thread::spawn(move || {
                        let executor = tokio::runtime::Builder::new_current_thread()
                            .enable_all()
                            .build()
                            .unwrap();
                        executor.block_on(async move {
                            let expected: HashSet<_> = store
                                .resumable_runs()
                                .await
                                .unwrap()
                                .into_iter()
                                .map(|run| run.id)
                                .collect();
                            let resumed = Arc::new(MeteredStore {
                                inner: store,
                                snapshots: std::sync::atomic::AtomicUsize::new(0),
                                snapshot_ids: Mutex::new(HashSet::new()),
                                transition_total_ns: std::sync::atomic::AtomicU64::new(0),
                                transition_samples: Mutex::new(Vec::new()),
                            });
                            let runner = Runner::new(resumed.clone(), runtime);
                            let start = std::time::Instant::now();
                            runner.resume_all().await.unwrap();
                            tokio::time::timeout(Duration::from_secs(30), async {
                                loop {
                                    if expected.is_subset(&resumed.snapshot_ids.lock().unwrap()) {
                                        break;
                                    }
                                    tokio::task::yield_now().await;
                                }
                            })
                            .await
                            .expect("all runs resumed");
                            let elapsed = start.elapsed();
                            (expected.len(), elapsed)
                        })
                    })
                    .join()
                    .unwrap(),
                );
            }
            for run in resumable {
                use std::sync::atomic::Ordering;
                let before_count = meter.transition_samples.lock().unwrap().len();
                let before_store = meter.transition_total_ns.load(Ordering::Relaxed);
                let before_command = runtime.command_total_ns.load(Ordering::Relaxed);
                let step = std::time::Instant::now();
                runner.advance(&run.id).await.unwrap();
                let elapsed = step.elapsed().as_nanos() as u64;
                advance_total_ns = advance_total_ns.saturating_add(elapsed);
                if meter.transition_samples.lock().unwrap().len() > before_count {
                    let writes = meter.transition_total_ns.load(Ordering::Relaxed) - before_store;
                    let agent = runtime.command_total_ns.load(Ordering::Relaxed) - before_command;
                    overhead_samples.push(elapsed.saturating_sub(writes).saturating_sub(agent));
                }
            }
            for project in projects {
                let project_id = project["id"].as_str().unwrap();
                let snapshot = store
                    .0
                    .lock()
                    .unwrap()
                    .project_snapshot(project_id)
                    .unwrap();
                for ask in snapshot.asks.iter().filter(|ask| ask.resolution.is_none()) {
                    let option = &ask.options[0];
                    store
                        .0
                        .lock()
                        .unwrap()
                        .resolve_ask(
                            &format!("answer-{}", ask.id),
                            &ask.id,
                            AskResolution {
                                key: option.key.clone(),
                                label: option.label.clone(),
                                by: "test".into(),
                            },
                        )
                        .unwrap();
                }
            }
            if store.resumable_runs().await.unwrap().is_empty() {
                break;
            }
        }
        for id in root_ids {
            assert_eq!(
                store.snapshot(&id).await.unwrap().run.state,
                RunState::Completed
            );
        }
        let sessions = projects
            .iter()
            .map(|project| {
                store
                    .0
                    .lock()
                    .unwrap()
                    .project_snapshot(project["id"].as_str().unwrap())
                    .unwrap()
                    .chat_sessions
            })
            .flatten()
            .collect::<Vec<_>>();
        assert_eq!(
            sessions
                .iter()
                .filter(|session| session.chat_key == "planner")
                .count(),
            projects.len()
        );
        fn percentile(samples: &mut [u64], pct: usize) -> f64 {
            samples.sort_unstable();
            samples[(samples.len() - 1) * pct / 100] as f64 / 1_000_000.0
        }
        let mut writes = meter.transition_samples.lock().unwrap().clone();
        let (resume_count, resume_time) =
            resume_measurement.expect("measured restart with active children");
        let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
        assert_eq!(
            unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) },
            0
        );
        let peak_rss = unsafe { usage.assume_init() }.ru_maxrss;
        println!(
            "scale metrics: runner overhead p50={:.3}ms p95={:.3}ms; store transition write p50={:.3}ms p95={:.3}ms; resumed {resume_count} runs in {resume_time:?}; peak RSS {peak_rss} bytes; all advance calls {:?}, store transitions {:?}, mock command work {:?} (no built-in delay)",
            percentile(&mut overhead_samples, 50),
            percentile(&mut overhead_samples, 95),
            percentile(&mut writes, 50),
            percentile(&mut writes, 95),
            Duration::from_nanos(advance_total_ns),
            Duration::from_nanos(
                meter
                    .transition_total_ns
                    .load(std::sync::atomic::Ordering::Relaxed)
            ),
            Duration::from_nanos(
                runtime
                    .command_total_ns
                    .load(std::sync::atomic::Ordering::Relaxed)
            )
        );
        assert_eq!(
            sessions
                .iter()
                .filter(|session| session.chat_key == "ticket")
                .count(),
            ticket_total
        );
        let reviewer_count = runtime.chats.lock().unwrap().len() - sessions.len();
        assert_eq!(reviewer_count, ticket_total);
        println!(
            "fixture scale: {} projects, {ticket_total} tickets, {} planner sessions, {} ticket sessions, {reviewer_count} reviewer chats, {} total chats, setup {:?}, execution {:?}, mock commands {}",
            projects.len(),
            projects.len(),
            ticket_total,
            runtime.chats.lock().unwrap().len(),
            setup_elapsed,
            execute_started.elapsed(),
            runtime.commands.lock().unwrap().len()
        );
    }
}

#[cfg(test)]
mod response_object_tests {
    use super::response_object;

    #[test]
    fn extracts_agent_responses() {
        for text in [
            "Here is the plan.\n```json\n{\"outcome\":\"plan_ready\"}\n```",
            "Here is the plan. {\"outcome\":\"plan_ready\"}",
            "```json\n{\"outcome\":\"old\"}\n```\n```json\n{\"outcome\":\"plan_ready\"}\n```",
            "Broken fence ```json\n{\"outcome\":\"plan_ready\"}",
        ] {
            assert_eq!(response_object(text).unwrap()["outcome"], "plan_ready");
        }
        assert!(response_object("No structured response.").is_none());
    }
}
