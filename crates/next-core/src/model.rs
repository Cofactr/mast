use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub workflow_id: String,
    #[serde(default)]
    pub execution_root: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub preset: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub source_workflow: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub ticket_prefix: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub state: Option<ProjectState>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub space_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub last_start_config: Option<LastStartConfig>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LastStartConfig {
    pub harness: String,
    pub model: Option<String>,
    pub reasoning: Option<String>,
    pub model_options: BTreeMap<String, String>,
    pub worktree: String,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProjectState {
    Planned,
    Started,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub id: String,
    pub name: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub id: String,
    pub name: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowVersion {
    pub id: String,
    pub workflow_id: String,
    pub definition: mast_workflow::Definition,
    pub layout: Option<mast_workflow::Layout>,
}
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
    pub overrides: Vec<mast_workflow::PatchOperation>,
    pub effective_version_id: String,
    pub effective_definition: mast_workflow::Definition,
    pub layout: Option<mast_workflow::Layout>,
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
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPinnedRun {
    pub run_id: String,
    pub ticket_id: Option<String>,
    pub workflow_version_id: String,
    pub state: RunState,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    pub id: String,
    pub project_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub description: Option<String>,
    pub node_id: Option<String>,
    pub group: String,
    pub status: TicketStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub skip_reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub chat_config: Option<ChatConfig>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub hold: Option<TicketHold>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub flags: Vec<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub pull_request: Option<PullRequestRef>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub side_gate: Option<SideGate>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub source: Option<TicketSource>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub linear: Option<LinearReference>,
}
/// A hold is separate from execution status: recording it does not interrupt a running node.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TicketHold {
    pub reason: String,
}

/// Durable history used to deliver the reason after a ticket is resumed.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HoldNotice {
    pub ticket_id: String,
    pub reason: String,
    pub held_at: Option<String>,
    pub resumed_at: Option<String>,
    pub notice_delivered: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub delivered_command_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TicketNotice {
    pub id: String,
    pub ticket_id: String,
    pub text: String,
    pub command_id: Option<String>,
    pub delivered: bool,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlanChangeState {
    Filed,
    Routed,
    Resolved,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanChangePayload {
    pub ticket: String,
    pub summary: String,
    pub details: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanChange {
    pub id: String,
    pub project_id: String,
    pub ticket_id: String,
    pub run_id: String,
    pub summary: String,
    pub details: String,
    pub state: PlanChangeState,
    pub planner_response: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatSession {
    pub run_id: String,
    pub chat_key: String,
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "is_false")]
    #[ts(as = "Option<_>", optional)]
    pub ended: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PlannerCommand {
    Hold {
        ticket_id: String,
        reason: String,
        operation_id: String,
    },
    Resume {
        ticket_id: String,
        operation_id: String,
    },
    FilePlanChange {
        change: PlanChange,
        operation_id: String,
    },
    RoutePlanChange {
        change_id: String,
        operation_id: String,
    },
    ResolvePlanChange {
        change_id: String,
        planner_response: String,
        operation_id: String,
    },
    PutChatSession {
        session: ChatSession,
        operation_id: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TicketSource {
    pub kind: TicketSourceKind,
    pub id: String,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
pub enum TicketSourceKind {
    #[serde(rename = "mast-work-item")]
    MastWorkItem,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinearReference {
    pub id: Option<String>,
    pub url: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportPlan {
    pub project: Project,
    pub workflow: Workflow,
    pub version: WorkflowVersion,
    pub tickets: Vec<Ticket>,
    pub dependencies: Vec<TicketDependency>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestRef {
    #[ts(type = "number")]
    pub number: u64,
    pub url: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SideGate {
    pub question: String,
    pub options: Vec<AskOption>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TicketStatus {
    Queued,
    Running,
    Waiting,
    Done,
    Failed,
    Stopped,
    Skipped,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TicketDependency {
    pub ticket_id: String,
    pub depends_on_ticket_id: String,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunState {
    Queued,
    Running,
    Waiting,
    Done,
    Completed,
    Failed,
    Stopped,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum NodeState {
    Pending,
    Planned,
    Running,
    Waiting,
    Done,
    Completed,
    Failed,
    Auto,
    Stopped,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub project_id: String,
    pub ticket_id: Option<String>,
    pub workflow_version_id: String,
    pub title: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub task: Option<String>,
    pub state: RunState,
    pub current_node: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub default_chat_config: Option<ChatConfig>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub checkout: Option<RunCheckout>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub parent_run_id: Option<String>,
    #[serde(default)]
    pub parent_execution_id: Option<String>,
    #[serde(default)]
    #[ts(type = "number")]
    pub generation: u64,
    #[serde(default)]
    pub loop_counts: BTreeMap<String, u32>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    #[ts(type = "number | null", optional = nullable)]
    pub elapsed_ms: Option<u64>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub panels: Vec<RunPanel>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatConfig {
    pub harness: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub reasoning: Option<String>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub model_options: BTreeMap<String, serde_json::Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunCheckout {
    pub path: String,
    pub branch: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub base_commit: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunPanel {
    Agent {
        id: String,
        #[serde(rename = "nodeId")]
        node_id: String,
        title: String,
        summary: Option<String>,
        #[serde(default)]
        verbs: Vec<String>,
        #[serde(default)]
        state: Option<String>,
        #[serde(default)]
        progress: Option<PanelProgress>,
    },
    Gate {
        id: String,
        #[serde(rename = "nodeId")]
        node_id: String,
        #[serde(rename = "askId")]
        ask_id: String,
        title: String,
        detail: String,
    },
    Review {
        id: String,
        #[serde(rename = "nodeId")]
        node_id: String,
        round: u32,
        state: String,
        title: String,
        comment: Option<String>,
    },
    Metrics {
        id: String,
        #[serde(rename = "nodeId")]
        node_id: String,
        metrics: Vec<String>,
    },
    Note {
        id: String,
        #[serde(rename = "nodeId")]
        node_id: String,
        title: String,
        text: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PanelProgress {
    pub done: u32,
    pub total: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeExecution {
    pub id: String,
    pub run_id: String,
    pub node_id: String,
    pub state: NodeState,
    pub chat: Option<ChatRef>,
    #[serde(default)]
    pub visit: u32,
    #[serde(default)]
    pub command_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub checkout_base: Option<String>,
    #[serde(default)]
    pub outcome: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub proposed_tickets: Option<Vec<crate::ticket_proposal::ProposedTicket>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub proposal_turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub proposal_error: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub deadline_ms: Option<i64>,
    #[serde(default)]
    pub child_run_ids: Vec<String>,
    #[serde(default)]
    #[ts(type = "number | null", optional = nullable)]
    pub elapsed_ms: Option<u64>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub panels: Vec<RunPanel>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AskOption {
    pub key: String,
    pub label: String,
    pub danger: bool,
    pub primary: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AskResolution {
    pub key: String,
    pub label: String,
    pub by: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanFeedback {
    pub id: String,
    pub action: String,
    pub note: String,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AskKind {
    #[serde(alias = "Question", alias = "ask", alias = "choose")]
    Question,
    #[serde(alias = "Approval", alias = "approve", alias = "review")]
    Approval,
    #[serde(alias = "Ready to merge", alias = "handoff")]
    ReadyToMerge,
    #[serde(alias = "notice")]
    Unknown,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    pub project_id: String,
    pub ticket_id: Option<String>,
    pub run_id: Option<String>,
    pub node_id: Option<String>,
    pub kind: AskKind,
    pub title: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub proposed_tickets: Option<Vec<crate::ticket_proposal::ProposedTicket>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub proposal_turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub plan_feedback: Option<PlanFeedback>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub proposal_error: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub owner_chat_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub owner_role: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub raised_at: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub category: Option<String>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub destructive: bool,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub round: Option<u32>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub inputs: Vec<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub batch_label: Option<String>,
    pub options: Vec<AskOption>,
    pub resolution: Option<AskResolution>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub id: String,
    pub project_id: String,
    pub ticket_id: Option<String>,
    pub kind: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub details: Option<EvidenceDetails>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EvidenceDetails {
    Diff { files: Vec<DiffFile> },
    Tests { rows: Vec<EvidenceRow> },
    Ci { rows: Vec<EvidenceRow> },
    SheetRows { rows: Vec<EvidenceRow> },
    ReleaseNotes { notes: Vec<String> },
    Findings { findings: Vec<Finding> },
    PlanSteps { steps: Vec<String> },
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffFile {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    pub lines: Vec<DiffLine>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub text: String,
    pub note: Option<String>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineKind {
    Context,
    Addition,
    Deletion,
    Hunk,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceRow {
    pub cells: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub id: String,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub text: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub severity: Option<FindingSeverity>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FindingSeverity {
    Info,
    Minor,
    Major,
    Blocker,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub id: String,
    pub project_id: String,
    pub ticket_id: Option<String>,
    pub state: String,
    pub title: String,
    pub comments: Vec<ReviewComment>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub drafts: Vec<ReviewDraft>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub round: u32,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub reviewer: Option<ReviewerRef>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub post: Option<ReviewPost>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDraft {
    pub id: String,
    pub path: String,
    pub line: u32,
    pub text: String,
}
/// A human-requested GitHub review attempt, including uncertain outcomes.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPost {
    pub operation_id: String,
    pub pull_request_url: String,
    pub event: String,
    pub body: String,
    pub attempted_at: String,
    pub github_review_id: Option<String>,
    pub github_review_url: Option<String>,
    pub error: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewerRef {
    pub kind: ReviewerKind,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub chat_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub role: Option<String>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReviewerKind {
    Agent,
    Human,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    pub id: String,
    pub author: String,
    pub text: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub file: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub line: Option<u32>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub side: Option<ReviewSide>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub round: Option<u32>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReviewSide {
    Left,
    Right,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: String,
    pub project_id: Option<String>,
    pub kind: String,
    pub text: String,
    #[ts(type = "string")]
    pub timestamp: chrono::DateTime<chrono::FixedOffset>,
}
/// A persisted runtime chat. Transient activity remains on the runtime stream.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub project_id: Option<String>,
    pub ticket_id: Option<String>,
    pub role: Option<String>,
    pub name: String,
    pub harness: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub reasoning: Option<String>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub model_options: BTreeMap<String, serde_json::Value>,
    pub state: ChatState,
    pub started_at: Option<String>,
    pub waiting_on_ask_id: Option<String>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub archived: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ChatState {
    Working,
    Waiting,
    Needs,
    Idle,
    Error,
}
/// Independent canvas geometry; workflow definitions do not contain map layout.
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapLayout {
    pub regions: Vec<MapRegion>,
    pub project_positions: BTreeMap<String, MapPosition>,
    pub workflow_positions: BTreeMap<String, MapPosition>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapRegion {
    pub id: String,
    pub name: String,
    pub subtitle: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapPosition {
    pub region_id: Option<String>,
    pub x: f64,
    pub y: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatRef {
    pub chat_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardColumn {
    pub label: String,
    pub node_id: Option<String>,
    pub folded: bool,
    pub open_ask_count: usize,
    pub tickets: Vec<Ticket>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardView {
    pub project_id: String,
    pub columns: Vec<BoardColumn>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub open_plan_change_count: usize,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub plan_change_counts: BTreeMap<String, usize>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InboxGroup {
    pub project_id: String,
    pub asks: Vec<Ask>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub plan_changes: Vec<PlanChange>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub held_tickets: Vec<Ticket>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub open_plan_change_count: usize,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub plan_change_counts: BTreeMap<String, usize>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InboxView {
    pub groups: Vec<InboxGroup>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapProject {
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub open_plan_change_count: usize,
    pub project: Project,
    pub ticket_count: usize,
    pub open_ask_count: usize,
    pub running_count: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapView {
    pub projects: Vec<MapProject>,
    pub layout: MapLayout,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkflowSummary {
    pub workflow_id: String,
    pub effective_version_id: String,
    pub shared_version_id: String,
    pub has_overrides: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshot {
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub archived_tickets: Vec<String>,
    #[ts(type = "number")]
    pub revision: u64,
    pub project: Project,
    #[serde(default)]
    #[ts(optional)]
    pub project_workflow: Option<ProjectWorkflowSummary>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub plan_changes: Vec<PlanChange>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub chat_sessions: Vec<ChatSession>,
    pub workflows: Vec<Workflow>,
    pub workflow_versions: Vec<WorkflowVersion>,
    pub tickets: Vec<Ticket>,
    pub dependencies: Vec<TicketDependency>,
    pub runs: Vec<Run>,
    pub node_executions: Vec<NodeExecution>,
    pub chats: Vec<Chat>,
    pub asks: Vec<Ask>,
    pub evidence: Vec<Evidence>,
    pub reviews: Vec<Review>,
    pub events: Vec<Event>,
    pub board: BoardView,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedProjectSummary {
    pub id: String,
    pub name: String,
    pub deleted_at: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySnapshot {
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub archived_projects: Vec<Project>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub deleted_workflows: Vec<DeletedProjectSummary>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub deleted_workflow_versions: Vec<DeletedProjectSummary>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub archived_chats: Vec<Chat>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub deleted_chats: Vec<DeletedProjectSummary>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub deleted_tickets: Vec<DeletedProjectSummary>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub deleted_projects: Vec<DeletedProjectSummary>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSnapshot {
    #[ts(type = "number")]
    pub revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub changed_project_id: Option<String>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub spaces: Vec<Space>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub events: Vec<Event>,
    pub map: MapView,
    pub chats: Vec<Chat>,
    pub inbox: InboxView,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunnerSnapshot {
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub chats: Vec<Chat>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub chat_sessions: Vec<ChatSession>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub plan_changes: Vec<PlanChange>,
    pub run: Run,
    pub definition: WorkflowVersion,
    pub executions: Vec<NodeExecution>,
    pub asks: Vec<Ask>,
    pub tickets: Vec<Ticket>,
    pub dependencies: Vec<TicketDependency>,
    pub child_runs: Vec<Run>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunnerTransition {
    pub run: Run,
    pub executions: Vec<NodeExecution>,
    pub asks: Vec<Ask>,
    pub child_runs: Vec<Run>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub chats: Vec<Chat>,
    #[serde(default)]
    pub tickets: Vec<Ticket>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub reviews: Vec<Review>,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub evidence: Vec<Evidence>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TransitionResult {
    Applied,
    Replayed,
    Conflict,
}
