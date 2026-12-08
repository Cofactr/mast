use crate::{Definition, Problem, problem};
use std::collections::{BTreeMap, HashSet};

/// Assign each node to the fan-out body that owns it; the root scope is None.
fn scopes(d: &Definition, problems: &mut Vec<Problem>) -> BTreeMap<String, Option<String>> {
    let mut assigned = BTreeMap::new();
    let mut pending = vec![(None::<String>, d.start.clone())];
    let mut visited = HashSet::new();
    while let Some((scope, id)) = pending.pop() {
        if !visited.insert((scope.clone(), id.clone())) {
            continue;
        }
        let Some(node) = d.nodes.get(&id) else {
            continue;
        };
        if let Some(previous) = assigned.get(&id) {
            if previous != &scope {
                problems.push(problem(
                    "ambiguous_scope",
                    Some(&id),
                    format!("‘{}’ belongs to more than one scope.", node.title),
                ));
            }
            continue;
        }
        assigned.insert(id.clone(), scope.clone());
        if let Some(body) = &node.body {
            pending.push((Some(id.clone()), body.entry.clone()));
        }
        for edge in d.edges.iter().filter(|edge| edge.from == id) {
            pending.push((scope.clone(), edge.to.clone()));
            if let Some(exit) = edge
                .loop_rule
                .as_ref()
                .and_then(|rule| rule.on_cap.as_ref())
            {
                pending.push((scope.clone(), exit.clone()));
            }
        }
    }
    assigned
}

/// Reachability within one scope, without descending into fan-out bodies.
fn reaches(
    d: &Definition,
    from: &str,
    to: &str,
    scope: &Option<String>,
    scopes: &BTreeMap<String, Option<String>>,
) -> bool {
    let mut pending = vec![from];
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) || scopes.get(id) != Some(scope) {
            continue;
        }
        if id == to {
            return true;
        }
        for edge in d.edges.iter().filter(|edge| edge.from == id) {
            pending.push(&edge.to);
            if let Some(exit) = edge
                .loop_rule
                .as_ref()
                .and_then(|rule| rule.on_cap.as_deref())
            {
                pending.push(exit);
            }
        }
    }
    false
}

pub(crate) fn validate_v2(d: &Definition, problems: &mut Vec<Problem>) {
    let scopes = scopes(d, problems);
    let mut open: BTreeMap<Option<String>, &str> = BTreeMap::new();
    for (id, node) in &d.nodes {
        if node
            .chat_key
            .as_ref()
            .is_some_and(|key| key.trim().is_empty())
        {
            problems.push(problem(
                "invalid_chat_key",
                Some(id),
                "A shared chat key cannot be empty.".into(),
            ));
        }
        if node.chat_key.is_some() && node.kind != "agent" {
            problems.push(problem(
                "invalid_chat_key",
                Some(id),
                "Only agent steps can share a chat.".into(),
            ));
        }
        for value in [node.harness.as_deref(), node.model.as_deref()]
            .into_iter()
            .flatten()
        {
            if value.starts_with("${") {
                let name = value
                    .strip_prefix("${")
                    .and_then(|rest| rest.strip_suffix('}'));
                if name.is_none_or(|name| {
                    d.parameters
                        .as_ref()
                        .is_none_or(|parameters| !parameters.contains_key(name))
                }) {
                    problems.push(problem(
                        "unknown_parameter",
                        Some(id),
                        format!(
                            "‘{}’ references an unknown parameter ‘{value}’.",
                            node.title
                        ),
                    ));
                }
            }
        }
        if node.stay_open == Some(true) {
            if node.kind != "agent"
                || node
                    .chat_lifetime
                    .as_deref()
                    .is_some_and(|lifetime| lifetime != "project")
            {
                problems.push(problem(
                    "invalid_stay_open",
                    Some(id),
                    "A stay-open step must be an agent with project lifetime.".into(),
                ));
            }
            if let Some(scope) = scopes.get(id) {
                if let Some(previous) = open.insert(scope.clone(), id) {
                    problems.push(problem(
                        "duplicate_stay_open",
                        Some(id),
                        format!("‘{previous}’ and ‘{id}’ both stay open in the same scope."),
                    ));
                }
            }
        } else if node.chat_lifetime.is_some() {
            problems.push(problem(
                "invalid_chat_lifetime",
                Some(id),
                "A chat lifetime requires a stay-open agent.".into(),
            ));
        }
    }
    if let Some(parameters) = &d.parameters {
        for (name, parameter) in parameters {
            let choices: HashSet<_> = parameter.choices.iter().collect();
            if name.trim().is_empty()
                || choices.len() != parameter.choices.len()
                || parameter.choices.is_empty()
                || parameter
                    .choices
                    .iter()
                    .any(|choice| choice.trim().is_empty())
                || !choices.contains(&parameter.default)
            {
                problems.push(problem(
                    "invalid_parameter",
                    None,
                    format!("Parameter ‘{name}’ needs distinct choices and a default among them."),
                ));
            }
        }
    }
    for signal in d.signals.iter().flatten() {
        let mut owner = scopes.get(&signal.from).and_then(|scope| scope.clone());
        let mut ancestor = false;
        let mut ticket_scope = false;
        let mut visited = HashSet::new();
        while let Some(fanout) = owner {
            if !visited.insert(fanout.clone()) {
                break;
            }
            if let Some(node) = d.nodes.get(&fanout) {
                ticket_scope |= node.kind == "fanout"
                    && (node.over.as_deref() == Some("tickets")
                        || node.body.as_ref().and_then(|body| body.scope.as_deref())
                            == Some("ticket"));
            }
            let parent = scopes.get(&fanout).cloned().flatten();
            if parent.is_none()
                && scopes.get(&signal.to) == Some(&None)
                && reaches(d, &signal.to, &fanout, &None, &scopes)
            {
                ancestor = true;
                break;
            }
            owner = parent;
        }
        let target = d.nodes.get(&signal.to);
        if d.nodes
            .get(&signal.from)
            .is_none_or(|node| node.kind != "agent")
            || !ancestor
            || !ticket_scope
            || target.is_none_or(|node| {
                node.kind != "agent"
                    || node.stay_open != Some(true)
                    || node
                        .chat_lifetime
                        .as_deref()
                        .is_some_and(|lifetime| lifetime != "project")
            })
        {
            problems.push(problem("invalid_signal_target", Some(&signal.from), "A plan-change signal must go from a per-ticket agent to its stay-open project ancestor.".into()));
        }
        if signal.payload.kind != "planChange" {
            problems.push(problem(
                "invalid_signal_payload",
                Some(&signal.from),
                "A signal must carry a planChange payload.".into(),
            ));
        }
    }
}
