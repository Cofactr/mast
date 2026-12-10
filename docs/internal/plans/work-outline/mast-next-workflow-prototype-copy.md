# Workflow prototype copy inventory

The lane graph previously synthesized labels for the orchestrator, starts and reports spokes, source-to-ticket edge, skipped steps, loop returns, lane names and its legend. Those labels were not workflow data and have been removed from the graph; step titles and edge outcomes come from the definition.

Prototype copy still exists in workflow definitions and adjacent editor UI. It is data or copy outside the lane graph and needs a separate product decision before changing existing workflows:

- `apps/mast-next/src/concepts/next/wf/schema.ts`: Northwind and other sample preset descriptions, ask text and generated sample titles.
- `apps/mast-next/src/concepts/next/wf/Dialogs.tsx`: preset descriptions and template-copy explanations.
- `apps/mast-next/src/concepts/next/wf/Inspector.tsx`: role option labels such as “You (the owner)”.

## LaneGraph strings

- “Orchestrator: watching, never approves for you” and “Starts from: …”: removed the fallbacks; the band shows the planner chat name and status, or “Planner” before a run.
- “First steps”, “Items”, and “After every item is merged”: removed the fallback lane labels; lane labels use defined titles when available. “Beside …” was restored as the requested lane title, using the first step title, with “Beside Planning” if none is available.
- “starts” and “reports”: removed the Planner spokes and their invented labels. Document names are displayed as chips on the associated workflow step.
- “<items> are created from the source”: replaced with “<items> come from <source>” only when a source is defined for the graph; a project template trigger is not treated as a project source. Otherwise no edge label is guessed.
- “done”, “changes → back to …”, “no …: skips”, and “every item merged”: removed fallback or synthesized edge labels; actual outcome names are retained.
- “only”, “after”, “Merged”, “Added steps”, and “one item”: removed the synthesized words or use a defined value.
- “marks where you act. Dashed arrows are loops you are part of.”: removed the legend, added the dot tooltip and outcome-based loop tooltips.
- “Showing N items in progress; the rest are on the Board.”: shown only when applicable, in a footer below the lanes.

## Preset definition strings

These are workflow definition data, rather than graph-authored fallback copy. They are retained in `schema.ts` so existing presets and actions keep their meaning; the graph no longer invents text from them. Every matching prototype description, note, subtitle and ask is listed below for review.

- Line 126: `blurb: "Your Northwind project flow. An orchestrator supervises Planning and one lane per ticket. You decide at: approve plan, choose design, row asks, Open PR, review and merge.",` — retained as preset data.
- Line 141: `sub: "project-planner skill",` — retained as preset data.
- Line 154: `ask: { kind: "answer", text: "Answer the “Open questions (planning agent)” block in the Human Doc, in Linear." },` — retained as preset data.
- Line 163: `ask: { kind: "approve", text: "Approve plan and create tickets?" },` — retained as preset data.
- Line 170: `note: "One child item per Linear ticket, “<ID> <title>”. Tickets follow their dependencies; independent ones run in parallel.",` — retained as preset data.
- Line 181: `sub: "Storybook design loop",` — retained as preset data.
- Line 213: `sub: "implement-ticket",` — retained as preset data.
- Line 249: `ask: { kind: "approve", text: "Open PR: <ID>?" },` — retained as preset data.
- Line 257: `sub: "screenshots for UI",` — retained as preset data.
- Line 273: `ask: { kind: "review", text: "Ready for review: <PR>" },` — retained as preset data.
- Line 284: `ask: { kind: "handoff", text: "Ready to merge: <PR>. Approved and CI is green. You merge; the worker never does." },` — retained as preset data.
- Line 310: `{ id: "doc-human", title: "Human Doc", note: "Your brief · “Open questions (planning agent)”", step: "planning", mode: "both" },` — retained as preset data.
- Line 314: `note: "Written by the agent, synced with the plan",` — retained as preset data.
- Line 321: `note: "Artifact · workers read decided rows only",` — retained as preset data.
- Line 332: `blurb: "Issues with a label become work items. You review the branch, then the agent opens a ready PR; CI must pass before you merge.",` — retained as preset data.
- Line 344: `note: "One work item per open issue with the label “agent-ready”. Items run in parallel.",` — retained as preset data.
- Line 355: `sub: "implement-issue",` — retained as preset data.
- Line 372: `ask: { kind: "review", text: "Review the branch: <ID>" },` — retained as preset data.
- Line 379: `sub: "not a draft",` — retained as preset data.
- Line 391: `sub: "build, tests, lint",` — retained as preset data.
- Line 407: `ask: { kind: "handoff", text: "Ready to merge: <PR>. CI is green. You merge; the worker never does." },` — retained as preset data.
- Line 429: `blurb: "No ticket source. A coordinator chat splits your request into work items; each ends at Ready to merge, then one release step.",` — retained as preset data.
- Line 442: `sub: "stays open",` — retained as preset data.
- Line 453: `note: "One worker chat per work item. The coordinator creates the items itself.",` — retained as preset data.
- Line 464: `sub: "worker chat in a worktree",` — retained as preset data.
- Line 481: `ask: { kind: "handoff", text: "Ready to merge: <ID>. Tests pass. You merge; the worker never does." },` — retained as preset data.
- Line 490: `sub: "build, tests, soak, install",` — retained as preset data.
- Line 504: `ask: { kind: "handoff", text: "The release is installed. Restart Mast to pick it up." },` — retained as preset data.
- Line 523: `blurb: "One Linear ticket. A ticket plan, then build, Open PR?, review and merge. No decision sheet.",` — retained as preset data.
- Line 536: `sub: "ticket-planner skill",` — retained as preset data.
- Line 549: `ask: { kind: "approve", text: "Approve the ticket plan: <ID>?" },` — retained as preset data.
- Line 557: `sub: "implement-ticket",` — retained as preset data.
- Line 572: `ask: { kind: "approve", text: "Open PR: <ID>?" },` — retained as preset data.
- Line 594: `ask: { kind: "review", text: "Ready for review: <PR>" },` — retained as preset data.
- Line 604: `ask: { kind: "handoff", text: "Ready to merge: <PR>. You merge; the worker never does." },` — retained as preset data.
- Line 625: `blurb: "A question you type in. Research, an answer written as a doc, and you mark it answered. Optionally turn it into a ticket.",` — retained as preset data.
- Line 661: `ask: { kind: "handoff", text: "Mark the question answered?" },` — retained as preset data.
- Line 690: `blurb: "Starts when GitHub asks you to review. An agent reviews; you pick which findings to post. It never approves for you.",` — retained as preset data.
- Line 703: `sub: "review-pr and code-review skills",` — retained as preset data.
- Line 717: `ask: { kind: "review", text: "Pick the findings to post on <PR>" },` — retained as preset data.
- Line 737: `ask: { kind: "handoff", text: "Approve <PR> on GitHub? You press Approve; the agent never does." },` — retained as preset data.
- Line 754: `blurb: "A Linear bug. Reproduce, fix, Open PR?, review and merge.",` — retained as preset data.
- Line 791: `ask: { kind: "approve", text: "Open PR: <ID>?" },` — retained as preset data.
- Line 813: `ask: { kind: "review", text: "Ready for review: <PR>" },` — retained as preset data.
- Line 823: `ask: { kind: "handoff", text: "Ready to merge: <PR>. You merge; the worker never does." },` — retained as preset data.
- Line 843: `blurb: "Every week an agent drafts the project update; you approve it and it is posted.",` — retained as preset data.
- Line 856: `sub: "project-updater skill",` — retained as preset data.
- Line 869: `ask: { kind: "approve", text: "Approve the update?" },` — retained as preset data.
- Line 895: `blurb: "Plan, approve, implement, review, release. The feature workflow.",` — retained as preset data.
- Line 923: `ask: { kind: "approve", text: "Approve the plan for {{ticket.title}}?", priority: "blocking" },` — retained as preset data.
- Line 981: `blurb: "An alert starts it, an agent sorts it by severity, and a severity 1 pages you.",` — retained as preset data.
- Line 1002: `ask: { kind: "notice", text: "SEV1: {{alert.title}}. Acknowledge.", priority: "blocking" },` — retained as preset data.
- Line 1028: `ask: { kind: "approve", text: "Fix for {{cause.summary}}?" },` — retained as preset data.
- Line 1076: `blurb: "One run per Linear ticket: do it, hand it over to merge, and loop back at most twice.",` — retained as preset data.
- Line 1099: `ask: { kind: "handoff", text: "Ready to merge: {{pr.branch}}" },` — retained as preset data.
- Line 1106: `ask: { kind: "ask", text: "Two attempts failed review on {{ticket.id}}. Reply or take over." },` — retained as preset data.
- Line 1123: `blurb: "You write the code. Agents prepare the branch, run the checks and review it.",` — retained as preset data.
- Line 1178: `ask: { kind: "ask", text: "Checks failed 5 times. Hand to an agent?" },` — retained as preset data.
- Line 1185: `ask: { kind: "handoff", text: "Ready to merge: {{pr.branch}}" },` — retained as preset data.
- Line 1209: `blurb: "A coordinator splits a request into tasks, one worker handles each, and each ends in Ready to merge. Then it releases.",` — retained as preset data.
- Line 1239: `ask: { kind: "ask", text: "What is missing from the request?" },` — retained as preset data.
- Line 1267: `ask: { kind: "handoff", text: "Ready to merge: {{pr.branch}}" },` — retained as preset data.
- Line 1295: `ask: { kind: "ask", text: "Release failed twice. Direction?" },` — retained as preset data.
- Line 1302: `ask: { kind: "approve", text: "Restart and try the new release." },` — retained as preset data.
- Line 1331: `blurb: "One agent step and an end. Add steps from the toolbar.",` — retained as preset data.
- Line 1370: `ask: { kind: "approve", text: "Approve?" },` — retained as preset data.

The hard-coded prototype `orchestrator` strings in the TypeScript presets were removed. The optional definition field remains supported for existing stored JSON; the graph does not render it.
