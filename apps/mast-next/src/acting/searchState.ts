import type { GitHistoryCommit, WorkspaceFileMatch, WorkspaceSearchFrame, WorkspaceSymbolMatch } from "../api/contract-search.ts";

/** Most rows each section keeps, as the desktop app does. */
export const CAPS = { files: 200, content: 200, symbols: 100, history: 100 } as const;
/** How long each kind waits after a keystroke before it searches (the bridge applies these; the mock mimics them). */
export const DEBOUNCE_MS = { files: 150, content: 150, symbols: 120, history: 70 } as const;
export type Kind = keyof typeof CAPS;
export interface ContentMatch {
  path: string;
  line: number;
  preview: string;
  ranges: [number, number][];
}
export interface Section<T> {
  status: "idle" | "searching" | "done" | "error";
  items: T[];
  /** More matched than the cap keeps. */
  truncated: boolean;
  message?: string;
  /** Files looked at so far, for content. */
  files?: number;
}
export const idle = <T>(): Section<T> => ({ status: "idle", items: [], truncated: false });
export const searching = <T>(): Section<T> => ({ status: "searching", items: [], truncated: false });
const capped = <T>(all: T[], cap: number): { items: T[]; truncated: boolean } => ({
  items: all.slice(0, cap),
  truncated: all.length > cap,
});

export function applyFiles(frame: WorkspaceSearchFrame): Section<WorkspaceFileMatch> | null {
  if (Array.isArray(frame)) return { status: "done", ...capped(frame, CAPS.files) };
  return "error" in frame ? { status: "error", items: [], truncated: false, message: frame.error } : null;
}
export function applySymbols(frame: WorkspaceSearchFrame): Section<WorkspaceSymbolMatch> | null {
  if (!Array.isArray(frame) && "matches" in frame && Array.isArray(frame.matches)) {
    const c = capped(frame.matches, CAPS.symbols);
    return { status: "done", items: c.items, truncated: c.truncated || frame.truncated };
  }
  return !Array.isArray(frame) && "error" in frame ? { status: "error", items: [], truncated: false, message: frame.error } : null;
}
export function applyHistory(frame: WorkspaceSearchFrame): Section<GitHistoryCommit> | null {
  if (!Array.isArray(frame) && "commits" in frame) {
    const c = capped(frame.commits, CAPS.history);
    return { status: "done", items: c.items, truncated: c.truncated || frame.nextCursor !== null };
  }
  return !Array.isArray(frame) && "error" in frame ? { status: "error", items: [], truncated: false, message: frame.error } : null;
}
/** Content arrives as a stream: progress, one frame per match, then complete. */
export function applyContent(s: Section<ContentMatch>, frame: WorkspaceSearchFrame): Section<ContentMatch> {
  if (Array.isArray(frame) || !("type" in frame))
    return "error" in (frame as object) ? { ...s, status: "error", message: (frame as { error: string }).error } : s;
  switch (frame.type) {
    case "progress":
      return { ...s, files: frame.files };
    case "match":
      return s.items.length >= CAPS.content
        ? { ...s, truncated: true }
        : { ...s, items: [...s.items, { path: frame.path, line: frame.line, preview: frame.preview, ranges: frame.ranges }] };
    case "complete":
      return { ...s, status: "done", files: frame.files, truncated: s.truncated || frame.truncated };
    case "error":
      return { ...s, status: "error", message: frame.message };
  }
}
