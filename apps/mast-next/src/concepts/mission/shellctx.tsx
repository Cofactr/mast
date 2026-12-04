import { createContext, useContext } from "react";
import type { TabSpec } from "../../ctrl";
export interface Lab {
  preview: boolean;
  launch: "restore" | "now";
  nowScope: "window" | "global";
  sidebarKey: "cmd-backslash" | "cmd-b";
  newChatKey: "cmd-t" | "cmd-n";
  deviceGroups: boolean;
  notify: boolean;
  hotkey: boolean;
  secondWindow: boolean;
}
export const DEFAULT_LAB: Lab = {
  preview: true,
  launch: "restore",
  nowScope: "global",
  sidebarKey: "cmd-backslash",
  newChatKey: "cmd-t",
  deviceGroups: false,
  notify: true,
  hotkey: true,
  secondWindow: false,
};
export interface ShellCtx {
  down: boolean;
  setDown: (v: boolean) => void;
  lab: Lab;
  setLab: (p: Partial<Lab>) => void;
  win: 1 | 2;
  openTab: (t: TabSpec, o?: { preview?: boolean }) => void;
  theme: "light" | "dark";
  setTheme: (t: "light" | "dark") => void;
  dense: boolean;
  setDense: (v: boolean) => void;
  toast: (m: string) => void;
  registerCommands: (c: { c: string; k: string; f: () => void }[]) => void;
  showcase: boolean;
}
const Ctx = createContext<ShellCtx>(null as never);
export const ShellProvider = Ctx.Provider;
export const useShell = () => useContext(Ctx);
