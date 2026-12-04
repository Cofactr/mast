import { mastLink } from "./decide";

/** Read-only Mast Next has no scenario player. These stubs keep shared components that look for one inert. */
export interface PState {
  chapter: string | null;
  i: number;
  total: number;
  mode: "idle";
  caption: string;
  speed: number;
  auto: boolean;
}
const idle: PState = { chapter: null, i: 0, total: 0, mode: "idle", caption: "", speed: 1, auto: true };
export const usePlayer = () => idle;
export const player = { load() {}, play() {}, pause() {}, step() {}, stepTo() {}, setSpeed() {}, stop() {}, live() {} };

/** Every decision is made in Mast, so answering an ask opens its deep link instead of changing anything here. */
export function resolveAsk(id: string, _key?: string, _by?: string) {
  const href = mastLink(id);
  if (!href) return;
  const w = window as unknown as { __mnLinks?: string[] };
  (w.__mnLinks ??= []).push(href);
  window.open(href, "_self");
}
