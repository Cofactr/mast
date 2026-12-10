import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Icon } from "../../ui";
import { DecideLink } from "../../decide";
import { VerbPill } from "../../dots";
import { resolveAsk, usePlayer } from "../../player";
import type { WEdge, WNode } from "../../workflows";
import type { Ask } from "../../world";
import { domainNow, openDecisions, openPlanChanges, type Domain, useDomain } from "../../api/domain";
import type { WfView as WfViewT } from "./layout";
import { askHome, CLASSIC, geoOf, KIND_WORD, regionStatus, wfView, type Geo, type RegionDef, type WfView } from "./layout";
const GeoCtx = createContext<Geo>(CLASSIC);
import "../common/common.css";
import "./canvas.css";

type Level = 1 | 2 | 3 | 4;
interface Nav {
  level: Level;
  project: string;
  wf: string | null;
  node: string | null;
}
const SHEET = 400;
const LEVEL_NAMES = ["", "Projects", "Workflows", "Run", "Step"];
const LEVEL_PLAIN = ["", "All projects", "Project", "Run", "Step"];

const fit = (rx: number, ry: number, rw: number, rh: number, vw: number, vh: number, pad: number, max: number, cx?: number) => {
  const k = Math.min(vw / (rw + pad * 2), vh / (rh + pad * 2), max);
  return { k, x: vw / 2 - (cx ?? rx + rw / 2) * k, y: vh / 2 - (ry + rh / 2) * k };
};
const wfPos = (G: Geo, wf: string) => {
  const r = G.regions.find((q) => q.wfs.some((x) => x.id === wf))!;
  const p = r.wfs.find((x) => x.id === wf)!;
  return { x: r.x + p.x, y: r.y + p.y };
};
function camFor(G: Geo, nav: Nav, vw: number, vh: number, hudReserve: number) {
  const { DEFS, REGIONS, RW, RH, WORLD } = { DEFS: G.defs, REGIONS: G.regions, RW: G.RW, RH: G.RH, WORLD: G.WORLD };
  if (nav.level === 1) return fit(0, 0, WORLD.w, WORLD.h, vw, Math.max(1, vh - hudReserve), 40, 1);
  const r = REGIONS.find((x) => x.id === nav.project) ?? REGIONS[0];
  if (!r) return fit(0, 0, WORLD.w, WORLD.h, vw, vh, 40, 1);
  if (nav.level === 2 || !nav.wf) return fit(r.x, r.y, r.w ?? RW, r.h ?? RH, vw, vh, G.spacious ? 64 : 20, 1.3);
  const d = DEFS[nav.wf];
  const o = wfPos(G, nav.wf);
  const avail = nav.level === 4 ? vw - SHEET : vw;
  const f = fit(o.x, o.y - 70, d.w, d.h + 160, avail, vh, 50, 1.45);
  if (nav.level === 4 && nav.node) {
    const n = d.nodes.find((x) => x.id === nav.node)!;
    return { k: f.k, x: avail / 2 - (o.x + n.x + G.NW / 2) * f.k, y: f.y };
  }
  return f;
}
const dir = (cur: { x: number; y: number }, items: { id: string; x: number; y: number }[], dx: number, dy: number, id: string | null) => {
  let best: string | null = null,
    bs = 1e9;
  for (const it of items) {
    if (it.id === id) continue;
    const ax = (it.x - cur.x) * dx + (it.y - cur.y) * dy;
    if (ax <= 4) continue;
    const perp = Math.abs((it.x - cur.x) * dy) + Math.abs((it.y - cur.y) * dx);
    const s = ax + perp * 2;
    if (s < bs) {
      bs = s;
      best = it.id;
    }
  }
  return best;
};
function edgePath(G: Geo, d: { nodes: WNode[] }, e: WEdge) {
  const NODE_W = G.NW,
    NODE_H = G.NH;
  const a = d.nodes.find((n) => n.id === e.from)!,
    b = d.nodes.find((n) => n.id === e.to)!;
  if (e.loop && G.spacious) {
    const depth = e.arc || 40;
    const ax = a.x + NODE_W / 2,
      ay = a.y + NODE_H,
      bx = b.x + NODE_W / 2,
      by = b.y + NODE_H;
    const dy = Math.max(ay, by) + (depth * 4) / 3;
    return { p: `M${ax},${ay} C${ax},${dy} ${bx},${dy} ${bx},${by}`, lx: (ax + bx) / 2, ly: Math.max(ay, by) + depth + 18 };
  }
  if (e.loop) {
    const depth = e.arc || 66;
    const ax = a.x + NODE_W / 2,
      ay = a.y + NODE_H,
      bx = b.x + NODE_W / 2,
      by = b.y + NODE_H;
    const dy = Math.max(ay, by) + depth - NODE_H + 8;
    return { p: `M${ax},${ay} C${ax},${dy} ${bx},${dy} ${bx},${by}`, lx: (ax + bx) / 2, ly: dy - 14 + 6 };
  }
  const x1 = a.x + NODE_W,
    y1 = a.y + NODE_H / 2,
    x2 = b.x,
    y2 = b.y + NODE_H / 2;
  const mx = (x1 + x2) / 2;
  return { p: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, lx: mx, ly: (y1 + y2) / 2 - 6 };
}

export interface SheetArgs {
  wf: string;
  node: WNode;
  view: WfViewT;
  w: Domain;
  ask?: Ask;
  onPress: (askId: string, key: string) => void;
  armed: string | null;
  onClose: () => void;
}
export interface MapProps {
  spacious?: boolean;
  header?: ReactNode;
  showNeeds?: boolean;
  agentCards?: boolean;
  renderSheet?: (a: SheetArgs) => ReactNode;
  jumpRef?: MutableRefObject<((project: string, wf?: string, node?: string) => void) | null>;
  onSelectAsk?: (id: string | null) => void;
  extra?: ReactNode;
  onOpenProject?: (regionId: string) => void;
}
/** Concept D standalone: header + scenario bar around the map. */

export function CanvasMap(props: MapProps) {
  const wd = useDomain();
  const G = useMemo(() => geoOf(wd, !!props.spacious), [wd.source, wd.standIn.canvas, wd.standIn.workflows, props.spacious]); // eslint-disable-line react-hooks/exhaustive-deps
  const { defs: DEFS, regions: REGIONS, WORLD } = G;
  return (
    <GeoCtx.Provider value={G}>
      <CanvasMapInner {...props} G={G} DEFS={DEFS} REGIONS={REGIONS} WORLD={WORLD} />
    </GeoCtx.Provider>
  );
}
function CanvasMapInner(props: MapProps & { G: Geo; DEFS: Geo["defs"]; REGIONS: Geo["regions"]; WORLD: Geo["WORLD"] }) {
  const { G, DEFS, REGIONS } = props;
  const w = useDomain();
  const pl = usePlayer();
  const stage = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1200, h: 700, hudReserve: 72 });
  const [nav, setNav] = useState<Nav>({
    level: 1,
    project: w.source === "stand-in" ? "mast" : (REGIONS[0]?.id ?? ""),
    wf: null,
    node: null,
  });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState(false);
  const [follow, setFollow] = useState(true);
  const [armed, setArmed] = useState<string | null>(null);
  const [mini, setMini] = useState(true);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const bar = hud.current;
      const hudReserve = bar ? Math.max(0, el.getBoundingClientRect().bottom - bar.getBoundingClientRect().top) + 8 : 72;
      setSize({ w: el.clientWidth, h: el.clientHeight, hudReserve });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (hud.current) ro.observe(hud.current);
    measure();
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 3500);
    return () => clearTimeout(t);
  }, [armed]);

  const views = useMemo(() => Object.fromEntries(Object.keys(DEFS).map((id) => [id, wfView(id, w)])) as Record<string, WfView>, [w]); // eslint-disable-line
  const go = useCallback((n: Partial<Nav>) => {
    setPan({ x: 0, y: 0 });
    setNav((o) => ({ ...o, ...n }));
  }, []);
  // a region whose project has not loaded yet has no workflow to open
  const firstWf = (p: string) => REGIONS.find((r) => r.id === p)?.wfs[0]?.id ?? null;
  const startNode = (wf: string) => views[wf].cur ?? DEFS[wf].nodes[0].id;

  // scenario change: Morning starts on the map of all projects; Ship a feature starts on the pipeline run.
  useEffect(() => {
    // the demo chapters name the walkthrough's own projects; the store's map starts on All projects
    if (w.source !== "stand-in") return;
    if (pl.chapter === "pipeline") {
      setFollow(true);
      go({ level: 3, project: "nextgen", wf: "pipeline", node: wfView("pipeline", domainNow()).cur ?? "plan" });
    } else if (pl.chapter === "morning") go({ level: 1, wf: null, node: null });
  }, [pl.chapter]); // eslint-disable-line
  // follow the run: on a workflow being looked at, the camera tracks the node its run is on (the walkthrough follows only its pipeline)
  const cur = nav.wf && (w.source !== "stand-in" || nav.wf === "pipeline") ? (views[nav.wf]?.cur ?? null) : null;
  const followRef = useRef(true);
  followRef.current = follow;
  useEffect(() => {
    if (followRef.current && cur && nav.level >= 3 && nav.node !== cur) go({ node: cur });
  }, [cur, follow, nav.wf]); // eslint-disable-line

  const zoomIn = () => {
    if (nav.level === 1) go({ level: 2, wf: firstWf(nav.project) });
    else if (nav.level === 2) {
      const wf = nav.wf ?? firstWf(nav.project);
      if (!wf) return;
      go({ level: 3, wf, node: startNode(wf) });
    } else if (nav.level === 3) go({ level: 4 });
  };
  const zoomOut = () => {
    if (nav.level === 4) go({ level: 3 });
    else if (nav.level === 3) go({ level: 2 });
    else if (nav.level === 2) go({ level: 1 });
  };
  const jump = (project: string, wf?: string, node?: string) =>
    go({ project, wf: wf ?? null, node: node ?? null, level: node ? 3 : wf ? 3 : 2, ...(wf && !node ? { node: startNode(wf) } : {}) });

  useEffect(() => {
    if (props.jumpRef) props.jumpRef.current = jump;
  });
  const press = (id: string, key: string) => {
    const a = w.standIn.decisions.find((x) => x.id === id);
    const o = a?.options.find((x) => x.key === key);
    if (!a || !o) return;
    const k = `${id}:${key}`;
    if ((o.danger || a.destructive) && armed !== k) {
      setArmed(k);
      return;
    }
    setArmed(null);
    resolveAsk(id, key, "you");
  };
  const needs = openDecisions(w);

  // wheel zooms one level at a time; drag pans.
  const last = useRef(0);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const f = (e: WheelEvent) => {
      e.preventDefault();
      const t = Date.now();
      if (t - last.current < 420 || Math.abs(e.deltaY) < 4) return;
      last.current = t;
      const reg = (e.target as HTMLElement).closest<HTMLElement>("[data-region]")?.dataset.region;
      if (e.deltaY < 0) {
        if (nav.level === 1 && reg) go({ project: reg, level: 2, wf: firstWf(reg) });
        else zoomIn();
      } else zoomOut();
    };
    el.addEventListener("wheel", f, { passive: false });
    return () => el.removeEventListener("wheel", f);
  }); // eslint-disable-line
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.matches("input,textarea,select") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (t.closest("button") && (e.key === "Enter" || e.key === " ")) return;
    const k = e.key;
    let used = true;
    if (k === "+" || k === "=" || k === "Enter") zoomIn();
    else if (k === "-" || k === "_" || k === "Escape") zoomOut();
    else if (k.startsWith("Arrow")) {
      const dx = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0,
        dy = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0;
      if (nav.level === 1) {
        const c = REGIONS.find((r) => r.id === nav.project);
        if (!c) return;
        const n = dir(
          { x: c.x, y: c.y },
          REGIONS.map((r) => ({ id: r.id, x: r.x, y: r.y })),
          dx,
          dy,
          c.id,
        );
        if (n) go({ project: n });
      } else if (nav.level === 2) {
        const wfs = REGIONS.find((r) => r.id === nav.project)?.wfs ?? [];
        const c = wfs.find((x) => x.id === nav.wf) ?? wfs[0];
        if (!c) return;
        const n = dir(
          c,
          wfs.map((x) => ({ id: x.id, x: x.x, y: x.y })),
          dx,
          dy,
          c.id,
        );
        if (n) go({ wf: n });
      } else if (nav.wf) {
        const d = DEFS[nav.wf];
        const c = d.nodes.find((x) => x.id === nav.node) ?? d.nodes[0];
        const n = dir(c, d.nodes, dx, dy, c.id);
        followRef.current = false;
        setFollow(false);
        if (n) go({ node: n });
      }
    } else if (k === "f") {
      followRef.current = !followRef.current;
      setFollow(followRef.current);
    } else if (k === "m") setMini((v) => !v);
    else if (k === "g" && needs.length) {
      const idx = needs.findIndex((a) => nav.wf && askHome(a, w).node === nav.node);
      const a = needs[(idx + 1) % needs.length];
      const h = askHome(a, w);
      jump(h.project, h.wf, h.node);
    } else if (nav.level >= 3 && nav.wf && nav.node) {
      const a = views[nav.wf].nodes[nav.node]?.ask
        ? w.standIn.decisions.find((x) => x.id === views[nav.wf!].nodes[nav.node!].ask)
        : undefined;
      if (a && !a.res && (k === "a" || /^[1-9]$/.test(k)))
        press(a.id, k === "a" ? (a.options.find((o) => o.primary)?.key ?? a.options[0].key) : a.options[Number(k) - 1]?.key);
      else used = false;
    } else used = false;
    if (used) e.preventDefault();
  };

  const cam = camFor(G, nav, size.w, size.h, size.hudReserve);
  const cx = cam.x + pan.x,
    cy = cam.y + pan.y;
  const selWf = nav.wf;
  const selNode = selWf && nav.node ? DEFS[selWf].nodes.find((n) => n.id === nav.node) : undefined;
  const sheetAsk = selWf && selNode ? w.standIn.decisions.find((a) => a.id === views[selWf].nodes[selNode.id].ask) : undefined;
  const crumbs = [
    { t: "All projects", f: () => go({ level: 1 }) },
    ...(nav.level >= 2 ? [{ t: REGIONS.find((r) => r.id === nav.project)?.name ?? nav.project, f: () => go({ level: 2 }) }] : []),
    ...(nav.level >= 3 && nav.wf ? [{ t: DEFS[nav.wf].title, f: () => go({ level: 3 }) }] : []),
    ...(nav.level >= 4 && selNode ? [{ t: selNode.title, f: () => {} }] : []),
  ];

  return (
    <div
      className={`cv lv${nav.level}${props.header ? "" : " cv-embed"}`}
      data-testid="canvas-root"
      data-level={nav.level}
      onKeyDown={onKey}
    >
      {props.header}
      <div
        className="cv-stage"
        ref={stage}
        tabIndex={0}
        data-testid="stage"
        autoFocus
        aria-label="Project map"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button,input,aside,.cv-hud,.cv-mini,.cv-needs")) return;
          dragRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
          (e.currentTarget as HTMLElement).focus();
        }}
        onPointerMove={(e) => {
          if (dragRef.current && e.buttons) {
            setDrag(true);
            setPan({ x: e.clientX - dragRef.current.x, y: e.clientY - dragRef.current.y });
          }
        }}
        onPointerUp={() => {
          dragRef.current = null;
          setTimeout(() => setDrag(false), 0);
        }}
        style={{ ["--gx" as string]: `${cx}px`, ["--gy" as string]: `${cy}px`, ["--gk" as string]: cam.k, ["--region-title-size" as string]: `${16 / cam.k}px`, ["--region-meta-size" as string]: `${12 / cam.k}px`, ["--region-inset" as string]: `${8 / cam.k}px`, ["--region-head-top" as string]: `${6 / cam.k}px`, ["--region-head-height" as string]: `${22 / cam.k}px`, ["--region-gap" as string]: `${8 / cam.k}px`, ["--region-content-top" as string]: `${34 / cam.k}px` }}
      >
        <div
          className={`cv-world${drag ? " drag" : ""}`}
          data-testid="world"
          data-k={cam.k.toFixed(3)}
          style={{ transform: `translate(${cx}px,${cy}px) scale(${cam.k})` }}
        >
          {REGIONS.map((r) => (
            <Region
              key={r.id}
              r={r}
              w={w}
              onOpenProject={props.onOpenProject}
              agentCards={!!props.agentCards}
              views={views}
              nav={nav}
              armed={armed}
              onPress={press}
              onOpen={() => {
                if (!drag) go({ project: r.id, level: 2, wf: firstWf(r.id) });
              }}
              onWf={(wf) => {
                if (!drag) go({ project: r.id, wf, level: 3, node: startNode(wf) });
              }}
              onNode={(wf, node) => {
                setFollow(false);
                go({ project: r.id, wf, node, level: 4 });
              }}
            />
          ))}
        </div>

        {props.extra}
        <nav className="cv-crumbs" aria-label="Breadcrumb" data-testid="crumbs">
          {crumbs.map((c, i) => (
            <span key={i}>
              {i > 0 && <i>›</i>}
              <button onClick={c.f}>{c.t}</button>
            </span>
          ))}
        </nav>
        {props.showNeeds !== false && (
          <div className="cv-needs" data-testid="needs-strip">
            {needs.length === 0 ? (
              <span className="mut">Nothing needs you</span>
            ) : (
              needs.map((a) => {
                const h = askHome(a, w);
                return (
                  <button key={a.id} className="nb" data-testid="needs-item" onClick={() => jump(h.project, h.wf, h.node)}>
                    <i />
                    {a.title}
                    <small>{REGIONS.find((r) => r.id === h.project)?.name ?? h.project}</small>
                  </button>
                );
              })
            )}
            {needs.length > 0 && <small className="mut">G jumps to the next</small>}
          </div>
        )}
        <div className="cv-hud" data-testid="hud" ref={hud}>
          <button aria-label="Zoom out" data-testid="zoom-out" onClick={zoomOut} disabled={nav.level === 1}>
            −
          </button>
          <span className="lvs" role="group" aria-label="Zoom level">
            {[1, 2, 3, 4].map((l) =>
              G.spacious ? (
                <span
                  key={l}
                  className={nav.level === l ? "on" : nav.level > l ? "past" : ""}
                  data-testid={`lvl-${l}`}
                  aria-current={nav.level === l ? "true" : undefined}
                  title={`${LEVEL_PLAIN[l]} (zoom level ${l})`}
                >
                  {LEVEL_PLAIN[l]}
                </span>
              ) : (
                <span key={l} className={nav.level === l ? "on" : nav.level > l ? "past" : ""} data-testid={`lvl-${l}`}>
                  L{l}
                  <small>{LEVEL_NAMES[l]}</small>
                </span>
              ),
            )}
          </span>
          <button aria-label="Zoom in" data-testid="zoom-in" onClick={zoomIn} disabled={nav.level === 4}>
            +
          </button>
          <span className="sep" />
          <button
            className={`fl${follow ? " on" : ""}`}
            aria-pressed={follow}
            data-testid="follow"
            onClick={() => setFollow(!follow)}
            title="Follow the live run"
          >
            Follow<kbd className="ckbd">F</kbd>
          </button>
          <span className="keys">
            <kbd className="ckbd">↑↓←→</kbd> move <kbd className="ckbd">⏎</kbd>/<kbd className="ckbd">+</kbd> in{" "}
            <kbd className="ckbd">Esc</kbd>/<kbd className="ckbd">−</kbd> out <kbd className="ckbd">A</kbd> approve
          </span>
        </div>
        {mini && (
          <Minimap
            cam={{ x: cx, y: cy, k: cam.k }}
            size={{ w: nav.level === 4 ? size.w - SHEET : size.w, h: size.h }}
            w={w}
            nav={nav}
            onPick={(p) => go({ project: p, level: 2, wf: firstWf(p) })}
          />
        )}
        {nav.level === 4 &&
          selWf &&
          selNode &&
          props.renderSheet?.({
            wf: selWf,
            node: selNode,
            view: views[selWf],
            w,
            ask: sheetAsk,
            onPress: press,
            armed,
            onClose: () => go({ level: 3 }),
          })}
      </div>
    </div>
  );
}

function Minimap({
  cam,
  size,
  w,
  nav,
  onPick,
}: {
  cam: { x: number; y: number; k: number };
  size: { w: number; h: number };
  w: Domain;
  nav: Nav;
  onPick: (p: string) => void;
}) {
  const { regions: REGIONS, RW, RH, WORLD } = useContext(GeoCtx);
  const s = 196 / WORLD.w;
  return (
    <svg
      className="cv-mini"
      data-testid="minimap"
      width={196}
      height={WORLD.h * s + 4}
      viewBox={`-2 -2 ${196 + 4} ${WORLD.h * s + 4}`}
      role="img"
      aria-label="Minimap"
    >
      {REGIONS.map((r) => {
        const st = regionStatus(r, w).status;
        return (
          <rect
            key={r.id}
            className={`mr st-${st}${nav.project === r.id ? " sel" : ""}`}
            x={r.x * s}
            y={r.y * s}
            width={(r.w ?? RW) * s}
            height={(r.h ?? RH) * s}
            rx={3}
            onClick={() => onPick(r.id)}
          />
        );
      })}
      <rect className="mv" x={(-cam.x / cam.k) * s} y={(-cam.y / cam.k) * s} width={(size.w / cam.k) * s} height={(size.h / cam.k) * s} />
    </svg>
  );
}

function Region({
  r,
  w,
  onOpenProject,
  agentCards,
  views,
  nav,
  armed,
  onPress,
  onOpen,
  onWf,
  onNode,
}: {
  r: RegionDef;
  w: Domain;
  onOpenProject?: (id: string) => void;
  agentCards: boolean;
  views: Record<string, WfView>;
  nav: Nav;
  armed: string | null;
  onPress: (id: string, key: string) => void;
  onOpen: () => void;
  onWf: (wf: string) => void;
  onNode: (wf: string, node: string) => void;
}) {
  const G = useContext(GeoCtx);
  const { RW, RH } = G;
  const st = regionStatus(r, w);
  const planChanges = openPlanChanges(w, r.id).length;
  const sel = nav.project === r.id;
  const agents = w.standIn.chats.filter((a) => regionOf2(a.name) === r.id);
  const loose = w.standIn.decisions.filter((a) => !a.res && !a.project && askHome(a, w).project === r.id && !askHome(a, w).node);
  const label =
    st.status === "needs" ? `${st.needs} need${st.needs === 1 ? "s" : ""} you` : st.status === "working" ? `${st.live} running` : "idle";
  return (
    <section
      className={`cv-region${w.source === "next" ? " mn-real-region" : ""} st-${st.status}${sel ? " sel" : ""}`}
      data-testid={`region-${r.id}`}
      data-region={r.id}
      data-status={st.status}
      data-needs={st.needs}
      style={{ left: r.x, top: r.y, width: r.w ?? RW, height: r.h ?? RH }}
      onClick={() => {
        if (nav.level === 1) onOpen();
      }}
    >
      <header className="rg-head">
        {onOpenProject ? (
          <button
            className="mn-region-title"
            data-testid={`region-title-${r.id}`}
            title={r.name}
            onClick={(e) => {
              e.stopPropagation();
              onOpenProject(r.id);
            }}
          >
            {r.name}
          </button>
        ) : (
          <b>{r.name}</b>
        )}
        {w.source === "next" && r.wfs.map((workflow) => <button key={workflow.id} className="rg-workflow" data-testid={`wf-title-${workflow.id}`} title={G.defs[workflow.id]?.title} onClick={(event) => { event.stopPropagation(); onWf(workflow.id); }}>{G.defs[workflow.id]?.title}</button>)}
        <small>{r.sub}</small>
        <span className={`cst s-${st.status}`}>{label}</span>
        {onOpenProject && (
          <button
            className="mn-open-project"
            data-testid={`open-project-${r.id}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenProject(r.id);
            }}
          >
            Open project
          </button>
        )}
      </header>
      {w.source === "next" && onOpenProject && <button className="rg-overview" data-testid={`region-overview-${r.id}`} aria-label={r.name} title={r.name}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); onOpenProject(r.id); }}>
        <span className="rg-overview-name">{r.name}</span>
        <span className="rg-overview-meta">{label} · {r.wfs.length} {r.wfs.length === 1 ? "workflow" : "workflows"} · {st.needs} {st.needs === 1 ? "decision" : "decisions"}</span>
      </button>}
      <div className="rg-cover" aria-hidden="true">
        <span className="rg-n">{r.name}</span>
        <span className="rg-s">{r.sub}</span>
        <span className={`rg-b st-${st.status}`}>{label}</span>
        <span className="rg-sum" data-testid={`region-sum-${r.id}`}>
          {r.wfs.length} {r.wfs.length === 1 ? "workflow" : "workflows"} · {st.needs} {st.needs === 1 ? "decision" : "decisions"} ·{" "}
          {agents.length} {agents.length === 1 ? "agent" : "agents"}
          {planChanges > 0 && (
            <span data-testid={`region-plan-changes-${r.id}`} data-count={planChanges}>
              {" "}
              · {planChanges} {planChanges === 1 ? "plan change" : "plan changes"}
            </span>
          )}
        </span>
        {st.needs > 0 && <span className="rg-badge">{st.needs}</span>}
      </div>
      {r.wfs.map((x) => (
        <WfBlock
          key={x.id}
          agentCards={agentCards}
          id={x.id}
          x={x.x}
          y={x.y}
          inHeader={w.source === "next"}
          view={views[x.id]}
          nav={nav}
          armed={armed}
          onPress={onPress}
          onWf={() => onWf(x.id)}
          onNode={(n) => onNode(x.id, n)}
        />
      ))}
      <div className="rg-roster">
        {agents.map((a) => (
          <span key={a.id} className={`ag st-${a.state}`}>
            <i />
            {a.name}
            <small>{a.verb}</small>
          </span>
        ))}
      </div>
      {loose.map((a) => (
        <div key={a.id} className="rg-note" data-testid="loose-ask">
          <b>{a.title}</b>
          <span>
            {a.owner} · {a.age}
          </span>
          <div>
            {a.options.map((o, i) => (
              <button
                key={o.key}
                className={`btn sm${o.primary ? " primary" : ""}`}
                data-testid={`opt-${o.key}`}
                onClick={() => onPress(a.id, o.key)}
              >
                {o.label}
                <kbd className="ckbd">{i + 1}</kbd>
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
const regionOf2 = (name: string) =>
  /bench/.test(name) ? "bench" : /app-proto|plan|implement|release \(|d5/.test(name) ? "nextgen" : "mast";

function WfBlock({
  agentCards,
  id,
  x,
  y,
  inHeader,
  view,
  nav,
  armed,
  onPress,
  onWf,
  onNode,
}: {
  agentCards: boolean;
  id: string;
  x: number;
  y: number;
  inHeader: boolean;
  view: WfView;
  nav: Nav;
  armed: string | null;
  onPress: (id: string, key: string) => void;
  onWf: () => void;
  onNode: (n: string) => void;
}) {
  const G = useContext(GeoCtx);
  const d = G.defs[id];
  const sel = nav.wf === id && nav.level >= 2;
  const H = d.h + 90;
  const NODE_W = G.NW,
    NODE_H = G.NH;
  return (
    <div
      className={`wfb${sel ? " sel" : ""}${view.live ? " live" : ""}`}
      data-testid={`wf-${id}`}
      data-live={view.live}
      style={{ left: x, top: inHeader ? `max(${y}px, var(--region-content-top))` : y, width: d.w, height: d.h }}
    >
      {!inHeader && <button className="wf-title" onClick={onWf} data-testid={`wf-title-${id}`}>
        <b>{d.title}</b>
        <span>{view.runTitle}</span>
        {view.live && <i className="ldot" />}
      </button>}
      <svg className="wf-edges" width={d.w} height={H} aria-hidden="true">
        <defs>
          <marker id={`ar-${id}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
          </marker>
        </defs>
        {d.edges.map((e, i) => {
          const g = edgePath(G, d, e);
          const s = view.ns;
          const done = (n: string) => s[n] === "done" || s[n] === "auto";
          const live = done(e.from) && (s[e.to] === "running" || s[e.to] === "waiting");
          const taken = done(e.from) && s[e.to] !== "pending";
          const n = e.loop ? (view.loops[e.from] ?? 0) : 0;
          return (
            <g
              key={i}
              className={`we${live ? " live" : ""}${taken ? " taken" : ""}${e.loop ? " loop" : ""}${n ? " fired" : ""}`}
              data-testid={e.loop ? "loop-edge" : "edge"}
              data-loops={e.loop ? n : undefined}
              data-taken={taken}
            >
              <path id={`p-${id}-${i}`} d={g.p} markerEnd={`url(#ar-${id})`} />
              {(e.loop || (e.on && !(G.spacious && QUIET.has(e.on)))) && (
                <text x={g.lx} y={g.ly} textAnchor="middle">
                  {e.loop ? `${e.on} · ${n}/${e.loop.cap}` : e.on}
                </text>
              )}
              {live && (
                <circle r="4" className="tok">
                  <animateMotion dur="1.8s" repeatCount="indefinite">
                    <mpath href={`#p-${id}-${i}`} />
                  </animateMotion>
                </circle>
              )}
            </g>
          );
        })}
      </svg>
      {d.nodes.map((n) => {
        const nv = view.nodes[n.id];
        const a = nv.ask ? undefined : undefined;
        void a;
        const isSel = nav.wf === id && nav.node === n.id && nav.level >= 3;
        const glow = nv.state === "waiting";
        void glow;
        return (
          <div key={n.id}>
            <button
              className={`cn${G.spacious ? " cnx" : ""} k-${n.kind} ns-${nv.state}${isSel ? " sel" : ""}${view.cur === n.id ? " cur" : ""}`}
              style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}
              data-testid={`node-${id}-${n.id}`}
              data-state={nv.state}
              data-kind={n.kind}
              onClick={() => onNode(n.id)}
            >
              <span className="nk">{KIND_WORD[n.kind] ?? n.kind}</span>
              <b className="nt">{n.title}</b>
              <small className="ns">{nv.state === "waiting" ? "needs you" : nv.state === "auto" ? "auto-approved" : nv.state}</small>
              {(nv.state === "done" || nv.state === "auto") && (
                <span className="ck">
                  <Icon n="check" />
                </span>
              )}
            </button>
            {(nv.verbs || nv.ask || (agentCards && nv.agent && nv.agent.state !== "idle")) && (
              <NodeAction G={G} id={id} n={n} nv={nv} armed={armed} onPress={onPress} agentCards={agentCards} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function NodeAction({
  G,
  id,
  n,
  nv,
  armed,
  onPress,
  agentCards,
}: {
  G: Geo;
  agentCards: boolean;
  id: string;
  n: WNode;
  nv: import("./layout").NodeView;
  armed: string | null;
  onPress: (id: string, key: string) => void;
}) {
  return (
    <div
      className={`na${G.spacious ? " nax" : ""}`}
      style={
        G.spacious
          ? { left: n.x + 12, top: n.y + G.NH - 40, width: G.NW - 24 }
          : { left: n.x, top: n.y - (agentCards && !nv.ask && nv.agent && nv.agent.state !== "idle" ? 48 : 36) }
      }
      data-testid={`na-${id}-${n.id}`}
    >
      {nv.ask && <GateBtns askId={nv.ask} armed={armed} onPress={onPress} />}
      {!nv.ask && agentCards && nv.agent && nv.agent.state !== "idle" ? (
        <AgentChip a={nv.agent} verbs={nv.verbs} />
      ) : (
        !nv.ask && nv.verbs && nv.state === "running" && <VerbPill verbs={nv.verbs} hue={nv.hue} detail={nv.detail} />
      )}
    </div>
  );
}
const QUIET = new Set(["dispatch", "approved", "done"]);
const PERM: Record<string, string> = { safe: "safe", auto: "auto", manual: "manual", bypass: "bypass", plan: "plan" };
/** Mission Control's agent card, small: verb headline, progress pips, permission badge. */
function AgentChip({ a, verbs }: { a: import("../../world").Agent; verbs?: string[] }) {
  return (
    <div className={`ach st-${a.state}`} data-testid={`agent-card-${a.id}`}>
      {a.state === "working" ? <VerbPill verbs={verbs ?? a.verb} hue={a.hue} /> : <b className="av">{a.verb}</b>}
      <span className="an">{a.name}</span>
      {a.pips && (
        <span className="apips" role="img" aria-label={`${a.pips.done} of ${a.pips.total}`}>
          {Array.from({ length: a.pips.total }, (_, i) => (
            <i key={i} className={i < a.pips!.done ? "on" : ""} />
          ))}
        </span>
      )}
      <span className={`perm p-${a.perm}`}>{PERM[a.perm]}</span>
    </div>
  );
}
function GateBtns({ askId }: { askId: string; armed?: string | null; onPress?: (id: string, key: string) => void }) {
  const a = useDomain().standIn.decisions.find((x) => x.id === askId) as Ask | undefined;
  if (!a || a.res) return null;
  return (
    <span className="gb">
      <DecideLink askId={a.id} />
    </span>
  );
}
