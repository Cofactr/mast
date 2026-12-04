import { useBridge } from "../api/bridge";
import { DecideLink } from "../decide";
import { tabs } from "../concepts/next/tabs";
import { RichText } from "./RichText";
import { hrefOf } from "./links";
import "./live.css";

/** Evidence for a decision when the bridge serves only the contract: what the request says, its links and facts, and the way into Mast. */
export function LiveEvidence({ id }: { id: string }) {
  const { snapshot } = useBridge();
  const d = snapshot.decisions.find((x) => x.id === id);
  if (!d)
    return (
      <div className="mn-empty" data-testid="evidence-missing">
        This item is no longer available.
      </div>
    );
  const item = snapshot.items.find((i) => i.id === d.itemId);
  const prs = (item?.externalReferences ?? []).filter((r) => r.kind === "pr");
  return (
    <div className="mn-ev" data-testid="evidence-pane" data-kind="live" data-ask={id}>
      <header className="mn-evh">
        <div>
          <small>{item?.title ?? d.kind}</small>
          <h2>{d.text}</h2>
        </div>
        <span className="grow" />
        <button className="btn sm" data-testid="ev-close" onClick={() => tabs.close(`evidence:${id}`)}>
          Close
        </button>
      </header>
      <div className="mn-evb mn-live-ev" data-testid="evidence-body">
        {d.info && <RichText text={d.info} clamp={false} />}
        {d.facts.length > 0 && (
          <dl className="mn-live-facts">
            {d.facts.map((f, i) => (
              <div key={i}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {(d.links.length > 0 || prs.length > 0) && (
          <ul className="mn-live-links">
            {d.links.map((l, i) => {
              const { href, external } = hrefOf(l.target);
              return (
                <li key={i}>
                  <a className="mn-link" href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
                    {l.label}
                  </a>
                </li>
              );
            })}
            {prs.map((r, i) => (
              <li key={`pr${i}`}>
                <a className="mn-link" href={r.url} target="_blank" rel="noreferrer">
                  {r.label ?? "Pull request"}
                </a>
              </li>
            ))}
          </ul>
        )}
        <p>
          <DecideLink askId={id} label="Decide in Mast" className="btn primary" testid="ev-decide" />
          {d.deepLink?.url === null && (
            <span className="mut" data-testid="ev-unavailable">
              {" "}
              {d.deepLink.note ?? "Mast can’t open this one from here."}
            </span>
          )}
        </p>
      </div>
    </div>
  );
}
