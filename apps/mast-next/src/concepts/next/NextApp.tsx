import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, Mark } from "../../ui";
import { design } from "../../design";
import { useWorld, summary, store, setSeedHook, resolveHooks, type World } from "../../world";
import { onAnswered, seedScale, unseedScale } from "./scale/seed";
import { ensureDefs } from "./proj/defs";
import { missingAsks, refreshedAsks } from "./proj/sim";
import { subscribeWf } from "./wf/store";
import { CanvasMap } from "../canvas/CanvasConcept";
import { askHome } from "../canvas/layout";
import { useItems, type Item } from "../inbox/store";
import { InboxView } from "./inboxui";
import { CoordChat } from "./chatpane";
import { NextSheet } from "./sheet";
import { Vitals } from "./vitals";
import { LAYER_INFO, layers, settings } from "./state";
import { WfEditor } from "./wf/Editor";
import { ProjectHub, projectParams } from "./proj/Hub";
import { RegionProject } from "./proj/RegionProject";
import { HAS_PROJECT, ORCHESTRATORS, PROJECT, PROJECT_TABS } from "./proj/mock";
import { AgentChat, chatForOwner, chatInfo } from "./agentchat";
import { NextTabs, type NTab } from "./NextTabs";
import { orderOf, tabs, useTabs } from "./tabs";
import { REGIONS } from "../canvas/layout";
import { inboxFocus } from "./focus";
import { EvidencePane, evTitle } from "./evidence/Evidence";
import { LibBanner, LibEditorViews, LibraryPage, NewWorkDialog } from "./lib/LibraryUi";
import { lib, libOf, LIBS, SPACE_NAME, type Space } from "./lib/library";
import { ui } from "./ui";
import { NewWorkflowDialog, Palette, type Cmd } from "./wf/Dialogs";
import { PRESETS } from "./wf/schema";
import { useWf, wf } from "./wf/store";
import "../common/common.css";
import "./next.css";

const PITCH = "One map of all your projects, with your decisions, system status and chats beside it.";

function EventTail({ w }: { w: World }) {
  return (
    <div className="nx-tail" data-testid="event-tail" aria-label="Recent events">
      <b>Events</b>
      {w.events.slice(0, 8).map((e) => (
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
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <div className="nx-menu" role="menu" data-testid="layers-menu" aria-label="Layers">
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
      <p className="mut">The side panel lets you decide without leaving the map. The Inbox tab is for working through the whole list.</p>
    </div>
  );
}

export default function NextApp() {
  useEffect(() => {
    const prev = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "light";
    return () => {
      document.documentElement.dataset.theme = prev;
    };
  }, []);
  useLayoutEffect(() => {
    ensureDefs();
    setSeedHook(seedScale);
    store.mutate(seedScale);
    resolveHooks.push(onAnswered);
    const un = subscribeWf(() => {
      const m = missingAsks(store.get());
      const r = refreshedAsks(store.get());
      if (m.length || r.length)
        store.mutate((w) => {
          for (const a of m) if (!w.asks.some((x) => x.id === a.id)) w.asks.unshift(a);
          for (const p of r) {
            const t = w.asks.find((x) => x.id === p.id);
            if (t) {
              t.title = p.title;
              t.inputs = p.inputs;
            }
          }
        });
    });
    return () => {
      un();
      setSeedHook(null);
      const i = resolveHooks.indexOf(onAnswered);
      if (i >= 0) resolveHooks.splice(i, 1);
      store.mutate(unseedScale);
    };
  }, []);
  const w = useWorld();
  const L = layers.use();
  const S = settings.use();
  const { open } = useItems({ noStale: true });
  const asks = open.filter((i) => !i.res).length;
  const sm = summary(w);
  const T = useTabs();
  const tab = T.active;
  const setTab = (id: string) => tabs.open(id);
  const [menu, setMenu] = useState(false);
  const [pal, setPal] = useState<false | string>(false);
  const W = useWf();
  const jumpRef = useRef<((p: string, wf?: string, n?: string) => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const coordTa = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (projectParams(location.search)) tabs.open("project:warehouse");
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
    const h = it.ask ? askHome(it.ask, w) : ({ project: "mast" } as ReturnType<typeof askHome>);
    setTab("map");
    setTimeout(() => jumpRef.current?.(h.project, h.wf, h.node), 0);
  };
  const jump = (p: string, wf?: string) => {
    setTab("map");
    setTimeout(() => jumpRef.current?.(p, wf), 0);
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
    if (e.defaultPrevented || (tab.startsWith("evidence:") && w.asks.find((a) => a.id === tab.slice(9))?.cat === "review")) return;
    const t = e.target as HTMLElement;
    if (t.matches?.("input,textarea,select") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    let used = true;
    if (k === "i") togglePanel();
    else if (k === "l") setMenu((v) => !v);
    else if (k === "h") setTab("map");
    else if (k === "t") setTab("inbox");
    else if (k === "c") {
      tabs.open("chat:a-coord");
      setTimeout(() => coordTa.current?.focus(), 50);
    } else if (k === "n") wf.dialog(true);
    else used = false;
    if (used) e.preventDefault();
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const f = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, []);
  const cmds: Cmd[] = [
    {
      id: "new-work",
      label: "New…",
      hint: "start work from a Linear project, a ticket, a GitHub PR or a question",
      run: () => lib.setDialog({ open: true }),
    },
    ...(["cofactr", "mast"] as Space[]).map((sp) => ({
      id: `lib-${sp}`,
      label: `Workflows: ${SPACE_NAME[sp]}`,
      hint: `the ${SPACE_NAME[sp]} workflow library`,
      run: () => tabs.open(`library:${sp}`),
    })),
    { id: "new", label: "New workflow…", hint: "pick a template or start empty", run: () => wf.dialog(true) },
    ...PRESETS.map((p) => ({
      id: `new-${p.id}`,
      label: `New workflow from template: ${p.name}`,
      hint: p.blurb,
      run: () => {
        const nm = wf.create(p.id);
        setTab(`wf:${nm}`);
      },
    })),
    ...W.order.map((n) => ({
      id: `open-${n}`,
      label: `Open workflow: ${n}.json`,
      run: () => {
        wf.open(n);
        setTab(`wf:${n}`);
      },
    })),
    ...[...ORCHESTRATORS.map((o) => ({ id: o.id, name: o.name })), ...w.agents.map((a) => ({ id: a.id, name: a.name }))]
      .filter((x, i, arr) => arr.findIndex((y) => y.id === x.id) === i)
      .map((x) => ({ id: `chat-${x.id}`, label: `Chat: ${x.name}`, hint: "open in a tab", run: () => tabs.open(`chat:${x.id}`) })),
    ...PROJECT_TABS.map((pt) => ({ id: pt.id, label: `Project: ${pt.name}`, hint: "open in a tab", run: () => tabs.open(pt.id) })),
    ...REGIONS.filter((r) => !HAS_PROJECT.has(r.id)).map((r) => ({
      id: `project:${r.id}`,
      label: `Project: ${r.name}`,
      hint: "open in a tab",
      run: () => tabs.open(`project:${r.id}`),
    })),
    {
      id: "reset-tabs",
      label: "Reset tabs",
      hint: "back to Map, Inbox, Mast Dev, the Warehouse dashboard coordinator and the project",
      run: () => tabs.reset(),
    },
    { id: "layers", label: "Layers…", hint: "L", run: () => setMenu(true) },
    { id: "map", label: "Go to the map", run: () => setTab("map") },
    { id: "inbox", label: "Go to the Inbox", run: () => setTab("inbox") },
    { id: "chat", label: "Go to Mast Dev chat", run: () => setTab("chat") },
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
        const name = PROJECT_TABS.find((x) => x.id === e.id)?.name ?? REGIONS.find((r) => r.id === pid)?.name ?? pid;
        return [{ id: e.id, title: name, icon: "flag", pinned: e.pinned }];
      }
      if (e.id.startsWith("library:"))
        return [{ id: e.id, title: `Workflows · ${SPACE_NAME[e.id.slice(8) as Space] ?? e.id.slice(8)}`, icon: "file", pinned: e.pinned }];
      if (e.id.startsWith("wf:lib-"))
        return W.docs[e.id.slice(3)]
          ? [{ id: e.id, title: `Workflow · ${libOf(e.id.slice(7))?.name ?? e.id}`, icon: "file", pinned: e.pinned }]
          : [];
      if (e.id.startsWith("wf:"))
        return W.docs[e.id.slice(3)] ? [{ id: e.id, title: `${e.id.slice(3)}.json`, icon: "file", pinned: e.pinned }] : [];
      if (e.id.startsWith("evidence:")) {
        const t2 = evTitle(w, e.id.slice(9));
        return t2 ? [{ id: e.id, title: t2, icon: "file", pinned: e.pinned }] : [];
      }
      return [];
    }),
  ];
  const closeTab = (id: string) => {
    if (id.startsWith("wf:") && T.list.find((t) => t.id === id && !t.pinned)) wf.close(id.slice(3));
    tabs.close(id);
  };
  const openThread = (it: Item) => tabs.open(`chat:${chatForOwner(it.owner, w)}`);
  return (
    <div className="nx cx-root" ref={root} tabIndex={-1} data-testid="next-app" data-tab={tab}>
      <header className="nx-top">
        <div className="nx-brand" title={PITCH}>
          <b>Mast</b>
          <span className="nx-name" data-testid="concept-name">
            Next
          </span>
          <span className="nx-syn" title="Everything on screen is made-up data">
            Synthetic data
          </span>
          <span className="nx-sr" data-testid="concept-pitch">
            {PITCH}
          </span>
        </div>
        <span className="grow" />
        <Vitals />
        <div className="nx-actions">
          <div className="nx-btnwrap">
            <button
              className={`nx-btn${menu ? " on" : ""}`}
              data-testid="layers-btn"
              title="Layers (L)"
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              Layers
            </button>
            {menu && <LayersMenu onClose={() => setMenu(false)} />}
          </div>
          <button
            className={`nx-btn${S.panelOpen ? " on" : ""}`}
            data-testid="panel-toggle"
            title="Inbox (I)"
            aria-pressed={S.questions === "tab" ? tab === "inbox" : S.panelOpen}
            onClick={S.questions === "tab" ? openQuestions : togglePanel}
          >
            Inbox{asks > 0 && <em data-testid="panel-badge">{asks}</em>}
          </button>
        </div>
      </header>
      <div className="nx-body">
        <div className="nx-col">
          <NextTabs tabs={ntabs} active={tab} onPick={setTab} onClose={closeTab} onTogglePin={tabs.toggle} onNew={() => setPal("Open")} />
          <main className="nx-main">
            <div className={`nx-pane${tab === "map" ? "" : " off"}`} data-testid="pane-map">
              <CanvasMap
                spacious
                onOpenProject={(id) => tabs.open(`project:${id}`)}
                extra={
                  <>
                    <button
                      className="nx-space"
                      data-testid="space-name"
                      title="The workflows of this space"
                      style={{ position: "absolute", right: 136, top: 14, zIndex: 5 }}
                      onClick={() => tabs.open("library:cofactr")}
                    >
                      Cofactr · Workflows
                    </button>
                    <button className="nx-newwf" data-testid="new-workflow" title="New workflow (N)" onClick={() => wf.dialog(true)}>
                      New workflow
                    </button>
                  </>
                }
                showNeeds={false}
                agentCards={L.agentCards}
                renderSheet={(a) => <NextSheet {...a} />}
                jumpRef={jumpRef}
              />
            </div>
            {tab === "inbox" && (
              <div className="nx-pane" data-testid="pane-inbox">
                <InboxView variant="tab" onLocate={locate} onThread={openThread} />
              </div>
            )}
            {tab === "chat:a-coord" && (
              <div className="nx-pane" data-testid="pane-chat">
                <CoordChat composerRef={coordTa} />
              </div>
            )}
            {tab.startsWith("chat:") && tab !== "chat:a-coord" && (
              <div className="nx-pane" data-testid="pane-chat">
                <AgentChat id={tab.slice(5)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("project:") && HAS_PROJECT.has(tab.slice(8)) && (
              <div className="nx-pane" data-testid="pane-project">
                <ProjectHub key={tab} pid={tab.slice(8)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("project:") && !HAS_PROJECT.has(tab.slice(8)) && (
              <div className="nx-pane" data-testid="pane-project-region">
                <RegionProject id={tab.slice(8)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("library:") && (
              <div className="nx-pane" data-testid="pane-library">
                <LibraryPage space={tab.slice(8) as Space} />
              </div>
            )}
            {tab.startsWith("wf:lib-") && W.docs[tab.slice(3)] && (
              <div className="nx-pane" data-testid="pane-wf">
                <LibBanner id={tab.slice(7)} />
                <div className="nx-libed">
                  <LibEditorViews name={tab.slice(3)} />
                </div>
              </div>
            )}
            {tab.startsWith("wf:") && !tab.startsWith("wf:lib-") && W.docs[tab.slice(3)] && (
              <div className="nx-pane" data-testid="pane-wf">
                <WfEditor name={tab.slice(3)} />
              </div>
            )}
            {tab.startsWith("evidence:") && (
              <div className="nx-pane" data-testid="pane-evidence">
                <EvidencePane id={tab.slice(9)} />
              </div>
            )}
          </main>
        </div>
        {S.panelOpen && !tab.startsWith("wf:") && tab !== "inbox" && (
          <aside className="nx-panel" data-testid="inbox-panel-wrap">
            <InboxView variant="panel" onLocate={locate} onThread={openThread} onHide={togglePanel} />
          </aside>
        )}
      </div>
      {L.eventTail && <EventTail w={w} />}
      <footer className="nx-foot" data-testid="shortcuts">
        {tab.startsWith("evidence:") && w.asks.find((a) => a.id === tab.slice(9))?.cat === "review" ? (
          <>
            <span>J / K Next / previous file</span>
            <span>N / P Next / previous comment</span>
            <span>C Comment</span>
            <span>A Approve</span>
            <span>R Request changes</span>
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
              <kbd className="cc-kbd">N</kbd> New workflow
            </span>
            <span>
              <kbd className="cc-kbd">C</kbd> Mast Dev chat
            </span>
            <span>
              <kbd className="cc-kbd">J</kbd>
              <kbd className="cc-kbd">K</kbd> Move in the inbox
            </span>
            <span>
              <kbd className="cc-kbd">A</kbd> Approve
            </span>
            <span className="grow" />
            <span>
              <kbd className="cc-kbd">⌘</kbd>
              <kbd className="cc-kbd">K</kbd> Search
            </span>
          </>
        )}
      </footer>
      <NewWorkflowDialog />
      <NewWorkDialog />
      {pal !== false && <Palette cmds={cmds} initial={pal} onClose={() => setPal(false)} />}
      <span className="nx-lamp" data-testid="next-lamp" data-lamp={sm.lamp} hidden />
    </div>
  );
}
