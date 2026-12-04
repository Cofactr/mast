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
