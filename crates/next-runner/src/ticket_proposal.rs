//! Validation of the ticket list returned with a planning outcome.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProposedTicket {
    pub key: String,
    pub title: String,
    pub description: String,
    pub depends_on: Vec<String>,
}

pub(crate) fn parse_ticket_proposal(result: &str) -> Result<Vec<ProposedTicket>, String> {
    let payload: serde_json::Value = serde_json::from_str(result)
        .map_err(|_| "The planner response must be a JSON object.".to_owned())?;
    let tickets = payload
        .get("tickets")
        .ok_or("The planner response is missing tickets.")?;
    let tickets: Vec<ProposedTicket> = serde_json::from_value(tickets.clone())
        .map_err(|error| format!("Invalid tickets: {error}"))?;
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
    for ticket in &tickets {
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
    fn visit(
        index: usize,
        tickets: &[ProposedTicket],
        indices: &HashMap<&str, usize>,
        marks: &mut [u8],
    ) -> bool {
        if marks[index] == 1 {
            return false;
        }
        if marks[index] == 2 {
            return true;
        }
        marks[index] = 1;
        for dependency in &tickets[index].depends_on {
            if !visit(indices[dependency.as_str()], tickets, indices, marks) {
                return false;
            }
        }
        marks[index] = 2;
        true
    }
    let mut marks = vec![0; tickets.len()];
    if (0..tickets.len()).any(|index| !visit(index, &tickets, &indices, &mut marks)) {
        return Err("Ticket dependencies contain a cycle.".into());
    }
    Ok(tickets)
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
