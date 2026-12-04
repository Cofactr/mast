# Workflow definitions

This crate describes workflows; it does not execute them. Definitions are version 1 JSON documents. Nodes are keyed by ID, and edges refer to those IDs. Keep positions in a separate `Layout` sidecar. A fan-out node's `body.entry` points to the first step for each item; its ordinary edges describe what happens after the fan-out joins.

`parse_definition` rejects duplicate node IDs and reports a structured problem. Run `validate` after parsing. It checks all nodes, including fan-out bodies and capped-loop exits. A loop must have a positive cap and an exit, or be explicitly open. Review placement ignores retry edges and reports ambiguity when paths disagree about whether a pull request has been created.

`board_columns` visits a body's steps in edge order, ignoring retry edges. `render_prose` and `managed_instructions` use the same deterministic traversal in Rust and TypeScript. Branches and loop limits are included in the text; the original definition remains the source of truth.

`request_key` uses `wf:<workflow>:<node>:<item>`. Unsafe or long parts are replaced by an `h` and 18 lowercase SHA-256 hex digits, using the same input, NUL separator, and role convention as Mast's `derive_id`. Literal parts matching that reserved hash form are hashed too. Parsing returns the encoded parts; hashed originals cannot be recovered.

`apply_patch` applies RFC 6902 add, remove, and replace operations to a copy, then parses and validates the result. It returns no changed definition when an operation or validation fails.
