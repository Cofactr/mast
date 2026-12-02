# Display tools

When answering a status, worker, system, job, test, release, comparison or
question request in a Mast chat, call the matching display tool. Write at most
one line alongside the card and do not restate it. Cards are snapshots in the conversation; the tool
response also includes a text fallback.

- `display_status`, `display_workers` and `display_system` fetch Mast's own
  data. Each accepts an optional `note` of at most 140 characters. Status
  covers Needs-you for the caller's item subtree, or the Space when the chat
  has no item. Workers include direct workers and the item subtree.
- `display_job` checks a PID or process match and can read the end of a log
  inside the workspace. Process lists are cached briefly. Log reads are
  bounded and recognizable secrets are redacted. Exit status is unavailable;
  artifact glob checks are not supported yet. A label without a process
  identifier cannot establish whether a job is running.
- `display_tests` reads the end of a cargo or nextest log inside the workspace.
  Cargo summaries are grouped by suite; nextest uses its overall summary.
  Pass `knownFailures` or `baselineLog` to classify failures. A truncated log
  or baseline is marked; without a complete baseline or a supplied list,
  unmatched failures are not classified.
- `display_release` accepts a release number or commit. With a commit it checks
  the selected merge and its `target/perf-gate` stamp; pass `baseCommit` to
  check a merge range. Test counts are read from `target/release-logs/<commit>.log`;
  `releaseTestsLog` can also point inside the workspace or system temp directory.
  A release number resolves through the installed entries in HANDOFF when available. Outcome, backup, override, restart and
  try-next fields are agent-supplied and labelled. Missing sources make the
  card partial.
- `display_questions` shows agent-supplied options and recommendations. Options
  are read-only: reply in the chat or open Required Actions. Option
  buttons and direct resolution are not implemented yet.
- `display_worker_report` reads a worker chat and a matching open handoff in
  the caller's visible item scope. It shows the chat branch and the worker's
  bounded reported facts and detail, with links to the chat and work item.
  It does not independently enumerate commits or files and cannot deep-link to
  a specific Required Action, so the card is partial.
- `display_compare` accepts typed before and after numbers and units; Mast
  computes the deltas. Set `better` to `lower`, `higher`, or `neutral` (the default) to colour each delta. It is marked agent-filled.

The generic `show` tool is deferred: its arbitrary input needs masking before
the harness records the tool call, including the journal, rather than only
when the card is published. File-backed blocks and sidecars are also pending.
Other display-tool arguments can likewise be recorded before card redaction;
do not pass credentials in them.

Type `/status`, `/workers`, or `/system` to show the same card without an agent
turn. The local card is not sent to the agent. Completed turns fold routine
narration and tool calls into an activity row; cards, questions, errors and the
final reply stay visible. Settings can show everything, with a per-chat
override. The folded default is provisional.

The system card measures free space on the data volume and sizes up to four
paths. By default it checks `target`, `zeron/target`, and `.worktrees` under the
Space folder. Set `MAST_DISPLAY_PATHS` in the Mast environment to a path-list
(colon-separated on macOS) to select other paths within the Space. The walk is
bounded and does not follow symlinks; an incomplete measurement is labelled.
Recent directory measurements are cached briefly, with their measurement time.

The status card does not yet associate journal tool calls with verified process
ids, so it reports long jobs as unavailable; use `display_job` for a known PID
or process match. The unreleased section counts open “Ready to merge:” requests;
other unreleased work is unavailable. Disk comparisons use the previous saved
system card in the chat. Older cards without a measurement cannot supply a
comparison.
