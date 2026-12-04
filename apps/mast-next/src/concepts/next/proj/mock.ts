import { useSyncExternalStore } from "react";
import { store } from "../../../world";
import { type Domain, useDomain } from "../../../api/domain";
import { useWf } from "../wf/store";
import { project, PROJECTS, type Project } from "./sim";

/** Mast Next's projects. Their data lives in sim.ts and their workflow files; this file holds names and the React hooks. */
export const PROJECT = PROJECTS.depot.name;
/** Orchestrators (supervising chats on a project item) that are not agents in the shared world. */
export const ORCHESTRATORS = [
  { id: "orch-depot", name: "Depot dashboard coordinator", project: "depot" },
  { id: "orch-quotes", name: "Supplier quote import coordinator", project: "quotes" },
  { id: "orch-portal", name: "Supplier portal coordinator", project: "portal" },
];
export const PROJECT_TABS = [
  { id: "project:depot", name: "Depot dashboard" },
  { id: "project:quotes", name: "Supplier quotes" },
  { id: "project:portal", name: "Supplier portal" },
  { id: "project:mast", name: "Mast Dev" },
];
export const HAS_PROJECT = new Set(PROJECT_TABS.map((p) => p.id.slice(8)));
export type { Cell, Stage, Ticket, Project, Col } from "./sim";
export { project };
export const useProject = (pid = "depot"): { p: Project; w: Domain } => {
  const w = useDomain();
  useWf();
  return { p: project(w, pid), w };
};
export const useStoreSub = (f: () => void) => useSyncExternalStore((cb) => store.subscribe(cb), f);
