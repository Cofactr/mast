# Display tools

In a Mast chat, `display_status`, `display_workers`, and `display_system` return
text cards from Mast's own data. Each accepts only an optional `note` of at most
140 characters. Status covers the caller's item and its descendants, or the
Space when the chat has no item. Results are snapshots; a partial label means a
source or part of the outline was unavailable or truncated.

The system card measures free space on the data volume and sizes up to four
paths. By default it checks `target`, `zeron/target`, and `.worktrees` under the
Space folder. Set `MAST_DISPLAY_PATHS` in the Mast environment to a path-list
(colon-separated on macOS) to select other paths within the Space. The walk is
bounded and does not follow symlinks; an incomplete size is a lower bound.

The current engine does not associate journal tool calls with verified process
ids, so running long jobs are reported as unavailable. The unreleased section
counts open “Ready to merge:” requests; other unreleased work is unavailable.
Disk comparisons currently span calls within one MCP server process only; a
persisted per-chat previous snapshot is a follow-up.
