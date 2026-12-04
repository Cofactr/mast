import { DecideLink } from "../../decide";
import { useBridge } from "../../api/bridge";
import { compareGroups, groupsOf, NO_GROUP, type Group } from "../../live/groups";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { mastLink } from "../../decide";
import { Since } from "../../live/Since";
import { InterruptedList } from "../../live/interrupted";
import { resolveAsk } from "../../player";
import { isLong, moreEvidence } from "../../live/parseRequest";
import { evKind, EV_LABEL } from "./evidence/data";
import { evTabId } from "./evidence/Evidence";
import { tabs } from "./tabs";
import { Dots } from "../../dots";
import { Icon } from "../../ui";
import { HISTORY, RULES } from "../common/data";
import { Card } from "../inbox/Inbox";
import { useItems, type Item } from "../inbox/store";
import { askHome } from "../canvas/layout";
import { inboxNav, useFocusReq, useNavReq } from "./focus";

/** The Decision Inbox, used twice: a side panel next to the map and a pinned tab. Both read the same world, so acting in one updates the other. */
/** Projects in the order the inbox lists them, and their plain names. */
export const PROJECT_ORDER = ["mast", "nextgen", "depot", "portal", "ops", "bench", "quotes", "runs"];
export const PROJECT_NAME: Record<string, string> = {
  mast: "Mast",
  nextgen: "Next-gen app",
  depot: "Depot dashboard",
  portal: "Supplier portal",
  ops: "Docs and ops",
  bench: "Benchmarks",
  quotes: "Supplier quotes",
  runs: "Single runs",
};
const DEFAULT_OPEN = ["mast", "nextgen", "depot"];
/** Which inbox groups are folded. A small store, so the walkthrough can open one. */
const dflt = () => new Set(PROJECT_ORDER.filter((p) => !DEFAULT_OPEN.includes(p)));
let folded = dflt();
let autoFolded = false;
const fsubs = new Set<() => void>();
const setFolded = (n: Set<string>) => {
  folded = n;
  fsubs.forEach((f) => f());
};
export const ixGroups = {
  use: () =>
    useSyncExternalStore(
      (f) => {
        fsubs.add(f);
        return () => {
          fsubs.delete(f);
        };
      },
      () => folded,
    ),
  set(project: string, open: boolean) {
    const n = new Set(folded);
    if (open) n.delete(project);
    else n.add(project);
    setFolded(n);
  },
  toggle(project: string) {
    ixGroups.set(project, folded.has(project));
  },
  reset() {
    setFolded(dflt());
  },
};
interface Grp {
  project: string;
  items: Item[];
  tickets: { ticket: string; items: Item[] }[];
  need: number;
}
function groupItems(items: Item[], meta: Map<string, Group>): Grp[] {
  const by = new Map<string, Item[]>();
  for (const it of items) {
    const p = it.ask?.project ?? (it.ask?.bare ? NO_GROUP : "mast");
    by.set(p, [...(by.get(p) ?? []), it]);
  }
  const order = compareGroups([...meta.values()]);
  return [...by.entries()]
    .sort((a, b) => {
      const ga = meta.get(a[0]);
      const gb = meta.get(b[0]);
      if (ga && gb) return order(ga, gb);
      return PROJECT_ORDER.indexOf(a[0]) - PROJECT_ORDER.indexOf(b[0]) || b[1].length - a[1].length;
    })
    .map(([project, its]) => {
      const sorted = [...its].sort((a, b) => (a.ask?.ticket ?? "").localeCompare(b.ask?.ticket ?? "") || a.rank - b.rank);
      const tk = new Map<string, Item[]>();
      for (const it of sorted) {
        const k = it.ask?.ticket ?? "";
        tk.set(k, [...(tk.get(k) ?? []), it]);
      }
      return {
        project,
        items: sorted,
        tickets: [...tk.entries()].map(([ticket, items]) => ({ ticket, items })),
        need: its.filter((i) => !i.res).length,
      };
    });
}
export function InboxView({
  variant,
  onLocate,
  onThread,
  onHide,
}: {
  variant: "panel" | "tab";
  onLocate: (it: Item) => void;
  onThread: (it: Item) => void;
  onHide?: () => void;
}) {
  const { open, done, w } = useItems({ noStale: true });
  const { snapshot, hasWorkflows } = useBridge();
  // real data: Done is what was resolved here, and Rules wait until Mast serves them
  const real = !hasWorkflows;
  const history = real ? [] : HISTORY;
  const meta = useMemo(() => groupsOf(snapshot), [snapshot]);
  const spaces = new Set([...meta.values()].map((g) => g.space).filter(Boolean)).size;
  const [sel, setSel] = useState(0);
  const [exp, setExp] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [view, setView] = useState<"inbox" | "done" | "rules">("inbox");
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collapsed = ixGroups.use();
  const [want, setWant] = useState<string | null>(null);
  const live = open.filter((i) => !i.res);
  const groups = useMemo(() => groupItems(open, meta), [open, meta]);
  useEffect(() => {
    // real data: open the three groups that need action soonest and fold the rest, once
    if (autoFolded || !groups.length || !groups.some((g) => g.items.some((i) => i.ask?.bare))) return;
    autoFolded = true;
    setFolded(new Set(groups.slice(3).map((g) => g.project)));
  }, [groups]);
  const rows = useMemo(
    () => groups.filter((g) => !collapsed.has(g.project)).flatMap((g) => g.tickets.flatMap((t) => t.items)),
    [groups, collapsed],
  );
  const cur = rows[Math.min(sel, rows.length - 1)];
  const toggleGroup = (p: string) => ixGroups.toggle(p);
  // J and K move the preview tab along with the focused card
  const firstFocus = useRef(true);
  useEffect(() => {
    if (firstFocus.current) {
      firstFocus.current = false;
      return;
    }
    if (cur && !cur.res) tabs.movePreview(evTabId(cur.id));
  }, [cur?.id]); // eslint-disable-line
  useEffect(() => {
    setSel((s) => Math.min(s, Math.max(0, rows.length - 1)));
  }, [rows.length]);
  useEffect(() => {
    if (!want) return;
    const i = rows.findIndex((x) => x.id === want);
    if (i >= 0) {
      setSel(i);
      setWant(null);
    }
  }, [rows, want]);
  // T, a click on the Inbox tab and Esc from evidence put focus on a card; J and K then move real focus
  const nav = useNavReq();
  const focusId = useRef<string | null>(null);
  const handledNav = useRef(0);
  useEffect(() => {
    if (!nav || nav.variant !== variant || handledNav.current === nav.n || Date.now() - nav.at > 1500) return;
    handledNav.current = nav.n;
    const i = nav.id ? rows.findIndex((x) => x.id === nav.id) : 0;
    setSel(Math.max(0, i));
    focusId.current = rows[Math.max(0, i)]?.id ?? null;
  }, [nav?.n, rows]); // eslint-disable-line
  useEffect(() => {
    if (!focusId.current) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-id="${focusId.current}"]`);
    if (el) {
      focusId.current = null;
      el.focus();
    }
  }); // after every render until the card exists
  const fr = useFocusReq();
  useEffect(() => {
    if (!fr) return;
    const it = open.find((x) => x.id === fr.id);
    if (it) {
      ixGroups.set(it.ask?.project ?? "mast", true);
      setWant(fr.id);
      setExp(fr.id);
      setView("inbox");
      setTimeout(() => root.current?.focus(), 30);
    }
  }, [fr?.n]); // eslint-disable-line
  const act = (it: Item, key: string) => {
    const a = it.acts.find((x) => x.key === key);
    if (!a) return;
    const id = `${it.id}:${key}`;
    if (a.danger && armed !== id) {
      setArmed(id);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setArmed(null), 3000);
      return;
    }
    setArmed(null);
    a.run();
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.matches("textarea,input,select") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (variant === "tab" && view !== "inbox") {
      if (k === "Escape") setView("inbox");
      return;
    }
    if (k === "j" || k === "ArrowDown" || k === "k" || k === "ArrowUp") {
      const at = Math.min(sel, rows.length - 1);
      const n = k === "j" || k === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
      focusId.current = rows[n]?.id ?? null;
      setSel(n);
    } else if (!cur) return;
    else if (k === "v" || (k === " " && t.matches("article"))) {
      // evidence in the preview tab; Esc there comes back to this card
      inboxNav.rememberReturn(tabs.get().active, cur.id, variant);
      tabs.open(evTabId(cur.id));
    } else if (k === "e") setExp(exp === cur.id ? null : cur.id);
    else if (k === "o") onThread(cur);
    else if (k === "Enter" && t.matches("article")) resolveAsk(cur.id);
    else if (k === "Escape") {
      if (exp || armed) {
        setExp(null);
        setArmed(null);
      } else onHide?.();
    } else if (!cur.res) {
      const a = cur.acts.find((x) => x.hot === k);
      if (a) act(cur, a.key);
      else return;
    } else return;
    setArmed((a) => (k === "j" || k === "k" ? null : a));
    e.preventDefault();
    e.stopPropagation();
  };
  const list = (
    <div className="ix-list" data-testid={`${variant}-list`}>
      {live.length > 0 && (
        <div className="mn-grp">
          <i className="mn-wdot" />
          Decisions <b>{live.length}</b>
        </div>
      )}
      {groups.map((g) => {
        const isOpen = !collapsed.has(g.project);
        const batches = [...new Set(g.items.filter((i) => !i.res && i.ask?.batch).map((i) => i.ask!.batch!))]
          .map((label) => ({ label, n: g.items.filter((i) => !i.res && i.ask?.batch === label).length }))
          .filter((b) => b.n > 1);
        return (
          <section key={g.project} className="mn-pg" data-testid={`ix-group-${g.project}`} data-open={isOpen} data-need={g.need}>
            <header>
              <button
                className="mn-pgt"
                aria-expanded={isOpen}
                data-testid={`ix-group-toggle-${g.project}`}
                onClick={() => toggleGroup(g.project)}
              >
                <Icon n="chevron" className={isOpen ? "open" : ""} />
                <b>{PROJECT_NAME[g.project] ?? meta.get(g.project)?.label ?? "Other"}</b>
                {spaces > 1 && meta.get(g.project)?.space && meta.get(g.project)?.space !== meta.get(g.project)?.label && (
                  <small className="mn-pgs">{meta.get(g.project)!.space}</small>
                )}
                <span>{g.need}</span>
              </button>
              {batches.map((b) => (
                <a
                  key={b.label}
                  className="mn-batch"
                  title={`${b.n} ${b.label}`}
                  href={mastLink(g.items.find((i) => !i.res && i.ask?.batch === b.label)!.id) ?? undefined}
                  data-testid={`batch-${b.label
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/-$/, "")}-${g.project}`}
                >
                  Approve all {b.n} in Mast
                </a>
              ))}
            </header>
            {isOpen &&
              g.tickets.map((t) => (
                <div key={t.ticket || "none"} className="mn-tg" data-testid={t.ticket ? `ix-ticket-${t.ticket}` : undefined}>
                  {t.ticket && t.items.length > 1 && (
                    <div className="mn-tgh">
                      {t.ticket}
                      <span>{t.items.filter((i) => !i.res).length}</span>
                    </div>
                  )}
                  {t.items.map((it) => {
                    const i = rows.indexOf(it);
                    const k = evKind(it.ask, it.id);
                    return (
                      <div key={it.id} className="mn-rowwrap">
                        <Card
                          it={it}
                          sel={i === sel}
                          open={exp === it.id}
                          armed={armed}
                          w={w}
                          onSel={() => setSel(i)}
                          onAct={(x) => act(it, x)}
                          onToggle={() => setExp(exp === it.id ? null : it.id)}
                          onThread={() => onThread(it)}
                          extra={
                            !it.res ? (
                              <div className="mn-evrow">
                                {(!it.ask?.bare || moreEvidence(snapshot, it.id)) && (
                                  <button
                                    className="mn-ev-link"
                                    data-testid={`evidence-${it.id}`}
                                    data-ev={k}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      tabs.open(evTabId(it.id));
                                    }}
                                  >
                                    {it.ask?.bare ? "Details" : EV_LABEL[k]}
                                  </button>
                                )}
                                {it.ask?.bare && isLong(it.sub) && (
                                  <button
                                    className="mn-ev-link"
                                    data-testid={`more-${it.id}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExp(exp === it.id ? null : it.id);
                                    }}
                                  >
                                    {exp === it.id ? "Less" : "More"}
                                  </button>
                                )}
                                {it.ask?.cat === "docs" && (
                                  <a
                                    className="mn-rule"
                                    data-testid={`rule-${it.id}`}
                                    href={mastLink(it.id) ?? undefined}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    Add a rule for docs-only merges in Mast
                                  </a>
                                )}
                              </div>
                            ) : undefined
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
          </section>
        );
      })}
      {live.length === 0 && (
        <div className="ix-zero" data-testid={`${variant}-zero`}>
          <Dots pattern="check" cols={9} rows={9} h={34} hue="clover" live={false} />
          <h2>Nothing needs you</h2>
          <p>
            {done.filter((d) => d.res?.by === "you").length} decided, {done.filter((d) => d.res?.rule).length} by rule.
          </p>
        </div>
      )}
    </div>
  );
  return (
    <div
      className={`mn-ix ix-${variant}`}
      ref={root}
      tabIndex={0}
      onKeyDown={onKey}
      data-testid={`inbox-${variant}`}
      aria-label="Decision inbox"
    >
      <div className="mn-ixh">
        <b>Inbox</b>
        <em data-testid={`${variant}-count`}>{live.length}</em>
        <span className="grow" />
        {variant === "tab" && (
          <nav className="ix-views">
            {(
              [
                ["inbox", "Inbox", live.length],
                ["done", "Done", done.length + history.length],
                ...(real ? [] : [["rules", "Rules", RULES.length] as const]),
              ] as const
            ).map(([k, l, n]) => (
              <button key={k} data-testid={`view-${k}`} className={view === k ? "on" : ""} onClick={() => setView(k)}>
                {l}
                <em>{n}</em>
              </button>
            ))}
          </nav>
        )}
        <span className="hint">
          <kbd className="cc-kbd">j</kbd>
          <kbd className="cc-kbd">k</kbd> move <kbd className="cc-kbd">v</kbd> evidence <kbd className="cc-kbd">e</kbd> more{" "}
          <kbd className="cc-kbd">o</kbd> open
        </span>
        {variant === "panel" && (
          <button className="mn-ib" aria-label="Hide inbox panel" data-testid="panel-hide" onClick={onHide}>
            <Icon n="x" />
          </button>
        )}
      </div>
      <div className="mn-ixb">
        {variant === "tab" && view === "inbox" && <Since />}
        {variant === "tab" && view === "inbox" && <InterruptedList />}
        {(variant === "panel" || view === "inbox") && list}
        {variant === "tab" && view === "done" && (
          <ul className="ix-done" data-testid="done-list">
            {[
              ...done.map((d) => ({
                id: d.id,
                title: d.title,
                who: d.res!.rule ? `auto-approved by rule ${d.res!.rule}` : `${d.res!.label} · you`,
                when: "now",
                bare: !!d.ask?.bare && !d.res!.rule,
              })),
              ...history.map((h) => ({
                id: h.id,
                title: h.title,
                who: h.by.startsWith("rule:") ? `auto-approved by rule ${h.by.slice(5)}` : `${h.label} · you`,
                when: h.when,
                bare: false,
              })),
            ].map((d) => (
              <li key={d.id} data-id={d.id}>
                <b>{d.title}</b>
                <span>{d.who}</span>
                {d.bare && <DecideLink askId={d.id} label="Undone? Decide in Mast" className="mn-link" />}
                <em>{d.when}</em>
              </li>
            ))}
            {real && done.length === 0 && (
              <li className="none" data-testid="done-empty">
                Nothing resolved since you opened this window.
              </li>
            )}
          </ul>
        )}
        {variant === "tab" && view === "rules" && !real && (
          <ul className="ix-rules" data-testid="rules-list">
            {[...RULES, ...(w.standIn.approvalRules ?? []).map((r) => ({ id: r.id, text: r.text, ask: false, used: 0, last: "now" }))].map(
              (r) => (
                <li key={r.id} data-testid={`rule-row-${r.id}`}>
                  <code>{r.id}</code>
                  <span>{r.text}</span>
                  <em>
                    {r.ask ? "always asks" : `used ${r.used}×`} · last {r.last}
                  </em>
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
export { askHome };
