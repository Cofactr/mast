//! Validation of the ticket list returned with a planning outcome.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

#[derive(Clone, Debug, Deserialize, Serialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProposedTicket {
    pub key: String,
    pub title: String,
    pub description: String,
    pub depends_on: Vec<String>,
}

/// Errors that mean the planner supplied no proposal, including older persisted asks.
pub fn is_missing_proposal(error: &str) -> bool {
    matches!(
        error,
        "The planner response is missing tickets."
            | "The ticket list must not be empty."
            | "The planner response is missing tickets, and the project has no open tickets."
            | "The planner proposed no tickets, and the project has no open tickets."
    )
}

pub fn plan_ticket_id(ask_id: &str, key: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(ask_id.as_bytes());
    hash.update([0]);
    hash.update(key.as_bytes());
    format!("plan-{}", &format!("{:x}", hash.finalize())[..32])
}

pub fn parse_ticket_proposal(result: &str) -> Result<Vec<ProposedTicket>, String> {
    let payload: serde_json::Value = serde_json::from_str(result)
        .map_err(|_| "The planner response must be a JSON object.".to_owned())?;
    let tickets = payload
        .get("tickets")
        .ok_or("The planner response is missing tickets.")?;
    let tickets: Vec<ProposedTicket> = serde_json::from_value(tickets.clone())
        .map_err(|error| format!("Invalid tickets: {error}"))?;
    validate_ticket_proposal(&tickets)?;
    Ok(tickets)
}

pub fn validate_ticket_proposal(tickets: &[ProposedTicket]) -> Result<(), String> {
    if tickets.is_empty() {
        return Err("The ticket list must not be empty.".into());
    }
    let mut indices = HashMap::new();
    for (index, ticket) in tickets.iter().enumerate() {
        if ticket.key.trim().is_empty()
            || ticket.title.trim().is_empty()
            || ticket.description.trim().is_empty()
        {
            return Err("Each ticket needs a key, title and description.".into());
        }
        if indices.insert(ticket.key.as_str(), index).is_some() {
            return Err(format!("Duplicate ticket key: {}.", ticket.key));
        }
    }
    for ticket in tickets {
        let mut dependencies = HashSet::new();
        for dependency in &ticket.depends_on {
            if !indices.contains_key(dependency.as_str())
                || dependency == &ticket.key
                || !dependencies.insert(dependency)
            {
                return Err(format!(
                    "Invalid dependency {dependency} on ticket {}.",
                    ticket.key
                ));
            }
        }
    }
    let mut remaining: Vec<usize> = tickets
        .iter()
        .map(|ticket| ticket.depends_on.len())
        .collect();
    let mut dependents = vec![Vec::new(); tickets.len()];
    for (index, ticket) in tickets.iter().enumerate() {
        for dependency in &ticket.depends_on {
            dependents[indices[dependency.as_str()]].push(index);
        }
    }
    let mut ready: Vec<usize> = remaining
        .iter()
        .enumerate()
        .filter_map(|(index, count)| (*count == 0).then_some(index))
        .collect();
    let mut visited = 0;
    while let Some(index) = ready.pop() {
        visited += 1;
        for &dependent in &dependents[index] {
            remaining[dependent] -= 1;
            if remaining[dependent] == 0 {
                ready.push(dependent);
            }
        }
    }
    if visited != tickets.len() {
        return Err("Ticket dependencies contain a cycle.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ticket_dependencies() {
        let valid = r#"{"outcome":"plan_ready","tickets":[{"key":"a","title":"A","description":"First","dependsOn":[]},{"key":"b","title":"B","description":"Second","dependsOn":["a"]}]}"#;
        assert_eq!(parse_ticket_proposal(valid).unwrap().len(), 2);
        assert!(parse_ticket_proposal(r#"{"outcome":"plan_ready"}"#).is_err());
        assert!(parse_ticket_proposal(&valid.replace("[\"a\"]", "[\"missing\"]")).is_err());
        assert!(
            parse_ticket_proposal(&valid.replace("\"dependsOn\":[]", "\"dependsOn\":[\"b\"]"))
                .is_err()
        );
    }
}
