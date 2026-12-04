import { useSyncExternalStore } from "react";
import { store } from "../../../world";
import { type Domain, useDomain } from "../../../api/domain";
import { useWf } from "../wf/store";
import { project, type Project } from "./sim";

/** Mast Next's projects. Their data lives in sim.ts and their workflow files; this file holds names and the React hooks. */
/** The walkthrough's short tab names; a project from the store is named as the store names it. */
const WALKTHROUGH_TAB: Record<string, string> = {
  depot: "Depot dashboard",
  quotes: "Supplier quotes",
  portal: "Supplier portal",
  mast: "Mast Dev",
};
/** One tab per project in the domain. */
export const projectTabsOf = (w: Domain) =>
  w.standIn.projectMeta.map((m) => ({ id: `project:${m.id}`, name: w.source === "stand-in" ? (WALKTHROUGH_TAB[m.id] ?? m.name) : m.name }));
export const hasProject = (w: Domain, id: string) => w.standIn.projectMeta.some((m) => m.id === id);
/** Orchestrators (supervising chats on a project item) that are not chats in the store. Only the walkthrough has them. */
export const orchestratorsOf = (w: Domain) =>
  w.source === "stand-in"
    ? w.standIn.projectMeta
        .filter((m) => ["depot", "quotes", "portal"].includes(m.id))
        .map((m) => ({ id: `orch-${m.id}`, name: `${WALKTHROUGH_TAB[m.id] ?? m.name} coordinator`, project: m.id }))
    : [];
export type { Cell, Stage, Ticket, Project, Col } from "./sim";
export { project };
export const useProject = (pid: string): { p: Project; w: Domain } => {
  const w = useDomain();
  useWf();
  return { p: project(w, pid), w };
};
export const useStoreSub = (f: () => void) => useSyncExternalStore((cb) => store.subscribe(cb), f);
