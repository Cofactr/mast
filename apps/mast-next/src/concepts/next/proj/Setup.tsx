
import { toDefinition } from "../../../workflow/adapter.ts";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useDomain } from "../../../api/domain";
import { isGate, modelOf, type Step } from "./model";
import { outcomesOf, type NodeF, type WfFile } from "../wf/schema";
import { WfEditor } from "../wf/Editor";
import { ProjectFolder, ProjectWorkflowControls } from "../wf/Dialogs";
import { useWf, wf } from "../wf/store";

/** Four ways to edit one workflow file: Tree, Form, Prose and the node Graph. Every view reads and writes the same file, so an edit in one shows in the others at once. */
export const VIEWS = [
  ["tree", "Tree"],
  ["form", "Form"],
  ["prose", "Prose"],
  ["graph", "Graph"],
] as const;
export type View = (typeof VIEWS)[number][0];
const KEY = "mast-next-editview";
let last: View = (() => {
  try {
    const v = localStorage.getItem(KEY) as View | null;
    if (v && VIEWS.some(([k]) => k === v)) return v;
  } catch {
    /* ignore */
  }
  return "graph";
})();
const vsubs = new Set<() => void>();
export const editView = {
  get: () => last,
  set(v: View) {
    last = v;
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* ignore */
    }
    vsubs.forEach((f) => f());
  },
  use: () =>
    useSyncExternalStore(
      (f) => {
        vsubs.add(f);
        return () => {
          vsubs.delete(f);
        };
      },
      () => last,
    ),
};
export const viewOf = (v: string | null): View | null => (VIEWS.some(([k]) => k === v) ? (v as View) : null);

/* ---------- the steps of a workflow, as the three text views see them ---------- */
export interface Row {
  id: string;
  node: NodeF;
  group: "first" | "item" | "last";
  step: Step;
}
export function rowsOf(f: WfFile): { rows: Row[]; itemTitle?: string; perItem: string } {
  const M = modelOf(f);
  if (M.fan)
    return {
      rows: [
        ...M.pre.map((s) => ({ id: s.id, node: s.node, group: "first" as const, step: s })),
        ...M.body.map((s) => ({ id: s.id, node: s.node, group: "item" as const, step: s })),
        ...M.post.map((s) => ({ id: s.id, node: s.node, group: "last" as const, step: s })),
      ],
      itemTitle: M.fan.node.title,
      perItem: M.fan.node.as ?? "item",
    };
  const out: Row[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = f.start;
  while (cur && f.nodes[cur] && f.nodes[cur].kind !== "end" && !seen.has(cur)) {
    seen.add(cur);
    const id: string = cur;
    out.push({ id, node: f.nodes[id], group: "first", step: { id, node: f.nodes[id], idx: out.length } });
    const on: string = outcomesOf(f.nodes[id])[0];
    cur = f.edges.find((e) => e.from === id && e.on === on && !e.loop)?.to;
  }
  return { rows: out, perItem: "item" };
}
const KNOWN_SKILLS = ["none", "project-planner", "ticket-planner", "implement-ticket", "code-review", "review-pr", "project-updater"];
export const skillOf = (n: NodeF) => {
  const s = n.sub?.replace(/ skill$/, "").replace(/^.* and /, "");
  return s && KNOWN_SKILLS.includes(s) ? s : "none";
};
const WHO: Record<string, string> = { opus: "Opus", sonnet: "Sonnet", terra: "Terra" };
const instructionOf = (n: NodeF) =>
  n.kind === "agent" ? (n.prompt ?? "") : n.kind === "gate" || n.kind === "review" ? (n.ask?.text ?? "") : (n.note ?? "");
const withInstruction = (n: NodeF, text: string): Partial<NodeF> =>
  n.kind === "agent"
    ? { prompt: text }
    : n.kind === "gate" || n.kind === "review"
      ? { ask: { ...(n.ask ?? { kind: "approve" }), text } }
      : { note: text };
const asksMe = (n: NodeF) => n.kind === "review" || (n.kind === "gate" && (n.approve?.by ?? "you") === "you");
const patch = (name: string, id: string, p: Partial<NodeF>) => wf.patchNode(name, id, p);
const toggleAsk = (name: string, n: NodeF, id: string, on: boolean) => {
  if (n.kind === "gate") patch(name, id, { approve: { ...(n.approve ?? { by: "you" }), by: on ? "you" : "rule:allow-all" } });
};
const doc = (name: string): WfFile | undefined => useWf().docs[name]?.good;

/** How the workflow starts, in one plain sentence. */
function sourceLine(f: WfFile): string {
  const t = f.trigger;
  return t.kind === "linear" || t.kind === "ticket" || t.kind === "queue"
    ? `It starts from the Linear project “${t.source}”.`
    : t.kind === "github"
      ? `It starts from GitHub issues in ${t.source} labelled “${t.label ?? "agent-ready"}”.`
      : t.kind === "none"
        ? "There is no ticket source: the coordinator splits my request into work items."
        : t.kind === "schedule"
          ? "It starts on a schedule."
          : "I start it by hand.";
}
/** Live preview of the stages, beside every editor. */
export function Preview({ name }: { name: string }) {
  const f = doc(name);
  if (!f) return null;
  const { rows } = rowsOf(f);
  const out: ReactNode[] = [];
  let i = 0;
  while (i < rows.length) {
    const r = rows[i];
    if (r.group === "item") {
      const grp: Row[] = [];
      while (i < rows.length && rows[i].group === "item") grp.push(rows[i++]);
      out.push(
        <li key={grp[0].id} className="pv-group" data-testid="pv-group">
          <ol>
            {grp.map((g) => (
              <Chip key={g.id} r={g} />
            ))}
          </ol>
        </li>,
      );
    } else {
      out.push(<Chip key={r.id} r={r} />);
      i++;
    }
  }
  return (
    <div className="su-prev" data-testid="preview">
      <h5>Preview</h5>
      <ol className="pj-prev" data-testid="preview-strip">
        {out}
      </ol>
      <p className="mut">Approval required</p>
    </div>
  );
}
const Chip = ({ r }: { r: Row }) => (
  <li
    className={`pv${r.node.when ? " opt" : ""}${asksMe(r.node) && isGate(r.node) ? " gate" : ""}`}
    data-testid={`pv-${r.id}`}
    data-gate={asksMe(r.node) && isGate(r.node)}
  >
    {asksMe(r.node) && isGate(r.node) && <i className="mn-wdot" />}
    {r.node.title}
  </li>
);
const Muted = ({ n }: { n: NodeF }) => (
  <span className="mut su-meta">
    {n.kind === "agent"
      ? `${WHO[n.model ?? ""] ?? "An agent"}${skillOf(n) !== "none" ? ` · ${skillOf(n)}` : ""}`
      : n.kind === "end"
        ? ""
        : "I decide"}
  </span>
);

/* ---------- tree: edit the steps in place ---------- */
export function SetupTree({ name, projectId }: { name: string; projectId?: string }) {
  const domain = useDomain();
  const f = doc(name);
  if (!f) return <div className="we-empty">No such workflow.</div>;
  const { rows, itemTitle, perItem } = rowsOf(f);
  const src = sourceLine(f);
  return (
    <div className="su-body">
      <div className="su-main" data-testid="setup-tree" data-wf={name}>
        <div className="su-item root">
          <b>{f.title}</b>
          {!(domain.source === "next" && projectId) && <span>{src}</span>}
        </div>
        <ul className="su-list">
          {rows.map((r, i) => (
            <li key={r.id} className={`su-item${r.group === "item" ? " per" : ""}`} data-testid={`item-${r.id}`}>
              {r.group === "item" && (i === 0 || rows[i - 1].group !== "item") && (
                <small className="mut su-grp">
                  Once per {perItem} · {itemTitle}
                </small>
              )}
              <input
                className="nm"
                value={r.node.title}
                aria-label={`${r.node.title} name`}
                data-testid={`name-${r.id}`}
                onChange={(e) => patch(name, r.id, { title: e.target.value })}
              />
              <textarea
                rows={3}
                value={instructionOf(r.node)}
                aria-label={`${r.node.title} instructions`}
                data-testid={`ins-${r.id}`}
                onChange={(e) => patch(name, r.id, withInstruction(r.node, e.target.value))}
              />
              <div className="tg">
                <Muted n={r.node} />
                {r.node.kind === "gate" && (
                  <label className="tgl">
                    <input
                      type="checkbox"
                      checked={asksMe(r.node)}
                      data-testid={`gate-${r.id}`}
                      onChange={(e) => toggleAsk(name, r.node, r.id, e.target.checked)}
                    />
                    Ask me first
                  </label>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
      <Preview name={name} />
    </div>
  );
}

/* ---------- form: one card per step ---------- */
export function SetupForm({ name }: { name: string }) {
  const f = doc(name);
  if (!f) return <div className="we-empty">No such workflow.</div>;
  const { rows } = rowsOf(f);
  return (
    <div className="su-body">
      <div className="su-main su-cards" data-testid="setup-form" data-wf={name}>
        {rows.map((r) => {
          const n = r.node;
          return (
            <section key={r.id} className="su-card" data-testid={`card-${r.id}`}>
              <header>
                <input
                  className="nm"
                  value={n.title}
                  aria-label={`${n.title} name`}
                  data-testid={`fname-${r.id}`}
                  onChange={(e) => patch(name, r.id, { title: e.target.value })}
                />
                {n.when && <em>{n.when.text} only</em>}
              </header>
              <p className="mut">
                {instructionOf(n).slice(0, 100)}
                {instructionOf(n).length > 100 ? "…" : ""}
              </p>
              <label>
                Who runs it{" "}
                {n.kind === "agent" ? (
                  <select
                    value={WHO[n.model ?? ""] ?? "Opus"}
                    data-testid={`who-${r.id}`}
                    onChange={(e) => patch(name, r.id, { model: e.target.value.toLowerCase() })}
                  >
                    {Object.values(WHO).map((w) => (
                      <option key={w}>{w}</option>
                    ))}
                  </select>
                ) : (
                  <select value="You" disabled data-testid={`who-${r.id}`}>
                    <option>You</option>
                  </select>
                )}
              </label>
              {n.kind === "agent" && (
                <label>
                  Skill{" "}
                  <select
                    value={skillOf(n)}
                    data-testid={`skill-${r.id}`}
                    onChange={(e) =>
                      patch(name, r.id, {
                        sub: e.target.value === "none" ? undefined : n.sub?.endsWith(" skill") ? `${e.target.value} skill` : e.target.value,
                      })
                    }
                  >
                    {KNOWN_SKILLS.map((w) => (
                      <option key={w}>{w}</option>
                    ))}
                  </select>
                </label>
              )}
              {n.kind === "gate" && (
                <label className="tgl">
                  <input
                    type="checkbox"
                    checked={asksMe(n)}
                    data-testid={`g-${r.id}`}
                    onChange={(e) => toggleAsk(name, n, r.id, e.target.checked)}
                  />
                  Ask me first
                </label>
              )}
              <small className="mut">
                {r.group === "item" ? "Runs once per item" : r.group === "last" ? "After every item is merged" : " "}
              </small>
            </section>
          );
        })}
      </div>
      <Preview name={name} />
    </div>
  );
}

/* ---------- prose: the definition in plain words ---------- */
export function SetupProse({ name }: { name: string }) {
  const f = doc(name);
  if (!f) return <div className="we-empty">No such workflow.</div>;
  const definition = toDefinition(f);
  return (
    <div className="su-body">
      <div className="su-main" data-testid="setup-prose" data-wf={name}>
        <label className="su-prose">
          <b>{f.title}</b>
          <pre className="su-prose-text" data-testid="prose-text">
            {[
              `Source: ${[definition.trigger.kind, definition.trigger.source, definition.trigger.label].filter(Boolean).join(" · ")}`,
              ...Object.entries(definition.nodes).flatMap(([id, node]) => [
                `\n${node.title}`,
                ...(node.chatKey ? [`Chat: ${node.chatKey}`] : []),
                ...(node.when?.text ? [`Condition: ${node.when.text}`] : []),
                ...definition.edges.filter((edge) => edge.from === id).map((edge) => `${edge.on} → ${definition.nodes[edge.to]?.title ?? edge.to}${edge.loop?.open ? " · Unlimited loop" : edge.loop?.cap !== undefined ? ` · Limit: ${edge.loop.cap} → ${edge.loop.onCap ? definition.nodes[edge.loop.onCap]?.title ?? edge.loop.onCap : ""}` : ""}`),
              ]),
            ].join("\n")}
          </pre>
        </label>
        {rowsOf(f).rows.map(({ id, node }) => (
          <label key={id}>
            {node.title} instructions
            <textarea value={instructionOf(node)} onChange={(event) => patch(name, id, withInstruction(node, event.target.value))} />
          </label>
        ))}
      </div>
      <Preview name={name} />
    </div>
  );
}

/** The workflow in any of its four views. With `onView` it shows its own Tree | Form | Prose | Graph switch. */
export function WorkflowViews({
  name,
  view,
  onView,
  onOpenAsk,
  projectId,
}: {
  name: string;
  view: View;
  projectId?: string;
  onView?: (v: View) => void;
  onOpenAsk?: (id: string) => void;
}) {
  const domain = useDomain();
  const [ready, setReady] = useState(false);
  const folder = projectId ? domain.core.projects[projectId]?.project.executionRoot ?? null : null;
  return (
    <div className="mn-wv" data-testid="workflow-views" data-view={view}>
      {onView && (
        <div className="pjseg mn-wvsw" role="tablist" aria-label="Edit the workflow in">
          {VIEWS.map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={view === k}
              className={view === k ? "on" : ""}
              data-testid={`edview-${k}`}
              onClick={() => {
                editView.set(k);
                onView(k);
              }}
            >
              {l}
            </button>
          ))}
        </div>
      )}
      {domain.source === "next" && projectId && <><ProjectFolder projectId={projectId} initialPath={folder} /><ProjectWorkflowControls projectId={projectId} name={name} onReady={setReady} /></>}
      <fieldset disabled={!projectId || !ready} className="mn-ro">
        {view === "tree" && <SetupTree name={name} projectId={projectId} />}
        {view === "form" && <SetupForm name={name} />}
        {view === "prose" && <SetupProse name={name} />}
      </fieldset>
      {view === "graph" && <WfEditor name={name} viewOnly onOpenAsk={onOpenAsk} />}
    </div>
  );
}
