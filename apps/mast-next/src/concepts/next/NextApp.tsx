import { useEscapeLayer } from "../../escape";
import { transport, useBridge } from "../../api/bridge";
import { stamp } from "../../acting/visit";
import { Loading } from "../../acting/Loading";
import { LiveMap } from "../../live/LiveMap";
import { LiveProject } from "../../live/LiveProject";
import { projectsOf } from "../../live/derive";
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
import { Palette, type Cmd } from "./wf/Dialogs";
import { SearchSections } from "../../acting/SearchSections";
import { StartChatDialog, startChat } from "../../acting/StartChat";
import { useWf, wf } from "./wf/store";
import "../common/common.css";
import "./next.css";

const PITCH = "One map of all your projects, with your decisions, system status and chats beside it.";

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

/** Read-only: Mast Next can't change anything. On by default; pending until Mast accepts the change. */
function ReadOnlySwitch() {
  const { snapshot } = useBridge();
  const [pending, setPending] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const api = transport.api;
  if (!api?.setReadOnly) return null;
  const on = snapshot.readOnly;
  const flip = () => {
    const next = !on;
    setPending(next);
    setFailed(false);
    api.setReadOnly!(next).then(
      () => setPending(null),
      () => {
        setPending(null);
        setFailed(true);
      },
    );
  };
  return (
    <>
      <button
        role="menuitemcheckbox"
        aria-checked={pending ?? on}
        aria-busy={pending !== null}
        disabled={pending !== null}
        className={(pending ?? on) ? "on" : ""}
        data-testid="read-only-switch"
        onClick={flip}
      >
        <span className="box">{(pending ?? on) && <Icon n="check" />}</span>
        <span className="tx">
          <b>Read-only</b>
          <small>{pending !== null ? "Waiting for Mast…" : failed ? "Couldn’t change it." : "Mast Next can’t change anything."}</small>
        </span>
      </button>
    </>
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
      <ReadOnlySwitch />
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
  const w = useDomain();
  const { snapshot, hasWorkflows } = useBridge();
  const live = !hasWorkflows;
  const loading = snapshot.ready === false;
  const L = layers.use();
  const S = settings.use();
  const { open } = useItems({ noStale: true });
  const asks = open.filter((i) => !i.res).length;
  const sm = summary(w);
  const T = useTabs();
  const tab = T.active;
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
  const W = useWf();
  const jumpRef = useRef<((p: string, wf?: string, n?: string) => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const coordTa = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (projectParams(location.search)) tabs.open("project:depot");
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
      tabs.open("chat:a-coord");
      setTimeout(() => coordTa.current?.focus(), 50);
    } else used = false;
    if (used) e.preventDefault();
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const f = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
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
    // on the store, chats are its Chat records; with the walkthrough they are the contract's
    const rows =
      w.source === "next"
        ? [...w.core.global.chats]
            .sort((x, y) => (y.startedAt ? Date.parse(y.startedAt) : 0) - (x.startedAt ? Date.parse(x.startedAt) : 0))
            .map((c) => ({
              c: { id: c.id, title: c.name, isActive: c.state === "working", lastActivityAt: c.startedAt ? Date.parse(c.startedAt) : null },
              waiting: c.state === "needs" || c.state === "waiting" || !!c.waitingOnAskId,
              project: (c.projectId ? projectOf(w, c.projectId)?.name : "") ?? "",
            }))
        : [...snapshot.chats]
            .sort((x, y) => (y.lastActivityAt ?? 0) - (x.lastActivityAt ?? 0))
            .map((c) => {
              const waiting = snapshot.decisions.some((d) => d.chatId === c.id) || /wait|need|input/i.test(c.status);
              const item = snapshot.items.find((i) => i.chatIds.includes(c.id));
              return { c, waiting, project: snapshot.projects.find((p) => p.id === item?.projectId)?.name ?? "" };
            });
    let recentLeft = 15;
    let waitingLeft = 8;
    return [
      ...(live ? [] : orchestratorsOf(w).map((o) => ({ id: `chat-${o.id}`, label: o.name, run: () => tabs.open(`chat:${o.id}`) }))),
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
  }, [snapshot, w, live, allChats, allWaiting]); // eslint-disable-line
  const moreWaiting = chatCmds.filter((c) => c.group === "Waiting" && c.hidden).length;
  const showMoreWaiting: Cmd[] =
    !allWaiting && moreWaiting > 0
      ? [{ id: "more-waiting", label: `${moreWaiting} more waiting`, group: "Waiting", run: () => (setAllWaiting(true), setPal("")) }]
      : [];
  const showAllChats: Cmd[] =
    !allChats && chatCmds.some((c) => c.hidden)
      ? [{ id: "show-all-chats", label: `Show all ${chatCmds.length} chats`, run: () => (setAllChats(true), setPal("")) }]
      : [];
  const projectCmds = live
    ? projectsOf(snapshot).map((p) => ({
        id: `project:${p.id}`,
        label: `Project: ${p.name}`,
        run: () => tabs.open(`project:${p.id}`),
      }))
    : [
        ...projectTabsOf(w).map((pt) => ({ id: pt.id, label: `Project: ${pt.name}`, run: () => tabs.open(pt.id) })),
        ...w.standIn.canvas.regions
          .filter((r) => !hasProject(w, r.id))
          .map((r) => ({
            id: `project:${r.id}`,
            label: `Project: ${r.name}`,
            run: () => tabs.open(`project:${r.id}`),
          })),
      ];
  const libraryCmds = live
    ? []
    : w.source === "next"
      ? [{ id: "lib-store", label: "Workflows", hint: "the workflows in the store", run: () => tabs.open("library:all") }]
      : (["northwind", "mast"] as Space[]).map((sp) => ({
          id: `lib-${sp}`,
          label: `Workflows: ${SPACE_NAME[sp]}`,
          hint: `the ${SPACE_NAME[sp]} workflow library`,
          run: () => tabs.open(`library:${sp}`),
        }));
  const cmds: Cmd[] = [
    ...libraryCmds,
    ...chatCmds,
    ...showMoreWaiting,
    ...showAllChats,
    ...projectCmds,
    ...(live
      ? [
          { id: "new-chat", label: "New chat…", hint: "start a chat on a project", run: () => startChat.open() },
          ...snapshot.projects.map((p) => ({
            id: `new-chat:${p.id}`,
            label: `New chat on ${p.name}`,
            hidden: true,
            run: () => startChat.open({ kind: "project" as const, id: p.id }),
          })),
        ]
      : []),
    {
      id: "reset-tabs",
      label: "Reset tabs",
      hint: "back to Map, Inbox, Mast Dev, the Depot dashboard coordinator and the project",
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
        if (live && !info) return [];
        return [{ id: e.id, title: info?.name ?? names.current[e.id] ?? cid, dot: info?.dot ?? "idle", pinned: e.pinned }];
      }
      if (e.id.startsWith("project:")) {
        const pid = e.id.slice(8);
        if (live && !projectsOf(snapshot).some((p) => p.id === pid)) return [];
        const name = live
          ? projectsOf(snapshot).find((p) => p.id === pid)!.name
          : (projectTabsOf(w).find((x) => x.id === e.id)?.name ?? w.standIn.canvas.regions.find((r) => r.id === pid)?.name ?? pid);
        return [{ id: e.id, title: name, icon: "flag", pinned: e.pinned }];
      }
      if (e.id.startsWith("library:"))
        return live
          ? []
          : [
              {
                id: e.id,
                title: w.source === "next" ? "Workflows" : `Workflows · ${SPACE_NAME[e.id.slice(8) as Space] ?? e.id.slice(8)}`,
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
    if (id.startsWith("wf:") && T.list.find((t) => t.id === id && !t.pinned)) wf.close(id.slice(3));
    tabs.close(id);
  };
  const openThread = (it: Item) => tabs.open(`chat:${chatForOwner(it.owner, w)}`);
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
        <div className="mn-brand" title={PITCH}>
          <b>Mast</b>
          <span className="mn-name" data-testid="concept-name">
            Next
          </span>
          <span
            className="mn-syn"
            title={snapshot.readOnly ? "Decisions and edits are made in Mast. This window only shows them." : "Decisions can be made here."}
          >
            {snapshot.readOnly ? "Read-only" : "Can decide here"}
          </span>
          <ConnectionNote />
          <span className="mn-sr" data-testid="concept-pitch">
            {PITCH}
          </span>
        </div>
        <span className="grow" />
        <Vitals />
        <div className="mn-actions">
          <div className="mn-btnwrap">
            <button
              className={`mn-btn${menu ? " on" : ""}`}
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
            className={`mn-btn${S.panelOpen ? " on" : ""}`}
            data-testid="panel-toggle"
            title="Inbox (I)"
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
            onNew={() => (live ? setPal("New chat") : setPal("Open"))}
          />
          <main className="mn-main">
            <div
              className={`mn-pane${tab === "map" ? "" : " off"}`}
              role="tabpanel"
              id="tabpanel-map"
              aria-labelledby="tabbtn-map"
              data-testid="pane-map"
            >
              {live ? (
                loading ? (
                  <Loading />
                ) : (
                  <LiveMap onOpenProject={(id) => tabs.open(`project:${id}`)} />
                )
              ) : (
                <CanvasMap
                  spacious
                  onOpenProject={(id) => tabs.open(`project:${id}`)}
                  showNeeds={false}
                  agentCards={L.agentCards}
                  renderSheet={(a) => <NextSheet {...a} />}
                  jumpRef={jumpRef}
                />
              )}
            </div>
            {tab === "inbox" && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-inbox">
                {loading ? <Loading /> : <InboxView variant="tab" onLocate={locate} onThread={openThread} />}
              </div>
            )}
            {tab === "chat:a-coord" && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-chat">
                <CoordChat />
              </div>
            )}
            {tab.startsWith("chat:") && tab !== "chat:a-coord" && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-chat">
                <AgentChat id={tab.slice(5)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("project:") && live && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-project">
                <LiveProject pid={tab.slice(8)} />
              </div>
            )}
            {tab.startsWith("project:") && !live && hasProject(w, tab.slice(8)) && (
              <div className="mn-pane" role="tabpanel" id="tabpanel" aria-labelledby={`tabbtn-${tab}`} data-testid="pane-project">
                <ProjectHub key={tab} pid={tab.slice(8)} onOpenAsk={openAsk} />
              </div>
            )}
            {tab.startsWith("project:") && !live && !hasProject(w, tab.slice(8)) && (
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
        {S.panelOpen && !tab.startsWith("wf:") && tab !== "inbox" && (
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
            <span>
              <kbd className="cc-kbd">J</kbd>
              <kbd className="cc-kbd">K</kbd> Move in the inbox
            </span>
            <span className="grow" />
            <span>
              <kbd className="cc-kbd">⌘</kbd>
              <kbd className="cc-kbd">K</kbd> Search
            </span>
          </>
        )}
      </footer>
      {live && <StartChatDialog />}
      {pal !== false && (
        <Palette
          key={pal}
          cmds={cmds}
          initial={pal}
          onClose={() => setPal(false)}
          extra={live ? (q) => <SearchSections chatId={tab.startsWith("chat:") ? tab.slice(5) : null} query={q} /> : undefined}
        />
      )}
      <span className="mn-lamp" data-testid="next-lamp" data-lamp={sm.lamp} hidden />
    </div>
  );
}
