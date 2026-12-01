# Display tools

In a Mast chat, `display_status`, `display_workers`, and `display_system` show
cards from Mast's own data. Each accepts only an optional `note` of at most
140 characters. Cards store their wording, links and measurement time as a
snapshot, and the tool response also carries a text fallback. Status covers
Needs-you for the caller's item subtree, or the Space when the chat has no item.
Workers include the caller's direct workers and its item subtree. Each card
states its scope; a partial label means a source was unavailable or truncated.

Type `/status`, `/workers`, or `/system` in a chat to show the same card without
starting an agent turn. The card is marked as local and not sent to the agent.
Completed turns fold routine narration and tool calls into an activity row;
cards, questions, errors and the final reply stay visible. Settings can show
everything, with a per-chat override. The folded default is provisional.

The system card measures free space on the data volume and sizes up to four
paths. By default it checks `target`, `zeron/target`, and `.worktrees` under the
Space folder. Set `MAST_DISPLAY_PATHS` in the Mast environment to a path-list
(colon-separated on macOS) to select other paths within the Space. The walk is
bounded and does not follow symlinks; an incomplete measurement is labelled.
Recent directory measurements are cached briefly, with their measurement time.

The current engine does not associate journal tool calls with verified process
ids, so running long jobs are reported as unavailable. The unreleased section
counts open “Ready to merge:” requests; other unreleased work is unavailable.
Disk comparisons use the previous saved system card in the chat. Older cards
without a saved measurement cannot supply a comparison.
