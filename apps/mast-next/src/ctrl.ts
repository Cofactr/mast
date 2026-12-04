/** Tiny bus between non-React code (the showcase player) and the shell. */
export interface TabSpec {
  id: string;
  kind: "now" | "project" | "chat" | "worker" | "run" | "review" | "settings" | "decide";
  ref: string;
  title: string;
}
export const bus: {
  open: (t: TabSpec, o?: { preview?: boolean; quiet?: boolean }) => void;
  closeAll: () => void;
  toast: (m: string) => void;
} = { open: () => {}, closeAll: () => {}, toast: () => {} };
export const TAB = {
  now: { id: "now", kind: "now", ref: "now", title: "Now" } as TabSpec,
  run: (id: string, title: string): TabSpec => ({ id: `run:${id}`, kind: "run", ref: id, title }),
  chat: { id: "chat:plan", kind: "chat", ref: "plan", title: "Plan: next-gen app" } as TabSpec,
  decide: { id: "decide:q", kind: "decide", ref: "q", title: "Decisions" } as TabSpec,
  settings: { id: "settings", kind: "settings", ref: "settings", title: "Settings" } as TabSpec,
};
