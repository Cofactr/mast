# Runner store contract

T1b owns the definitions and implementation below in `mast-next-core`; names may
be adjusted together, but these operations and atomicity guarantees are required.
The runner keeps no authoritative progress outside this store.

```rust
// Each run has a generation incremented by every runner transition. It also
// persists the repository cwd, optional parent run and parent fan-out node,
// pinned workflow version, status, current node and loop counters. Each node
// execution has a stable id, attempt/visit number, state, optional chat id,
// completion outcome, start time and optional absolute deadline.
pub struct RunnerSnapshot {
    pub run: Run,
    pub definition: WorkflowVersion,
    pub executions: Vec<NodeExecution>,
    pub asks: Vec<Ask>,
    pub tickets: Vec<Ticket>,
    pub dependencies: Vec<TicketDependency>,
    pub child_runs: Vec<Run>,
}

impl Store {
    pub fn runner_snapshot(&self, run_id: &str) -> Result<RunnerSnapshot>;
    pub fn resumable_runs(&self) -> Result<Vec<Run>>;

    // Atomic with operation ledger. Creates exactly one run with the pinned
    // definition, cwd and initial node; retrying the same op and payload is OK.
    pub fn start_run(&mut self, operation_id: &str, run: Run) -> Result<()>;

    // In one transaction: compare run generation; update the run (including
    // current node/state, loop counters, child links and generation), upsert
    // the listed executions, and create listed child runs/asks if absent.
    // The operation ledger rejects reuse of an id with a different payload.
    // Generation mismatch is a distinct conflict, not a successful retry.
    pub fn apply_runner_transition(
        &mut self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult>;

    // The timeout races a human answer. Resolve only if the ask is still open,
    // atomically with the generation check and routing transition; return a
    // conflict if a human resolved it first. Never overwrite their decision.
    pub fn expire_ask_and_transition(
        &mut self,
        operation_id: &str,
        ask_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult>;
}
```

`RunnerTransition` contains the updated `Run`, zero or more `NodeExecution`s,
new `Ask`s and new child `Run`s. `TransitionResult` distinguishes applied,
replayed and generation conflict. An ask's ordinary human resolution must also
advance the owning run's generation so an in-flight timeout cannot win after it.
Absolute deadlines, rather than elapsed in-memory timers, survive a restart.
Child IDs and operation IDs are derived deterministically from the parent run,
fan-out execution and ticket ID; the stored list freezes the selected tickets.
Creation and claim of fan-out slots must be conditional on the same generation.

The bridge supplies the repository cwd at `start_run`; it must be persisted in
the run rather than recovered from UI state. Each agent visit persists its
chat ID and command operation ID before dispatch. If the process exits between
that commit and dispatch, replaying the same IDs is safe. A completion and its
next-node decision must be committed in the same transition. Gate/review asks
must be created with deterministic IDs in the transition that marks the node
waiting. Terminal run state must be persisted and visible to parent fan-outs.
