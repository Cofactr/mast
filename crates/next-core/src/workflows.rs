//! Validation and rendering of workflow definitions for Mast Next.
use mast_workflow::{Definition, Problem, parse_definition, render_prose, validate};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The parsed definition is available only when the input can be read.
/// A nonempty problem list prevents saving it as a version.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowInspection {
    pub definition: Option<Definition>,
    pub problems: Vec<Problem>,
    pub prose: Option<String>,
}

pub fn inspect_workflow(text: &str) -> WorkflowInspection {
    match parse_definition(text) {
        Ok(definition) => WorkflowInspection {
            problems: validate(&definition),
            prose: Some(render_prose(&definition)),
            definition: Some(definition),
        },
        Err(problem) => WorkflowInspection {
            definition: None,
            problems: vec![problem],
            prose: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspection_reports_parse_and_validation_problems() {
        let malformed = inspect_workflow("{");
        assert!(malformed.definition.is_none());
        assert_eq!(malformed.problems[0].code, "invalid_definition");
        let invalid = inspect_workflow(r#"{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"missing","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]}"#);
        assert!(invalid.definition.is_some());
        assert!(!invalid.problems.is_empty());
        assert!(invalid.prose.is_some());
    }

    #[test]
    fn inspection_renders_valid_definition() {
        let result = inspect_workflow(r#"{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]}"#);
        assert!(result.problems.is_empty());
        assert!(result.prose.unwrap().contains("Done"));
    }
}
