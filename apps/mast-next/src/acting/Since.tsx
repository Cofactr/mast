import { useState } from "react";
import { useBridge } from "../api/bridge";
import type { RecentEntry } from "../api/contract";
import { tabs } from "../concepts/next/tabs";
import { clipWords } from "./parseRequest";
import { since } from "./visit";
import "./live.css";

const KINDS: { kind: RecentEntry["kind"]; one: string; many: string }[] = [
  { kind: "itemStatusChanged", one: "item changed status", many: "items changed status" },
  { kind: "chatFinished", one: "chat finished", many: "chats finished" },
  { kind: "decisionResolved", one: "decision resolved", many: "decisions resolved" },
];
const ago = (t: number) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  return m < 60 ? `${m} m ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
/** What happened while you were away: one count per kind, each opening its short list. */
export function Since() {
  const { snapshot } = useBridge();
  const [open, setOpen] = useState<RecentEntry["kind"] | "new" | null>(null);
  const fresh = (snapshot.recent ?? []).filter((r) => r.at > since).sort((a, b) => b.at - a.at);
  const arrived = snapshot.decisions.filter((d) => d.createdAt > since).sort((a, b) => b.createdAt - a.createdAt);
  if (!fresh.length && !arrived.length) return null;
  const list = open && open !== "new" ? fresh.filter((r) => r.kind === open).slice(0, 8) : [];
  return (
    <section className="mn-since" data-testid="since">
      <div className="mn-since-head">
        <b>Since you were last here</b>
        {arrived.length > 0 && (
          <button
            className="mn-link"
            aria-expanded={open === "new"}
            data-testid="since-new"
            onClick={() => setOpen(open === "new" ? null : "new")}
          >
            {arrived.length} new {arrived.length === 1 ? "decision" : "decisions"}
          </button>
        )}
        {KINDS.map((k) => {
          const n = fresh.filter((r) => r.kind === k.kind).length;
          return (
            n > 0 && (
              <button
                key={k.kind}
                className="mn-link"
                aria-expanded={open === k.kind}
                data-testid={`since-${k.kind}`}
                onClick={() => setOpen(open === k.kind ? null : k.kind)}
              >
                {n} {n === 1 ? k.one : k.many}
              </button>
            )
          );
        })}
      </div>
      {open === "new" && (
        <ul data-testid="since-list">
          {arrived.slice(0, 8).map((d) => (
            <li key={d.id}>
              <span>{clipWords(d.text, 90)}</span>
              <span className="mut">{ago(d.createdAt)}</span>
              <button className="mn-link" onClick={() => tabs.open(`evidence:${d.id}`)}>
                Evidence
              </button>
            </li>
          ))}
        </ul>
      )}
      {list.length > 0 && (
        <ul data-testid="since-list">
          {list.map((r) => (
            <li key={r.id}>
              <span>{r.title}</span>
              {r.outcome && <span className="mut">{r.outcome}</span>}
              <span className="mut">{ago(r.at)}</span>
              {r.chatId && snapshot.chats.some((c) => c.id === r.chatId) ? (
                <button className="mn-link" onClick={() => tabs.open(`chat:${r.chatId}`)}>
                  Open
                </button>
              ) : r.projectId && snapshot.projects.some((p) => p.id === r.projectId) ? (
                <button className="mn-link" onClick={() => tabs.open(`project:${r.projectId}`)}>
                  Open project
                </button>
              ) : (
                r.deepLink && (
                  <a className="mn-link" href={r.deepLink}>
                    Open in Mast
                  </a>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
