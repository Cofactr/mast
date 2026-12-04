# Perf-gate overrides

One line per install that skipped the gate: time, HEAD, reason.

- 2026-11-17T22:53:37Z 9a07243be3276852ea7621421cc1105b65aee963 Release 105 (9a07243be): Mikey OK'd 2026-11-17. Release tests fail only on environment load: a VM at ~290% CPU and fseventsd at ~100% made three diff_sync startup-settle tests (watch attach; 47 s alone at 104 vs 55 s at 105) and one 2 s harness read timeout fail; each passes alone. Soak vs 104 passed (CPU 5.2 vs 5.2 %, footprint 406 vs 432 MB, git/min 116 vs 112).
- 2026-12-01T20:27:39Z 19067d80e6eb350598c6334839dca025113befcc Release 120 (D6 display tools v0, 19067d80e): 2 engine tests (symbols checkout_index_budget_and_no_changes, workspace_files blame) fail identically on release 119 (8b396b03c), predating this change; bug item 9a68276e, fix in progress. Real-data soak passed and is stamped. Approved by Michael 2026-12-01.
- 2026-12-04T17:01:26Z 76308a4890c057726ab5964ed94ee43f4a3d5e88 release tests passed on a93692bdf, soak passed on 76308a489 (same binary); only HANDOFF.md differs between them
