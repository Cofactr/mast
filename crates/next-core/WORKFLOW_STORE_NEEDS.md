# Workflow store contract needed by the editor

T1b owns the model and store implementation. The workflow editor will call the following API through an adapter. All types below are public from `mast_next_core`, derive `Clone`, `Debug`, `Serialize`, `Deserialize`, and `TS`, and use camelCase on the wire. `PatchOperation` is `mast_workflow::PatchOperation`; `Definition`, `Layout`, and `Problem` are the corresponding `mast_workflow` types. IDs are nonempty strings supplied by the caller. Mutations use the existing operation-id replay and transaction semantics.

```rust
pub struct WorkflowLibrary {
    pub workflows: Vec<Workflow>,
    pub versions: Vec<WorkflowVersion>,
}

pub struct ProjectWorkflow {
    pub project_id: String,
    pub workflow_id: String,
    /// The shared version selected by this project.
    pub version_id: String,
    /// Operations against that shared definition, in order.
    pub overrides: Vec<PatchOperation>,
    /// Immutable version executed by new runs, including the overrides.
    pub effective_version_id: String,
    pub effective_definition: Definition,
    pub layout: Option<Layout>,
}

pub struct WorkflowUpgradePreview {
    pub project_id: String,
    pub current: Option<ProjectWorkflow>,
    pub proposed: ProjectWorkflow,
    /// Running, waiting, and queued runs stay pinned to their existing version.
    pub pinned_runs: Vec<WorkflowPinnedRun>,
    /// Tickets without such a run use the proposed definition on their next run.
    pub affected_tickets: Vec<Ticket>,
}

pub struct WorkflowPinnedRun {
    pub run_id: String,
    pub ticket_id: Option<String>,
    pub workflow_version_id: String,
    pub state: RunState,
}

impl Store {
    pub fn workflow_library(&self) -> Result<WorkflowLibrary>;
    pub fn project_workflow(&self, project_id: &str) -> Result<Option<ProjectWorkflow>>;

    /// Create the preset and its first version only if the library is still empty,
    /// checking and writing in the same transaction. Otherwise leave it unchanged.
    pub fn seed_workflow_if_empty(&mut self, operation_id: &str,
        workflow: Workflow, version: WorkflowVersion) -> Result<()>;
    /// Create a library entry and its first immutable version atomically.
    pub fn create_workflow(&mut self, operation_id: &str,
        workflow: Workflow, version: WorkflowVersion) -> Result<()>;
    /// Add an immutable version to an existing library workflow without changing
    /// any project's selection. Existing IDs cannot be overwritten.
    pub fn save_workflow_version(&mut self, operation_id: &str,
        version: WorkflowVersion) -> Result<()>;

    /// Compute the exact target and impact; does not mutate the store.
    pub fn preview_project_workflow(&self, project_id: &str,
        version_id: &str, overrides: Vec<PatchOperation>)
        -> Result<WorkflowUpgradePreview>;
    /// Atomically attach or upgrade a project and its overrides. Reject if its
    /// current effective version differs from the preview's expected value; None means the project has no workflow.
    pub fn set_project_workflow(&mut self, operation_id: &str,
        project_id: &str, expected_effective_version_id: Option<&str>,
        version_id: &str, overrides: Vec<PatchOperation>,
        effective_version_id: &str) -> Result<()>;
}
```

Validation is enforced in the store, including `mast_workflow::validate` for saved definitions and `mast_workflow::apply_patch` for overrides. Reject invalid definitions, patches, missing records, workflow/version mismatches, duplicate version IDs, and stale expected selections without changing anything. Expose useful problem details to the caller rather than silently discarding them. Empty overrides select the shared version directly; otherwise persist an immutable effective version under the supplied ID, associated with its shared workflow. Replays with the same operation and payload succeed; reusing an operation ID with a different payload fails. A project's selection and patch are independent of every other project. Running, waiting, and queued runs retain their pinned effective version and definition, including after a subsequent override or upgrade; future runs use the project's current effective version. Run creation must enforce that selection atomically. Project snapshots and subscriptions must reflect the project's selected effective definition, including board columns; library reads must exclude internal effective versions. Existing attached projects must migrate to their current active workflow version with an empty patch. An unattached imported project returns None; preview and attach must accept it. A fork is `save_workflow_version` with the effective edited definition, then `set_project_workflow` selecting that version with an empty patch.

Preview must apply the proposed patch and validate before reporting; compare current and proposed definitions in the UI. `affected_tickets` excludes tickets represented by a pinned run, and the preview lists those runs separately. `set_project_workflow` revalidates inside its transaction; the expected effective version protects the preview from concurrent changes. Tests should cover independent project selections, immutability and replay, overrides including invalid patches, stale previews, run pinning across changes, migration, and subscription updates.
