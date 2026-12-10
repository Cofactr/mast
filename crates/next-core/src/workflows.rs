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
        let invalid = inspect_workflow(
            r#"{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"missing","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]}"#,
        );
        assert!(invalid.definition.is_some());
        assert!(!invalid.problems.is_empty());
        assert!(invalid.prose.is_some());
    }

    #[test]
    fn inspection_renders_valid_definition() {
        let result = inspect_workflow(
            r#"{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]}"#,
        );
        assert!(result.problems.is_empty());
        assert!(result.prose.unwrap().contains("Done"));
    }
}

/// Store operations used by the workflow editor. The adapter keeps the bridge
/// independent of the persistence implementation while that implementation is
/// developed alongside the editor.
pub mod storage {
    use crate::{Result, RunState, Ticket, Workflow, WorkflowVersion};
    pub use mast_workflow::PatchOperation;
    use mast_workflow::{Definition, Layout};
    use serde::{Deserialize, Serialize};
    use ts_rs::TS;

    #[derive(Clone, Debug, Serialize, Deserialize, TS)]
    #[serde(rename_all = "camelCase")]
    pub struct WorkflowLibrary {
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        pub archived_workflows: Vec<String>,
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        pub archived_versions: Vec<String>,
        pub workflows: Vec<Workflow>,
        pub versions: Vec<WorkflowVersion>,
    }

    #[derive(Clone, Debug, Serialize, Deserialize, TS)]
    #[serde(rename_all = "camelCase")]
    pub struct ProjectWorkflow {
        pub project_id: String,
        pub workflow_id: String,
        pub version_id: String,
        pub overrides: Vec<PatchOperation>,
        pub effective_version_id: String,
        pub effective_definition: Definition,
        pub layout: Option<Layout>,
    }

    #[derive(Clone, Debug, Serialize, Deserialize, TS)]
    #[serde(rename_all = "camelCase")]
    pub struct WorkflowPinnedRun {
        pub run_id: String,
        pub ticket_id: Option<String>,
        pub workflow_version_id: String,
        pub state: RunState,
    }

    #[derive(Clone, Debug, Serialize, Deserialize, TS)]
    #[serde(rename_all = "camelCase")]
    pub struct WorkflowUpgradePreview {
        pub project_id: String,
        pub current: Option<ProjectWorkflow>,
        pub proposed: ProjectWorkflow,
        pub pinned_runs: Vec<WorkflowPinnedRun>,
        pub affected_tickets: Vec<Ticket>,
    }

    pub const COFACTR_PRESET: &str =
        include_str!("../../workflow/tests/fixtures/cofactr-project.json");

    pub trait WorkflowStorage {
        fn seed_workflow_if_empty(
            &mut self,
            operation_id: &str,
            workflow: Workflow,
            version: WorkflowVersion,
        ) -> Result<()>;
        fn workflow_library(&self) -> Result<WorkflowLibrary>;
        fn project_workflow(&self, project_id: &str) -> Result<Option<ProjectWorkflow>>;
        fn create_workflow(
            &mut self,
            operation_id: &str,
            workflow: Workflow,
            version: WorkflowVersion,
        ) -> Result<()>;
        fn save_workflow_version(
            &mut self,
            operation_id: &str,
            version: WorkflowVersion,
        ) -> Result<()>;
        fn preview_project_workflow(
            &self,
            project_id: &str,
            version_id: &str,
            overrides: Vec<PatchOperation>,
        ) -> Result<WorkflowUpgradePreview>;
        fn set_project_workflow(
            &mut self,
            operation_id: &str,
            project_id: &str,
            expected_effective_version_id: Option<&str>,
            version_id: &str,
            overrides: Vec<PatchOperation>,
            effective_version_id: &str,
        ) -> Result<()>;
    }
}
