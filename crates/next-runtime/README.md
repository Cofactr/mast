# Mast Next runtime

`EmbeddedRuntime` opens a separate local engine profile and binds its own IPC
port. It never attaches to an existing listener. The adapter persists its mapping
from Mast Next chat IDs to engine chat IDs in that profile. A caller supplies a
stable operation ID for each command; retrying the same operation ID deduplicates
the command in the chat journal. Call `shutdown` before dropping the runtime.

## Engine contract findings

- `projectless_chat_runs_and_reports_completion` runs a mock turn in a chat with
  no Space or work item. Its journal stream reports `AgentEvent::Done` with
  `Completed`, `Errored`, or `Interrupted`, plus optional result and error.
  Session `Idle` alone cannot distinguish completion from interruption.
- `projectless_chat_survives_repair_and_in_process_allows_human_calls` advances
  the local engine past its 120-second repair interval with a synced registry;
  the Space-less chat remains. The same test successfully invokes a human-only
  friction grant through the in-process connection.
- `isolated_profile_runs_a_chat_without_opening_mast_profile` exercises a mock
  turn, separate profile lock and port, rejects the protected profile path,
  restarts the profile, and checks that external session import is disabled.
  The importer scan rejects before examining external session locations. The
  test uses a stand-in protected directory; it does not instrument operating
  system file opens against the installed application directory.
- Existing Claude Code and Codex logins are **unverified**. No real harness ran.
  Code inspection: Default accounts inherit the process environment without
  a CLI-home override (`crates/harness/src/account_home.rs`). Claude uses
  `CLAUDE_CONFIG_DIR` or `~/.claude` and may use the macOS Keychain; Codex uses
  `CODEX_HOME` or `~/.codex`, including `auth.json`
  (`crates/harness/src/model_context.rs`). Managed account homes override those
  environment variables. These paths were not inspected.

Mast Next explicitly disables the engine's external session importer; Mast.app
retains the existing default. The adapter's event stream replays journaled events
after a caller's sequence number and reports lag as an error so a caller can
resubscribe rather than silently missing a turn outcome.
