//! Storage boundary for durable runner transitions.

use async_trait::async_trait;
pub use mast_next_core::{Run, RunnerSnapshot, RunnerTransition, TransitionResult};

/// Each mutation is atomic with its operation ledger entry. In particular,
/// timeout and a human answer compete in the same transaction.
#[async_trait]
pub trait RunnerStore: Send + Sync {
    async fn use_existing_plan_tickets(&self, op: &str, id: &str, generation: u64) -> Result<(), String>;
    async fn revise_plan_proposal(&self, op: &str, id: &str, generation: u64, expected_turn: Option<String>, expected_feedback: Option<String>, turn: String, tickets: Option<Vec<mast_next_core::ticket_proposal::ProposedTicket>>, error: Option<String>) -> Result<(), String>;
    async fn project_snapshot(
        &self,
        project_id: &str,
    ) -> Result<mast_next_core::ProjectSnapshot, String>;
    async fn snapshot(&self, run_id: &str) -> Result<RunnerSnapshot, String>;
    async fn subscribe_runs(
        &self,
    ) -> Result<tokio::sync::mpsc::Receiver<mast_next_core::RunChange>, String>;
    async fn resumable_runs(&self) -> Result<Vec<Run>, String>;
    async fn start_run(&self, operation_id: &str, run: Run) -> Result<(), String>;
    async fn put_chat_session(
        &self,
        operation_id: &str,
        session: mast_next_core::ChatSession,
    ) -> Result<(), String>;
    async fn file_plan_change(
        &self,
        operation_id: &str,
        change: mast_next_core::PlanChange,
    ) -> Result<(), String>;
    async fn route_plan_change(&self, operation_id: &str, change_id: &str) -> Result<(), String>;
    async fn resolve_plan_change(
        &self,
        operation_id: &str,
        change_id: &str,
        response: &str,
    ) -> Result<(), String>;
    async fn hold_ticket(
        &self,
        operation_id: &str,
        ticket_id: &str,
        reason: &str,
    ) -> Result<(), String>;
    async fn resume_ticket(&self, operation_id: &str, ticket_id: &str) -> Result<(), String>;
    async fn flag_ticket(
        &self,
        operation_id: &str,
        ticket_id: &str,
        flag: &str,
        text: &str,
    ) -> Result<(), String>;
    async fn ticket_notices(
        &self,
        ticket_id: &str,
    ) -> Result<Vec<mast_next_core::TicketNotice>, String>;
    async fn claim_ticket_notices(
        &self,
        operation_id: &str,
        ticket_id: &str,
        command_id: &str,
    ) -> Result<(), String>;
    async fn mark_ticket_notice_delivered(
        &self,
        operation_id: &str,
        notice_id: &str,
        command_id: &str,
    ) -> Result<(), String>;
    async fn reassign_ticket_notices(
        &self,
        operation_id: &str,
        ticket_id: &str,
        previous: &str,
        next: &str,
    ) -> Result<(), String>;
    async fn hold_notice(
        &self,
        ticket_id: &str,
    ) -> Result<Option<mast_next_core::HoldNotice>, String>;
    async fn mark_hold_notice_delivered(
        &self,
        operation_id: &str,
        ticket_id: &str,
        resumed_at: &str,
        command_id: &str,
    ) -> Result<(), String>;
    async fn transition(
        &self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult, String>;
    async fn end_sessions_and_transition(
        &self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
        chat_keys: Vec<String>,
    ) -> Result<TransitionResult, String>;
    async fn expire_ask(
        &self,
        operation_id: &str,
        ask_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult, String>;
}

/// Serializes access to the product store's SQLite connection.
pub struct CoreStore(pub std::sync::Mutex<mast_next_core::Store>);

impl CoreStore {
    pub fn new(store: mast_next_core::Store) -> Self {
        Self(std::sync::Mutex::new(store))
    }
}

#[async_trait]
impl RunnerStore for CoreStore {
    async fn use_existing_plan_tickets(&self, op: &str, id: &str, generation: u64) -> Result<(), String> {
        match self.0.lock().unwrap_or_else(|e| e.into_inner()).use_existing_plan_tickets(op, id, generation) {
            Ok(()) | Err(mast_next_core::Error::RunnerConflict) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
    async fn revise_plan_proposal(&self, op: &str, id: &str, generation: u64, expected_turn: Option<String>, expected_feedback: Option<String>, turn: String, tickets: Option<Vec<mast_next_core::ticket_proposal::ProposedTicket>>, error: Option<String>) -> Result<(), String> {
        match self.0.lock().unwrap_or_else(|e| e.into_inner()).revise_plan_proposal(op, id, generation, expected_turn, expected_feedback, turn, tickets, error) {
            Ok(()) | Err(mast_next_core::Error::RunnerConflict) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
    async fn flag_ticket(
        &self,
        operation_id: &str,
        ticket_id: &str,
        flag: &str,
        text: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .flag_ticket(operation_id, ticket_id, flag, text)
            .map_err(|e| e.to_string())
    }
    async fn ticket_notices(
        &self,
        ticket_id: &str,
    ) -> Result<Vec<mast_next_core::TicketNotice>, String> {
        Ok(self
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .ticket_notices(ticket_id))
    }
    async fn claim_ticket_notices(
        &self,
        operation_id: &str,
        ticket_id: &str,
        command_id: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .claim_ticket_notices(operation_id, ticket_id, command_id)
            .map_err(|e| e.to_string())
    }
    async fn mark_ticket_notice_delivered(
        &self,
        operation_id: &str,
        notice_id: &str,
        command_id: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .mark_ticket_notice_delivered(operation_id, notice_id, command_id)
            .map_err(|e| e.to_string())
    }
    async fn reassign_ticket_notices(
        &self,
        operation_id: &str,
        ticket_id: &str,
        previous: &str,
        next: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .reassign_ticket_notices(operation_id, ticket_id, previous, next)
            .map_err(|e| e.to_string())
    }
    async fn hold_ticket(
        &self,
        operation_id: &str,
        ticket_id: &str,
        reason: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .hold_ticket(operation_id, ticket_id, reason)
            .map_err(|e| e.to_string())
    }
    async fn resume_ticket(&self, operation_id: &str, ticket_id: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .resume_ticket(operation_id, ticket_id)
            .map_err(|e| e.to_string())
    }
    async fn resolve_plan_change(
        &self,
        operation_id: &str,
        change_id: &str,
        response: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .resolve_plan_change(operation_id, change_id, response)
            .map_err(|e| e.to_string())
    }
    async fn route_plan_change(&self, operation_id: &str, change_id: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .route_plan_change(operation_id, change_id)
            .map_err(|e| e.to_string())
    }
    async fn hold_notice(
        &self,
        ticket_id: &str,
    ) -> Result<Option<mast_next_core::HoldNotice>, String> {
        Ok(self
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .hold_notice(ticket_id))
    }
    async fn mark_hold_notice_delivered(
        &self,
        operation_id: &str,
        ticket_id: &str,
        resumed_at: &str,
        command_id: &str,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .mark_hold_notice_delivered(operation_id, ticket_id, resumed_at, command_id)
            .map_err(|e| e.to_string())
    }
    async fn file_plan_change(
        &self,
        operation_id: &str,
        change: mast_next_core::PlanChange,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .file_plan_change(operation_id, change)
            .map_err(|e| e.to_string())
    }
    async fn project_snapshot(
        &self,
        project_id: &str,
    ) -> Result<mast_next_core::ProjectSnapshot, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .project_snapshot(project_id)
            .map_err(|e| e.to_string())
    }
    async fn snapshot(&self, run_id: &str) -> Result<RunnerSnapshot, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .runner_snapshot(run_id)
            .map_err(|e| e.to_string())
    }
    async fn subscribe_runs(
        &self,
    ) -> Result<tokio::sync::mpsc::Receiver<mast_next_core::RunChange>, String> {
        let receiver = {
            let mut store = self.0.lock().unwrap_or_else(|e| e.into_inner());
            store.subscribe_runs().map_err(|e| e.to_string())?
        };
        let (sender, output) = tokio::sync::mpsc::channel(64);
        std::thread::spawn(move || {
            while let Ok(change) = receiver.recv() {
                if sender.blocking_send(change).is_err() {
                    break;
                }
            }
        });
        Ok(output)
    }
    async fn resumable_runs(&self) -> Result<Vec<Run>, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .resumable_runs()
            .map_err(|e| e.to_string())
    }
    async fn start_run(&self, operation_id: &str, run: Run) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .start_run(operation_id, run)
            .map_err(|e| e.to_string())
    }
    async fn put_chat_session(
        &self,
        operation_id: &str,
        session: mast_next_core::ChatSession,
    ) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .put_chat_session(operation_id, session)
            .map_err(|e| e.to_string())
    }
    async fn transition(
        &self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .apply_runner_transition(operation_id, expected_generation, transition)
            .map_err(|e| e.to_string())
    }
    async fn end_sessions_and_transition(
        &self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
        chat_keys: Vec<String>,
    ) -> Result<TransitionResult, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .end_sessions_and_transition(operation_id, expected_generation, transition, chat_keys)
            .map_err(|e| e.to_string())
    }
    async fn expire_ask(
        &self,
        operation_id: &str,
        ask_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .expire_ask_and_transition(operation_id, ask_id, expected_generation, transition)
            .map_err(|e| e.to_string())
    }
}
