import { useEffect, useState } from "react";
import { nextApi } from "../api/engine";
import type { GitHistoryCommit, WorkspaceFileMatch, WorkspaceSymbolMatch } from "../api/contract-search";
import type { SearchRequest } from "../api/generated/bridge/commands";
import { applyContent, applyFiles, applyHistory, applySymbols, idle, searching, type ContentMatch, type Section } from "./searchState";

export interface Search {
  files: Section<WorkspaceFileMatch>;
  content: Section<ContentMatch>;
  symbols: Section<WorkspaceSymbolMatch>;
  history: Section<GitHistoryCommit>;
  /** False when the bridge has no workspace search. */
  available: boolean;
}
const MIN = { files: 1, content: 2, symbols: 2, history: 2 } as const;

/** Search the checkout of one chat as the query changes. Each kind runs alone and is stopped when the query changes or the palette closes. */
export function useWorkspaceSearch(chatId: string | null, query: string): Search {
  const q = query.trim();
  const watch = nextApi.watchWorkspaceSearch;
  const [files, setFiles] = useState<Section<WorkspaceFileMatch>>(idle());
  const [content, setContent] = useState<Section<ContentMatch>>(idle());
  const [symbols, setSymbols] = useState<Section<WorkspaceSymbolMatch>>(idle());
  const [history, setHistory] = useState<Section<GitHistoryCommit>>(idle());
  useEffect(() => {
    if (!watch || !chatId) return;
    const stops: (() => void)[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const fail = (message: string) => ({ status: "error" as const, items: [], truncated: false, message });
    const start = <T>(
      kind: keyof typeof MIN,
      set: (s: Section<T>) => void,
      req: SearchRequest,
      onFrame: (frame: Parameters<typeof applyFiles>[0]) => void,
    ) => {
      if (q.length < MIN[kind]) return set(idle());
      set(searching());
      timers.push(setTimeout(() => stops.push(
        watch(
          req,
          (e) => onFrame(e.frame),
          (m) => set(fail(m)),
        ),
      ), kind === "history" ? 70 : kind === "symbols" ? 120 : 150));
    };
    start("files", setFiles, { chatId, kind: "files", query: q }, (f) => setFiles((s) => applyFiles(f) ?? s));
    start("symbols", setSymbols, { chatId, kind: "symbols", query: q }, (f) => setSymbols((s) => applySymbols(f) ?? s));
    start("history", setHistory, { chatId, kind: "history", query: q }, (f) => setHistory((s) => applyHistory(f) ?? s));
    start("content", setContent, { chatId, kind: "content", query: q }, (f) => setContent((s) => applyContent(s, f)));
    return () => { timers.forEach(clearTimeout); stops.forEach((s) => s()); };
  }, [watch, chatId, q]);
  return { files, content, symbols, history, available: !!watch };
}
