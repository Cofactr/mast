import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isGate, modelOf, type Step } from "./model";
import { outcomesOf, type NodeF, type WfFile } from "../wf/schema";
import { WfEditor } from "../wf/Editor";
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
/** The instruction as prose shows it: without the step's own name repeated in front. */
const proseInstr = (n: NodeF) => {
  const i = instructionOf(n);
  return i.startsWith(n.title) ? i.slice(n.title.length).replace(/^[.:\s]+/, "") : i;
};
const asksMe = (n: NodeF) => n.kind === "review" || (n.kind === "gate" && (n.approve?.by ?? "you") === "you");
const patch = (name: string, id: string, p: Partial<NodeF>) => wf.patchNode(name, id, p);
const toggleAsk = (name: string, n: NodeF, id: string, on: boolean) => {
  if (n.kind === "gate") patch(name, id, { approve: { ...(n.approve ?? { by: "you" }), by: on ? "you" : "rule:allow-all" } });
};
const doc = (name: string): WfFile | undefined => useWf().docs[name]?.good;

/** A plain-words sentence for each step, with the step it belongs to. */
export function proseLines(f: WfFile): { text: string; step?: string }[] {
  const t = f.trigger;
  const out: { text: string; step?: string }[] = [];
  out.push({
    text:
      t.kind === "linear" || t.kind === "ticket" || t.kind === "queue"
        ? `It starts from the Linear project “${t.source}”.`
        : t.kind === "github"
          ? `It starts from GitHub issues in ${t.source} labelled “${t.label ?? "agent-ready"}”.`
          : t.kind === "none"
            ? "There is no ticket source: the coordinator splits my request into work items."
            : t.kind === "schedule"
              ? "It starts on a schedule."
              : "I start it by hand.",
  });
  if (f.orchestrator) out.push({ text: `${f.orchestrator}.` });
  const { rows, perItem, itemTitle } = rowsOf(f);
  const back = (id: string) => f.edges.find((e) => e.from === id && e.loop && e.on !== outcomesOf(f.nodes[id])[0]);
  let lastGroup = "";
  rows.forEach((r) => {
    if (r.group === "item" && lastGroup !== "item")
      out.push({ text: `Every ${perItem} is its own item (${itemTitle?.toLowerCase()}). Items run in parallel.` });
    lastGroup = r.group;
    const n = r.node;
    const sk = skillOf(n);
    const who = n.kind === "agent" ? (WHO[n.model ?? ""] ?? n.model ?? "an agent") : "me";
    let s = `${n.title}: ${proseInstr(n) || (n.kind === "agent" ? "An agent does this step." : "I decide here.")}`;
    if (n.kind === "agent") s += ` (${who}${sk !== "none" ? `, ${sk} skill` : ""}.)`;
    else if (!asksMe(n)) s += " (Approved by a rule I wrote.)";
    else if (n.kind === "review") s += " (I review it.)";
    const b = back(r.id);
    if (b) s += ` If I ask for changes it goes back to “${f.nodes[b.to]?.short ?? f.nodes[b.to]?.title}”.`;
    out.push({ text: s, step: r.id });
  });
  return out;
}
const parseTitle = (line: string) => {
  const i = line.indexOf(": ");
  return i > 0
    ? {
        title: line.slice(0, i),
        rest: line
          .slice(i + 2)
          .replace(/ \([^)]*\.\)\s*(If I ask.*)?$/, "")
          .replace(/ If I ask for changes.*$/, ""),
      }
    : null;
};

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
          <small>once per item</small>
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
      <p className="mut">An orange dot means I am asked first.</p>
    </div>
  );
}
const Chip = ({ r }: { r: Row }) => (
  <li
    className={`pv${r.node.when ? " opt" : ""}${asksMe(r.node) && isGate(r.node) ? " gate" : ""}`}
    data-testid={`pv-${r.id}`}
    data-gate={asksMe(r.node) && isGate(r.node)}
  >
    {asksMe(r.node) && isGate(r.node) && <i className="nx-wdot" />}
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
export function SetupTree({ name }: { name: string }) {
  const f = doc(name);
  if (!f) return <div className="we-empty">No such workflow.</div>;
  const { rows, itemTitle, perItem } = rowsOf(f);
  const src = proseLines(f)[0].text;
  return (
    <div className="su-body">
      <div className="su-main" data-testid="setup-tree" data-wf={name}>
        <div className="su-item root">
          <b>{f.title}</b>
          <span>{src}</span>
          {f.orchestrator && <span className="mut">{f.orchestrator}</span>}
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

/* ---------- prose: the definition in plain words; typed changes apply with Draft it ---------- */
export function SetupProse({ name }: { name: string }) {
  const f = doc(name);
  const ta = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState("");
  const [drafted, setDrafted] = useState(false);
  const lines = f ? proseLines(f) : [];
  const sig = f ? JSON.stringify(f.nodes) + JSON.stringify(f.trigger) : "";
  const gen = lines.map((l) => l.text).join("\n");
  const [text, setText] = useState(gen);
  const [seen, setSeen] = useState(sig);
  // when the definition changes in any other view, the text is rewritten as a summary of the current definition: no stale text
  useEffect(() => {
    if (sig !== seen) {
      setText(gen);
      setSeen(sig);
      setQuote("");
    }
  }, [sig]); // eslint-disable-line
  if (!f) return <div className="we-empty">No such workflow.</div>;
  const draft = () => {
    setBusy(true);
    setTimeout(() => {
      const typed = text.split("\n");
      lines.forEach((l, i) => {
        if (!l.step || typed[i] === undefined || typed[i] === l.text) return;
        const p = parseTitle(typed[i]);
        const n = f.nodes[l.step];
        if (!p) return;
        const next: Partial<NodeF> = {};
        if (p.title !== n.title) next.title = p.title;
        if (p.rest && p.rest !== proseInstr(n) && p.rest !== instructionOf(n)) Object.assign(next, withInstruction(n, p.rest));
        if (Object.keys(next).length) patch(name, l.step, next);
      });
      setDrafted(true);
      setBusy(false);
    }, 350);
  };
  const jump = (n: number) => {
    const el = ta.current;
    if (!el) return;
    const ls = el.value.split("\n");
    let start = 0;
    for (let k = 0; k < n - 1; k++) start += (ls[k]?.length ?? 0) + 1;
    const end = start + (ls[n - 1]?.length ?? 0);
    el.focus();
    el.setSelectionRange(start, end);
    setQuote(ls[n - 1] ?? "");
  };
  return (
    <div className="su-body">
      <div className="su-main" data-testid="setup-prose" data-wf={name}>
        <label className="su-prose">
          <b>{f.title}, in plain words</b>
          <textarea ref={ta} rows={12} value={text} data-testid="prose-text" onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="su-draft">
          <button className="btn primary" data-testid="draft-it" disabled={busy} onClick={draft}>
            {busy ? "Drafting…" : "Draft it"}
          </button>
          <span className="mut">
            Change a step’s name or instruction here and press Draft it. This draft is canned: it only reads the “Name: instruction” lines.
          </span>
        </div>
        {quote && (
          <blockquote className="su-quote" data-testid="source-quote">
            “{quote}”
          </blockquote>
        )}
        {drafted && (
          <ul className="su-list" data-testid="drafted">
            {lines.map(
              (l, i) =>
                l.step && (
                  <li key={l.step} className="su-item" data-testid={`drafted-${l.step}`}>
                    <b>{f.nodes[l.step].title}</b>
                    <span className="grow" />
                    <button className="src" data-testid={`src-${l.step}-${i + 1}`} title={l.text} onClick={() => jump(i + 1)}>
                      from line {i + 1} ↗
                    </button>
                  </li>
                ),
            )}
          </ul>
        )}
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
}: {
  name: string;
  view: View;
  onView?: (v: View) => void;
  onOpenAsk?: (id: string) => void;
}) {
  return (
    <div className="nx-wv" data-testid="workflow-views" data-view={view}>
      {onView && (
        <div className="pjseg nx-wvsw" role="tablist" aria-label="Edit the workflow in">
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
      <p className="mut nx-wvro" data-testid="readonly-note">
        Read-only in this version. Change the workflow in Mast.
      </p>
      <fieldset disabled className="nx-ro">
        {view === "tree" && <SetupTree name={name} />}
        {view === "form" && <SetupForm name={name} />}
        {view === "prose" && <SetupProse name={name} />}
      </fieldset>
      {view === "graph" && <WfEditor name={name} viewOnly onOpenAsk={onOpenAsk} />}
    </div>
  );
}
