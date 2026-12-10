History (the "Built and installed" feature log and every dated snapshot) is in `HANDOFF-archive.md`. This file is the current state only.

# Work Outline — implementation handoff

Prepared 2026-10-14, last updated 2026-12-09 (coordinator d1ba9c84). Read this first in a new chat picking up the Work Outline
work (Mast, and Mast Next, its successor app).

## How to update this file

- This file is the current state, not a log. Edit sections in place:
  - update "Current state";
  - delete what's finished or no longer true;
  - replace a superseded rule rather than adding a newer one below it.
- Don't add dated "In flight" or snapshot sections.
- After each install or release:
  - add one line to the Release log, in the exact parsed format;
  - add a short dated entry at the top of the snapshots in `HANDOFF-archive.md` (newest first): what shipped, the sha, and
    the test results.
- Before handing off: reread the whole file, fix anything stale, and keep it under about 350 lines. If it grows past that,
  move detail to the archive or a linked doc.

## Where things are

- **Repository:** `<home>/Projects/agent-mode-tools/zeron`, on GitHub as `Pluto8195/mast`
  (renamed from the `Pluto8195/zeron` fork on 2026-10-25, then `creel` → `mast` on 2026-10-26; old
  URLs redirect). `zeronsh/zeron`
  stays as the `upstream` remote, but we no longer open PRs there. On 2026-11-09 the repo left GitHub's fork
  network: it's standalone and **public**, and it can now be made private. Porting from upstream works by fetching
  the `upstream` remote; triage is parked (item 07486a45). The folder and submodule path
  are still `zeron/`, and so are all code identifiers.
- **Branches:**
  - `work-outline-implementation`: the integration branch, branched from `main` at `3801cb5b`. It is the GitHub default
    branch. `main` is upstream's code at the fork point. **Never commit to `main`.**
  - `mast-next-v1` (pushed; 204d3fadf): all Mast Next work. **Not merged into `work-outline-implementation`.**
  - Delete each other feature branch from `origin` once it is merged.
- **Parent repo:** `agent-mode-tools` branch `zeron-work-outline` pins the `zeron` submodule.
  Restore points: tag `pre-linear-integration` (`83f49b3d`) and parent commit `d9129f6`.
- **Original spec:** `work-outline-implementation-specification.md` (copy of Mikey's spec, plus an
  "Implementation contract amendments" section). The binding contract is `m0-contract.md` in this
  folder; it wins where it differs from the spec.
- **Mast.app:** `/Applications/Mast.app`, release 124. Bundle id `computer.mikey.mast.dev`, executable
  `Contents/MacOS/mast` (`zeron` is a symlink). Rollback binaries are in `~/zeron-dev-app-backups/`, one per install, named
  `mast-release<N>-<sha>`; keep only the last few (backups older than 120 were deleted on 2026-12-02 with Michael's OK).
  The earlier `Creel.app` and `Zeron Dev.app` (in `~/zeron-dev-app-backups/`) are rollbacks only; never run two apps at once.
- **Mast Next:** `~/Applications/Mast Next.app`, built from `mast-next-v1` 204d3fadf and installed 2026-12-09 17:34. The
  previous build is `Mast Next.app.old`; every installed bundle is also in `~/zeron-dev-app-backups/mast-next-*.app`.
  Michael's store before each install is in `~/zeron-dev-app-backups/mast-next-data-pre-<sha>/`. Builds come from
  the detached worktree `.worktrees/zeron/mast-next-build`; the branch's own worktree is `.worktrees/zeron/mast-next-v1`.
- **Data dirs:**
  - Mast.app: `~/.zeron` (new installs would use `~/.mast`). Logs: `~/.zeron/logs/mast-headed.log`.
  - Mast Next: `~/.mast-next` (its own store; logs in `~/.mast-next/logs`).
  - The iOS companion bridge (node, port 27655, ios-companion worktree) is Michael's long-running tool; don't stop it.

## Working model (since 2026-10-20)

Mast development is organised in the Work Outline under the root item "Zeron Dev"
(`48ef4b86c9967626ba1b6372e4cdfa66`, Space agent-mode-tools) with children Release, Bugs, Features,
Parked. A coordinator chat on that root starts child chats on the right items with
`create_chat { workItemId }`, polls `work_outline_read_subtree` for "Ready to merge" actions, and is
the only chat that merges, installs, edits this file, and pushes. The coordinator does the release
itself; there is no separate Release chat (Mikey, 2026-10-20). Feature and bug chats push their
branch and raise "Ready to merge: <branch>".

Coordinator tips:
- Never block on a child with a foreground `wait_for_turn`, because Mikey keeps giving new work
  while children run. A child that runs its tests in the background goes idle before it is done,
  so idle doesn't mean finished. Children also push early checkpoints, so a push doesn't mean
  finished either. In a background shell, watch the branch's sha on origin (`until git ls-remote
  origin <branch> | grep -q -v <last-sha>; do sleep 60; done`), and on each change read the subtree
  for the "Ready to merge" action. That action is the real done signal.
- After a release, delete the merged branch from `origin`, then remove its worktree and local
  branch.
- `work_outline_read_subtree` cuts long action `detail`s short (`detailTruncated`). For the full
  text, `read_chat` the `originChatId`.
- **Never override a decision Michael made.** Not overnight, not "for tonight", not on a planner's
  recommendation. An open sheet row stays open and work that depends on it waits for him. (Michael,
  2026-12-04: the overnight Mast Next run replaced his decision that Mast Next runs on its own data
  with "attach to Mast.app's engine and Work Outline", and everything built afterwards inherited it.)
- **Every feature ships with the basic user actions** (Michael, 2026-12-09): create, find (search, Map, links), rename or
  edit, archive or hide, delete, undo, and keyboard access, wherever they make sense. Put them in every ticket's acceptance
  criteria. A feature without delete or search isn't done.
- **Test what Michael will do, not only the fixture.** Walk the real first-use path on a copy of his store before calling
  a UI feature done. On 12-09 he hit demo tabs, unlabelled workflow versions and no delete within 10 minutes, and 60+
  fixture tests had caught none of it.
- **A report says which screens work on real data.** Mock-only UI never counts as done. Say "tested
  on stand-in data only" next to the feature, not in a footnote.

The peon tray (`peon_tray.py`) was retired on 2026-10-20. Zeron's own banners and chimes replace it.


## Current state

### Mast.app

- At release 124 (76308a489), unchanged since 2026-12-04. It includes the merge of `engine-mast-next-hooks` (Mast Next
  provenance, `expectedRevision` on resolve, `mast://open/item` links, EngineInfo capabilities).
- `mast-next-v1` changes engine and proto crates that Mast.app shares: `EngineOptions` (external import, worktrees_root,
  auto_branch_rename) and `WorktreeSpec.branch`. All defaults are unchanged, but merging needs a full Mast release
  (`run_release_tests` plus the soak), done with Michael, not overnight. Don't do a Mast.app release overnight.
- Perf gate gap: it doesn't combine stamps across commits, even when only docs differ (release 124 needed
  `--skip-perf-gate`, recorded in `docs/internal/perf-gate-overrides.md`). Possible fix: let a soak stamp inherit
  `release_tests` from a docs/tests-only ancestor.
- Soaks under load: a busy VM (Virtualization.framework, Docker) invalidates a soak. Run it under `caffeinate -ims` and wait
  for quiet load (1-min < 9, 5-min < 11) before starting; a soak that aborts on load is invalid and must be rerun.

### Mast Next

- **Branch and install:** `mast-next-v1` is at 204d3fadf, installed, and not merged into `work-outline-implementation`.
  Official gate 69/69, no retries, fixture rebuilt from that sha. Known Rust failures on it (also on 13c47669a; being
  fixed in next-punch-2): next-core `preset_upgrade_and_later_versions_follow_creation_order` and src-tauri
  `open_upgrades_only_untouched_legacy_seed_once` (stale after T15's v3 seed), and
  `cofactr_scenario_reaches_review_and_merge_with_event_scheduler`.
- **Node:** the coordinator's shell defaults to Node 18, which Playwright refuses. Put
  `<home>/.nvm/versions/node/v22.17.0/bin` first on PATH for gates and builds.
- **Architecture:** Mast Next owns its data (`~/.mast-next`, crates/next-core). Its engine runs in-process on its own profile
  (crates/next-runtime), and the workflow runner is crates/next-runner. The UI is the prototype screens on the real
  domain. It always writes its own store (no read-only mode; removed at Michael's request on 12-08). Still in place: the
  two-press confirm for destructive actions, the `actions.jsonl` audit log and the directory lock. The import reads only a
  backup copy of Mast data.
- **Plan:** rev 20, approved by Michael on 12-08 (planner-orchestrator model, mast-artifact:dcb57d4ee4db573384109d062d96884e):
  - the planning chat stays open as the orchestrator, and design happens during planning;
  - one `ticket` chat per ticket runs design (leftover UI only) → choose → implement → ask-pr → PR → review;
  - plan changes route back to the `planner` chat.
  - The preset uses literal harness defaults until T12/T13 resolve parameters.
- **Runner (T12):**
  - one `planner` chat per project, kept open and ended in the same transaction as the run;
  - one `ticket` chat across design, implement, PR and review feedback; the reviewer is a separate chat;
  - restart recovery reads the engine's persisted `last_completed_turn` through next-runtime (no shared-engine change);
  - keyed errors fail the node with the reason, keep the run waiting, and Retry continues the same chat;
  - failed and unconfirmed turns show on the project Board with an Open chat link.
  - Known limitation: an unrelated later turn that completes before ours shows "Waiting to confirm the last turn".
- **Store:** per-record SQLite rows, transactional migration from the v1 single row; write p50 0.25 ms at every size.
- **Also built:** workflow schema v2 and the Cofactr preset (T10), holds, plan changes and chat sessions (T11), UI display
  of them (T14), folder autocomplete (src-tauri/bridge/folders.rs), import picker grouped by Space, New project and New
  workflow, Follow and the Map on real runs, startup fix (runtime port persisted, then 27655, then any free port).
- **Decided by Michael, 12-09** (sheet rev 17, plan rev 23; no open rows):
  - repo home: `apps/mast-next` in the Mast repo
  - engine: its own background process (T9)
  - import: projects and open tickets, not chat history (T7)
  - plan-change autonomy: the planner revises plan and sheet, holds or flags tickets, and asks only if scope or a decided
    row changes (T13)
  - hold: the turn finishes and nothing new starts
  - harness: a project default, overridable per ticket (T15)
  - agent outcome: `{"outcome": "<declared>"}`; a missing or invalid one raises an Ask
  - planner context: no compaction; a "New chat on this plan" action instead (T16)
  - review posting: Michael's own GitHub credential, after one explicit press (T8; credential source still to confirm)
- **In flight (Mast Next):**
  - **Punch-list batch, merged but not gated:** `mast-next-batch-1` at d9363517f (on origin; the same commit is the
    local `mast-next-v1` head, while origin `mast-next-v1` stays at the installed 204d3fadf). It merges:
    - `next-punch-3` ec69496af (worker 15af5310), which contains `next-punch-2` 37b5e35df (worker 2eabe21d): archive,
      delete, restore and rename for tickets, workflows, versions and chats; project delete Undo; one shared "Recently
      deleted" with permanent delete, Empty and a 30-day purge, loaded on demand (not in the startup snapshot); the
      SQLite backup error is shown and locked backups retried (500 ms, 1.5 s); stale Board after rename; false
      "Building" status; the three stale Rust tests fixed.
    - `next-punch-1` b2ba77c43 (worker 2e2926b2), which contains `next-mock-controls` 7534985aa: run start opens the
      real planner chat (waits on store changes, 30 s cap); the import preview stays in the viewport; reload keeps the
      project; no preset source shown as real; Map readable at 1100 px; a user Stop is neutral and resumable; images
      render as thumbnails; mock `MAST_NEXT_MOCK_TURN_DELAY_MS` and `[mock:fail]` (inert by default, crates/harness).
    - The coordinator raised the shared test app-ready wait from 5 s to 15 s (tests/next-helpers.ts, helpers.ts).
  - **Verified on d9363517f so far:** next-core all suites (store 44/44), next-runner 49/1 ignored, harness mock 4/4,
    src-tauri lib 39/3 ignored. **Not yet run:** fixture rebuild, `npm run build`, JS unit tests, official gate.
  - **Why it stopped:** on 12-10 the Mac was on battery and asleep from about 02:45, waking about every 17 minutes,
    so long runs stalled. `caffeinate -ims` doesn't keep a sleeping laptop on battery awake. Run gates only on AC power
    with the Mac awake (`pmset -g batt`).
  - **Next:** gate script `/private/tmp/coord/gate-batch.sh` (it may be gone; it's the steps above in order). If it's
    green, fast-forward origin `mast-next-v1` to the batch, build in mast-next-build, back up the store, install, resolve
    the Ready-to-merge actions 36832b4d (punch-1), dc22f8f5 (punch-2) and 81e55390 (punch-3), and delete the four
    branches and worktrees `next-punch-1/2/3`.
  - **Real-use audit** (Codex ff48720d, item dd13d518; Required Action fddcddc3 open for Michael): matrix and punch list
    are in mast-artifact:0330a842, tested on copies of Michael's store with the mock agent. Still unverified because the
    mock can't produce a planner decision or ticket outcome: hold/resume, plan changes, review. Queue edit is missing
    (next batch).
  - **Startup is bimodal** (item d0507816, not started): first paint takes about 0.5 s or 1.2 s on the Cofactr fixture,
    already so on 204d3fadf (13/20 slow). It caused the gate's 5 s next-app timeouts.
  - Approval prompts from Codex workers sometimes never wake the coordinator (friction 83d7fcd9). When asked for status,
    check `get_chat` for `awaitingInput`. Worker gates must run under `caffeinate -ims`, one full gate at a time.
- **Done 12-09** (detail in `HANDOFF-archive.md`): installed 204d3fadf (project rename and delete) and 13c47669a (T8
  review posting via `gh`, T15 harness and model choices, version labels and "Use latest version", tab fixes), plus
  T13 plan changes and hold, T9 engine in its own process, T7 import of projects and open tickets, and T16 "New chat on
  this plan".
- **Michael's real data** (`~/.mast-next`): one project, "New Project" for `~/Projects/cofactr/workspace`, created on
  Cofactr v1. He should press "Use latest version" to move it to the new shape. Seed upgrades exist to v2 (and v3 after
  T15).
- **Not built:**
  - artifacts (plans and decision sheets)
  - Linear
  - activity history, and usage and release views
  - files and terminal, settings and accounts
  - queue edits with images
  - tests/CI as review evidence
- **Unverified:** a live Claude or Codex turn, logins on the Mast Next profile, and a live GitHub review post. Agents may
  not touch `~/.claude` or `~/.codex`, so Michael's first Start is the first real run.
- **Open asks for Michael:**
  - OK to post reviews through his `gh` login (T8 credential source)?
  - Hold new Mast Next features until the punch list is cleared?
  - Release the Mast.app audit fixes now or later (see below)?
  - Is "New chat on this plan" (a side chat on the project's planning) what he meant (T16)?
  - Rename his "New Project" (for example to "Cofactr workspace")? Rename is installed (204d3fadf).
  - Follow on the map zoom bar: keep or drop.
  - Older items: pinned tabs A, the iOS research, the symbol-search shortcut.
  - Proposed Work Outline instruction: HANDOFF is edited in place (proposal 00ae75a9).
- **Mast.app ready to release:** `audit-fixes-2-4` at 43c893100 (worker 65aecb92; Required Action 47dc5bfc). Release
  script passed (nextest 2135/2135, UI 2962/2962, scenarios 5/5, budgets 3/3). A release restarts Mast.app, which
  interrupts running workers. Coordinator's suggestion: release when no Mast Next worker is mid-ticket.
- **Workers** (as of 12-09; Codex terra unless noted; check `list_chats` before relying on this). Give tasks, not areas;
  ownership is a default, and a task may cross it if you say so in the prompt.
  - punch-list fixes 2e2926b2 (UI), 2eabe21d (store), 15af5310 (basic actions); see In flight
  - bridge and fixtures 16e05ece: src-tauri, next-runtime, playwright configs, fixture binary
  - store 7a5f68cf: next-core, generated API, create flows
  - workflows f33284c7: crates/workflow, wf/
  - runner f5f138f8: next-runner, attachments, transcripts
  - UI, Sonnet 6f190e42: src/ apart from the above
  - planner, Sonnet a818f204
- **Plan cards:** workers can't read artifacts from child items. The exported cards (rev 20 T10–T16, rev 23 T7–T16, plus
  the planner-orchestrator model) are in `/tmp/mast-next-plan/`. They may be gone; regenerate from
  `~/.zeron/profiles/local/artifacts/<id>/`, read-only.
- **Ports** (bridge/runtime/Vite):
  - official gate 5185/27656/5180
  - bridge 5191/27657 (its load test also uses 5192/5221/5222/27663)
  - runner 5188/27660/5184
  - store 5189/27661/5194
  - workflows 5195/27662/5196
  - audit 5197/27664/5198
- **Lessons (Michael, 12-05):** the Tauri shell's launch path was never exercised (no-GUI rule) and crashed on a busy port
  (the iOS companion bridge held 27655). Shell setup now can't panic. Still, test real-launch paths by calling the shell's
  startup code headlessly, as `open_default` tests do. The app crash report is the only signal from the real app; read it.

## How to build, test and install

### Mast.app (the release process)

1. Run the release tests (`run_release_tests.sh`; any failure is new), and build the installed binary in parallel. Commands:
   "How we work", Tests and Install.
2. Pass the perf gate (next sections); `install-macos-app.sh` enforces it.
3. Back up the current binary as `~/zeron-dev-app-backups/mast-release<N>-<sha>`, install, push
   `work-outline-implementation`, add the Release log line, and tell Mikey what to restart. Never restart Mast yourself.
4. About 2 minutes after the restart, run the perf check ("How we work").

### Mast Next

- **Build worktree:** the detached worktree `.worktrees/zeron/mast-next-build`: `git checkout --detach <tested sha>`, then
  `CARGO_INCREMENTAL=0 scripts/build-mast-next.sh`. Clone the release cache from `mast-next-v1`.
- **Node modules:** copy `node_modules` for real (`cp -c -R`). A symlinked one makes Vite reject fonts with a 403, and the
  console-clean specs then fail.
- **Official gate:** `cd apps/mast-next && npx playwright test --config playwright.next.config.ts`. It uses the stable
  fixture binary at `target/fixture-bridge/`, the T6 real-shaped fixture plus the Cofactr scenario, and the official ports.
  Rebuild the fixture binary from HEAD before gating new backend routes (and from the install sha before installing).
- **Private ports:** specs read `MAST_NEXT_TEST_BRIDGE` / `MAST_NEXT_TEST_VITE`, so a worker's private ports need no patched
  export (ports are listed under Current state). Codex needs an approval for each headless Playwright run (Chromium
  sandbox); approve after checking the ports.
- **Flakes:** a retry pass counts as flaky, never green. The palette helper waits for a key-handler readiness signal.
- **Walkthrough:** `npm run test:walkthrough` is stand-in only, never the gate. src-tauri has its own `cargo test`.
- **Install:** only a sha the official suite passed. Copy the bundle to `~/Applications` (old one to `.old`) and to
  `~/zeron-dev-app-backups/`. Back up Michael's `~/.mast-next` store before an upgrade that migrates it (as on 12-09).

## Release log

Mast.app releases, newest first. Code (crates/mcp/src/tools/display_results.rs) parses the hex sha after the marker, so
keep that exact form. Releases 114 and older are in `HANDOFF-archive.md` ("Release log, older lines").

- **Installed: release 124** (76308a489, 2026-12-04): merge of `engine-mast-next-hooks` (Mast Next provenance, `expectedRevision`, `mast://open/item` links, EngineInfo capabilities); needed `--skip-perf-gate` (stamps on different commits); soak CPU 0.6% vs 6.7%.
- **Installed: release 123** (48fd25e6b, 2026-12-03): release tests nextest 2860/2860, UI 2959/0; soak vs 122 CPU 12.1 vs 12.2 %, growth −73 MB.
- **Installed: release 122** (897ef1ee8, 2026-12-02): nextest 2859/2859, UI 2954/0; soak vs 121 CPU 11.6 vs 11.7 %, average footprint higher (708 vs 579 MB).
- **Installed: release 121** (c30de77e7, 2026-12-01): nextest 2908/2908, UI 2951/0; soak vs 120 CPU 11.8 vs 11.9 %, footprint 710 vs 608 MB.
- **Installed: release 120** (19067d80e, 2026-12-01): nextest 2891/2893 (2 engine tests that also fail on the base, bug item 9a68276e), UI 2940/0.
- **Installed: release 119** (646da66b5, 2026-11-24): UI driver medium and scale worlds; nextest 2884/2884, UI 2940/0; soak CPU 11.8 vs 13.4 %.
- **Installed: release 118** (56e798600, 2026-11-23): context window fix (no 200K/1M option for 1M-native Claude models); nextest 2075/2075, UI 2940/0.
- **Installed: release 117** (3b66d9ad3, 2026-11-23): tracker stage fix (tickets showed Building while in PR); nextest 2867/2867, UI 2938/0.
- **Installed: release 116** (c256f2f12, 2026-11-19): startup CPU fix (provenance ref tips cached per git common dir); nextest 2839/2839, UI 2917/0.
- **Installed: release 115** (aa41a65ff, 2026-11-19): scope map (folder treemap of a diff in Changes); full perf gate, soak CPU 6.1 vs 6.2 %.

## Known test failures

The pre-existing failures and load-sensitive flakes (not regressions) are listed in `known-test-failures.md` in this
folder. Add new ones there.

## Perf gate before every install

- **Perf gate before every install** (Mikey, 2026-11-16: perf is part of review, before a restart):
  1. Branch review includes a perf pass on the diff: per-Space/worktree/chat loops that run git or I/O (cached and
     bounded?), timers and polls, retry loops (backoff?), `cx.notify()`/redraw on ticks, whole-list scans in render.
  2. The release suite's budget tests (engine `idle_spawn_budget`, UI PR-link index and retry budgets) must pass at
     real scale.
  3. `scripts/perf-soak.sh target/installed/mast --baseline /Applications/Mast.app/Contents/MacOS/mast --real`:
     sandboxed headless engine soak (MAST_SOAK=1, no network, no writes, git guard) on a `.backup` copy of the data.
     Worse CPU, git spawns/min or footprint growth = no install.
  `scripts/install-macos-app.sh` enforces 2 and 3 via stamps in target/perf-gate/ (scripts/perf-gate.py): it refuses a
  binary without a passing release-test stamp for HEAD and a passing soak of that exact binary. `--skip-perf-gate
  "<reason>"` only with Mikey's OK; it appends to docs/internal/perf-gate-overrides.md, which must be committed.

## How we work

- **Worktrees:** `<home>/Projects/agent-mode-tools/.worktrees/zeron/<branch>`, branched from
  the integration head. Seed the build cache with
  `cp -c -R target/debug/{deps,build,.fingerprint}` (APFS clones), add a `.workspace-root` file,
  and write `.cargo/config.toml` with `[build]\nincremental = false` (untracked; `.cargo/` is in
  info/exclude). Incremental caches were roughly 20 GB per worktree.
  Merge with `--no-ff` into `work-outline-implementation`. **Delete each worktree's `target/` after
  merging**; keep at least 100 GB free. **At most 2 builds at once in total, counting the coordinator's own release
  run**: release only while a worker is idle, or pause one first. Worktree `.cargo/config.toml` also sets `jobs = 8`
  under `[build]`. On 2026-11-16, 4 concurrent builds (load 44 on 18 cores) made Mast lag badly.
  Since 7c53f6b54, dev builds use line tables only and no dependency debug info.
  If disk still nears 100 GB, first run `cargo sweep --time 3` in the main checkout (cargo-sweep is
  installed; it removes build outputs not touched in 3 days and freed 69 GB on 2026-11-14), then clear
  `target/debug/incremental` and `target/installed`; both rebuild.
- **Subagents:** one narrow task per agent with clear file ownership; read files in ≤200-line
  slices (they stall on huge files like `overview.rs` / `shell.rs`); commit early and often.
- **Tests:** release runs use `caffeinate -i scripts/run_release_tests.sh [BASE_REF]` (nextest
  `release` profile for non-UI crates with a 3-min per-test timeout and the known flaky tests
  quarantined; UI via `cargo test -p mast-ui --lib -- --test-threads=1`; only the crates the diff
  touches, `--all` for everything; `.config/` or Cargo changes select all). Any failure there is new.
  `--quarantine` runs the flaky set separately. Always `caffeinate -i`: the Mac's maintenance sleep
  pauses long runs. Details and timings: `release-testing.md`. Build the installed binary in parallel
  with a plain `cargo build --profile installed -p mast` (incremental `target/installed`).
- **Install:** `cargo build --profile installed -p mast` (optimised); back up the current binary to
  `~/zeron-dev-app-backups/`;
  `scripts/install-macos-app.sh target/installed/mast /Applications/Mast.app computer.mikey.mast.dev` (atomic
  binary copy to `Contents/MacOS/mast`, `zeron` symlink, Info.plist executable/id/URL schemes, ad-hoc codesign,
  lsregister); push `work-outline-implementation`.
- **Perf check after every release** (post-mortem 2026-11-16, P6): about 2 minutes after Mikey restarts, run
  `scripts/perf-sample.py` and record CPU, physical footprint and the top frames in the archive entry (RSS includes GPU
  maps and overstates by GBs). Steady CPU above ~25%, or footprint
  growing more than 1 GB in 15 minutes, blocks further feature releases until explained.
- **Perf review rules** (same post-mortem, P4/P5): no fixed-interval retry loops (back off; "not found" and bad
  params are non-transient); any per-Space, per-worktree or per-chat loop that runs git or I/O is cached and bounded;
  render paths never scan whole snapshots or chat lists per row (precompute per revision).
- **Never restart Mast automatically.** Install, then tell Mikey what to restart and test.
  Restarting kills agents running inside Mast, so commit WIP first.
- **Xcode license prompts** after Xcode updates block git/cargo: Mikey accepts, or use
  `DEVELOPER_DIR=/Library/Developer/CommandLineTools`.

## Known gaps

- Linear GraphQL (projects, attachments) unverified against the real API.

## Next, agreed but not started

- **Container templates phases 2+** (plan mast-artifact:df5be7ef1a2fa657e3737f17dd0ef89a), after Mikey's
  admin-chat test shows what is missing.

## Parked (do not start unasked)

Decisions 2026-10-28: Linear automatic project sync / status write-back stays parked (manual
sync is fine; auto changes could make a mess). The internal zeron → mast code rename goes on its
own branch `rename-zeron-to-mast`, not merged until Mikey reviews it. Active-checkout tracking
stays parked.

See `parked-proposals.md`: active-checkout branch tracking, Linear v2 automatic project sync and
status write-back, a "Waiting for input" group (declined), Tod-style action log / undo.

## Hard rules for agents

- No GUI launches, example binaries, or screen capture; verify UI with headless gpui tests.
- Never print secrets; never touch `~/.claude` / `~/.codex` config or sessions, or Codex
  computer-use.
- Never write to live `~/.zeron` stores; inspect with read-only sqlite `.backup` copies.
- No real Linear/GitHub API calls in tests. Nothing is ever written to Linear.
- Never commit to `main` directly; the coordinator fast-forwards it to the integration head after each push.
- Registry operation ids must be ≤ 64 characters; hash long keys with `derive_id`.
- **The Mast repo is public.** Never write these into it (docs, commits, fixtures):
  - device IDs (UDIDs), team IDs, account logins or emails
  - Tailscale names or IPs
  - home paths: use `<home>`
  - employer, MDM or DevOps specifics

  Put real values in the private parent repo's `docs/private/` (e.g. `docs/private/ios-device.md`) and point to
  them. Run `gitleaks git --redact --log-opts=--remotes=origin` before a release push if in doubt.

## Diagnostics

- Outline key handling: grep `work_outline_keys` in `~/.zeron/logs/mast-headed.log` (zeron-headed.log before the rename).
- Linear PR attachments: log target `linear`.
- Pre-settle registry DB backup:
  `~/zeron-dev-app-backups/local-profile-docs-2026-10-12-pre-settle.sqlite3`.
