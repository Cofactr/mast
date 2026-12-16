//! Structured plan-change requests emitted by ticket turns.

use mast_workflow::PlanChangePayload;

/// Read the plan-change blocks from the same JSON object as the node outcome.
/// The runner supplies the ticket and run identities; an agent cannot file a
/// change on behalf of another ticket by changing the block.
pub(crate) fn parse_requests(
    text: &str,
    ticket_id: &str,
    run_id: &str,
) -> Result<Vec<PlanChangePayload>, String> {
    let Some(value) = crate::runner::response_object(text).or_else(|| serde_json::from_str::<serde_json::Value>(text).ok()) else {
        return Ok(Vec::new());
    };
    let Some(requests) = value.get("planChanges") else {
        return Ok(Vec::new());
    };
    let requests = requests
        .as_array()
        .ok_or_else(|| "planChanges must be an array".to_owned())?;
    requests
        .iter()
        .map(|request| {
            let summary = request
                .get("summary")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| "plan change needs a summary".to_owned())?;
            let proposed_change = request
                .get("proposedChange")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| "plan change needs a proposedChange".to_owned())?;
            Ok(PlanChangePayload {
                ticket_id: ticket_id.to_owned(),
                run_id: run_id.to_owned(),
                summary: summary.to_owned(),
                proposed_change: proposed_change.to_owned(),
                extra: Default::default(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_multiple_requests_with_trusted_identity() {
        let requests = parse_requests(
            r#"{"outcome":"done","planChanges":[{"ticketId":"other","summary":"API","proposedChange":"Add endpoint"},{"summary":"UI","proposedChange":"Add column"}]}"#,
            "ticket-1", "run-1",
        ).unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests
            .iter()
            .all(|r| r.ticket_id == "ticket-1" && r.run_id == "run-1"));
        assert_eq!(requests[0].proposed_change, "Add endpoint");
    }

    #[test]
    fn rejects_incomplete_requests_instead_of_silently_dropping_them() {
        assert!(parse_requests(r#"{"planChanges":[{"summary":"API"}]}"#, "t", "r").is_err());
        assert!(parse_requests(r#"{"planChanges":{}}"#, "t", "r").is_err());
        assert!(parse_requests(r#"{"outcome":"done"}"#, "t", "r")
            .unwrap()
            .is_empty());
    }
}
