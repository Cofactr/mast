import { useEscapeLayer } from "../../escape";
import { transport, useBridge } from "../../api/bridge";
import { useRecovery } from "../../api/useRecovery";
import type { RecoverySnapshot } from "../../api/generated/RecoverySnapshot";
import { nextApi } from "../../api/engine";
import { stamp } from "../../acting/visit";
import { Loading } from "../../acting/Loading";
import { ConnectionNote } from "./connection";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../ui";
import { design } from "../../design";
import { projectOf, summary, type Domain, useDomain } from "../../api/domain";
import { CanvasMap } from "../canvas/CanvasConcept";
import { askHome } from "../canvas/layout";
import { useItems, type Item } from "../inbox/store";
import { InboxView } from "./inboxui";
import { CoordChat } from "./chatpane";
import { NextSheet } from "./sheet";
import { Vitals } from "./vitals";
import { LAYER_INFO, layers, settings } from "./state";
import { WfEditor } from "./wf/Editor";
import { ticketCommands } from "./proj/ticketCommands";
import { ProjectHub, projectParams } from "./proj/Hub";
import { RegionProject } from "./proj/RegionProject";
import { hasProject, orchestratorsOf, projectTabsOf } from "./proj/mock";
import { AgentChat, chatForOwner, chatInfo } from "./agentchat";
import { NextTabs, type NTab } from "./NextTabs";
import { isFixed, orderOf, tabs, useTabs } from "./tabs";
import { inboxFocus, inboxNav, returnTo } from "./focus";
import { EvidencePane, evTitle } from "./evidence/Evidence";
import { LibBanner, LibEditorViews, LibraryPage } from "./lib/LibraryUi";
import { StoreLibraryPage } from "./lib/StoreLibrary";
import { libOf, SPACE_NAME, type Space } from "./lib/library";
import { ui } from "./ui";
import { NewWorkflowDialog, Palette, type Cmd } from "./wf/Dialogs";
import { SearchSections } from "../../acting/SearchSections";
import { StartChatDialog, startChat } from "../../acting/StartChat";
import { ImportProject, importProjectApi } from "../../acting/ImportProject";
import { CreateProject } from "../../acting/CreateProject";
import { useWf, wf } from "./wf/store";
import "../common/common.css";
import "./next.css";


/** The chat that most needs you, else the latest one: what the C key opens on the real store. */
function mostWanted(chats: Domain["core"]["global"]["chats"]) {
  const waiting = (c: (typeof chats)[number]) => c.state === "needs" || c.state === "waiting" || !!c.waitingOnAskId;
  return [...chats].sort(
    (a, b) =>
      Number(waiting(b)) - Number(waiting(a)) || (b.startedAt ? Date.parse(b.startedAt) : 0) - (a.startedAt ? Date.parse(a.startedAt) : 0),
  )[0];
}
/** Whether a saved tab still points at something the store has. Tabs of other kinds are not the store's to judge. */
function tabExists(w: Domain, id: string, recovery: RecoverySnapshot | null) {
  if (id.startsWith("chat:")) return [...w.core.global.chats, ...(recovery?.archivedChats ?? [])].some((c) => c.id === id.slice(5));
  if (id.startsWith("project:")) return w.core.global.map.projects.some((m) => m.project.id === id.slice(8));
  if (id.startsWith("evidence:")) return w.standIn.decisions.some((a) => a.id === id.slice(9));
  return true;
}
function EventTail({ w }: { w: Domain }) {
  return (
    <div className="mn-tail" data-testid="event-tail" aria-label="Recent events">
      <b>Events</b>
      {w.standIn.events.slice(0, 8).map((e) => (
        <span key={e.id} className={`ev ${e.kind}`}>
          <time>{e.t}</time>
          {e.text}
        </span>
      ))}
    </div>
  );
}

function LayersMenu({ onClose }: { onClose: () => void }) {
  const L = layers.use();
  const S = settings.use();
  useEscapeLayer(onClose);
  return (
    <div className="mn-menu" role="menu" data-testid="layers-menu" aria-label="Layers">
      <h5>Layers</h5>
      {LAYER_INFO.map((l) => (
        <button
          key={l.key}
          role="menuitemcheckbox"
          aria-checked={L[l.key]}
          className={L[l.key] ? "on" : ""}
          data-testid={l.testid}
          onClick={() => layers.set({ [l.key]: !L[l.key] })}
        >
          <span className="box">{L[l.key] && <Icon n="check" />}</span>
          <span className="tx">
            <b>{l.name}</b>
            <small>{l.hint}</small>
          </span>
        </button>
      ))}
      <h5>Open decisions in</h5>
      <div className="seg" role="radiogroup" aria-label="Open decisions in">
        {(["panel", "tab"] as const).map((k) => (
          <button
            key={k}
            role="radio"
            aria-checked={S.questions === k}
            className={S.questions === k ? "on" : ""}
            data-testid={`set-questions-${k}`}
            onClick={() => settings.set({ questions: k })}
          >
            {k === "panel" ? "Side panel" : "Inbox tab"}
          </button>
        ))}
      </div>
    </div>
  );
}

type DeletedEntry = { kind: "project" | "ticket" | "chat" | "workflow" | "workflowVersion"; id: string; name: string; deletedAt: string };
function RecentlyDeleted({ entries, loading, loadError, onClose, onRestore }: { entries: DeletedEntry[]; loading: boolean; loadError: string; onClose: () => void; onRestore: (entry: DeletedEntry) => void }) {
  const [query, setQuery] = useState("");
  const [armed, setArmed] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const operations = useRef(new Map<string, string>());
  const ordered = useMemo(() => [...entries].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)), [entries]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = [];
    for (const entry of ordered) {
      if (!needle || entry.name.toLocaleLowerCase().includes(needle)) matches.push(entry);
      if (matches.length === 20) break;
    }
    return matches;
  }, [ordered, query]);
  useEscapeLayer(onClose);
  async function remove(entry?: DeletedEntry) {
    const key = entry ? `${entry.kind}:${entry.id}` : "all";
    const operationId = operations.current.get(key) ?? crypto.randomUUID();
    operations.current.set(key, operationId);
    setBusy(true); setError("");
    try {
      const result = await nextApi.itemAction(entry ? entry.kind === "project" ? { type: "deleteProjectSnapshot", projectId: entry.id, operationId } : { type: "deleteSnapshot", kind: entry.kind, id: entry.id, operationId } : { type: "emptyDeletedProjects", operationId });
      if (result.status === "confirmationRequired") setArmed(key);
      else { setArmed(""); operations.current.delete(key); }
    } catch (failure) { setError((failure as { message?: string }).message || "Could not delete items."); }
    finally { setBusy(false); }
  }
  return <div className="mn-dialog-back" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div className="mn-dialog" role="dialog" aria-modal="true" aria-label="Recently deleted" data-testid="recently-deleted">
      <h3>Recently deleted</h3>
      <label>Search deleted items<input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <p>30-day retention</p>
      {loading && <p>Loading deleted items…</p>}
      {loadError && <p role="alert">{loadError}</p>}
      {visible.map((entry) => <div key={`${entry.kind}:${entry.id}`} data-testid={`deleted-${entry.kind}-${entry.id}`}>
        <span>{entry.name} · {entry.kind === "workflowVersion" ? "workflow version" : entry.kind}</span> <button disabled={busy} onClick={() => { onRestore(entry); onClose(); }}>Restore</button>{" "}
        <button disabled={busy} onClick={() => void remove(entry)}>{armed === `${entry.kind}:${entry.id}` ? "Press again to delete permanently" : "Delete permanently"}</button>
      </div>)}
      {entries.length > 0 && <button disabled={busy} onClick={() => void remove()}>{armed === "all" ? "Press again to empty Recently deleted" : "Empty Recently deleted"}</button>}
      {error && <p role="alert">{error}</p>}
      <button onClick={onClose}>Close</button>
    </div>
  </div>;
}

export default function NextApp() {
  useEffect(() => {
    const prev = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "light";
    return () => {
      document.documentElement.dataset.theme = prev;
    };
  }, []);
  const w = useDomain();
  const { snapshot } = useBridge();
  // starting a chat needs the host's actions; the walkthrough has none
  const canStart = !!transport.api?.actions;
  const loading = snapshot.ready === false;
  const L = layers.use();
  const S = settings.use();
  const { open } = useItems({ noStale: true });
  const asks = open.filter((i) => !i.res).length;
  const sm = summary(w);
  const T = useTabs();
  const tab = T.active;
  useEffect(() => {
    if (w.source !== "next" || !tab.startsWith("project:") || !projectParams(location.search)) return;
    const params = new URLSearchParams(location.search);
    params.set("project", tab.slice(8));
    history.replaceState(null, "", `${location.pathname}?${params}`);
  }, [tab, w.source]);
  // "last here" is when you last left the Inbox
  useEffect(() => {
    if (tab !== "inbox") return;
    window.addEventListener("pagehide", stamp);
    return () => {
      window.removeEventListener("pagehide", stamp);
      stamp();
    };
  }, [tab]);
  const setTab = (id: string) => tabs.open(id);
  const [menu, setMenu] = useState(false);
  const [pal, setPal] = useState<false | string>(false);
  const [importOpen, setImportOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const unknownChat = w.source === "next" && !loading && T.list.some((entry) => entry.id.startsWith("chat:") && !w.core.global.chats.some((chat) => chat.id === entry.id.slice(5)));
  const recovery = useRecovery(w.source === "next" && (pal !== false || deletedOpen || unknownChat), w.core.global.revision);
  useEffect(() => {
    if (w.source === "next" && !loading && (!unknownChat || (recovery.ready && !recovery.error))) tabs.pruneSaved((id) => tabExists(w, id, recovery.data));
  }, [w, loading, unknownChat, recovery.ready, recovery.data, recovery.error]);
  const [deletedNotice, setDeletedNotice] = useState<{ id: string; name: string } | null>(null);
  const [deletedWorkflow, setDeletedWorkflow] = useState<{ id: string; name: string; version: boolean } | null>(null);
  const [deletedChat, setDeletedChat] = useState<{ id: string; name: string } | null>(null);
  const [deletedTicket, setDeletedTicket] = useState<{ id: string; name: string; projectId: string } | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const [unarchivedProject, setUnarchivedProject] = useState<string | null>(null);
  useEffect(() => {
    if (unarchivedProject && w.core.global.map.projects.some((entry) => entry.project.id === unarchivedProject)) {
      tabs.open(`project:${unarchivedProject}`);
      setUnarchivedProject(null);
    }
  }, [unarchivedProject, w.core.global.map.projects]);
  useEffect(() => {
    const deleted = (event: Event) => { setRestoreError(""); setDeletedNotice((event as CustomEvent<{ id: string; name: string }>).detail); };
    const ticketDeleted = (event: Event) => { setRestoreError(""); setDeletedTicket((event as CustomEvent<{ id: string; name: string; projectId: string }>).detail); };
    const workflowDeleted = (event: Event) => { setRestoreError(""); setDeletedWorkflow((event as CustomEvent<{ id: string; name: string; version: boolean }>).detail); };
    const chatDeleted = (event: Event) => { setRestoreError(""); setDeletedChat((event as CustomEvent<{ id: string; name: string }>).detail); };
    const archivedChats = () => setPal("Archived chat");
    window.addEventListener("mast-workflow-deleted", workflowDeleted);
    window.addEventListener("mast-chat-deleted", chatDeleted);
    window.addEventListener("mast-open-archived-chats", archivedChats);
    window.addEventListener("mast-project-deleted", deleted);
    window.addEventListener("mast-ticket-deleted", ticketDeleted);
    return () => { window.removeEventListener("mast-workflow-deleted", workflowDeleted); window.removeEventListener("mast-chat-deleted", chatDeleted); window.removeEventListener("mast-open-archived-chats", archivedChats); window.removeEventListener("mast-project-deleted", deleted); window.removeEventListener("mast-ticket-deleted", ticketDeleted); };
  }, []);
  const restoreProject = async (id: string) => {
    setRestoreError("");
    try {
      const result = await nextApi.itemAction({ type: "restoreProject", projectId: id, operationId: crypto.randomUUID() });
      if (result.status !== "done") throw new Error("Could not restore project.");
      setDeletedNotice(null);
      tabs.open(`project:${id}`);
    } catch (error) {
      setRestoreError((error as { message?: string }).message || "Could not restore project.");
    }
  };
  const unarchiveProject = async (id: string) => {
    setRestoreError("");
    try {
      const result = await nextApi.itemAction({ type: "setProjectArchived", projectId: id, archived: false, operationId: crypto.randomUUID() });
      if (result.status !== "done") throw new Error("Could not unarchive project.");
      setUnarchivedProject(id);
    } catch (error) { setRestoreError((error as { message?: string }).message || "Could not unarchive project."); }
  };
  const restoreTicket = async (id: string, projectId?: string) => {
    setRestoreError("");
    try {
      const result = await nextApi.itemAction({ type: "restoreTicket", ticketId: id, operationId: crypto.randomUUID() });
      if (result.status !== "done") throw new Error("Could not restore ticket.");
      if (projectId) window.dispatchEvent(new CustomEvent("mast-next-workflow-changed", { detail: projectId }));
      setDeletedTicket(null);
    } catch (error) {
      setRestoreError((error as { message?: string }).message || "Could not restore ticket.");
    }
  };
  const restoreChat = async (id: string, archived: boolean) => {
    setRestoreError("");
    try {
      const result = await nextApi.itemAction(archived
        ? { type: "restoreArchivedChat", chatId: id, operationId: crypto.randomUUID() }
        : { type: "restoreDeletedChat", chatId: id, operationId: crypto.randomUUID() });
      if (result.status !== "done") throw new Error("Could not restore chat.");
      setDeletedChat(null);
      tabs.open(`chat:${id}`);
    } catch (error) { setRestoreError((error as { message?: string }).message || "Could not restore chat."); }
  };
  const restoreWorkflow = async (id: string, version: boolean) => {
    setRestoreError("");
    try {
      const result = await nextApi.itemAction({ type: "restoreWorkflow", id, version, operationId: crypto.randomUUID() });
      if (result.status !== "done") throw new Error("Could not restore workflow.");
      setDeletedWorkflow(null); window.dispatchEvent(new Event("mast-workflow-library-changed"));
    } catch (error) { setRestoreError((error as { message?: string }).message || "Could not restore workflow."); }
  };
  const deletedEntries = useMemo<DeletedEntry[]>(() => deletedOpen ? [
    ...(recovery.data?.deletedProjects ?? []).map((entry) => ({ ...entry, kind: "project" as const })),
    ...(recovery.data?.deletedTickets ?? []).map((entry) => ({ ...entry, kind: "ticket" as const })),
    ...(recovery.data?.deletedChats ?? []).map((entry) => ({ ...entry, kind: "chat" as const })),
    ...(recovery.data?.deletedWorkflows ?? []).map((entry) => ({ ...entry, kind: "workflow" as const })),
    ...(recovery.data?.deletedWorkflowVersions ?? []).map((entry) => ({ ...entry, kind: "workflowVersion" as const })),
  ] : [], [recovery.data, deletedOpen]);
  const W = useWf();
  const jumpRef = useRef<((p: string, wf?: string, n?: string) => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const coordTa = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // ?wf= and ?setup= open the walkthrough's Depot project; the real store has no such project
    const params = new URLSearchParams(location.search);
    const project = params.get("project");
    if (w.source === "next" && project && w.core.global.map.projects.some((entry) => entry.project.id === project)) tabs.open(`project:${project}`);
    else if (w.source === "stand-in" && projectParams(location.search)) tabs.open("project:depot");
  }, []);
  // layers drive the shared card and activity styles (Mission Control's design variants)
  useEffect(() => {
    const prev = design.get();
    design.set({ activity: L.verbPills ? "pills" : "line", cards: L.cardStyle ? "metric" : "rows" });
    return () => design.set({ activity: prev.activity, cards: prev.cards });
  }, [L.verbPills, L.cardStyle]);
  const nDocs = useRef(W.order.length);
  useEffect(() => {
    if (W.order.length > nDocs.current && W.active && W.order[W.order.length - 1] === W.active) tabs.open(`wf:${W.active}`);
    nDocs.current = W.order.length;
  }, [W.order.length, W.active]);
  const focusPanel = () => setTimeout(() => (root.current?.querySelector("[data-testid=inbox-panel]") as HTMLElement | null)?.focus(), 30);
  const togglePanel = () => {
    const next = !S.panelOpen;
    settings.set({ panelOpen: next });
    if (next) focusPanel();
    else root.current?.focus();
  };
  const openQuestions = () => {
    if (S.questions === "tab") {
      setTab("inbox");
    } else {
      settings.set({ panelOpen: true });
      focusPanel();
    }
  };
  const openAsk = (id: string) => {
    if (S.questions === "tab") setTab("inbox");
    else settings.set({ panelOpen: true });
    setTimeout(() => inboxFocus.request(id), 30);
  };
  const locate = (it: Item) => {
    const h = it.ask
      ? askHome(it.ask, w)
      : ({ project: w.source === "stand-in" ? "mast" : (w.standIn.canvas.regions[0]?.id ?? "") } as ReturnType<typeof askHome>);
    setTab("map");
    setTimeout(() => jumpRef.current?.(h.project, h.wf, h.node), 0);
  };
  useEffect(() => {
    ui.jump = (p, wf2, n) => {
      setTab("map");
      setTimeout(() => jumpRef.current?.(p, wf2, n), 0);
    };
    ui.openAsk = openAsk;
  });
  const onKey = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      setPal((v) => (v === false ? "" : false));
      return;
    }
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      tab.startsWith("evidence:") &&
      returnTo.tab &&
      !(e.target as HTMLElement).matches?.("input,textarea,select")
    ) {
      // back to the card the evidence was opened from
      const { tab: back, id, variant } = returnTo;
      inboxNav.clearReturn();
      tabs.activate(back);
      inboxNav.request(variant, id);
      e.preventDefault();
      return;
    }
    if (e.defaultPrevented || (tab.startsWith("evidence:") && w.standIn.decisions.find((a) => a.id === tab.slice(9))?.cat === "review"))
      return;
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "t") {
      if (tabs.reopen()) e.preventDefault();
      return;
    }
    const t = e.target as HTMLElement;
    if (t.matches?.("input,textarea,select") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    let used = true;
    if (k === "i") togglePanel();
    else if (k === "l") setMenu((v) => !v);
    else if (k === "h") setTab("map");
    else if (k === "t") {
      setTab("inbox");
      inboxNav.request("tab");
    } else if (k === "p" && !isFixed(tab)) tabs.toggle(tab);
    else if (k === "c") {
      // the walkthrough's Mast Dev coordinator; on the real store, the chat that most needs you, else the latest one
      const latest = w.source === "next" ? mostWanted(w.core.global.chats) : undefined;
      if (w.source === "stand-in") {
        tabs.open("chat:a-coord");
        setTimeout(() => coordTa.current?.focus(), 50);
      } else if (latest) tabs.open(`chat:${latest.id}`);
      else used = false;
    } else used = false;
    if (used) e.preventDefault();
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const f = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", f);
    const element = root.current;
    performance.mark("startup-app-mounted");
    element?.setAttribute("data-shortcuts-ready", "true");
    performance.mark("startup-shortcuts-ready");
    const frame = requestAnimationFrame(() => performance.mark("startup-first-frame"));
    return () => {
      cancelAnimationFrame(frame);
      element?.removeAttribute("data-shortcuts-ready");
      window.removeEventListener("keydown", f);
    };
  }, []);
  const WEEK = 7 * 86_400_000;
  const [allChats, setAllChats] = useState(false);
  const [allWaiting, setAllWaiting] = useState(false);
  const ago = (t: number | null) => {
    if (!t) return "";
    const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
    if (m < 1) return "now";
    return m < 60 ? `${m} m` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  };
  const chatCmds: Cmd[] = useMemo(() => {
    // chats are the domain's Chat records: the store's own, or the walkthrough's stand-ins
    const rows = [...w.core.global.chats]
      .sort((x, y) => (y.startedAt ? Date.parse(y.startedAt) : 0) - (x.startedAt ? Date.parse(x.startedAt) : 0))
      .map((c) => ({
        c: { id: c.id, title: c.name, isActive: c.state === "working", lastActivityAt: c.startedAt ? Date.parse(c.startedAt) : null },
        waiting: c.state === "needs" || c.state === "waiting" || !!c.waitingOnAskId,
        project: (c.projectId ? projectOf(w, c.projectId)?.name : "") ?? "",
      }));
    let recentLeft = 15;
    let waitingLeft = 8;
    return [
      ...orchestratorsOf(w).map((o) => ({ id: `chat-${o.id}`, label: o.name, run: () => tabs.open(`chat:${o.id}`) })),
      ...rows.map(({ c, waiting, project }) => {
        const recent = !waiting && recentLeft > 0 && (c.isActive || Date.now() - (c.lastActivityAt ?? 0) <= WEEK);
        if (recent) recentLeft--;
        return {
          id: `chat-${c.id}`,
          label: c.title,
          meta: project,
          age: ago(c.lastActivityAt),
          dot: waiting ? ("waiting" as const) : c.isActive ? ("working" as const) : ("idle" as const),
          group: waiting ? "Waiting" : recent ? "Recent" : "Everything else",
          hidden: waiting ? waitingLeft-- <= 0 && !allWaiting : !recent && !allChats,
          run: () => tabs.open(`chat:${c.id}`),
        };
      }),
    ];
  }, [w, allChats, allWaiting]); // eslint-disable-line
  const moreWaiting = chatCmds.filter((c) => c.group === "Waiting" && c.hidden).length;
  const showMoreWaiting: Cmd[] =
    !allWaiting && moreWaiting > 0
      ? [{ id: "more-waiting", label: `${moreWaiting} more waiting`, group: "Waiting", run: () => (setAllWaiting(true), setPal("")) }]
      : [];
  const showAllChats: Cmd[] =
    !allChats && chatCmds.some((c) => c.hidden)
      ? [{ id: "show-all-chats", label: `Show all ${chatCmds.length} chats`, run: () => (setAllChats(true), setPal("")) }]
      : [];
  const projectCmds = [
    ...projectTabsOf(w).map((pt) => ({ id: pt.id, label: `Project: ${pt.name}`, run: () => tabs.open(pt.id) })),
    ...w.standIn.canvas.regions
      .filter((r) => !hasProject(w, r.id))
      .map((r) => ({
        id: `project:${r.id}`,
        label: `Project: ${r.name}`,
        run: () => tabs.open(`project:${r.id}`),
      })),
  ];
  const libraryCmds =
    w.source === "next"
      ? [{ id: "lib-store", label: "Workflows", hint: "the workflows in the store", run: () => tabs.open("library:all") }]
      : (["northwind", "mast"] as Space[]).map((sp) => ({
          id: `lib-${sp}`,
          label: `Workflows: ${SPACE_NAME[sp]}`,
          hint: `the ${SPACE_NAME[sp]} workflow library`,
          run: () => tabs.open(`library:${sp}`),
        }));
  const ticketSnapshot = tab.startsWith("project:") ? w.core.projects[tab.slice(8)] : undefined;
  const ticketActionCommands = useMemo<Cmd[]>(() => {
    if (!ticketSnapshot || pal === false) return [];
    return ticketCommands(ticketSnapshot).map((ticket) => ({
      id: `ticket-actions:${ticket.id}`, label: `Ticket actions: ${ticket.title}`, hint: "Rename, archive, or delete", hidden: true,
      run: () => {
        document.querySelector<HTMLButtonElement>('[data-testid="wf-board"]')?.click();
        requestAnimationFrame(() => {
          const filter = document.querySelector<HTMLButtonElement>('[data-testid="board-archived-filter"]');
          if (filter && (filter.getAttribute("aria-pressed") === "true") !== ticket.archived) filter.click();
          requestAnimationFrame(() => {
            let button = document.querySelector<HTMLButtonElement>(`[data-testid="actions-btn-${CSS.escape(ticket.id)}"]`);
            if (!button) document.querySelector<HTMLButtonElement>('[data-testid="group-toggle-merged"][aria-expanded="false"]')?.click();
            requestAnimationFrame(() => {
              button = document.querySelector<HTMLButtonElement>(`[data-testid="actions-btn-${CSS.escape(ticket.id)}"]`);
              button?.click();
              requestAnimationFrame(() => button?.parentElement?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
            });
          });
        });
      },
    }));
  }, [ticketSnapshot, pal === false]);
  const chatActionCommands: Cmd[] = tab.startsWith("chat:") && w.core.global.chats.some((chat) => chat.id === tab.slice(5)) ? [{
    id: "chat-actions", label: "Chat actions", hint: "Rename, archive, or delete", run: () => requestAnimationFrame(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-testid="pane-chat"] .mn-chath [data-testid^="actions-btn-"]');
      button?.click(); requestAnimationFrame(() => button?.parentElement?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
    }),
  }] : [];
  const archivedProjectCommands = useMemo<Cmd[]>(() => (recovery.data?.archivedProjects ?? []).map((project) => ({
    id: `unarchive-project:${project.id}`, label: `Archived project: ${project.name}`, group: "Archived projects", hidden: true, groupLimit: 20, run: () => void unarchiveProject(project.id),
  })), [recovery.data]); // unarchiveProject only uses stable state setters
  const cmds: Cmd[] = [
    ...(w.source === "next"
      ? [
          { id: "create-project", label: "New project", run: () => setCreateProjectOpen(true) },
          { id: "create-workflow", label: "New workflow", run: () => wf.dialog(true) },
        ]
      : []),
    ...archivedProjectCommands,
    ...(recovery.data?.archivedChats ?? []).map((chat) => ({ id: `restore-archived-chat:${chat.id}`, label: `Archived chat: ${chat.name}`, group: "Archived chats", run: () => void restoreChat(chat.id, true) })),
    { id: "recently-deleted", label: "Recently deleted", run: () => setDeletedOpen(true) },
    { id: "import-project", label: "Import a project", run: () => setImportOpen(true) },
    ...libraryCmds,
    ...ticketActionCommands,
    ...chatActionCommands,
    ...chatCmds,
    ...showMoreWaiting,
    ...showAllChats,
    ...projectCmds,
    ...(canStart
      ? [
          { id: "new-chat", label: "New chat…", hint: "start a chat on a project", run: () => startChat.open() },
          ...w.standIn.projectMeta.map((m) => ({
            id: `new-chat:${m.id}`,
            label: `New chat on ${m.name}`,
            hidden: true,
            run: () => startChat.open({ kind: "project" as const, id: m.id }),
          })),
        ]
      : []),
    {
      id: "reset-tabs",
      label: "Reset tabs",
      run: () => tabs.reset(),
    },
    { id: "layers", label: "Layers…", hint: "L", run: () => setMenu(true) },
    { id: "map", label: "Go to the map", run: () => setTab("map") },
    { id: "inbox", label: "Go to the Inbox", run: () => setTab("inbox") },
    ...(w.source === "stand-in" ? [{ id: "chat", label: "Go to Mast Dev chat", run: () => setTab("chat") }] : []),
  ];
  const names = useRef<Record<string, string>>({});
  const ntabs: NTab[] = [
    { id: "map", title: "Map", icon: "tree", fixed: true },
    { id: "inbox", title: "Inbox", icon: "flag", badge: asks || undefined, fixed: true },
    ...orderOf(T.list).flatMap((e): NTab[] => {
      if (e.id.startsWith("chat:")) {
        const cid = e.id.slice(5);
        const info = chatInfo(cid, w);
        if (info) names.current[e.id] = info.name;
        return [{ id: e.id, title: info?.name ?? names.current[e.id] ?? cid, dot: info?.dot ?? "idle", pinned: e.pinned }];
      }
      if (e.id.startsWith("project:")) {
        const pid = e.id.slice(8);
        const name = projectTabsOf(w).find((x) => x.id === e.id)?.name ?? w.standIn.canvas.regions.find((r) => r.id === pid)?.name ?? "Project";
        return [{ id: e.id, title: T.titles[e.id] ?? name, icon: "flag", pinned: e.pinned }];
      }
      if (e.id.startsWith("library:"))
        return [
          {
            id: e.id,
            title: T.titles[e.id] ?? (w.source === "next" ? "Workflows" : `Workflows · ${SPACE_NAME[e.id.slice(8) as Space] ?? e.id.slice(8)}`),
            icon: "file",
            pinned: e.pinned,
          },
        ];
      if (e.id.startsWith("wf:lib-"))
        return W.docs[e.id.slice(3)]
          ? [{ id: e.id, title: `Workflow · ${libOf(e.id.slice(7))?.name ?? e.id}`, icon: "file", pinned: e.pinned }]
          : [];
      if (e.id.startsWith("wf:"))
        return W.docs[e.id.slice(3)] ? [{ id: e.id, title: `${e.id.slice(3)}.json`, icon: "file", pinned: e.pinned }] : [];
      if (e.id.startsWith("evidence:")) {
        const t2 = evTitle(w, e.id.slice(9));
        return t2 ? [{ id: e.id, title: t2, icon: "file", pinned: e.pinned, preview: !e.pinned }] : [];
      }
      return [];
    }),
  ];
  const closeTab = (id: string) => {
    if (id.startsWith("wf:") && T.list.some((t) => t.id === id)) {
      const doc = W.docs[id.slice(3)];
      if (doc && (doc.text !== doc.savedText || JSON.stringify(doc.layout) !== doc.savedLayout) && !window.confirm("Discard unsaved changes?")) return;
      wf.close(id.slice(3));
    }
    tabs.close(id);
  };
  const openThread = (it: Item) => {
    if (w.source === "stand-in") return tabs.open(`chat:${chatForOwner(it.owner, w)}`);
    // on the store: the chat the ask belongs to, else its project
    const ask = Object.values(w.core.projects)
      .flatMap((p) => p.asks)
      .find((a) => a.id === it.id);
    if (ask?.ownerChatId && w.core.global.chats.some((c) => c.id === ask.ownerChatId)) tabs.open(`chat:${ask.ownerChatId}`);
    else if (ask) tabs.open(`project:${ask.projectId}`);
  };
  return (
    <div className="mn cx-root" ref={root} tabIndex={-1} data-testid="next-app" data-tab={tab}>
      <a
        className="mn-skip"
        href="#tabs"
        data-testid="skip-to-tabs"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById(`tabbtn-${tab}`)?.focus();
        }}
      >
        Skip to the tabs
      </a>
      <header className="mn-top">
        <div className="mn-brand">
          <b>Mast</b>
          <span className="mn-name" data-testid="concept-name">
            Next
          </span>
          <ConnectionNote />
        </div>
        <span className="grow" />
        <Vitals />
        <div className="mn-actions">
          <div className="mn-btnwrap">
            <button
              className={`mn-btn${menu ? " on" : ""}`}
              data-testid="layers-btn"
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              Layers
            </button>
            {menu && <LayersMenu onClose={() => setMenu(false)} />}
          </div>
          <button
            className={`mn-btn${S.panelOpen ? " on" : ""}`}
            data-testid="panel-toggle"
            aria-pressed={S.questions === "tab" ? tab === "inbox" : S.panelOpen}
            onClick={S.questions === "tab" ? openQuestions : togglePanel}
          >
            Inbox{asks > 0 && <em data-testid="panel-badge">{asks}</em>}
          </button>
        </div>
      </header>
      <div className="mn-body">
        <div className="mn-col">
          <NextTabs
            tabs={ntabs}
            active={tab}
            onPick={(id, viaKeyboard) => {
              setTab(id);
              if (id === "inbox" && !viaKeyboard) inboxNav.request("tab");
            }}
            onClose={closeTab}
            onTogglePin={tabs.toggle}
            onNew={() => (canStart ? setPal("New chat") : setPal("Open"))}
            onRenameChat={w.source === "next" ? async (id, name) => { await nextApi.itemAction({ type: "renameChat", chatId: id, name, operationId: crypto.randomUUID() }); } : undefined}
          />
          <main className="mn-main">
            <div
              className={`mn-pane${tab === "map" ? "" : " off"}`}
              role="tabpanel"
              id="tabpanel-map"
              aria-labelledby="tabbtn-map"
              data-testid="pane-map"
            >
              {w.source === "next" && <button onClick={() => setCreateProjectOpen(true)}>New project</button>}
              <CanvasMap
                spacious
                onOpenProject={(id) => tabs.open(`project:${id}`)}
                showNeeds={false}
                agentCards={L.agentCards}
                renderSheet={(a) => <NextSheet {...a} />}
                jumpRef={jumpRef}
              />
            </div>
            {tab === "inbox" && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-inbox">
                {loading ? <Loading /> : <InboxView variant="tab" onLocate={locate} onThread={openThread} />}
              </div>
            )}
            {tab === "chat:a-coord" && w.source === "stand-in" && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-chat">
                <CoordChat />
              </div>
            )}
            {tab.startsWith("chat:") && !(tab === "chat:a-coord" && w.source === "stand-in") && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-chat">
                <AgentChat id={tab.slice(5)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("project:") && hasProject(w, tab.slice(8)) && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-project">
                <ProjectHub key={tab} pid={tab.slice(8)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("project:") && !hasProject(w, tab.slice(8)) && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-project-region">
                <RegionProject id={tab.slice(8)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("library:") && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-library">
                {w.source === "next" ? <StoreLibraryPage /> : <LibraryPage space={tab.slice(8) as Space} />}
              </div>
            )}
            {tab.startsWith("wf:lib-") && W.docs[tab.slice(3)] && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-wf">
                <LibBanner id={tab.slice(7)} />
                <div className="mn-libed">
                  <LibEditorViews name={tab.slice(3)} />
                </div>
              </div>
            )}
            {tab.startsWith("wf:") && !tab.startsWith("wf:lib-") && W.docs[tab.slice(3)] && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-wf">
                <WfEditor name={tab.slice(3)} />
              </div>
            )}
            {tab.startsWith("evidence:") && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-evidence">
                <EvidencePane id={tab.slice(9)} />
              </div>
            )}
          </main>
        </div>
        {S.panelOpen && !T.titles[tab] && !tab.startsWith("wf:") && tab !== "inbox" && (
          <aside className="mn-panel" data-testid="inbox-panel-wrap">
            {loading ? <Loading /> : <InboxView variant="panel" onLocate={locate} onThread={openThread} onHide={togglePanel} />}
          </aside>
        )}
      </div>
      {L.eventTail && <EventTail w={w} />}
      <footer className="mn-foot" data-testid="shortcuts">
        {tab.startsWith("evidence:") && w.standIn.decisions.find((a) => a.id === tab.slice(9))?.cat === "review" ? (
          <>
            <span>J / K Next / previous file</span>
            <span>N / P Next / previous comment</span>
            <span>C Comment</span>
          </>
        ) : (
          <>
            <span>
              <kbd className="cc-kbd">I</kbd> Inbox panel
            </span>
            <span>
              <kbd className="cc-kbd">L</kbd> Layers
            </span>
            <span>
              <kbd className="cc-kbd">T</kbd> Inbox
            </span>
            <span>
              <kbd className="cc-kbd">H</kbd> Map
            </span>
            <span>
              <kbd className="cc-kbd">P</kbd> Pin tab
            </span>
            <span data-testid="shortcut-reopen">
              <kbd className="cc-kbd">⌘</kbd>
              <kbd className="cc-kbd">⇧</kbd>
              <kbd className="cc-kbd">T</kbd> Reopen closed tab
            </span>
            <span>
              <kbd className="cc-kbd">J</kbd>
              <kbd className="cc-kbd">K</kbd> Move in the inbox
            </span>
            <span className="grow" />
            <span>
              <kbd className="cc-kbd">⌘</kbd>
              <kbd className="cc-kbd">K</kbd> Open a project or chat
            </span>
          </>
        )}
      </footer>
      <StartChatDialog />
      <NewWorkflowDialog />
      {createProjectOpen && (
        <CreateProject
          onClose={() => setCreateProjectOpen(false)}
          onCreated={(id) => {
            setCreateProjectOpen(false);
            tabs.open(`project:${id}`);
          }}
        />
      )}
      {deletedOpen && <RecentlyDeleted entries={deletedEntries} loading={!recovery.ready} loadError={recovery.error} onClose={() => setDeletedOpen(false)} onRestore={(entry) => {
        if (entry.kind === "project") void restoreProject(entry.id);
        else if (entry.kind === "ticket") void restoreTicket(entry.id);
        else if (entry.kind === "chat") void restoreChat(entry.id, false);
        else void restoreWorkflow(entry.id, entry.kind === "workflowVersion");
      }} />}
      {importOpen && <ImportProject api={importProjectApi} onClose={() => setImportOpen(false)} />}
      {pal !== false && (
        <Palette
          key={pal}
          cmds={cmds}
          initial={pal}
          onClose={() => setPal(false)}
          extra={(q) => <SearchSections chatId={tab.startsWith("chat:") ? tab.slice(5) : null} query={q} />}
        />
      )}
      {deletedWorkflow && <div className="toast" role="status" data-testid="workflow-deleted-toast"><span>{deletedWorkflow.name} deleted.</span> <button onClick={() => void restoreWorkflow(deletedWorkflow.id, deletedWorkflow.version)}>Undo</button> <button aria-label="Dismiss" onClick={() => setDeletedWorkflow(null)}>×</button></div>}
      {deletedChat && <div className="toast" role="status" data-testid="chat-deleted-toast"><span>{deletedChat.name} deleted.</span> <button onClick={() => void restoreChat(deletedChat.id, false)}>Undo</button> <button aria-label="Dismiss" onClick={() => setDeletedChat(null)}>×</button></div>}
      {deletedTicket && <div className="toast" role="status" data-testid="ticket-deleted-toast"><span>{deletedTicket.name} deleted.</span> <button onClick={() => void restoreTicket(deletedTicket.id, deletedTicket.projectId)}>Undo</button> <button aria-label="Dismiss" onClick={() => setDeletedTicket(null)}>×</button></div>}
      {(deletedNotice || restoreError) && <div className="toast" role="status" data-testid="project-deleted-toast">
        {deletedNotice && <><span>{deletedNotice.name} deleted.</span> <button onClick={() => void restoreProject(deletedNotice.id)}>Undo</button> <button aria-label="Dismiss" onClick={() => setDeletedNotice(null)}>×</button></>}
        {restoreError && <span role="alert">{restoreError}</span>}
      </div>}
      <span className="mn-lamp" data-testid="next-lamp" data-lamp={sm.lamp} hidden />
    </div>
  );
}
