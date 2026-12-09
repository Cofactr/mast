# Mast Next workflow runner

`Runner::start_run` validates and persists a caller-supplied run, then schedules
it. `Runner::resume_all` reschedules unfinished runs. `CoreStore` adapts the
Mast Next store; `RunnerStore` is the transaction boundary. The caller supplies
a stable start operation ID, a pinned workflow version, a start node and an
absolute execution directory. Agent turns use deterministic chat and command
IDs so dispatch can be retried after a restart.

Version 2 agent nodes with the same `chatKey` in a run share a durable
`ChatSession`. The project planner and each ticket run have separate scopes.
A project end records the planner session as ended atomically with the run;
it leaves the conversation and any in-flight turn alone.
A continued turn is matched to its deterministic user-message ID and the
runtime's persisted completed-assistant marker; an earlier turn's `Done` cannot
complete the new node. Review findings are sent back to the ticket chat when
changes are requested. Agent reviewers remain separate chats.

An errored keyed turn records a failed node and its engine error; the run stays
waiting so Retry or Resume on that chat can continue the same node. If a later
unrelated turn replaces the latest completion marker before the runner sees its
own, the run displays “Waiting to confirm the last turn” and does not guess an
outcome. Resolving that ambiguity is a known limitation.

The first ticket agent marked `workspace: "worktree"` asks the engine to
materialize a checkout. Its reported path and branch are stored on the ticket
run before the runner advances; later nodes use the stored path. A retry of the
initial command keeps its original worktree directive and operation ID.

Agent prompts request a JSON `outcome` selected from the node's declared
outcomes. A node with one outcome routes there automatically; an absent or
invalid result on a multi-outcome node raises an Ask. A `when.flag` condition
looks at the ticket flags and follows `no_<flag>` when false. Fan-out freezes
the ticket set at entry, respects dependencies and limits concurrent children.
Open loops require a human node on every cycle; capped loops route to `onCap`.
Gate deadlines and timeout resolutions are stored and race human answers
through a single store transaction.
Approval rules are not evaluated in v1: non-destructive gates assigned to a
rule raise a human Ask, just like gates assigned to "you".

Agent harness and model choices resolve from the ticket override, then the
project run's choice, then the workflow node or parameter default. The chosen
configuration is stored when a chat starts. Later steps using the same chat
keep that configuration even if the ticket's choice changes; the ticket UI
shows this and explains that the new choice applies to a new chat.

## Plan changes and holds

Ticket nodes with a plan-change signal can include `planChanges` alongside
their outcome, for example `{"outcome":"ready","planChanges":[{"summary":"API","proposedChange":"Add an endpoint"}]}`.
The runner records requests with stable IDs and delivers them to the project
planner one at a time. A planner reports `approval_required` for a scope or
decided-row change, with a question; the runner raises an Ask before continuing.
Otherwise the planner reports `applied` with a summary and any holds, resumes,
or flags to apply.

A hold takes effect at the final check immediately before engine submission. A
hold arriving after that check treats the submitted turn as the current turn:
it may finish, but no following node starts until resume. No message is sent to
a held ticket. Its first scheduled turn after resume includes why it was held
and what changed. Flag notices are persisted and included in the next scheduled
ticket turn; they do not start an idle chat. Notices and undelivered changes
survive a runner restart.

## Review evidence contract

For a review requesting `diff`, the runner reads the committed changes with
`git diff <checkout-base>...HEAD` from the ticket's persisted checkout directory.
The checkout base is the commit captured when the ticket checkout is created.
The diff does not include uncommitted or untracked files. The resulting evidence
contains the full diff as content and typed file and line details.

An agent reviewer is prompted to return JSON such as
`{"outcome":"approved","findings":[{"file":"src/example.rs","line":12,"severity":"high","text":"Explain the issue"}]}`.
The runner maps each finding to typed findings evidence. Severity accepts
`info`, `minor`, `major` and `blocker`; `high` maps to `major`. If the output is not structured findings JSON,
the complete result is kept as a plain-text finding. Human reviewers receive
the diff without agent findings. The review, evidence and human Ask are stored
together; the review round and reviewer identify the decision being requested.
When the turn's result is empty, findings come from the final completed
assistant message following that turn's user message in the chat transcript.

The fixture-scale test is ignored by default and runs with:

```sh
CARGO_INCREMENTAL=0 MAST_NO_LOGIN_SHELL=1 cargo test -p mast-next-runner --lib fixture_scale_run_records_timing -- --ignored --nocapture --test-threads=1
```

On this host, the scrubbed T6 ticket shapes were redistributed to eight projects
with 30–37 tickets each: 268 tickets, 544 mock commands, 0.58 s setup and
282.44 s execution with mock checkouts and command-status checks. Existing fixture asks and dependencies were not replayed;
the separate Cofactr test covers a ticket dependency and concurrency limit.
This measurement predates the final branch-naming and rejection-recovery changes;
no performance threshold was applied. The embedded-engine
test uses the mock harness. A real harness step remains unverified.
