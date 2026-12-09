# Mast Next engine process

The shell starts its own executable in `--next-engine-host` mode if its profile has no compatible host. The host owns the existing engine instance lock in `runtime/engine.lock`, its local engine profile, and a user-only Unix socket in that directory. Runtime calls and watches cross the socket; the engine's agent sessions stay in the host. Closing or restarting the shell drops its connections and leaves the host running.

The host reserves the persisted profile port, then 27655, then an OS-selected loopback port. An explicit `MAST_NEXT_RUNTIME_PORT` remains strict. It never connects to another process merely because that port is listening.

Shell and host exchange a protocol number and an executable fingerprint. A different fingerprint requests a drain: the host refuses while another shell remains connected, while sessions are running or awaiting input, while durable commands are pending, or while a queue contains messages. In that case startup reports the reason; close the older shell and retry after work finishes. Once idle, it rejects new operations, shuts down and releases the profile lock, and the shell starts the new executable. An incompatible protocol fails closed rather than stopping an unknown host.

`launch_agent_plist` renders a launchd definition with the executable, profile and PATH supplied by the caller. It does not write to `~/Library/LaunchAgents` or invoke `launchctl`; the shell starts the host on demand. A packager can install that definition separately. The definition uses `RunAtLoad` and does not use `KeepAlive`, so an intentional idle drain is not immediately undone by launchd.

Process tests use temporary profiles, a directly spawned host and the mock harness. They do not register a real launch agent or contact Mast.app.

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
