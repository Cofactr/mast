import { useState, type ReactNode } from "react";
import { MetricCard, Deck } from "../../../cards2";
import { resolveAsk } from "../../../player";
import { store, useWorld, type Ask, type World } from "../../../world";
import { Diff } from "../../inbox/Inbox";
import { itemOf } from "../proj/sim";
import { tabs } from "../tabs";
import { FINDINGS, CI, DOCS_DIFF, evKind, EV_TAB, MERGE_DIFF, PLAN_STEPS, PR_DIFF, RELEASE_NOTES, SHEET, TESTS, type EvKind } from "./data";
import { Review } from "../review/Review";
import { DockMockA, DockMockB, MOCKS } from "./mocks";

export const evTabId = (id: string) => `evidence:${id}`;
export function evTitle(w: World, id: string): string | null {
  const a = w.asks.find((x) => x.id === id);
  if (!a && id !== "rel") return null;
  return `${EV_TAB[evKind(a, id)]} · ${a?.ticket ?? a?.owner ?? "Mast"}`;
}
const Sec = ({ title, children, id }: { title: string; children: ReactNode; id?: string }) => (
  <section className="nx-evs" data-testid={id}>
    <h4>{title}</h4>
    {children}
  </section>
);
const Checks = ({ rows }: { rows: readonly (readonly [string, string, string])[] }) => (
  <table className="nx-evt">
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
  <figure className="nx-shot">
    {children}
    <figcaption>{label}</figcaption>
  </figure>
);

/** Buttons for an ask's options. A dangerous option needs a second press. */
function Decide({ a, after }: { a: Ask; after: () => void }) {
  const [armed, setArmed] = useState<string | null>(null);
  if (a.res)
    return (
      <p className="nx-evdone" data-testid="ev-decided">
        Decided: {a.res.label}
        {a.res.by.startsWith("rule:") ? ` (rule ${a.res.by.slice(5)})` : ""}.
      </p>
    );
  return (
    <div className="nx-evact">
      {a.options.map((o) => (
        <button
          key={o.key}
          className={`btn${o.primary ? " primary" : ""}`}
          data-testid={`ev-act-${o.key}`}
          onClick={() => {
            if (o.danger && armed !== o.key) {
              setArmed(o.key);
              return;
            }
            resolveAsk(a.id, o.key, "you");
            after();
          }}
        >
          {armed === o.key ? "Press again to confirm" : o.label}
        </button>
      ))}
    </div>
  );
}

export function EvidencePane({ id }: { id: string }) {
  const [picked, setPicked] = useState<string[]>(FINDINGS.filter((x) => x.real).map((x) => x.id));
  const w = useWorld();
  const a = w.asks.find((x) => x.id === id);
  const kind: EvKind = evKind(a, id);
  const close = () => tabs.close(evTabId(id));
  const inp = a?.inputs ?? (id === "rel" ? ["notes"] : []);
  const has = (k: string) => inp.includes(k);
  if (!a && id !== "rel")
    return (
      <div className="nx-empty" data-testid="evidence-missing">
        This item is no longer available.
      </div>
    );
  if (a?.cat === "review" && !(a.inputs ?? []).includes("theirpr")) return <Review key={id} ask={a} close={close} kind={kind} />;
  const ticket = a?.ticket ?? a?.owner ?? "Mast";
  const head = a?.title ?? `${w.release.title} is ready to restart`;
  const seed = a?.project && a.ticket ? itemOf(w, a.project, a.ticket) : undefined;
  const ui = !!seed?.flags?.ui;
  const handled = has("options") || has("notes") || (has("theirpr") && a?.step === "pick-findings");
  return (
    <div className="nx-ev" data-testid="evidence-pane" data-kind={kind} data-ask={id} data-inputs={inp.join(",")}>
      <header className="nx-evh">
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
      <div className="nx-evb" data-testid="evidence-body">
        {has("options") && a && (
          <>
            <p className="nx-evlead">{a.detail} Pick the layout to build. The other is dropped.</p>
            <div className="nx-mocks">
              {(["a", "b"] as const).map((k) => {
                const m = MOCKS[k];
                return (
                  <article key={k} className="nx-mock" data-testid={`mock-${k}`}>
                    <m.Comp w={420} />
                    <h3>{m.name}</h3>
                    <p>{m.desc}</p>
                    <a className="nx-link" href="#storybook" data-testid={`storybook-${k}`} onClick={(e) => e.preventDefault()}>
                      Open in Storybook
                    </a>
                    {a.res ? (
                      <p className="nx-evdone">{a.res.key === k ? "Chosen." : "Not chosen."}</p>
                    ) : (
                      <button
                        className="btn primary"
                        data-testid={`choose-${k}`}
                        onClick={() => {
                          resolveAsk(a.id, k, "you");
                          close();
                        }}
                      >
                        Choose {k.toUpperCase()}
                      </button>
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
              <table className="nx-evt">
                <tbody>
                  <tr>
                    <th>Title</th>
                    <td>PR #318 Rate limit login</td>
                  </tr>
                  <tr>
                    <th>Author</th>
                    <td>priya</td>
                  </tr>
                  <tr>
                    <th>Changed</th>
                    <td>4 files, +96 −12</td>
                  </tr>
                </tbody>
              </table>
            </Sec>
            <Sec title={a.step === "pick-findings" ? "Agent findings: pick the ones to post" : "Findings posted"} id="ev-findings">
              <ul className="nx-find">
                {FINDINGS.map((f) => (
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
                <p className="nx-evdone" data-testid="ev-decided">
                  Posted to GitHub.
                </p>
              ) : (
                <div className="nx-evact">
                  <button
                    className="btn primary"
                    data-testid="ev-post"
                    onClick={() => {
                      resolveAsk(a.id, "post", "you");
                      close();
                    }}
                  >
                    Post {picked.length} finding{picked.length === 1 ? "" : "s"} to GitHub
                  </button>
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
              <ol className="nx-evlist">
                {PLAN_STEPS.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ol>
            </Sec>
            <Sec title="Decision sheet" id="ev-sheet">
              <Checks rows={SHEET} />
            </Sec>
          </>
        )}
        {has("doc") && a && (
          <>
            <Sec title="The question" id="ev-question">
              <blockquote>{a.title.replace("Human Doc question: ", "")}</blockquote>
            </Sec>
            <Sec title="Human Doc, “Open questions (planning agent)”" id="ev-doc">
              <blockquote className="nx-doc">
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
              <Checks rows={SHEET} />
            </Sec>
            <Sec title="Proposed row" id="ev-row">
              <table className="nx-evt">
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
            <table className="nx-evt">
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
              <table className="nx-evt">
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
                <div className="nx-shots">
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
            <Diff files={a?.cat === "docs" ? DOCS_DIFF : has("ci") ? MERGE_DIFF : PR_DIFF} />
          </Sec>
        )}
        {has("tests") && (
          <Sec title="Tests" id="ev-tests">
            <Checks rows={TESTS} />
          </Sec>
        )}
        {has("ci") && (
          <Sec title="CI" id="ev-ci">
            <Checks rows={CI} />
          </Sec>
        )}
        {has("disk") && a && (
          <Sec title="Disk free" id="ev-disk">
            <div className="nx-evm">
              <MetricCard m={w.metrics.disk} />
            </div>
            <p>{a.detail}</p>
          </Sec>
        )}
        {inp.length === 0 && a && (
          <>
            <Sec title="The question" id="ev-question">
              <blockquote>{a.detail}</blockquote>
            </Sec>
            <Sec title="Recent activity" id="ev-activity">
              <ul className="nx-evlist">
                {w.events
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
        {has("notes") && (
          <>
            <Sec title={`${w.release.title}: what changed`} id="ev-notes">
              <ul className="nx-evlist">
                {(RELEASE_NOTES[w.release.title] ?? ["Small fixes."]).map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Sec>
            <Sec title="Build, tests, soak, install" id="ev-deck">
              <Deck title={w.release.title} steps={w.release.steps} />
            </Sec>
            {a ? null : w.release.restart === "ready" ? (
              <div className="nx-evact">
                <button
                  className="btn primary"
                  data-testid="ev-act-restart"
                  onClick={() => {
                    store.mutate((x) => {
                      x.release.restart = "pending";
                    });
                    close();
                  }}
                >
                  Restart Mast
                </button>
              </div>
            ) : (
              <p className="nx-evdone" data-testid="ev-decided">
                Restart queued.
              </p>
            )}
          </>
        )}
        {a && !handled && <Decide a={a} after={close} />}
        {a && has("notes") && <Decide a={a} after={close} />}
      </div>
    </div>
  );
}
export { DockMockB };
