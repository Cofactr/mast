//! Workflow definitions and validation. This crate does not execute workflows.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use ts_rs::TS;

mod v2;

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    pub version: u32,
    pub name: String,
    pub title: String,
    pub trigger: Trigger,
    pub start: String,
    #[serde(deserialize_with = "deserialize_nodes")]
    pub nodes: BTreeMap<String, Node>,
    pub edges: Vec<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orchestrator: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docs: Option<Vec<Document>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<BTreeMap<String, StateField>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<BTreeMap<String, u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parameters: Option<BTreeMap<String, Parameter>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signals: Option<Vec<SignalEdge>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Parameter {
    pub choices: Vec<String>,
    pub default: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// Resolve a complete parameter reference using a caller's choice or its
/// workflow default. Literal values are returned unchanged.
pub fn resolve_parameter<'a>(
    definition: &'a Definition,
    value: &'a str,
    choice: Option<&'a str>,
) -> Result<&'a str, String> {
    let Some(name) = value
        .strip_prefix("${")
        .and_then(|value| value.strip_suffix('}'))
    else {
        return Ok(value);
    };
    let parameter = definition
        .parameters
        .as_ref()
        .and_then(|parameters| parameters.get(name))
        .ok_or_else(|| format!("unknown workflow parameter {name}"))?;
    Ok(choice
        .filter(|value| !value.is_empty())
        .unwrap_or(&parameter.default))
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SignalEdge {
    pub from: String,
    pub to: String,
    pub payload: SignalPayload,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SignalPayload {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
/// The typed information a ticket sends to its project planner.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanChangePayload {
    pub ticket_id: String,
    pub run_id: String,
    pub summary: String,
    pub proposed_change: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Document {
    pub id: String,
    pub title: String,
    pub note: String,
    pub step: String,
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub art: Option<bool>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct StateField {
    #[serde(rename = "type")]
    pub kind: String,
    pub merge: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
fn deserialize_nodes<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<String, Node>, D::Error> {
    struct Nodes;
    impl<'de> serde::de::Visitor<'de> for Nodes {
        type Value = BTreeMap<String, Node>;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("an object of uniquely named steps")
        }
        fn visit_map<M: serde::de::MapAccess<'de>>(
            self,
            mut map: M,
        ) -> Result<Self::Value, M::Error> {
            let mut nodes = BTreeMap::new();
            while let Some((id, node)) = map.next_entry::<String, Node>()? {
                if nodes.insert(id.clone(), node).is_some() {
                    return Err(serde::de::Error::custom(format!("duplicate node id: {id}")));
                }
            }
            Ok(nodes)
        }
    }
    deserializer.deserialize_map(Nodes)
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Trigger {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cron: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub into: Option<String>,
    #[serde(
        default,
        rename = "maxParallel",
        skip_serializing_if = "Option::is_none"
    )]
    pub max_parallel: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub kind: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcomes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Body>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board: Option<Board>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub makes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub perm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stay_open: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_lifetime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<Ask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approve: Option<Approval>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewer: Option<Reviewer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<Condition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub over: Option<String>,
    #[serde(default, rename = "as", skip_serializing_if = "Option::is_none")]
    pub item_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub concurrency: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub act: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_in: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_out: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout: Option<Timeout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assist: Option<Assistant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub records: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Timeout {
    pub after: String,
    pub outcome: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Assistant {
    pub harness: String,
    pub model: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Condition {
    pub flag: String,
    pub text: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[ts(rename = "WorkflowAsk")]
pub struct Ask {
    pub kind: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<Choice>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Choice {
    pub id: String,
    pub label: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Approval {
    pub by: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destructive: Option<bool>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Reviewer {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Body {
    pub entry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Board {
    pub col: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub need: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Edge {
    pub from: String,
    pub on: String,
    pub to: String,
    #[serde(rename = "loop", default, skip_serializing_if = "Option::is_none")]
    pub loop_rule: Option<LoopRule>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoopRule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cap: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_cap: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<bool>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS, PartialEq)]
pub struct Layout {
    pub positions: BTreeMap<String, Position>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct Problem {
    pub code: String,
    pub node: Option<String>,
    pub message: String,
}
fn problem(code: &str, node: Option<&str>, message: String) -> Problem {
    Problem {
        code: code.into(),
        node: node.map(str::to_owned),
        message,
    }
}
/// Parse a definition without silently replacing duplicate node IDs.
pub fn parse_definition(text: &str) -> Result<Definition, Problem> {
    serde_json::from_str(text).map_err(|error| {
        let message = error.to_string();
        if let Some(rest) = message.strip_prefix("duplicate node id: ") {
            let id = rest.split(" at line ").next().unwrap_or(rest);
            problem(
                "duplicate_id",
                Some(id),
                format!("The step ID ‘{id}’ is used more than once."),
            )
        } else {
            problem(
                "invalid_definition",
                None,
                format!("The workflow could not be read: {message}"),
            )
        }
    })
}
/// Upgrade version 1 without changing its meaning or discarding extensions.
pub fn migrate_definition(mut definition: Definition) -> Result<Definition, Problem> {
    match definition.version {
        1 => definition.version = 2,
        2 => {}
        version => {
            return Err(problem(
                "version",
                None,
                format!("Unsupported workflow version {version}."),
            ));
        }
    }
    Ok(definition)
}

/// Migrate JSON while retaining unknown fields at every nesting level.
/// Duplicate node IDs are rejected before editing the document.
pub fn migrate_document(text: &str) -> Result<String, Problem> {
    let definition = parse_definition(text)?;
    migrate_definition(definition)?;
    let mut value: Value = serde_json::from_str(text)
        .map_err(|error| problem("invalid_definition", None, error.to_string()))?;
    value["version"] = Value::from(2);
    serde_json::to_string(&value)
        .map_err(|error| problem("invalid_definition", None, error.to_string()))
}

fn outcomes(node: &Node) -> Vec<&str> {
    if let Some(v) = &node.outcomes {
        return v.iter().map(String::as_str).collect();
    }
    match node.kind.as_str() {
        "agent" => vec!["done"],
        "gate" => vec!["approved", "rejected"],
        "review" => vec!["approved", "changes_requested"],
        "code" => vec!["done", "abandoned"],
        "fanout" => vec!["joined", "partial"],
        "wait" => vec!["fired", "timeout"],
        _ => vec![],
    }
}
fn next<'a>(definition: &'a Definition, id: &'a str, include_loops: bool) -> Vec<&'a str> {
    let mut result = Vec::new();
    for edge in definition.edges.iter().filter(|e| e.from == id) {
        if include_loops
            || !edge
                .loop_rule
                .as_ref()
                .is_some_and(|r| r.open == Some(true) || r.cap.is_some_and(|c| c > 0))
        {
            result.push(edge.to.as_str());
        }
        if let Some(to) = edge.loop_rule.as_ref().and_then(|r| r.on_cap.as_deref()) {
            result.push(to);
        }
    }
    if let Some(body) = definition.nodes.get(id).and_then(|n| n.body.as_ref()) {
        result.push(&body.entry);
    }
    result
}
fn reachable(definition: &Definition, start: &str, include_loops: bool) -> HashSet<String> {
    let mut seen = HashSet::new();
    let mut stack = vec![start];
    while let Some(id) = stack.pop() {
        if definition.nodes.contains_key(id) && seen.insert(id.to_owned()) {
            stack.extend(next(definition, id, include_loops));
        }
    }
    seen
}
/// Review position is only known when every route places the review on one side of a PR step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReviewPosition {
    BeforePr,
    AfterPr,
    Ambiguous,
}
pub fn review_position(definition: &Definition, id: &str) -> ReviewPosition {
    fn states(d: &Definition, start: &str, stop: Option<&str>) -> (bool, bool) {
        let mut seen = HashSet::new();
        let mut stack = vec![(start.to_owned(), false)];
        let (mut without_pr, mut with_pr) = (false, false);
        while let Some((current, mut has_pr)) = stack.pop() {
            let Some(node) = d.nodes.get(&current) else {
                without_pr = true;
                continue;
            };
            has_pr |= node.makes.as_deref() == Some("pr");
            if !seen.insert((current.clone(), has_pr)) {
                continue;
            }
            let children = next(d, &current, false);
            if stop == Some(current.as_str()) || (stop.is_none() && children.is_empty()) {
                if has_pr {
                    with_pr = true
                } else {
                    without_pr = true
                }
            } else {
                stack.extend(children.into_iter().map(|child| (child.to_owned(), has_pr)));
            }
        }
        (without_pr, with_pr)
    }
    match states(definition, &definition.start, Some(id)) {
        (false, true) => ReviewPosition::AfterPr,
        (true, false) if states(definition, id, None) == (false, true) => ReviewPosition::BeforePr,
        _ => ReviewPosition::Ambiguous,
    }
}
/// Return board labels in graph traversal order, following the body entry.
pub fn board_columns(definition: &Definition, fanout: &str) -> Vec<String> {
    fn visit(d: &Definition, id: &str, seen: &mut HashSet<String>, result: &mut Vec<String>) {
        if !seen.insert(id.to_owned()) {
            return;
        }
        if let Some(node) = d.nodes.get(id) {
            if let Some(board) = &node.board {
                result.push(board.col.clone());
            }
            for edge in d
                .edges
                .iter()
                .filter(|e| e.from == id && e.loop_rule.is_none())
            {
                visit(d, &edge.to, seen, result);
            }
        }
    }
    let mut result = Vec::new();
    if let Some(body) = definition.nodes.get(fanout).and_then(|n| n.body.as_ref()) {
        visit(definition, &body.entry, &mut HashSet::new(), &mut result);
    }
    result
}
pub fn validate(d: &Definition) -> Vec<Problem> {
    let mut problems = Vec::new();
    if d.version != 1 && d.version != 2 {
        problems.push(problem(
            "version",
            None,
            "The workflow version must be 1 or 2.".into(),
        ));
    }
    if ![
        "linear", "github", "list", "none", "schedule", "webhook", "manual", "ticket", "queue",
    ]
    .contains(&d.trigger.kind.as_str())
    {
        problems.push(problem(
            "unknown_trigger_kind",
            None,
            format!("The trigger kind ‘{}’ is unknown.", d.trigger.kind),
        ));
    }
    if d.extra.contains_key("canvas") || d.extra.contains_key("layout") {
        problems.push(problem(
            "layout_in_definition",
            None,
            "Keep the drawing in a separate layout file.".into(),
        ));
    }
    if !d.nodes.contains_key(&d.start) {
        problems.push(problem(
            "missing_start",
            None,
            format!("The first step ‘{}’ does not exist.", d.start),
        ));
    }
    let reached = reachable(d, &d.start, true);
    for (id, node) in &d.nodes {
        if !reached.contains(id) {
            problems.push(problem(
                "unreachable",
                Some(id),
                format!("‘{}’ cannot be reached from the first step.", node.title),
            ));
        }
        if !["agent", "gate", "review", "code", "fanout", "wait", "end"]
            .contains(&node.kind.as_str())
        {
            problems.push(problem(
                "unknown_kind",
                Some(id),
                format!("‘{}’ has an unknown step kind ‘{}’.", node.title, node.kind),
            ));
        }
        if node.kind == "gate" && node.tp.as_deref().is_none_or(str::is_empty) {
            problems.push(problem(
                "missing_gate_type",
                Some(id),
                format!("‘{}’ needs a gate type.", node.title),
            ));
        }
        if let Some(tp) = &node.tp {
            if !["approve", "choose", "ask", "review", "handoff", "answer"].contains(&tp.as_str()) {
                problems.push(problem(
                    "unknown_gate_type",
                    Some(id),
                    format!("‘{}’ has an unknown gate type ‘{}’.", node.title, tp),
                ));
            }
        }
        if node.kind == "review"
            && node
                .reviewer
                .as_ref()
                .is_none_or(|r| !["human", "agent", "agent-then-human"].contains(&r.kind.as_str()))
        {
            problems.push(problem(
                "invalid_reviewer",
                Some(id),
                format!(
                    "‘{}’ needs a human, agent, or agent-then-human reviewer.",
                    node.title
                ),
            ));
        }
        if let Some(inputs) = &node.inputs {
            for input in inputs {
                if ![
                    "diff", "tests", "ci", "work", "options", "row", "plan", "doc", "notes",
                ]
                .contains(&input.as_str())
                {
                    problems.push(problem(
                        "unknown_input",
                        Some(id),
                        format!("‘{}’ has an unknown input ‘{}’.", node.title, input),
                    ));
                }
            }
        }
        if (node.kind == "review" || (node.kind == "gate" && node.tp.as_deref() == Some("review")))
            && d.nodes.values().any(|n| n.makes.as_deref() == Some("pr"))
            && review_position(d, id) == ReviewPosition::Ambiguous
        {
            problems.push(problem(
                "ambiguous_review_position",
                Some(id),
                format!(
                    "The position of ‘{}’ relative to a pull request is unclear.",
                    node.title
                ),
            ));
        }
        for outcome in outcomes(node) {
            let count = d
                .edges
                .iter()
                .filter(|e| e.from == *id && e.on == outcome)
                .count();
            if count == 0 {
                problems.push(problem(
                    "missing_outcome_edge",
                    Some(id),
                    format!("‘{}’ has nowhere to go after ‘{}’.", node.title, outcome),
                ));
            }
            if count > 1 {
                problems.push(problem(
                    "duplicate_outcome_edge",
                    Some(id),
                    format!(
                        "‘{}’ has more than one arrow for ‘{}’.",
                        node.title, outcome
                    ),
                ));
            }
        }
        if let Some(body) = &node.body {
            if !d.nodes.contains_key(&body.entry) {
                problems.push(problem(
                    "missing_body_entry",
                    Some(id),
                    format!("The body of ‘{}’ starts at a missing step.", node.title),
                ));
            }
        }
    }
    if d.version == 2 {
        v2::validate_v2(d, &mut problems);
    }
    // An open edge may be visited indefinitely, so every path around its
    // cycle must contain a human touchpoint. Search for a bypass path.
    fn bypasses_human(d: &Definition, from: &str, to: &str) -> bool {
        let mut pending = vec![from];
        let mut visited = HashSet::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id) {
                continue;
            }
            let Some(node) = d.nodes.get(id) else {
                continue;
            };
            let human = match node.kind.as_str() {
                "gate" | "ask" => node
                    .approve
                    .as_ref()
                    .is_none_or(|approval| approval.by == "you"),
                "review" => node.reviewer.as_ref().is_some_and(|reviewer| {
                    matches!(reviewer.kind.as_str(), "human" | "agent-then-human")
                }),
                "code" => true,
                _ => false,
            };
            if human {
                continue;
            }
            if id == to {
                return true;
            }
            pending.extend(next(d, id, true));
        }
        false
    }
    for edge in &d.edges {
        if !d.nodes.contains_key(&edge.from) || !d.nodes.contains_key(&edge.to) {
            problems.push(problem(
                "missing_edge_node",
                Some(&edge.from),
                format!("An arrow from ‘{}’ refers to a missing step.", edge.from),
            ));
        }
        if let Some(node) = d.nodes.get(&edge.from) {
            if !outcomes(node).contains(&edge.on.as_str()) {
                problems.push(problem(
                    "unknown_outcome",
                    Some(&edge.from),
                    format!("‘{}’ has no outcome named ‘{}’.", node.title, edge.on),
                ));
            }
        }
        if let Some(rule) = &edge.loop_rule {
            if rule.open == Some(true) && bypasses_human(d, &edge.to, &edge.from) {
                problems.push(problem(
                    "open_loop_without_human",
                    Some(&edge.from),
                    "Every path around an open loop must pass through a human step.".into(),
                ));
            }
            if rule.open == Some(true) && (rule.cap.is_some() || rule.on_cap.is_some()) {
                problems.push(problem(
                    "invalid_loop",
                    Some(&edge.from),
                    "An open loop cannot also have a cap or a cap exit.".into(),
                ));
            }
            if rule.open != Some(true)
                && (rule.cap.is_none_or(|c| c == 0)
                    || rule
                        .on_cap
                        .as_ref()
                        .is_none_or(|id| !d.nodes.contains_key(id)))
            {
                problems.push(problem("invalid_loop", Some(&edge.from), "A loop needs a positive cap and a step to visit when it is reached, or it must be open.".into()));
            }
        }
    }
    fn cycle(
        d: &Definition,
        id: &str,
        active: &mut HashSet<String>,
        done: &mut HashSet<String>,
        problems: &mut Vec<Problem>,
    ) {
        if done.contains(id) {
            return;
        }
        if !active.insert(id.to_owned()) {
            problems.push(problem(
                "uncapped_cycle",
                Some(id),
                format!(
                    "The loop through ‘{}’ needs a cap or must be marked open.",
                    id
                ),
            ));
            return;
        }
        for next_id in next(d, id, false) {
            if d.nodes.contains_key(next_id) {
                cycle(d, next_id, active, done, problems);
            }
        }
        active.remove(id);
        done.insert(id.to_owned());
    }
    let mut done = HashSet::new();
    for id in d.nodes.keys() {
        cycle(d, id, &mut HashSet::new(), &mut done, &mut problems);
    }
    problems
}
/// Hash unsafe or long parts using the same SHA-256 and NUL separator as Mast's derive_id.
pub fn request_key(workflow: &str, node: &str, item: &str) -> String {
    fn part(value: &str, role: &str) -> String {
        let reserved = value.len() == 19
            && value.starts_with('h')
            && value[1..]
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase());
        if !value.is_empty()
            && value.len() <= 19
            && !reserved
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        {
            value.to_owned()
        } else {
            let mut hash = Sha256::new();
            hash.update(value.as_bytes());
            hash.update([0]);
            hash.update(role.as_bytes());
            format!("h{}", &format!("{:x}", hash.finalize())[..18])
        }
    }
    format!(
        "wf:{}:{}:{}",
        part(workflow, "workflow"),
        part(node, "node"),
        part(item, "item")
    )
}
pub fn parse_request_key(key: &str) -> Option<(&str, &str, &str)> {
    if key.len() > 64 {
        return None;
    }
    let parts: Vec<_> = key.split(':').collect();
    if parts.len() != 4
        || parts[0] != "wf"
        || parts[1..].iter().any(|p| {
            p.is_empty()
                || p.len() > 19
                || !p
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        })
    {
        return None;
    }
    Some((parts[1], parts[2], parts[3]))
}

/// Render steps in deterministic traversal order, including each fan-out body.
pub fn render_prose(d: &Definition) -> String {
    fn visit(d: &Definition, id: &str, seen: &mut HashSet<String>, lines: &mut Vec<String>) {
        if !seen.insert(id.to_owned()) {
            return;
        }
        if let Some(node) = d.nodes.get(id) {
            lines.push(format!(
                "The step is ‘{}’.",
                node.title.trim_end_matches('.')
            ));
            if d.version == 2 {
                if let Some(key) = &node.chat_key {
                    lines.push(format!(
                        "This step uses the shared chat ‘{key}’ in its scope."
                    ));
                }
                if node.stay_open == Some(true) {
                    lines.push("This chat stays open until the project ends.".into());
                }
            }
            if let Some(condition) = node.when.as_ref().map(|w| w.text.as_str()) {
                lines.push(format!(
                    "This step applies to {}.",
                    condition.trim_end_matches('.')
                ));
            }
            let instruction = if node.kind == "agent" {
                node.prompt.as_deref()
            } else if node.kind == "gate" || node.kind == "review" {
                node.ask.as_ref().map(|a| a.text.as_str())
            } else {
                node.note.as_deref()
            };
            if let Some(instruction) = instruction.filter(|s| !s.is_empty()) {
                lines.push(instruction.to_owned());
            }
            if let Some(body) = &node.body {
                lines.push("The following steps run for each item.".into());
                visit(d, &body.entry, seen, lines);
                lines.push("The per-item steps are listed above.".into());
            }
            if d.version == 2 {
                for signal in d
                    .signals
                    .iter()
                    .flatten()
                    .filter(|signal| signal.from == id)
                {
                    let destination = d
                        .nodes
                        .get(&signal.to)
                        .map(|node| node.title.as_str())
                        .unwrap_or(&signal.to);
                    lines.push(format!(
                        "Plan changes are sent to ‘{destination}’ as a planChange signal."
                    ));
                }
            }
            for edge in d.edges.iter().filter(|e| e.from == id) {
                let destination = d
                    .nodes
                    .get(&edge.to)
                    .map(|n| n.title.as_str())
                    .unwrap_or(&edge.to);
                lines.push(format!(
                    "After ‘{}’ ends with ‘{}’, go to ‘{}’.",
                    node.title, edge.on, destination
                ));
                if let Some(rule) = &edge.loop_rule {
                    if rule.open == Some(true) {
                        lines.push("This loop has no limit.".into());
                    } else if let Some(cap) = rule.cap {
                        let on_cap = rule
                            .on_cap
                            .as_deref()
                            .and_then(|id| d.nodes.get(id).map(|n| n.title.as_str()).or(Some(id)))
                            .unwrap_or("an unspecified step");
                        lines.push(format!(
                            "After {cap} trips around this loop, go to ‘{on_cap}’."
                        ));
                    }
                }
            }
            for edge in d
                .edges
                .iter()
                .filter(|e| e.from == id && e.loop_rule.is_none())
            {
                visit(d, &edge.to, seen, lines);
            }
        }
    }
    let mut lines = vec![format!(
        "This workflow is called ‘{}’.",
        d.title.trim_end_matches('.')
    )];
    lines.push(
        match d.trigger.kind.as_str() {
            "linear" => "It starts from Linear.",
            "github" => "It starts from GitHub.",
            "list" => "It starts from a list.",
            "none" => "There is no source for items.",
            "schedule" => "It starts on a schedule.",
            "webhook" => "It starts from a webhook.",
            _ => "It starts from a request.",
        }
        .into(),
    );
    if d.version == 2 {
        for (name, parameter) in d.parameters.iter().flatten() {
            lines.push(format!(
                "Parameter ‘{name}’ defaults to ‘{}’; choices: {}.",
                parameter.default,
                parameter.choices.join(", ")
            ));
        }
    }
    visit(d, &d.start, &mut HashSet::new(), &mut lines);
    lines.join("\n") + "\n"
}
pub fn managed_instructions(d: &Definition) -> String {
    format!(
        "<!-- BEGIN MAST WORKFLOW -->\n{}<!-- END MAST WORKFLOW -->\n",
        render_prose(d)
    )
}
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
pub struct PatchOperation {
    pub op: String,
    pub path: String,
    #[serde(
        default,
        deserialize_with = "deserialize_patch_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub value: Option<Value>,
}
fn deserialize_patch_value<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}
#[derive(Debug, thiserror::Error)]
pub enum PatchError {
    #[error("Patch operation {index}: {message}")]
    Operation { index: usize, message: String },
    #[error("The patched definition is invalid: {0}")]
    Definition(String),
    #[error("The patched definition has validation problems")]
    Validation(Vec<Problem>),
}
/// Apply all operations to a copy and return it only if the result validates.
pub fn apply_patch(
    definition: &Definition,
    operations: &[PatchOperation],
) -> Result<Definition, PatchError> {
    let mut value =
        serde_json::to_value(definition).map_err(|e| PatchError::Definition(e.to_string()))?;
    for (index, operation) in operations.iter().enumerate() {
        let fail = |message: &str| PatchError::Operation {
            index,
            message: message.into(),
        };
        if !["add", "remove", "replace"].contains(&operation.op.as_str()) {
            return Err(fail("Only add, remove and replace are supported."));
        }
        if operation.path.is_empty() {
            value = if operation.op == "remove" {
                Value::Null
            } else {
                operation
                    .value
                    .clone()
                    .ok_or_else(|| fail("A value is required."))?
            };
            continue;
        }
        if !operation.path.starts_with('/') {
            return Err(fail("The path must start with a slash."));
        }
        let mut tokens = Vec::new();
        for token in operation.path[1..].split('/') {
            let mut decoded = String::new();
            let mut chars = token.chars();
            while let Some(c) = chars.next() {
                if c == '~' {
                    match chars.next() {
                        Some('0') => decoded.push('~'),
                        Some('1') => decoded.push('/'),
                        _ => return Err(fail("The path contains an invalid escape.")),
                    }
                } else {
                    decoded.push(c);
                }
            }
            tokens.push(decoded);
        }
        let (last, parents) = tokens.split_last().expect("path has a token");
        let mut parent = &mut value;
        for token in parents {
            parent = match parent {
                Value::Object(map) => map.get_mut(token),
                Value::Array(array) => array_index(token).and_then(|i| array.get_mut(i)),
                _ => None,
            }
            .ok_or_else(|| fail("The parent path does not exist."))?;
        }
        match parent {
            Value::Object(map) => {
                if operation.op != "add" && !map.contains_key(last) {
                    return Err(fail("The path does not exist."));
                }
                if operation.op == "remove" {
                    map.remove(last);
                } else {
                    map.insert(
                        last.clone(),
                        operation
                            .value
                            .clone()
                            .ok_or_else(|| fail("A value is required."))?,
                    );
                }
            }
            Value::Array(array) => {
                let position = if last == "-" && operation.op == "add" {
                    array.len()
                } else {
                    array_index(last).ok_or_else(|| fail("Invalid array index."))?
                };
                if position > array.len() || (operation.op != "add" && position == array.len()) {
                    return Err(fail("The array index is out of bounds."));
                }
                match operation.op.as_str() {
                    "remove" => {
                        array.remove(position);
                    }
                    "add" => array.insert(
                        position,
                        operation
                            .value
                            .clone()
                            .ok_or_else(|| fail("A value is required."))?,
                    ),
                    _ => {
                        array[position] = operation
                            .value
                            .clone()
                            .ok_or_else(|| fail("A value is required."))?
                    }
                }
            }
            _ => return Err(fail("The parent is not an object or array.")),
        }
    }
    let result: Definition =
        serde_json::from_value(value).map_err(|e| PatchError::Definition(e.to_string()))?;
    let problems = validate(&result);
    if !problems.is_empty() {
        return Err(PatchError::Validation(problems));
    }
    Ok(result)
}
fn array_index(token: &str) -> Option<usize> {
    if token.is_empty()
        || (token.len() > 1 && token.starts_with('0'))
        || !token.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    token.parse().ok()
}
