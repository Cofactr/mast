# Workflow definitions

This crate describes workflows; it does not execute them. Definitions may be version 1 or 2 JSON documents. Nodes are keyed by ID, and edges refer to those IDs. Keep positions in a separate `Layout` sidecar. A fan-out node's `body.entry` points to the first step for each item; its ordinary edges describe what happens after the fan-out joins.

`parse_definition` rejects duplicate node IDs and reports a structured problem. Run `validate` after parsing. It checks all nodes, including fan-out bodies and capped-loop exits. A loop must have a positive cap and an exit, or be explicitly open. Review placement ignores retry edges and reports ambiguity when paths disagree about whether a pull request has been created.

`board_columns` visits a body's steps in edge order, ignoring retry edges. `render_prose` and `managed_instructions` use the same deterministic traversal in Rust and TypeScript. Branches and loop limits are included in the text; the original definition remains the source of truth.

`request_key` uses `wf:<workflow>:<node>:<item>`. Unsafe or long parts are replaced by an `h` and 18 lowercase SHA-256 hex digits, using the same input, NUL separator, and role convention as Mast's `derive_id`. Literal parts matching that reserved hash form are hashed too. Parsing returns the encoded parts; hashed originals cannot be recovered.

`apply_patch` applies RFC 6902 add, remove, and replace operations to a copy, then parses and validates the result. It returns no changed definition when an operation or validation fails.

## Version 2

`migrate_definition` changes a parsed version 1 definition to version 2 without adding fields; `migrate_document` migrates JSON without discarding unknown fields or explicit nulls at any depth. Unsupported versions are rejected. Parsing itself does not migrate, so callers choose when to migrate stored immutable versions. Version 1 remains valid and can be read without migration.

An agent's optional `chatKey` names a chat within its scope. Steps with the same key in the same scope share a chat; identical keys in different fan-out bodies do not. `stayOpen: true` means that agent's chat stays open until the project ends. Its optional `chatLifetime` must be `project`; when omitted it means `project`. An omitted key means that node's own ID. At most one agent can stay open per scope. The root is project scope; each fan-out body is a child scope. A node cannot belong to more than one scope.

`signals` is a separate list of signal edges, each with `from`, `to` and `payload: {"type":"planChange"}`. The source must be an agent inside a ticket scope (a fan-out with `body.scope: "ticket"` or `over: "tickets"`); the target must be a stay-open project agent upstream of the containing fan-out. A `PlanChangePayload` carries ticket ID, run ID, summary and proposed change. Signals do not change ordinary outcome routing or graph reachability. This crate only defines and validates them; delivery and execution belong to the runner.

`parameters` maps names to string `choices` and a `default` contained in those choices. A node's harness or model may refer to a declared parameter as `${name}`. Choices must be distinct and nonempty. Resolution belongs to the runner. The Cofactr preset uses literal defaults until runner support lands; its declared parameters are not yet bound to steps.

Open loops are valid only when every route around the cycle passes a human step. An automatically approved gate and an agent-only review do not count as human. Otherwise the loop needs a positive cap and a cap-reached target.
