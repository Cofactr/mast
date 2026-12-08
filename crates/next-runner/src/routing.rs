//! Deterministic edge selection and loop safety checks.

use mast_workflow::{Definition, Edge};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum RouteError {
    #[error("node {node} has no unique edge for outcome {outcome}")]
    MissingEdge { node: String, outcome: String },
    #[error("loop from {0} has no safe cap or human gate")]
    UnsafeLoop(String),
}

fn human(kind: &str) -> bool {
    matches!(kind, "gate" | "review" | "ask")
}

/// An open loop is safe only if every path around it crosses a human node.
pub fn validate_loops(definition: &Definition) -> Result<(), RouteError> {
    for edge in &definition.edges {
        let Some(rule) = &edge.loop_rule else {
            continue;
        };
        if rule.open == Some(true) && rule.cap.is_none() && rule.on_cap.is_none() {
            let mut pending = vec![edge.to.as_str()];
            let mut visited = HashSet::new();
            while let Some(node) = pending.pop() {
                if !visited.insert(node) {
                    continue;
                }
                let Some(current) = definition.nodes.get(node) else {
                    return Err(RouteError::UnsafeLoop(edge.from.clone()));
                };
                if human(&current.kind) {
                    continue;
                }
                if node == edge.from {
                    return Err(RouteError::UnsafeLoop(edge.from.clone()));
                }
                pending.extend(
                    definition
                        .edges
                        .iter()
                        .filter(|candidate| candidate.from == node)
                        .map(|candidate| candidate.to.as_str()),
                );
            }
        } else if rule.open != Some(true)
            && rule.cap.is_some_and(|cap| cap > 0)
            && rule
                .on_cap
                .as_ref()
                .is_some_and(|id| definition.nodes.contains_key(id))
        {
            continue;
        } else {
            return Err(RouteError::UnsafeLoop(edge.from.clone()));
        }
    }
    Ok(())
}

/// Select an edge and update its durable traversal counter. The cap exit is
/// taken before traversing the edge again once `cap` traversals have occurred.
pub fn route(
    definition: &Definition,
    node: &str,
    outcome: &str,
    counters: &mut BTreeMap<String, u32>,
) -> Result<String, RouteError> {
    let mut matches = definition
        .edges
        .iter()
        .filter(|edge| edge.from == node && edge.on == outcome);
    let missing = || RouteError::MissingEdge {
        node: node.into(),
        outcome: outcome.into(),
    };
    let edge = matches.next().ok_or_else(missing)?;
    if matches.next().is_some() {
        return Err(missing());
    }
    Ok(route_edge(edge, counters))
}

fn route_edge(edge: &Edge, counters: &mut BTreeMap<String, u32>) -> String {
    if let Some(rule) = &edge.loop_rule {
        let key = format!("{}\u{0}{}\u{0}{}", edge.from, edge.on, edge.to);
        let count = counters.entry(key).or_default();
        if let (Some(cap), Some(on_cap)) = (rule.cap, &rule.on_cap) {
            if *count >= cap {
                return on_cap.clone();
            }
        }
        *count = count.saturating_add(1);
    }
    edge.to.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Definition {
        mast_workflow::parse_definition(include_str!(
            "../../workflow/tests/fixtures/cofactr-project.json"
        ))
        .unwrap()
    }

    #[test]
    fn open_loops_require_a_human_on_every_route() {
        let mut definition = fixture();
        assert_eq!(validate_loops(&definition), Ok(()));
        definition.nodes.get_mut("answer-questions").unwrap().kind = "agent".into();
        assert!(matches!(
            validate_loops(&definition),
            Err(RouteError::UnsafeLoop(_))
        ));
    }

    #[test]
    fn bounded_loop_takes_its_cap_exit() {
        let mut definition = fixture();
        let edge = definition
            .edges
            .iter_mut()
            .find(|edge| edge.from == "review" && edge.on == "changes_requested")
            .unwrap();
        edge.loop_rule = Some(mast_workflow::LoopRule {
            cap: Some(2),
            on_cap: Some("done".into()),
            open: None,
            extra: Default::default(),
        });
        let mut counts = BTreeMap::new();
        assert_eq!(
            route(&definition, "review", "changes_requested", &mut counts).unwrap(),
            "implement"
        );
        assert_eq!(
            route(&definition, "review", "changes_requested", &mut counts).unwrap(),
            "implement"
        );
        assert_eq!(
            route(&definition, "review", "changes_requested", &mut counts).unwrap(),
            "done"
        );
    }
}
