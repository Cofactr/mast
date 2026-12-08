use mast_next_core::model::*;
use std::path::Path;
use ts_rs::TS;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let destination =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/mast-next/src/api/generated");
    std::fs::create_dir_all(&destination)?;
    macro_rules! export {
        ($($type:ty),* $(,)?) => { $(<$type>::export_all_to(&destination)?;)* };
    }
    export!(
        Project,
        ProjectState,
        Space,
        PullRequestRef,
        SideGate,
        AskKind,
        ReviewSide,
        RunPanel,
        PanelProgress,
        EvidenceDetails,
        DiffFile,
        DiffLine,
        DiffLineKind,
        EvidenceRow,
        Finding,
        FindingSeverity,
        ReviewerRef,
        ReviewerKind,
        Workflow,
        WorkflowVersion,
        WorkflowLibrary,
        ProjectWorkflow,
        WorkflowUpgradePreview,
        WorkflowPinnedRun,
        Ticket,
        TicketHold,
        PlanChangeState,
        PlanChangePayload,
        PlanChange,
        ChatSession,
        PlannerCommand,
        TicketSource,
        TicketSourceKind,
        LinearReference,
        ImportPlan,
        TicketStatus,
        TicketDependency,
        Run,
        RunCheckout,
        ChatConfig,
        RunState,
        NodeExecution,
        NodeState,
        AskOption,
        AskResolution,
        Ask,
        Evidence,
        Review,
        ReviewComment,
        Event,
        ChatRef,
        Chat,
        ChatState,
        MapLayout,
        MapRegion,
        MapPosition,
        BoardColumn,
        BoardView,
        InboxGroup,
        InboxView,
        MapProject,
        MapView,
        ProjectSnapshot,
        GlobalSnapshot,
        RunnerSnapshot,
        RunnerTransition,
        TransitionResult,
        mast_workflow::Problem,
        mast_workflow::PatchOperation
    );
    Ok(())
}
