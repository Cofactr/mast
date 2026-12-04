import { useBridge } from "../api/bridge";
import { DecisionActions } from "../acting/DecisionActions";
import { tabs } from "../concepts/next/tabs";
import { Inline, Markdown } from "../acting/Markdown";
import { firstSentences, parseRequest } from "../acting/parseRequest";
import { useTranscript } from "../acting/transcript";
import { hrefOf } from "../acting/links";
import "../acting/live.css";

/** The request as rendered text: lists and links in place, Author, Requested and CI as quiet metadata. */
function EvidenceText({ text }: { text: string }) {
  const p = parseRequest(text);
  return (
    <>
      {p.text && <Markdown text={p.text} />}
      {(p.meta.length > 0 || p.links.length > 0) && (
        <div className="mn-rich-meta">
          {p.meta.map((m) => (
            <span key={m.label}>
              {m.label} {m.value}
            </span>
          ))}
          {p.links.map((l) => (
            <a key={l.href} className="mn-link" href={l.href} target="_blank" rel="noreferrer">
              {l.label}
            </a>
          ))}
        </div>
      )}
    </>
  );
}
/** The last couple of things the asking agent said, with the way to its chat. */
function Latest({ chatId }: { chatId: string }) {
  const { msgs } = useTranscript(chatId);
  const said = msgs.filter((m) => m.who === "agent" && m.text).slice(-2);
  const { snapshot } = useBridge();
  if (!said.length) return null;
  return (
    <section className="mn-latest" data-testid="latest-from-chat">
      <b>Latest from the chat</b>
      {said.map((m) => (
        <p key={m.id}>
          <Inline text={firstSentences(m.text ?? "", 320)} />
        </p>
      ))}
      {snapshot.chats.some((c) => c.id === chatId) && (
        <button className="mn-link" onClick={() => tabs.open(`chat:${chatId}`)}>
          Open the chat
        </button>
      )}
    </section>
  );
}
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
          <small>
            {item?.title ?? d.kind} · revision {d.revision.length > 10 ? d.revision.slice(0, 7) : d.revision} · latest
          </small>
          <h2>{d.text}</h2>
        </div>
        <span className="grow" />
        <button className="btn sm" data-testid="ev-close" onClick={() => tabs.close(`evidence:${id}`)}>
          Close
        </button>
      </header>
      <div className="mn-evb mn-live-ev" data-testid="evidence-body">
        {d.info && <EvidenceText text={d.info} />}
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
        {d.chatId && <Latest chatId={d.chatId} />}
        <div className="mn-evact-row">
          <DecisionActions askId={id} linkClass="btn primary" linkTestId="ev-decide" />
          {d.deepLink?.url === null && (
            <span className="mut" data-testid="ev-unavailable">
              {" "}
              {d.deepLink.note ?? "Mast can’t open this one from here."}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
