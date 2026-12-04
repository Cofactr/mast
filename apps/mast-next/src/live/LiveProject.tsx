import { useBridge } from "../api/bridge";
import { DecideLink } from "../decide";
import { tabs } from "../concepts/next/tabs";
import { columnsOf, projectById } from "./derive";
import "./live.css";

/** A project when the bridge serves only the contract: a Board with columns derived from item status. Graph and the workflow views wait for definitions. */
export function LiveProject({ pid }: { pid: string }) {
  const { snapshot } = useBridge();
  const p = projectById(snapshot, pid);
  if (!p)
    return (
      <div className="mn-empty" data-testid="project-missing">
        This project is no longer available.
      </div>
    );
  const decisionsOf = (itemId: string) => p.decisions.filter((d) => d.itemId === itemId);
  return (
    <div className="pj mn-live-project" data-testid="project-hub" data-mode="watch" data-view="board">
      <header className="pj-head">
        <div className="pj-title">
          <h2 data-testid="project-title">{p.name}</h2>
        </div>
        <span className="grow" />
        {p.decisions.length > 0 && (
          <span className="pj-need" data-testid="project-need">
            {p.decisions.length} need{p.decisions.length === 1 ? "s" : ""} you
          </span>
        )}
      </header>
      <p className="mut mn-live-note" data-testid="workflow-unavailable">
        Workflow definitions aren’t available from Mast yet. The Board groups items by their status.
      </p>
      <div className="mn-live-board" data-testid="live-board">
        {columnsOf(p.items).map((c) => (
          <section key={c.status} className="mn-live-col" data-testid={`live-col-${c.status}`}>
            <h3>
              {c.status} <small>{c.items.length}</small>
            </h3>
            {c.items.map((i) => (
              <article key={i.id} className="mn-live-item" data-testid={`live-item-${i.id}`}>
                <b>{i.title}</b>
                <div className="mn-live-refs">
                  {i.externalReferences.map((r, k) => (
                    <a key={k} className="mn-link" href={r.url} target="_blank" rel="noreferrer">
                      {r.label ?? r.kind}
                    </a>
                  ))}
                  {i.chatIds.map((cid) => (
                    <button key={cid} className="mn-link" onClick={() => tabs.open(`chat:${cid}`)}>
                      Chat
                    </button>
                  ))}
                  {i.itemUrl && (
                    <a className="mn-link" href={i.itemUrl}>
                      Open in Mast
                    </a>
                  )}
                </div>
                {decisionsOf(i.id).map((d) => (
                  <div key={d.id} className="mn-live-decision">
                    <span>{d.text}</span>
                    <button className="mn-link" onClick={() => tabs.open(`evidence:${d.id}`)}>
                      Details
                    </button>
                    <DecideLink askId={d.id} />
                  </div>
                ))}
              </article>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
