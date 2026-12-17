import { useEffect, useState } from "react";
import { KINDS, STEP_HELP, outcomeHelp, outcomesOf, type EdgeF, type NodeF, type Problem, type WfFile } from "./schema";
import { wf, type Doc } from "./store";

const HARNESS = ["claude", "codex"];
const MODELS: Record<string, string[]> = { claude: ["opus", "sonnet", "haiku"], codex: ["terra", "gpt-6"] };
const RULES = ["rule:allow-nondestructive", "rule:allow-docs-merge"];
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="in-row">
    <span>{label}</span>
    {children}
  </label>
);

/** Edge fields for one outcome: target, and the loop cap and "on cap" target. Every declared outcome needs exactly one edge. */
function OutRow({ name, f, id, o }: { name: string; f: WfFile; id: string; o: string }) {
  const e = f.edges.find((x) => x.from === id && x.on === o);
  const ids = Object.keys(f.nodes).filter((n) => n !== id || true);
  const setTo = (to: string) => {
    if (to === "") return wf.disconnect(name, id, o);
    if (to === "+") {
      const nid = wf.addNode(name, "agent");
      wf.connect(name, id, o, nid);
      wf.select({ t: "node", id: nid });
      return;
    }
    wf.connect(name, id, o, to, e?.loop);
  };
  return (
    <div className={`in-out${e ? "" : " miss"}`} data-testid={`out-${o}`}>
      <code>{o}</code>
      <span className="ar">→</span>
      <select value={e?.to ?? ""} data-testid={`outsel-${o}`} aria-label={`Target of ${o}`} onChange={(ev) => setTo(ev.target.value)}>
        <option value="">nowhere (error)</option>
        {ids.map((n) => (
          <option key={n} value={n}>
            {f.nodes[n].title} ({n})
          </option>
        ))}
        <option value="+">+ new step</option>
      </select>
      {e && (
        <label className="loopck">
          <input
            type="checkbox"
            data-testid={`loopck-${o}`}
            checked={!!e.loop}
            onChange={(ev) =>
              wf.setLoop(
                name,
                id,
                o,
                ev.target.checked
                  ? { cap: 3, onCap: ids.find((n) => n !== e.to && f.nodes[n].kind !== "end") ?? ids.find((n) => n !== e.to) ?? e.to }
                  : null,
              )
            }
          />
          loop
        </label>
      )}
      {e?.loop?.open && (
        <div className="in-loop" data-testid={`openloop-${o}`}>
          <span>Unlimited loop</span>
        </div>
      )}
      {e?.loop && !e.loop.open && (
        <div className="in-loop">
          <span>cap</span>
          <input
            type="number"
            min={1}
            max={20}
            value={e.loop.cap ?? 3}
            data-testid={`loopcap-${o}`}
            onChange={(ev) => wf.setLoop(name, id, o, { ...e.loop!, cap: Number(ev.target.value) })}
          />
          <span>on cap</span>
          <select
            value={e.loop.onCap ?? ""}
            data-testid={`looponcap-${o}`}
            onChange={(ev) => wf.setLoop(name, id, o, { ...e.loop!, onCap: ev.target.value })}
          >
            {ids.map((n) => (
              <option key={n} value={n}>
                {f.nodes[n].title}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

function CommaInput({
  value,
  onCommit,
  testid,
  label,
}: {
  value: string[];
  onCommit: (v: string[]) => void;
  testid: string;
  label: string;
}) {
  const [v, setV] = useState(value.join(", "));
  useEffect(() => setV(value.join(", ")), [value.join("|")]); // eslint-disable-line
  const commit = () => {
    const list = v
      .split(",")
      .map((x) => x.trim().replace(/\s+/g, "_"))
      .filter(Boolean);
    if (list.length) onCommit([...new Set(list)]);
  };
  return (
    <input
      value={v}
      data-testid={testid}
      aria-label={label}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
      }}
    />
  );
}

export function Inspector({ doc, problems }: { doc: Doc; problems: Problem[] }) {
  const f = doc.good;
  const name = doc.name;
  const sel = useSelRef();
  const ro = !!doc.err;
  const set = (id: string, p: Partial<NodeF>) => wf.patchNode(name, id, p);
  if (sel?.t === "trigger" || !sel) {
    const t = f.trigger;
    return (
      <div className="insp" data-testid="inspector" data-for={sel ? "trigger" : "workflow"}>
        <h4>
          {sel ? "Trigger" : "Workflow"}
          <small>{sel ? "entry node" : `${name}.json`}</small>
        </h4>
        <p className="mut">{STEP_HELP.trigger.description}</p>
        <Row label="Starts from">
          <select
            data-testid="trig-kind"
            value={t.kind}
            disabled={ro}
            onChange={(e) => wf.setTrigger(name, { kind: e.target.value as WfFile["trigger"]["kind"] })}
          >
            <option value="manual">manual</option>
            <option value="github">GitHub issues</option>
            <option value="list">a typed list</option>
            <option value="none">No source</option>
            <option value="linear">a Linear project</option>
            <option value="ticket">a Linear ticket</option>
            <option value="schedule">a schedule</option>
            <option value="webhook">a webhook</option>
            <option value="queue">a queue</option>
          </select>
        </Row>
        {t.kind === "linear" && (
          <Row label="Linear project">
            <input value={t.source ?? ""} data-testid="trig-source" onChange={(e) => wf.setTrigger(name, { source: e.target.value })} />
          </Row>
        )}
        {t.kind === "ticket" && (
          <Row label="Linear ticket">
            <input
              value={t.source ?? "linear"}
              data-testid="trig-source"
              onChange={(e) => wf.setTrigger(name, { source: e.target.value })}
            />
          </Row>
        )}
        {t.kind === "schedule" && (
          <Row label="Cron">
            <input value={t.cron ?? "0 2 * * *"} data-testid="trig-cron" onChange={(e) => wf.setTrigger(name, { cron: e.target.value })} />
          </Row>
        )}
        {t.kind === "webhook" && (
          <Row label="Path">
            <input
              value={t.source ?? "alerts"}
              data-testid="trig-source"
              onChange={(e) => wf.setTrigger(name, { source: e.target.value })}
            />
          </Row>
        )}
        <Row label="Into state">
          <input value={t.into ?? ""} onChange={(e) => wf.setTrigger(name, { into: e.target.value })} />
        </Row>
        <p className="mut">The text you type when you start the run is stored as <code>input</code>. Use {"{{input}}"} in a step's instructions to pass it in.</p>
        <Row label="Start at">
          <select value={f.start} data-testid="start-sel" disabled={ro} onChange={(e) => wf.setStart(name, e.target.value)}>
            {Object.keys(f.nodes).map((n) => (
              <option key={n} value={n}>
                {f.nodes[n].title}
              </option>
            ))}
          </select>
        </Row>
        <p className="mut">Choose the first step the trigger starts.</p>
      </div>
    );
  }
  if (sel.t === "edge") {
    const e = f.edges[Number(sel.id)] as EdgeF | undefined;
    if (!e)
      return (
        <div className="insp">
          <h4>Arrow</h4>
        </div>
      );
    return (
      <div className="insp" data-testid="inspector" data-for="edge">
        <h4>
          Arrow
          <small>
            {e.from}.{e.on}
          </small>
        </h4>
        <OutRow name={name} f={f} id={e.from} o={e.on} />
      </div>
    );
  }
  const id = sel.id;
  const n = f.nodes[id];
  if (!n)
    return (
      <div className="insp">
        <h4>Step</h4>
      </div>
    );
  const mine = problems.filter((p) => p.node === id);
  return (
    <div className="insp" data-testid="inspector" data-for="node" data-node={id}>
      <h4>
        {n.title}
        <small>
          {n.kind === "fanout" ? "For each ticket" : n.kind} · {id}
        </small>
      </h4>
      <div className="step-help mut" data-testid="step-help"><div>{STEP_HELP[n.kind].description}</div>{outcomesOf(n).map((outcome) => <div key={outcome}><b>{outcome}:</b> {outcomeHelp(n.kind, outcome)}</div>)}</div>
      {mine.length > 0 && (
        <ul className="in-probs" data-testid="insp-problems">
          {mine.map((p) => (
            <li key={p.id} className={p.sev}>
              {p.msg}
            </li>
          ))}
        </ul>
      )}
      <Row label="Title">
        <input
          value={n.title}
          data-testid="insp-title"
          disabled={ro}
          onChange={(e) => set(id, { title: e.target.value })}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </Row>
      {n.kind === "gate" && n.tp === "choose" && <Row label="Choices"><CommaInput value={outcomesOf(n)} testid="insp-choices" label="Choices (comma separated)" onCommit={(v) => wf.setOutcomes(name, id, v)} /></Row>}
      {n.kind !== "end" && !(n.kind === "gate" && n.tp === "choose") && (
        <Row label={n.kind === "gate" && n.tp === "choose" ? "Choices" : "Outcomes"}>
          <CommaInput
            value={outcomesOf(n)}
            testid="insp-outcomes"
            label="Outcomes (comma separated)"
            onCommit={(v) => wf.setOutcomes(name, id, v)}
          />
        </Row>
      )}
      {(n.kind === "agent" || n.kind === "review") && (
        <>
          <Row label="Harness">
            <select
              value={(n.kind === "review" ? n.reviewer?.harness : n.harness) ?? "claude"}
              data-testid="insp-harness"
              onChange={(e) =>
                n.kind === "review"
                  ? set(id, { reviewer: { ...n.reviewer!, type: "agent", harness: e.target.value, model: MODELS[e.target.value][0] } })
                  : set(id, { harness: e.target.value, model: MODELS[e.target.value][0] })
              }
            >
              {HARNESS.map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </Row>
          <Row label="Model">
            <select
              value={(n.kind === "review" ? n.reviewer?.model : n.model) ?? "sonnet"}
              data-testid="insp-model"
              onChange={(e) =>
                n.kind === "review" ? set(id, { reviewer: { ...n.reviewer!, model: e.target.value } }) : set(id, { model: e.target.value })
              }
            >
              {MODELS[(n.kind === "review" ? n.reviewer?.harness : n.harness) ?? "claude"].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Row>
        </>
      )}
      {n.kind === "agent" && (
        <>
          <Row label="Permissions">
            <select value={n.perm ?? "safe"} data-testid="insp-perm" onChange={(e) => set(id, { perm: e.target.value as NodeF["perm"] })}>
              <option value="safe">safe (read only)</option>
              <option value="auto">auto (ask by rule)</option>
              <option value="manual">manual (ask each time)</option>
            </select>
          </Row>
          <Row label="Stays open">
            <span className="ck">
              <input
                type="checkbox"
                data-testid="insp-open"
                checked={!!n.stayOpen}
                onChange={(e) => set(id, { stayOpen: e.target.checked || undefined })}
              />
              Shared chat
            </span>
          </Row>
          <Row label="Prompt">
            <textarea
              value={n.prompt ?? ""}
              rows={4}
              data-testid="insp-prompt"
              onChange={(e) => set(id, { prompt: e.target.value })}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </Row>
          <div className="in-chips">
            {Object.keys(f.state ?? {}).map((k) => (
              <button
                key={k}
                className="chip"
                onClick={() => set(id, { prompt: `${n.prompt ?? ""} {{${k}}}` })}
              >{`{{${k}}}`}</button>
            ))}
          </div>
        </>
      )}
      {n.kind === "fanout" && <>
        <Row label="First repeated step"><select aria-label="First repeated step" value={n.body?.entry ?? ""} onChange={(e) => set(id, { body: e.target.value ? { ...n.body, entry: e.target.value } : undefined })}><option value="">Select a step</option>{Object.entries(f.nodes).filter(([key]) => key !== id).map(([key, item]) => <option key={key} value={key}>{item.title}</option>)}</select></Row>
        <Row label="Concurrency"><input aria-label="Concurrency" type="number" min={1} max={10} value={n.concurrency ?? 1} onChange={(e) => set(id, { concurrency: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} /></Row>
      </>}
      {n.kind === "gate" && (
        <>
          <Row label="Gate type"><select aria-label="Gate type" value={n.tp ?? "approve"} onChange={(e) => { const type = e.target.value; set(id, { tp: type, ask: { ...(n.ask ?? { text: "" }), kind: type } }); if (type === "approve") wf.setOutcomes(name, id, ["approved", "rejected"]); else if (type === "choose") wf.setOutcomes(name, id, ["choice_1", "choice_2"]); }}>{["approve", "choose", "ask", "review", "handoff", "answer"].map((v) => <option key={v}>{v}</option>)}</select></Row>
          <Row label="Ask">
            <input
              value={n.ask?.text ?? ""}
              onChange={(e) => set(id, { ask: { ...(n.ask ?? { kind: "approve", text: "" }), text: e.target.value } })}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </Row>
          <Row label="Who can approve">
            <select
              value={n.approve?.by ?? "you"}
              data-testid="insp-approver"
              onChange={(e) => set(id, { approve: { by: e.target.value, destructive: n.approve?.destructive } })}
            >
              <option value="you">You (the owner)</option>
              {RULES.map((r) => (
                <option key={r} value={r}>
                  {r.replace("rule:", "Rule ")}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Destructive">
            <span className="ck">
              <input
                type="checkbox"
                data-testid="insp-destructive"
                checked={!!n.approve?.destructive}
                onChange={(e) => set(id, { approve: { by: n.approve?.by ?? "you", destructive: e.target.checked } })}
              />
              Manual approval required
            </span>
          </Row>
          <Row label="Timeout">
            <span className="ck">
              <input
                type="checkbox"
                data-testid="insp-timeout"
                checked={!!n.timeout}
                onChange={(e) => {
                  if (e.target.checked) {
                    set(id, { timeout: { after: "10m", outcome: "timeout" } });
                    wf.setOutcomes(name, id, [...new Set([...outcomesOf(n), "timeout"])]);
                  } else {
                    set(id, { timeout: undefined });
                    wf.setOutcomes(
                      name,
                      id,
                      outcomesOf(n).filter((o) => o !== "timeout"),
                    );
                  }
                }}
              />
              {n.timeout && (
                <input
                  className="short"
                  value={n.timeout.after}
                  onChange={(e) => set(id, { timeout: { ...n.timeout!, after: e.target.value } })}
                  onKeyDown={(e) => e.stopPropagation()}
                />
              )}
              {n.timeout ? "then the timeout edge" : "optional timeout edge"}
            </span>
          </Row>
        </>
      )}
      {n.kind !== "end" && (
        <section>
          <h5>Arrows</h5>
          {outcomesOf(n).map((o) => (
            <OutRow key={o} name={name} f={f} id={id} o={o} />
          ))}
        </section>
      )}
      <div className="in-foot">
        <button className="btn sm danger" data-testid="insp-delete" onClick={() => wf.removeNode(name, id)}>
          Delete step
        </button>
        <select aria-label="Kind" disabled value={n.kind}>
          {KINDS.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </div>
    </div>
  );
}
import { useWf } from "./store";
function useSelRef() {
  return useWf().sel;
}
