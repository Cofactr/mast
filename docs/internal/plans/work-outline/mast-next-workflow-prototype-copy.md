# Workflow prototype copy inventory

The lane graph previously synthesized labels for the orchestrator, starts and reports spokes, source-to-ticket edge, skipped steps, loop returns, lane names and its legend. Those labels were not workflow data and have been removed from the graph; step titles and edge outcomes come from the definition.

Prototype copy still exists in workflow definitions and adjacent editor UI. It is data or copy outside the lane graph and needs a separate product decision before changing existing workflows:

- `apps/mast-next/src/concepts/next/wf/schema.ts`: Northwind and other sample preset descriptions, `orchestrator` strings, ask text and generated sample titles.
- `apps/mast-next/src/concepts/next/wf/Dialogs.tsx`: preset descriptions and template-copy explanations.
- `apps/mast-next/src/concepts/next/wf/Inspector.tsx`: role option labels such as “You (the owner)”.
