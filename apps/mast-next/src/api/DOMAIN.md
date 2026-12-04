# What the screens read

Inventory for `domain.ts`. Stand-in data only: every field below is served today by the synthetic world, the mock extras, or module
constants. Nothing here has been checked against Mast Next's own records yet.

| Screen                                                        | Reads                                                                                                                                                                       | Today from                                                                                           |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `NextApp.tsx` (tabs, ⌘K, header)                              | chats (id, name, state), decisions (id, title, res), events (latest), projects, release (title, restart), banner                                                            | `world.agents/asks/events/release`, `sim.PROJECTS`, `proj/mock.ts` (`PROJECT_TABS`, `ORCHESTRATORS`) |
| `inboxui.tsx`, `inbox/store.ts`                               | decisions (all fields, `res`), runs (state), release, chats, rules                                                                                                          | `world.asks/runs/release/agents/rules`, `inbox/store.ts` classifies into kinds                       |
| `vitals.tsx`                                                  | runs, release steps/restart/title, metrics (disk, tests, soak, tokens), chats by state                                                                                      | `world.runs/release/metrics/agents`                                                                  |
| `agentchat.tsx`, `chatpane.tsx`                               | one chat (state, model, tools, subs, conv, ask, node, started, calls), its decisions, project state, events                                                                 | `world.agents/asks/proj/events`                                                                      |
| `evidence/Evidence.tsx`, `evidence/data.ts`                   | the decision, its chat, release steps, disk metric, events; diff files, tests, CI, sheet rows, release notes, findings, plan steps                                          | `world.*` plus constants in `evidence/data.ts` and `common/data.ts`                                  |
| `review/Review.tsx`, `review/workflow.ts`                     | the decision (reviewComments, round, cat), the project workflow file (reviewer, position)                                                                                   | `world.asks`, `wf` store                                                                             |
| `proj/Hub.tsx`, `RegionProject.tsx`, `Views.tsx`, `Setup.tsx` | project (name, doc, preset, idp), items (id, title, at, flags, dep, pr, ask, q, opts), per-item state from the workflow file, tickets and columns, decisions of the project | `sim.PROJECTS`, `setProjectItems`, `wf` store, `world.asks/proj`                                     |
| `proj/sim.ts`                                                 | derives Board columns, tickets, item state, next gate and missing asks from items + workflow + decisions                                                                    | `ItemSeed` lists, `Model` from the workflow file                                                     |
| `canvas/CanvasConcept.tsx`, `canvas/layout.ts`                | regions (id, name, sub, x, y, w, h, wfs), drawn workflow defs (nodes, edges), runs, chats, decisions, disk metric, world size                                               | module constants `REGIONS`, `DEFS`, `WORLD`, plus `world.*`                                          |
| `lib/library.ts`, `LibraryUi.tsx`                             | library workflows (id, space, name, label, from, skills, latest, first, versions), project links, triggers, usedBy                                                          | module constants `LIBS`, a local store `lib`                                                         |
| `wf/*` (Editor, Inspector, LaneGraph, TextPane, Dialogs)      | workflow documents (nodes, edges, triggers, canvas hints), problems, dry runs                                                                                               | the `wf` store, seeded from `PRESETS` and, in rich mock mode, from extras                            |
| `decide.tsx`, `cards2.tsx`, `chat/cards.tsx`                  | a decision, its owner chat, metrics, runs, release, chats by state                                                                                                          | `world.*`                                                                                            |

## Not in the domain yet

- Chat transcripts and display cards: streamed per chat while its tab is open, not part of the store.
- Review evidence, artifacts and workspace search: bridge reads scoped to a chat or decision.
- Actions the screens trigger on Mast: start, send, stop, queue, artifacts. They go through `MastApi`, not the domain.

## Modes that go away

- `live = !hasWorkflows` in `NextApp.tsx`, and `src/live/*` (the thin views over the contract).
- `getExtras` and `toViewModel` in `src/api/`.
- The synthetic world stays, as `createSyntheticDomain`, for the walkthrough only.

## Alignment with the model (crates/next-core/src/model.rs at 18f5195e4)

`domain.ts` has two parts. `core` is the model, field for field: Project, Workflow, WorkflowVersion, Ticket, TicketDependency, Run,
NodeExecution, Ask (AskOption, AskResolution), Evidence, Review (ReviewComment), Event, ChatRef, and the views BoardView, InboxView,
MapView, ProjectSnapshot, GlobalSnapshot. `standIn` is what the screens still read that the model lacks. The synthetic world builds both;
the stand-in side shrinks as the model grows. Stand-in data only.

## Gaps: what a screen needs that the model does not have

Do not invent these in the UI. Each needs a decision from the model's owner.

1. **Chat.** `ChatRef` is only `{ chatId }`. Screens show a chat's name, state (working, waiting, needs, idle, error), verb, model, tools,
   subagents, started, call count and the ask it waits on. Without a chat record the Inbox grouping, the canvas "working" dots, vitals and
   the chat tabs have nothing to read.
2. **Ask detail.** The model's `Ask` has no owner (which chat or role raised it), no age or raised-at time, no `rule` (the approval rule
   that auto-answered it), no `destructive` flag, no round number for repeated reviews, no `inputs` (which evidence panels to show) and no
   batch label. `kind` is a free string; the screens use "Question", "Approval" and "Ready to merge" and a category (review, choose, row,
   pr, plan, merge, docs).
3. **Ticket detail.** `Ticket` now has `status`, `createdAt` and `updatedAt`; it still has no flags (for example "has a UI"), no PR number and no side-gate question with
   options. Dependencies are covered by `TicketDependency`.
4. **Run detail.** `Run` has no started or elapsed time, no loop counters and no panels (agent summary, gate, review round, release deck,
   metrics, note) that the lanes draw per node. `NodeExecution` covers per-node state; its states are free strings.
5. **Evidence structure.** `Evidence` has one `content` string. The screens draw diffs, test and CI tables, decision-sheet rows, release
   notes, findings and plan steps. Either `content` is defined per `kind` as JSON, or the model gets typed variants.
6. **Review detail.** `ReviewComment` has no file, line or side. Review rounds and the reviewer and position (before or after the PR) come
   from the workflow today.
7. **Project meta.** `Project` has no preset or source workflow, no ticket-id prefix, no started or planned state, and no space.
8. **Spaces and rules.** No Space record and no approval rules.
9. **Workflow library.** `Workflow` and `WorkflowVersion` cover versions, but not the library's spaces, skills, "used by" links between
   projects and library versions, or triggers (the screens show "When I am asked to review on GitHub, start Review someone's PR").
10. **Canvas map.** No region records (name, subtitle, position, size) and no position of a project or workflow on the map. `Layout` is
    per workflow only.
11. **Events.** `Event.projectId` is required; release-level and machine-level events have no project. `timestamp` is a string.
12. **Vitals.** Metrics (disk, tests pass rate, soak CPU, tokens), the release deck and its restart state, and a banner have no records.
    They look like machine and release state of Mast itself, not of a project.
13. **Board.** `BoardView` columns are `{ label, tickets }`. The screens also need the column's node, the done column folded, an "Other"
    column and per-column decision counts. These are derivable from tickets, asks and the workflow, so they may not need new fields.
