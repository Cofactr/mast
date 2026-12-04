import type { ItemSeed } from "../concepts/next/proj/sim";

/** The projects of the synthetic world, for the walkthrough only. Stand-in data. */
export interface ProjDef {
  id: string;
  name: string;
  /** The workflow document and the preset it is copied from. */ doc: string;
  preset: string;
  idp: string;
  /** A name for the lane when a project has no Linear ID. */ items: () => ItemSeed[];
}
/** The items of each project, supplied by the API through `setProjectItems`. */
const itemSets: Record<string, ItemSeed[]> = {};
export const setProjectItems = (sets: Record<string, ItemSeed[]>) => {
  for (const k of Object.keys(itemSets)) delete itemSets[k];
  Object.assign(itemSets, sets);
};
export const PROJECTS: Record<string, ProjDef> = {
  depot: {
    id: "depot",
    name: "Depot dashboard critical alerts",
    doc: "northwind-project",
    preset: "northwind-project",
    idp: "depot",
    items: () => itemSets.depot ?? [],
  },
  quotes: {
    id: "quotes",
    name: "Supplier quote import",
    doc: "northwind-quotes",
    preset: "northwind-project",
    idp: "quotes",
    items: () => itemSets.quotes ?? [],
  },
  portal: {
    id: "portal",
    name: "Supplier portal",
    doc: "github-issues",
    preset: "github-issues",
    idp: "portal",
    items: () => itemSets.portal ?? [],
  },
  mast: { id: "mast", name: "Mast Dev", doc: "mast-dev", preset: "mast-dev", idp: "mast", items: () => itemSets.mast ?? [] },
};
/** The raw item lists the API supplied, before a project's started or planned state decides what shows. */
export const itemSetsOf = (): Record<string, ItemSeed[]> => itemSets;
