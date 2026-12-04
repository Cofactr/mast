import type { ComponentType } from "react";
/** The two scenarios every concept plays. `ship` is "Ship a feature" (release 123). */
export type ScenarioId = "morning" | "ship";
export const SCENARIOS: { id: ScenarioId; name: string; chapter: string }[] = [
  { id: "morning", name: "Morning status", chapter: "morning" },
  { id: "ship", name: "Ship a feature", chapter: "pipeline" },
];
/** Props every concept root receives. `step` is the number of scenario steps already shown (so switching concepts keeps the moment). */
export interface ConceptProps {
  scenario: ScenarioId | null;
  step: number;
  play: boolean;
}
export interface ConceptEntry {
  id: string;
  letter: string;
  /** ⌘⌥<key> switches to it. */ key?: number;
  /** Shown first, with a Recommended badge. */ recommended?: boolean;
  name: string;
  pitch: string;
  status: "ready" | "coming";
  /** Lazy-loaded root: `() => import('./<id>')`, default export is the root component. */
  load?: () => Promise<{ default: ComponentType<ConceptProps> }>;
}
