use mast_next_core::*;
use ts_rs::TS;

#[test]
#[ignore = "explicit TypeScript generation"]
fn export_planner_types() {
    let destination = std::path::PathBuf::from(std::env::var_os("MAST_NEXT_TYPES_OUT").unwrap());
    macro_rules! export { ($($kind:ty),* $(,)?) => { $(<$kind>::export_all_to(&destination).unwrap();)* }; }
    export!(Ticket, TicketHold, PlanChangeState, PlanChangePayload, PlanChange, ChatSession, PlannerCommand, BoardView, InboxGroup, MapProject, ProjectSnapshot, RunnerSnapshot);
}
