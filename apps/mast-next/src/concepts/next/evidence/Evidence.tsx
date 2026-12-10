import { useState, type ReactNode } from "react";
import { MetricCard } from "../../../cards2";
import { DecideLink } from "../../../decide";
import { type Ask } from "../../../world";
import { type Domain, useDomain } from "../../../api/domain";
import { Diff } from "../../inbox/Inbox";
import { itemOf } from "../proj/sim";
import { tabs } from "../tabs";
import { evKind, EV_TAB, type EvKind } from "./data";
import { StoredReview } from "../review/StoredReview";
import { DockMockA, DockMockB, MOCKS } from "./mocks";

export const evTabId = (id: string) => `evidence:${id}`;
export function evTitle(w: Domain, id: string): string | null {
  const a = w.standIn.decisions.find((x) => x.id === id);
  if (!a) return null;
  return `${EV_TAB[evKind(a, id)]} · ${a?.ticket ?? a?.owner ?? "Mast"}`;
}
const Sec = ({ title, children, id }: { title: string; children: ReactNode; id?: string }) => (
  <section className="mn-evs" data-testid={id}>
    <h4>{title}</h4>
    {children}
  </section>
);
const Checks = ({ rows }: { rows: readonly (readonly [string, string, string])[] }) => (
  <table className="mn-evt">
    <tbody>
      {rows.map(([a, b, c]) => (
        <tr key={a}>
          <th>{a}</th>
          <td>{b}</td>
          <td>{c}</td>
        </tr>
      ))}
    </tbody>
  </table>
);
const Shot = ({ label, children }: { label: string; children: ReactNode }) => (
  <figure className="mn-shot">
    {children}
    <figcaption>{label}</figcaption>
  </figure>
);

/** The decision for an ask is made in Mast, so this is one link. */
function Decide({ a }: { a: Ask }) {
  if (a.res)
    return (
      <p className="mn-evdone" data-testid="ev-decided">
        Decided: {a.res.label}
        {a.res.by.startsWith("rule:") ? ` (rule ${a.res.by.slice(5)})` : ""}.
      </p>
    );
  return (
    <div className="mn-evact">
      <DecideLink askId={a.id} testid="ev-decide" full />
    </div>
  );
}

export function EvidencePane({ id }: { id: string }) {
  const w = useDomain();
  const rec = w.standIn.evidence(id);
  const findings = rec?.findings ?? [];
  const [picked, setPicked] = useState<string[]>(() => findings.filter((x) => x.real).map((x) => x.id));
  const a = w.standIn.decisions.find((x) => x.id === id);
  const kind: EvKind = evKind(a, id);
  const close = () => tabs.close(evTabId(id));
  const inp = a?.inputs ?? [];
  const has = (k: string) => inp.includes(k);
  if (!a)
    return (
      <div className="mn-empty" data-testid="evidence-missing">
        This item is no longer available.
      </div>
    );
  if (w.source === "next" && (a.cat === "review" || a.kind === "Ready to merge" || inp.includes("diff") || inp.includes("pr") || inp.includes("branch") || inp.includes("theirpr"))) return <StoredReview key={id} ask={a} close={close} kind={kind} />;
  if (w.source !== "next" && a.cat === "review" && !inp.includes("theirpr")) return <StoredReview key={id} ask={a} close={close} kind={kind} />;
  if (w.source === "next") return (
    <div className="mn-ev" data-testid="evidence-pane" data-kind={kind} data-ask={id} data-inputs={inp.join(",")}>
      <header className="mn-evh"><div><small>{EV_TAB[kind]}{a.ticket ? ` · ${a.ticket}` : ""}</small><h2>{a.title}</h2></div><span className="grow" /><button className="btn sm" data-testid="ev-close" onClick={close}>Close</button></header>
      <div className="mn-evb" data-testid="evidence-body">
        {a.detail && <p>{a.detail}</p>}
        {!!rec?.planSteps?.length && <Sec title="Plan" id="ev-plan"><ul>{rec.planSteps.map((step, index) => <li key={index}>{step}</li>)}</ul></Sec>}
        {!!rec?.sheetRows?.length && <Sec title="Decision sheet" id="ev-sheet"><Checks rows={rec.sheetRows} /></Sec>}
        {!!rec?.tests?.length && <Sec title="Tests" id="ev-tests"><Checks rows={rec.tests} /></Sec>}
        {!!rec?.ci?.length && <Sec title="CI" id="ev-ci"><Checks rows={rec.ci} /></Sec>}
        {!!rec?.findings?.length && <Sec title="Findings" id="ev-findings"><ul>{rec.findings.map((finding) => <li key={finding.id}>{finding.file}{finding.line ? `:${finding.line}` : ""} {finding.text}</li>)}</ul></Sec>}
        <Decide a={a} />
      </div>
    </div>
  );
  const ticket = a?.ticket ?? a?.owner ?? "Mast";
  const head = a?.title ?? "";
  const seed = a?.project && a.ticket ? itemOf(w, a.project, a.ticket) : undefined;
  const ui = !!seed?.flags?.ui;
  const handled = has("options") || has("notes") || (has("theirpr") && a?.step === "pick-findings");
  return (
    <div className="mn-ev" data-testid="evidence-pane" data-kind={kind} data-ask={id} data-inputs={inp.join(",")}>
      <header className="mn-evh">
        <div>
          <small>
            {EV_TAB[kind]} · {ticket}
          </small>
          <h2>{head}</h2>
        </div>
        <span className="grow" />
        <button className="btn sm" data-testid="ev-close" onClick={close}>
          Close
        </button>
      </header>
      <div className="mn-evb" data-testid="evidence-body">
        {has("options") && a && (
          <>
            <p className="mn-evlead">{a.detail} Pick the layout to build. The other is dropped.</p>
            <div className="mn-mocks">
              {(["a", "b"] as const).map((k) => {
                const m = MOCKS[k];
                return (
                  <article key={k} className="mn-mock" data-testid={`mock-${k}`}>
                    <m.Comp w={420} />
                    <h3>{m.name}</h3>
                    <p>{m.desc}</p>
                    <a className="mn-link" href="#storybook" data-testid={`storybook-${k}`} onClick={(e) => e.preventDefault()}>
                      Open in Storybook
                    </a>
                    {a.res ? (
                      <p className="mn-evdone">{a.res.key === k ? "Chosen." : "Not chosen."}</p>
                    ) : (
                      <DecideLink
                        askId={a.id}
                        label={`Decide in Mast: ${k.toUpperCase()}`}
                        className="btn primary"
                        testid={`choose-${k}`}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          </>
        )}
        {has("theirpr") && a && (
          <>
            <Sec title="Pull request" id="ev-theirpr">
              <table className="mn-evt">
                <tbody>
                  <tr>
                    <th>Title</th>
                    <td>PR #318 Rate limit login</td>
                  </tr>
                  <tr>
                    <th>Author</th>
                    <td>dana</td>
                  </tr>
                  <tr>
                    <th>Changed</th>
                    <td>4 files, +96 −12</td>
                  </tr>
                </tbody>
              </table>
            </Sec>
            <Sec title={a.step === "pick-findings" ? "Agent findings: pick the ones to post" : "Findings posted"} id="ev-findings">
              <ul className="mn-find">
                {findings.map((f) => (
                  <li key={f.id} data-testid={`finding-${f.id}`}>
                    <label>
                      <input
                        type="checkbox"
                        disabled={a.step !== "pick-findings" || !!a.res}
                        checked={a.step === "pick-findings" ? picked.includes(f.id) : f.real}
                        data-testid={`pick-${f.id}`}
                        onChange={(e) => setPicked(e.target.checked ? [...picked, f.id] : picked.filter((x) => x !== f.id))}
                      />
                      <span>
                        <code>
                          {f.file}:{f.line}
                        </code>{" "}
                        {f.text}
                        {!f.real && <small> · agent thinks this is minor</small>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </Sec>
            {a.step === "pick-findings" ? (
              a.res ? (
                <p className="mn-evdone" data-testid="ev-decided">
                  Posted to GitHub.
                </p>
              ) : (
                <div className="mn-evact">
                  <DecideLink askId={a.id} className="btn primary" testid="ev-post" full />
                </div>
              )
            ) : (
              <p className="mut">The agent never approves for you. You press Approve on GitHub yourself.</p>
            )}
          </>
        )}
        {has("plan") && (
          <>
            <Sec title="Plan" id="ev-plan">
              <ol className="mn-evlist">
                {(rec?.planSteps ?? []).map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ol>
            </Sec>
            <Sec title="Decision sheet" id="ev-sheet">
              <Checks rows={rec?.sheetRows ?? []} />
            </Sec>
          </>
        )}
        {has("doc") && a && (
          <>
            <Sec title="The question" id="ev-question">
              <blockquote>{a.title.replace("Human Doc question: ", "")}</blockquote>
            </Sec>
            <Sec title="Human Doc, “Open questions (planning agent)”" id="ev-doc">
              <blockquote className="mn-doc">
                …Suppliers send quotes by email. Some attach a PDF, some paste the table into the body. The importer must read both and keep
                the original message for audit.
                <br />
                <br />
                Open questions (planning agent): which suppliers send PDFs, and how long to keep imported quotes.
              </blockquote>
              <p className="mut">Source: the Human Doc in Linear. Your answer is also written back there.</p>
            </Sec>
          </>
        )}
        {has("row") && a && (
          <>
            <Sec title="Decision sheet" id="ev-sheet">
              <Checks rows={rec?.sheetRows ?? []} />
            </Sec>
            <Sec title="Proposed row" id="ev-row">
              <table className="mn-evt">
                <tbody>
                  <tr>
                    <th>Row 7</th>
                    <td>{a.title.replace(/^Row 7: /, "")}</td>
                  </tr>
                  <tr>
                    <th>Proposed</th>
                    <td>{a.options[0].label} (the worker suggests this)</td>
                  </tr>
                  <tr>
                    <th>Why</th>
                    <td>The sheet has no value, and the code needs one to build {ticket}.</td>
                  </tr>
                </tbody>
              </table>
            </Sec>
          </>
        )}
        {has("branch") && a && (
          <Sec title="Branch" id="ev-branch">
            <table className="mn-evt">
              <tbody>
                <tr>
                  <th>Branch</th>
                  <td>{ticket.replace("#", "issue-").toLowerCase()}-work</td>
                </tr>
                <tr>
                  <th>Changed</th>
                  <td>3 files, +142 −9</td>
                </tr>
                <tr>
                  <th>Next</th>
                  <td>When you approve, the agent opens a ready PR.</td>
                </tr>
              </tbody>
            </table>
          </Sec>
        )}
        {has("pr") && a && (
          <>
            <Sec title="Pull request" id="ev-pr">
              <table className="mn-evt">
                <tbody>
                  <tr>
                    <th>Title</th>
                    <td>{a.title.replace(/^Ready for review( again)?: /, "")}</td>
                  </tr>
                  <tr>
                    <th>Branch</th>
                    <td>{ticket.replace("#", "issue-").toLowerCase()}-work</td>
                  </tr>
                  <tr>
                    <th>Changed</th>
                    <td>3 files, +142 −9</td>
                  </tr>
                </tbody>
              </table>
            </Sec>
            {ui && (
              <Sec title="Screenshots" id="ev-shots">
                <div className="mn-shots">
                  <Shot label="Default">
                    <DockMockA w={210} />
                  </Shot>
                  <Shot label="Late truck">
                    <DockMockA w={210} state="late" />
                  </Shot>
                  <Shot label="No trucks">
                    <DockMockA w={210} state="empty" />
                  </Shot>
                </div>
              </Sec>
            )}
          </>
        )}
        {has("diff") && (
          <Sec title="Diff" id="ev-diff">
            <Diff files={rec?.diff ?? []} />
          </Sec>
        )}
        {has("tests") && (
          <Sec title="Tests" id="ev-tests">
            <Checks rows={rec?.tests ?? []} />
          </Sec>
        )}
        {has("ci") && (
          <Sec title="CI" id="ev-ci">
            <Checks rows={rec?.ci ?? []} />
          </Sec>
        )}
        {has("disk") && a && (
          <Sec title="Disk free" id="ev-disk">
            <div className="mn-evm">
              <MetricCard m={w.standIn.metrics.disk} />
            </div>
            <p>{a.detail}</p>
          </Sec>
        )}
        {inp.length === 0 && a && (
          <>
            {a.options.length > 0 && (
              <Sec title="What it can do" id="ev-options">
                <ul className="mn-evlist">
                  {a.options.map((o) => (
                    <li key={o.key}>{o.label}</li>
                  ))}
                </ul>
              </Sec>
            )}
            {(w.standIn.chats.find((x) => x.name === a.owner || x.id === a.owner)?.conv ?? []).length > 0 && (
              <Sec title="Latest from the chat" id="ev-chat">
                {(w.standIn.chats.find((x) => x.name === a.owner || x.id === a.owner)?.conv ?? []).slice(-2).map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </Sec>
            )}
            <Sec title="Recent activity" id="ev-activity">
              <ul className="mn-evlist">
                {w.standIn.events
                  .filter((e) => e.text.includes(a.owner))
                  .slice(0, 3)
                  .map((e) => `${e.t} ${e.text}`)
                  .concat([`${a.age} ago: ${a.owner} stopped and asked you`])
                  .map((t) => (
                    <li key={t}>{t}</li>
                  ))}
              </ul>
            </Sec>
          </>
        )}
        {a && !handled && <Decide a={a} />}
      </div>
    </div>
  );
}
export { DockMockB };
