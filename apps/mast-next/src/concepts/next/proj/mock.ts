import { useSyncExternalStore } from "react";
import { store, useWorld, type World } from "../../../world";
import { useWf } from "../wf/store";
import { project, PROJECTS, type Project } from "./sim";

/** Mast Next's projects. Their data lives in sim.ts and their workflow files; this file holds names and the React hooks. */
export const PROJECT = PROJECTS.warehouse.name;
/** Orchestrators (supervising chats on a project item) that are not agents in the shared world. */
export const ORCHESTRATORS = [
  { id: "orch-warehouse", name: "Warehouse dashboard coordinator", project: "warehouse" },
  { id: "orch-quotes", name: "Supplier quote import coordinator", project: "quotes" },
  { id: "orch-portal", name: "Supplier portal coordinator", project: "portal" },
];
export const PROJECT_TABS = [
  { id: "project:warehouse", name: "Warehouse dashboard" },
  { id: "project:quotes", name: "Supplier quotes" },
  { id: "project:portal", name: "Supplier portal" },
  { id: "project:mast", name: "Mast Dev" },
];
export const HAS_PROJECT = new Set(PROJECT_TABS.map((p) => p.id.slice(8)));
export type { Cell, Stage, Ticket, Project, Col } from "./sim";
export { project };
export const useProject = (pid = "warehouse"): { p: Project; w: World } => {
  const w = useWorld();
  useWf();
  return { p: project(w, pid), w };
};
export const useStoreSub = (f: () => void) => useSyncExternalStore((cb) => store.subscribe(cb), f);
