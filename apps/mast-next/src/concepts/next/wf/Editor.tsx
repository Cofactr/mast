import { useEffect, useMemo, useRef, useState } from "react";
import { VerbPill } from "../../../dots";
import { resolveAsk } from "../../../player";
import { Icon } from "../../../ui";
import { useDomain } from "../../../api/domain";
import { layers } from "../state";
import { Inspector } from "./Inspector";
import { LaneGraph } from "./LaneGraph";
import { hasLane } from "../proj/model";
import { autoLayout, KINDS, STEP_HELP, repeatedSteps, incomingCounts, NW, nodeH, outcomesOf, type Kind, type NodeF, type Problem, type WfFile } from "./schema";
import { TextPane } from "./TextPane";
import { getWf, isDirty, useWf, wf, workflowRepository, type Doc } from "./store";
import { nextApi } from "../../../api/engine";
import { StoreLibraryPage } from "../lib/StoreLibrary";

const ICON: Record<Kind, string> = {
  agent: "spark",
  gate: "flag",
  review: "diff",
  code: "code",
  fanout: "tree",
  wait: "restart",
  end: "check",
};
const TRIG_X = 20,
  TRIG_W = 150;

export function WfEditor({ name, onOpenAsk, viewOnly = false }: { name: string; onOpenAsk?: (id: string) => void; viewOnly?: boolean }) {
  const S = useWf();
  const doc = S.docs[name] as Doc | undefined;
  const w = useDomain();
  const root = useRef<HTMLDivElement>(null);
  const surf = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ from: string; on: string; x: number; y: number } | null>(null);
  const [probOpen, setProbOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [savedVersion, setSavedVersion] = useState("");
  const [attach, setAttach] = useState(false);
  const problems = useMemo(() => (doc ? wf.problems(name) : []), [doc?.good, name]); // eslint-disable-line
  const L = layers.use();
  const nErr = doc ? problems.filter((p) => p.sev === "error").length : 0;
  useEffect(() => {
    setProbOpen(nErr > 0);
  }, [nErr]);
  useEffect(() => {
    root.current?.focus();
  }, [name]);
  useEffect(() => {
    if (!S.toast) return;
    const t = setTimeout(() => wf.clearToast(), 3200);
    return () => clearTimeout(t);
  }, [S.toast]);
  useEffect(() => {
    const inspector = root.current?.querySelector(".we-insp");
    if (inspector) inspector.scrollTop = 0;
  }, [S.sel?.t, S.sel?.id]);
  const focusId = S.sel?.t === "node" ? S.sel.id : S.run?.name === name ? S.run.cur : null;
  useEffect(() => {
    if (!focusId) return;
    const el = surf.current?.querySelector(`[data-testid="wn-${focusId}"]`) as HTMLElement | null;
    el?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [focusId]);
  if (!doc) return <div className="we-empty">No such workflow.</div>;
  const f = doc.good;
  const ro = !!doc.err || viewOnly;
  const auto = autoLayout(f);
  const pos = (id: string) => doc.layout[id] ?? auto[id] ?? { x: 0, y: 0 };
  const errors = problems.filter((p) => p.sev === "error");
  const warns = problems.length - errors.length;
  const run = w.source !== "next" && S.run && S.run.name === name ? S.run : null;
  const dry = S.dry;
  const startPos = pos(f.start);
  const trigX = doc.layout.__trigger?.x ?? TRIG_X;
  const trigY = doc.layout.__trigger?.y ?? startPos.y + 10;
  const portY = (id: string, o: string) => pos(id).y + 30 + outcomesOf(f.nodes[id]).indexOf(o) * 17 + 8.5;
  const bounds = Object.keys(f.nodes).reduce(
    (b, id) => ({ x: Math.max(b.x, pos(id).x + NW + 120), y: Math.max(b.y, pos(id).y + nodeH(f.nodes[id]) + 120) }),
    { x: 700, y: 400 },
  );
  const incoming = incomingCounts(f);
  const groups = repeatedSteps(f).map(({ id, members }) => {
    if (!members.length) return null;
    const left = Math.min(...members.map((member) => pos(member).x)) - 20;
    const top = Math.min(...members.map((member) => pos(member).y)) - 38;
    const right = Math.max(...members.map((member) => pos(member).x + NW)) + 20;
    const bottom = Math.max(...members.map((member) => pos(member).y + nodeH(f.nodes[member]))) + 20;
    return { id, title: f.nodes[id].title, left, top, width: right - left, height: bottom - top };
  }).filter((group) => group !== null);
  const badNode = (id: string) => problems.some((p) => p.node === id && p.sev === "error");
  const badEdge = (i: number) => problems.some((p) => p.edge === i && p.sev === "error");
  const traversed = new Set(dry ? dry.path.slice(0, -1).map((p) => `${p.node}|${p.outcome}`) : []);

  const hit = (cx: number, cy: number) => {
    const r = surf.current!.getBoundingClientRect();
    const x = cx - r.left + surf.current!.scrollLeft,
      y = cy - r.top + surf.current!.scrollTop;
    return {
      x,
      y,
      id: Object.keys(f.nodes).find((id) => {
        const p = pos(id);
        return x >= p.x - 12 && x <= p.x + NW && y >= p.y && y <= p.y + nodeH(f.nodes[id]);
      }),
    };
  };
  const startConnect = (e: React.PointerEvent, from: string, on: string) => {
    if (ro) return;
    e.stopPropagation();
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    setDrag({ from, on, ...hit(e.clientX, e.clientY) });
  };
  const moveConnect = (e: React.PointerEvent) => {
    if (drag) setDrag({ ...drag, ...hit(e.clientX, e.clientY) });
  };
  const endConnect = (e: React.PointerEvent) => {
    if (!drag) return;
    const h = hit(e.clientX, e.clientY);
    const d = drag;
    setDrag(null);
    if (!h.id) return;
    if (d.from === "__trigger") return wf.setStart(name, h.id);
    if (wf.closesCycle(name, d.from, h.id)) wf.askLoop({ from: d.from, on: d.on, to: h.id });
    else wf.connect(name, d.from, d.on, h.id);
  };
  const dragNode = (e: React.PointerEvent, id: string) => {
    if ((e.target as HTMLElement).closest(".port,button,select,input")) return;
    const sx = e.clientX,
      sy = e.clientY,
      o = id === "__trigger" ? { x: trigX, y: trigY } : pos(id);
    let moved = false;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) moved = true;
      if (moved && !ro)
        wf.moveNode(
          name,
          id,
          Math.max(0, Math.round((o.x + ev.clientX - sx) / 10) * 10),
          Math.max(0, Math.round((o.y + ev.clientY - sy) / 10) * 10),
        );
    };
    const up = () => {
      el.removeEventListener("pointermove", mv);
      el.removeEventListener("pointerup", up);
      if (!moved) wf.select(id === "__trigger" ? { t: "trigger", id: "trigger" } : { t: "node", id });
    };
    el.addEventListener("pointermove", mv);
    el.addEventListener("pointerup", up);
  };
  const edgePath = (i: number) => {
    const e = f.edges[i];
    if (!(e.from in f.nodes) || !(e.to in f.nodes)) return null;
    const x1 = pos(e.from).x + NW,
      y1 = portY(e.from, e.on);
    const tp = pos(e.to);
    const x2 = tp.x,
      y2 = tp.y + 18;
    if (x2 > x1 + 30) {
      const m = (x1 + x2) / 2;
      return { d: `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`, lx: m, ly: (y1 + y2) / 2 - 4 };
    }
    const bot = Math.max(pos(e.from).y + nodeH(f.nodes[e.from]), tp.y + nodeH(f.nodes[e.to])) + 36 + (i % 3) * 8;
    return {
      d: `M${x1},${y1} C${x1 + 60},${y1} ${x1 + 60},${bot} ${(x1 + x2) / 2},${bot} S${x2 - 60},${y2} ${x2},${y2}`,
      lx: (x1 + x2) / 2,
      ly: bot - 5,
    };
  };
  const save = async () => {
    const current = getWf().docs[name];
    if (!current || saving || (current.workflowId && !isDirty(current))) return;
    setSaving(true); setSaveError("");
    try {
      const versionId = crypto.randomUUID();
      let workflowId = current.workflowId;
      if (workflowId) {
        const result = await workflowRepository.saveVersion(workflowId, versionId, current, crypto.randomUUID());
        if (!result.definition || result.problems.length) throw new Error(result.problems.map((p) => p.message).join("; ") || "Invalid workflow.");
      } else {
        const result = await workflowRepository.inspect(current.text);
        if (!result.definition || result.problems.length) throw new Error(result.problems.map((p) => p.message).join("; ") || "Invalid workflow.");
        workflowId = crypto.randomUUID();
        const created = await nextApi.workflowAction({ type: "create", workflow: { id: workflowId, name }, version: { id: versionId, workflowId, definition: result.definition, layout: { positions: current.layout } }, operationId: crypto.randomUUID() });
        if (created.status !== "done") throw new Error("The workflow was not saved.");
      }
      wf.markSaved(name, workflowId, current.text, current.layout);
      window.dispatchEvent(new Event("mast-workflow-library-changed"));
      setSavedVersion(versionId);
    } catch (reason) { setSaveError(String(reason)); } finally { setSaving(false); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.matches("input,textarea,select") || e.altKey) return;
    const k = e.key;
    if (!viewOnly && (e.metaKey || e.ctrlKey) && k === "z") {
      wf.undo(name);
      e.preventDefault();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && k === "j") {
      wf.toggleText();
      e.preventDefault();
      return;
    }
    if (!viewOnly && w.source !== "next" && (e.metaKey || e.ctrlKey) && k === "Enter") {
      if (!errors.length) wf.runStart(name);
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey) return;
    const sel = S.sel;
    if (k === "F8") {
      const i = problems.findIndex((p) => sel?.t === "node" && p.node === sel.id);
      const p = problems[(i + 1) % Math.max(1, problems.length)];
      if (p?.node) wf.select({ t: "node", id: p.node });
      e.preventDefault();
    } else if (!viewOnly && (k === "Delete" || k === "Backspace") && sel?.t === "node") {
      wf.removeNode(name, sel.id);
      e.preventDefault();
    } else if (k.startsWith("Arrow") && sel?.t === "node") {
      const id = sel.id;
      const outs = f.edges.filter((x) => x.from === id && !x.loop);
      const preds = f.edges.filter((x) => x.to === id && !x.loop);
      let nx: string | undefined;
      if (k === "ArrowRight") nx = outs[0]?.to;
      else if (k === "ArrowLeft") nx = preds[0]?.from;
      else {
        const col = Object.keys(f.nodes)
          .filter((n) => Math.abs(pos(n).x - pos(id).x) < 60)
          .sort((a, b) => pos(a).y - pos(b).y);
        const i = col.indexOf(id);
        nx = col[i + (k === "ArrowDown" ? 1 : -1)];
      }
      if (nx) wf.select({ t: "node", id: nx });
      e.preventDefault();
    }
  };
  const runState = (id: string) => run?.nodes[id];
  const ask = (id: string) => w.standIn.decisions.find((a) => a.id === `q-wf-${name}-${id}-${run?.visits[id]}`);
  const fakeAgent = (id: string, nd: NodeF) => ({
    id,
    name: nd.title,
    perm: nd.perm ?? "auto",
    pips: { done: Math.min(3, 1 + (run?.verb ? 1 : 0)), total: 3 },
  });

  return (
    <div className="we" ref={root} tabIndex={0} onKeyDown={onKey} onKeyDownCapture={(e) => { if (!viewOnly && w.source === "next" && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); e.stopPropagation(); void save(); } }} data-testid="wf-editor" data-name={name} data-ro={ro}>
      {!viewOnly && (
        <div className="we-bar">
          <div className="we-file">
            <Icon n="file" />
            <b data-testid="wf-file">.mast/workflows/{name}.json</b>
          </div>
          <div className="we-pal" role="toolbar" aria-label="Add step">
            {KINDS.map((k) => (
              <button
                key={k}
                className={`kd-${k}`}
                disabled={ro}
                data-testid={`add-${k}`}
                title={[STEP_HELP[k].description, ...Object.entries(STEP_HELP[k].outcomes).map(([outcome, text]) => `${outcome}: ${text}`)].join(" ")}
                onClick={() => wf.addNode(name, k)}
              >
                <Icon n={ICON[k]} />
                {({ gate: "approval", code: "you edit", fanout: "For each ticket" } as Record<string, string>)[k] ?? k}
              </button>
            ))}
          </div>
          <button className="we-b" disabled={!doc.history.length} data-testid="wf-undo" onClick={() => wf.undo(name)}>
            Undo<kbd className="cc-kbd">⌘Z</kbd>
          </button>
          <button className="we-b" disabled={ro} data-testid="wf-layout-btn" onClick={() => wf.relayout(name)}>
            Auto-layout
          </button>
          <span className="grow" />
          {w.source === "next" && <>{isDirty(doc) && <span>Unsaved changes</span>}<button className="we-b p" disabled={saving || !!doc.err || (!!doc.workflowId && !isDirty(doc))} onClick={() => void save()}>{doc.workflowId ? "Save" : "Save to library"}</button></>}
          <button
            className={`we-v ${errors.length ? "bad" : "ok"}`}
            data-testid="wf-validity"
            data-errors={errors.length}
            data-warnings={warns}
            onClick={() => setProbOpen(true)}
          >
            {errors.length ? `${errors.length} error${errors.length > 1 ? "s" : ""}` : "valid"}
            {warns ? ` · ${warns} warning${warns > 1 ? "s" : ""}` : ""}
          </button>
          <button
            className={`we-b${dry ? " on" : ""}`}
            disabled={!!errors.length}
            data-testid="wf-dry"
            onClick={() => (dry ? wf.dryStop() : wf.dryStart(name))}
          >
            Dry run
          </button>
          {w.source !== "next" && <button className="we-b p" disabled={!!errors.length} data-testid="wf-start" onClick={() => wf.runStart(name)}>
            Start run<kbd className="cc-kbd">⌘↵</kbd>
          </button>}
          <button className={`we-b${S.textOpen ? " on" : ""}`} data-testid="wf-text-toggle" onClick={() => wf.toggleText()}>
            JSON<kbd className="cc-kbd">⌘J</kbd>
          </button>
        </div>
      )}
      {saveError && <p role="alert">{saveError}</p>}
      {savedVersion && <div role="dialog" aria-label="Workflow saved"><p>Workflow saved.</p><button onClick={() => setAttach(true)}>Use this version on a project…</button><button onClick={() => { setSavedVersion(""); setAttach(false); }}>Done</button>{attach && <StoreLibraryPage initialVersionId={savedVersion} />}</div>}
      {S.toast && (
        <div className="we-toast" role="status" data-testid="wf-toast">
          {S.toast}
        </div>
      )}
      {doc.err && (
        <div className="we-ro" data-testid="canvas-readonly">
          Fix text errors
        </div>
      )}
      <div className="we-main">
        <div className="we-center">
          <div
            className="we-surf"
            ref={surf}
            data-testid="wf-canvas"
            onPointerMove={moveConnect}
            onPointerUp={endConnect}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget || (e.target as HTMLElement).tagName === "svg") wf.select(null);
            }}
          >
            {hasLane(f) && (viewOnly || !!f.canvas || !!f.template) ? (
              <LaneGraph name={name} f={f} problems={problems} onOpenAsk={onOpenAsk} edit={!viewOnly} />
            ) : (
              <div className="we-in" style={{ width: bounds.x, height: bounds.y }}>
                {groups.map((group) => <div key={group.id} className="we-group" data-testid={`wf-group-${group.id}`} style={{ left: group.left, top: group.top, width: group.width, height: group.height }}><b>For each ticket · {group.title}</b></div>)}
                <svg className="we-edges" width={bounds.x} height={bounds.y} aria-hidden="false">
                  <defs>
                    <marker id="wea" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                      <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
                    </marker>
                  </defs>
                  <g className="we-e start">
                    <path
                      d={`M${trigX + TRIG_W},${trigY + 18} C${(trigX + TRIG_W + startPos.x) / 2},${trigY + 18} ${(trigX + TRIG_W + startPos.x) / 2},${startPos.y + 18} ${startPos.x},${startPos.y + 18}`}
                      markerEnd="url(#wea)"
                    />
                  </g>
                  {f.edges.map((e, i) => {
                    const g = edgePath(i);
                    if (!g) return null;
                    const selE = S.sel?.t === "edge" && S.sel.id === String(i);
                    const tr = traversed.has(`${e.from}|${e.on}`);
                    const cnt = (dry?.loops ?? run?.loops ?? {})[`${e.from}|${e.on}`] ?? 0;
                    return (
                      <g
                        key={i}
                        className={`we-e${e.loop ? " loop" : ""}${badEdge(i) ? " bad" : ""}${selE ? " sel" : ""}${tr ? " tr" : ""}`}
                        data-testid={e.loop ? "wf-loop-edge" : "wf-edge"}
                        data-edge={`${e.from}.${e.on}`}
                        data-bad={badEdge(i)}
                      >
                        <path d={g.d} markerEnd="url(#wea)" />
                        <path className="hit" d={g.d} onClick={() => wf.select({ t: "edge", id: String(i) })} />
                        {e.loop && (
                          <g transform={`translate(${g.lx},${g.ly})`}>
                            <rect x="-22" y="-9" width="44" height="16" rx="8" />
                            <text textAnchor="middle" y="3">
                              {cnt ? `${cnt}/${e.loop.cap}` : `×${e.loop.cap}`}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                  {f.edges.map((e, i) => {
                    if (!e.loop || !e.loop.onCap || !(e.loop.onCap in f.nodes) || !(e.from in f.nodes)) return null;
                    const x1 = pos(e.from).x + NW,
                      y1 = portY(e.from, e.on),
                      t = pos(e.loop.onCap);
                    const g = edgePath(i);
                    void g;
                    return (
                      <g key={`c${i}`} className="we-e oncap" data-testid="wf-oncap-edge">
                        <path
                          d={`M${x1 + 10},${y1 + 6} C${x1 + 50},${y1 + 60} ${t.x - 40},${t.y + 70} ${t.x},${t.y + 24}`}
                          markerEnd="url(#wea)"
                        />
                        <text x={(x1 + t.x) / 2} y={(y1 + t.y) / 2 + 54} textAnchor="middle">
                          on cap
                        </text>
                      </g>
                    );
                  })}
                  {drag && (
                    <path
                      className="we-rb"
                      d={`M${drag.from === "__trigger" ? trigX + TRIG_W : pos(drag.from).x + NW},${drag.from === "__trigger" ? trigY + 18 : portY(drag.from, drag.on)} L${drag.x},${drag.y}`}
                    />
                  )}
                </svg>
                <div
                  className={`we-trig${S.sel?.t === "trigger" ? " sel" : ""}`}
                  style={{ left: trigX, top: trigY, width: TRIG_W }}
                  data-testid="wf-trigger"
                  title={STEP_HELP.trigger.description}
                  onPointerDown={(e) => dragNode(e, "__trigger")}
                >
                  <span className="k">trigger</span>
                  <b>{f.trigger.kind}</b>
                  <small>
                    {f.trigger.kind === "ticket"
                      ? `Linear · read-only`
                      : f.trigger.kind === "schedule"
                        ? (f.trigger.cron ?? "0 2 * * *")
                        : (f.trigger.source ?? "start by hand")}
                  </small>
                  <i className="port start" data-testid="port-trigger" onPointerDown={(e) => startConnect(e, "__trigger", "start")} />
                </div>
                {Object.entries(f.nodes).map(([id, nd]) => {
                  const p = pos(id);
                  const outs = outcomesOf(nd);
                  const rs = runState(id);
                  const isDry = dry?.at === id;
                  const dIdx = dry ? dry.path.findIndex((x) => x.node === id) : -1;
                  const a = rs === "waiting" ? ask(id) : undefined;
                  return (
                    <div
                      key={id}
                      className={`wn k-${nd.kind}${S.sel?.t === "node" && S.sel.id === id ? " sel" : ""}${badNode(id) ? " bad" : ""}${rs ? ` rs-${rs}` : ""}${isDry ? " dry-at" : ""}${dIdx >= 0 && !isDry ? " dry-seen" : ""}${f.start === id ? " start" : ""}`}
                      style={{ left: p.x, top: p.y, width: NW, height: nodeH(nd) }}
                      data-testid={`wn-${id}`}
                      data-state={rs ?? "idle"}
                      data-bad={badNode(id)}
                      data-kind={nd.kind}
                      onPointerDown={(e) => dragNode(e, id)}
                    >
                      <i className={`port input${drag ? " target" : ""}`} data-testid={`input-${id}`} title="Input" />
                      {(incoming.get(id) ?? 0) > 1 && <span className="input-count">{incoming.get(id)}</span>}
                      <header>
                        <Icon n={ICON[nd.kind]} />
                        <b>{nd.title}</b>
                        {dIdx >= 0 && <em>{dIdx + 1}</em>}
                        {nd.kind === "agent" && nd.stayOpen && (
                          <span className="open">
                            ⟳
                          </span>
                        )}
                      </header>
                      {outs.map((o) => {
                        const e = f.edges.find((x) => x.from === id && x.on === o);
                        return (
                          <div key={o} className={`out${e ? "" : " miss"}`}>
                            <span>{o}</span>
                            <i
                              className="port"
                              data-testid={`port-${id}-${o}`}
                              data-connected={!!e}
                              title={e ? `${o} → ${e.to}` : undefined}
                              onPointerDown={(ev) => startConnect(ev, id, o)}
                            />
                          </div>
                        );
                      })}
                      {nd.kind === "end" && (
                        <div className="out end">
                          <span>{nd.result}</span>
                        </div>
                      )}
                      {badNode(id) && (
                        <span className="errdot">
                          !
                        </span>
                      )}
                      {rs === "running" && (
                        <div className="we-live" data-testid={`live-${id}`}>
                          {L.agentCards && (nd.kind === "agent" || nd.kind === "review") ? (
                            <div className="ach">
                              <VerbPill verbs={run!.verb} hue="cobalt" />
                              <span className="an">{fakeAgent(id, nd).name}</span>
                              <span className="apips">
                                {[0, 1, 2].map((i) => (
                                  <i key={i} className={i < fakeAgent(id, nd).pips.done ? "on" : ""} />
                                ))}
                              </span>
                              <span className={`perm p-${nd.perm ?? "auto"}`}>{nd.perm ?? "auto"}</span>
                            </div>
                          ) : (
                            <VerbPill verbs={run!.verb} hue="cobalt" />
                          )}
                        </div>
                      )}
                      {rs === "waiting" && a && (
                        <div className="we-live gate" data-testid={`gate-${id}`}>
                          {a.options.slice(0, 2).map((o) => (
                            <button
                              key={o.key}
                              className={`btn sm${o.primary ? " primary" : ""}`}
                              data-testid={`wfgate-${id}-${o.key}`}
                              onClick={() => resolveAsk(a.id, o.key, "you")}
                            >
                              {o.label}
                            </button>
                          ))}
                        </div>
                      )}
                      {rs === "auto" && (
                        <div className="we-live auto" data-testid={`auto-${id}`}>
                          auto-approved by rule {nd.approve?.by.replace("rule:", "")}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {S.loopAsk && <LoopAsk name={name} f={f} />}
          </div>
          {!viewOnly && (
            <div className="we-below">
              {dry ? (
                <DryPanel name={name} f={f} />
              ) : (
                <div className="we-probs" data-testid="problems">
                  <button className="ph" onClick={() => setProbOpen(!probOpen)} aria-expanded={probOpen}>
                    <b>Problems</b>
                    <em data-testid="problem-count">{problems.length}</em>
                    {problems.length === 0 && (
                      <span className="none-inline" data-testid="no-problems">
                        No problems
                      </span>
                    )}
                    <span className="grow" />
                    <kbd className="cc-kbd">F8</kbd>
                  </button>
                  {probOpen && problems.length > 0 && (
                    <ul>
                      {problems.map((p) => (
                        <li key={p.id} className={p.sev} data-testid="problem" data-sev={p.sev}>
                          <button onClick={() => p.node && wf.select({ t: "node", id: p.node })}>
                            <i>{p.sev === "error" ? "●" : "▲"}</i>
                            {p.msg}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {run && (
                <div className={`we-runbar ${run.status}`} data-testid="run-status" data-status={run.status}>
                  <b>Run</b>{" "}
                  {run.status === "done"
                    ? "finished"
                    : run.status === "waiting"
                      ? `waiting for you at “${f.nodes[run.cur ?? ""]?.title}”`
                      : `${f.nodes[run.cur ?? ""]?.title}: ${run.verb}`}
                  <span className="grow" />
                  <button className="we-b" onClick={() => wf.runStop()}>
                    Stop
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {!viewOnly && (
          <aside className="we-side">
            <div className="we-insp">
              <Inspector doc={doc} problems={problems as Problem[]} />
            </div>
            {S.textOpen && (
              <div className="we-text">
                <TextPane doc={doc} />
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function LoopAsk({ name, f }: { name: string; f: WfFile }) {
  const a = useWf().loopAsk!;
  const [cap, setCap] = useState(3);
  const ids = Object.keys(f.nodes).filter((n) => (n !== a.to && f.nodes[n].kind !== "end") || (n !== a.to && true));
  const [on, setOn] = useState(ids.find((n) => n !== a.to && f.nodes[n].kind !== "end" && n !== a.from) ?? ids[0]);
  return (
    <div className="we-loopask" role="dialog" aria-label="Loop" data-testid="loop-ask">
      <b>
        {a.from}.{a.on} → {f.nodes[a.to].title} closes a loop
      </b>
      <p>Set loop limit</p>
      <label>
        Cap <input type="number" min={1} max={20} value={cap} data-testid="loop-cap" onChange={(e) => setCap(Number(e.target.value))} />
      </label>
      <label>
        On cap{" "}
        <select value={on} data-testid="loop-oncap" onChange={(e) => setOn(e.target.value)}>
          {ids.map((n) => (
            <option key={n} value={n}>
              {f.nodes[n].title}
            </option>
          ))}
        </select>
      </label>
      <div>
        <button
          className="btn sm primary"
          data-testid="loop-ok"
          onClick={() => {
            wf.connect(name, a.from, a.on, a.to, { cap, onCap: on });
            wf.askLoop(null);
          }}
        >
          Add loop
        </button>
        <button
          className="btn sm"
          onClick={() => {
            wf.connect(name, a.from, a.on, a.to);
            wf.askLoop(null);
          }}
        >
          Add without cap (error)
        </button>
        <button className="btn sm ghost" onClick={() => wf.askLoop(null)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function DryPanel({ name, f }: { name: string; f: WfFile }) {
  const d = useWf().dry!;
  const nd = d.at ? f.nodes[d.at] : null;
  const outs = nd ? outcomesOf(nd) : [];
  return (
    <div className="we-dry" data-testid="dry-panel" data-done={d.done} data-at={d.at ?? ""}>
      <div className="dh">
        <b>Dry run</b>
        <span className="mut">Simulation only</span>
        <span className="grow" />
        <button className="we-b" data-testid="dry-reset" onClick={() => wf.dryStart(name)}>
          Restart
        </button>
        <button className="we-b" onClick={() => wf.dryStop()}>
          Close
        </button>
      </div>
      <ol className="dpath" data-testid="dry-path">
        {d.path.map((p, i) => (
          <li key={i} className={i === d.path.length - 1 && !d.done ? "cur" : ""}>
            <b>{f.nodes[p.node]?.title}</b>
            {p.outcome && <code>{p.outcome}</code>}
            {p.note && <small>{p.note}</small>}
          </li>
        ))}
      </ol>
      {d.done ? (
        <p className="dend" data-testid="dry-done">
          Path complete at “{f.nodes[d.path[d.path.length - 1].node]?.title}”.{" "}
          {Object.entries(d.loops)
            .filter(([, c]) => c > 0)
            .map(([k, c]) => `${k.replace("|", ".")} ${c}`)
            .join(", ")}
        </p>
      ) : (
        <div className="dpick">
          <span>{nd?.title} →</span>
          {outs.map((o) => {
            const e = f.edges.find((x) => x.from === d.at && x.on === o);
            const c = e?.loop ? (d.loops[`${e.from}|${e.on}`] ?? 0) : null;
            return (
              <button key={o} className="btn sm" data-testid={`dry-pick-${o}`} onClick={() => wf.dryPick(name, o)}>
                {o}
                {e?.loop && (
                  <small>
                    {" "}
                    loop {c}/{e.loop.cap}
                  </small>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
