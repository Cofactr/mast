//! Workflow definitions and validation. This crate does not execute workflows.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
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
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Trigger {
    pub kind: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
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
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Body {
    pub entry: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Board {
    pub col: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Edge {
    pub from: String,
    pub on: String,
    pub to: String,
    #[serde(rename = "loop", default, skip_serializing_if = "Option::is_none")]
    pub loop_rule: Option<LoopRule>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoopRule {
    pub cap: Option<u32>,
    pub on_cap: Option<String>,
    pub open: Option<bool>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Layout {
    pub positions: BTreeMap<String, Position>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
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
        if include_loops {
            if let Some(to) = edge.loop_rule.as_ref().and_then(|r| r.on_cap.as_deref()) {
                result.push(to);
            }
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
    let mut before = false;
    let mut after = false;
    for (pr, node) in &definition.nodes {
        if node.makes.as_deref() == Some("pr") {
            before |= reachable(definition, id, false).contains(pr);
            after |= reachable(definition, pr, false).contains(id);
        }
    }
    match (before, after) {
        (true, false) => ReviewPosition::BeforePr,
        (false, true) => ReviewPosition::AfterPr,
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
    if d.version != 1 {
        problems.push(problem(
            "version",
            None,
            "The workflow version must be 1.".into(),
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
        if node.kind == "review"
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
            if !d.edges.iter().any(|e| e.from == *id && e.on == outcome) {
                problems.push(problem(
                    "missing_outcome_edge",
                    Some(id),
                    format!("‘{}’ has nowhere to go after ‘{}’.", node.title, outcome),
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
    for edge in &d.edges {
        if !d.nodes.contains_key(&edge.from) || !d.nodes.contains_key(&edge.to) {
            problems.push(problem(
                "missing_edge_node",
                Some(&edge.from),
                format!("An arrow from ‘{}’ refers to a missing step.", edge.from),
            ));
        }
        if let Some(rule) = &edge.loop_rule {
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
        if !value.is_empty()
            && value.len() <= 19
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
            format!("{:x}", hash.finalize())[..19].to_owned()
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
                "The next step is ‘{}’.",
                node.title.trim_end_matches('.')
            ));
            if let Some(condition) = node
                .extra
                .get("when")
                .and_then(|v| v.get("text"))
                .and_then(Value::as_str)
            {
                lines.push(format!(
                    "This step applies to {}.",
                    condition.trim_end_matches('.')
                ));
            }
            let instruction = if node.kind == "agent" {
                node.extra.get("prompt").and_then(Value::as_str)
            } else if node.kind == "gate" || node.kind == "review" {
                node.extra
                    .get("ask")
                    .and_then(|v| v.get("text"))
                    .and_then(Value::as_str)
            } else {
                node.extra.get("note").and_then(Value::as_str)
            };
            if let Some(instruction) = instruction.filter(|s| !s.is_empty()) {
                lines.push(instruction.to_owned());
            }
            if let Some(body) = &node.body {
                lines.push("The following steps run for each item.".into());
                visit(d, &body.entry, seen, lines);
            }
            for edge in d
                .edges
                .iter()
                .filter(|e| e.from == id && e.loop_rule.is_some())
            {
                let destination = d
                    .nodes
                    .get(&edge.to)
                    .map(|n| n.title.as_str())
                    .unwrap_or(&edge.to);
                lines.push(format!("After ‘{}’, return to ‘{}’.", edge.on, destination));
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
    visit(d, &d.start, &mut HashSet::new(), &mut lines);
    lines.join("\n") + "\n"
}
pub fn managed_instructions(d: &Definition) -> String {
    format!(
        "<!-- BEGIN MAST WORKFLOW -->\n{}<!-- END MAST WORKFLOW -->\n",
        render_prose(d)
    )
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PatchOperation {
    pub op: String,
    pub path: String,
    #[serde(default, deserialize_with = "deserialize_patch_value")]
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
                Value::Array(array) => token.parse::<usize>().ok().and_then(|i| array.get_mut(i)),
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
                    if last.len() > 1 && last.starts_with('0') {
                        return Err(fail("Invalid array index."));
                    }
                    last.parse::<usize>()
                        .map_err(|_| fail("Invalid array index."))?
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
