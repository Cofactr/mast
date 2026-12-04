# Project import store contract

`mast_next_core` exports these serde camelCase types:

```rust
pub struct TicketSource { pub kind: TicketSourceKind, pub id: String }
pub enum TicketSourceKind { MastWorkItem } // JSON: "mast-work-item"
pub struct LinearReference { pub id: Option<String>, pub url: Option<String> }
// Ticket gains #[serde(default)] source: Option<TicketSource> and
// linear: Option<LinearReference>.
pub struct ImportPlan {
    pub project: Project,
    pub workflow: Workflow,
    pub version: WorkflowVersion,
    pub tickets: Vec<Ticket>,
    pub dependencies: Vec<TicketDependency>,
}
impl Store {
    pub fn apply_project_import(&mut self, plan: ImportPlan, operation_id: &str) -> Result<()>;
    pub fn undo_project_import(&mut self, project_id: &str, operation_id: &str) -> Result<()>;
}
```

Each ticket in the plan must have a nonempty `mast-work-item` source id and a
unique proposed ticket id; its `project_id` is the plan project id. Dependencies
refer to proposed ids in this plan, or to tickets already in the target project.
The store matches an existing imported ticket by `(project_id, source.kind,
source.id)` and preserves its existing local id. It remaps dependency endpoints
to those local ids. A proposed id already owned by a different record, duplicate
source ids, invalid dependencies, or conflicting workflow ownership fails the
whole transaction. The plan includes the complete imported ticket set for this
application; records absent from it are retained. Source status and timestamps
are supplied by the importer; missing values are not fabricated by the store.

Creating a project requires the supplied workflow and valid version. For an
existing project its workflow id must match; existing workflow/version ids may
only be reused for identical records. The version becomes active. One operation
id and its complete plan form an idempotent transaction; replay does not notify
or change revisions, and reuse with different input is rejected. A successful
application emits project and global snapshots.

Undo reverses the latest successful application for that project, including
restoring previous values and dependencies rather than deleting preexisting
records. It is refused if any run, chat, or ask references an imported ticket,
or if affected imported records have changed since application. Undo itself is
an idempotent operation and publishes snapshots. A newly created project may be
removed only if no additional records would be lost. The receipt and data are
persisted together. Failed or refused operations do not partially mutate data.
