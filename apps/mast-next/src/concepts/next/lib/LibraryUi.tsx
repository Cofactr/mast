import { useEffect } from "react";
import { getWf, useWf } from "../wf/store";
import { PROJECTS } from "../proj/sim";
import { editView, WorkflowViews } from "../proj/Setup";
import { tabs } from "../tabs";
import {
  baseOf,
  changesOf,
  diffWords,
  ensureLibDoc,
  fireTrigger,
  lib,
  libDocName,
  libOf,
  LIBS,
  projectLabel,
  saveVersion,
  setTrigger,
  SOURCES,
  SPACE_NAME,
  SPACE_RULES,
  startRun,
  upgradeProject,
  usedBy,
  type Space,
} from "./library";

/** The workflows page of a space: shared rules, one plain line per workflow, triggers, and what is running now. */
export function LibraryPage({ space }: { space: Space }) {
  const L = lib.use();
  const rows = LIBS.filter((l) => l.space === space);
  const trig = L.triggers.filter((t) => rows.some((r) => r.id === t.wf));
  const runs = L.runs.filter((r) => rows.some((x) => x.id === r.wf));
  useEffect(() => {
    if (!L.toast) return;
    const t = setTimeout(() => lib.clearToast(), 4500);
    return () => clearTimeout(t);
  }, [L.toast]);
  return (
    <div className="nx-lib" data-testid="library-page" data-space={space}>
      <header className="nx-libh">
        <h2>{SPACE_NAME[space]} workflows</h2>
        <span className="grow" />
        <button className="btn sm primary" data-testid="lib-new" onClick={() => lib.setDialog({ open: true })}>
          New…
        </button>
      </header>
      {L.toast && (
        <p className="nx-libtoast" role="status" data-testid="lib-toast">
          {L.toast}
        </p>
      )}
      <section className="nx-libs" data-testid="space-rules">
        <h4>Rules for everything in this space</h4>
        <ul>
          {SPACE_RULES[space].map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </section>
      <section className="nx-libs">
        <h4>Workflows</h4>
        <table className="nx-libt">
          <tbody>
            {rows.map((r) => {
              const used = usedBy(r.id);
              return (
                <tr
                  key={r.id}
                  data-testid={`lib-row-${r.id}`}
                  tabIndex={0}
                  onClick={() => {
                    tabs.open(`wf:${ensureLibDoc(r.id)}`);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") tabs.open(`wf:${ensureLibDoc(r.id)}`);
                  }}
                  title={r.skills.length ? `Skills: ${r.skills.join(", ")}` : "No skills"}
                >
                  <th>{r.name}</th>
                  <td>starts from {r.from}</td>
                  <td data-testid={`lib-version-${r.id}`}>v{L.latest[r.id]}</td>
                  <td data-testid={`lib-used-${r.id}`}>
                    {used.length === 0 ? "not used yet" : `used by ${used.length} project${used.length === 1 ? "" : "s"}`}
                  </td>
                  <td>changed {r.changed}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <section className="nx-libs" data-testid="lib-triggers">
        <h4>Triggers</h4>
        {trig.length === 0 ? (
          <p className="mut">No triggers in this space.</p>
        ) : (
          <ul className="nx-trigs">
            {trig.map((t) => (
              <li key={t.id} data-testid={`trigger-${t.id}`} data-on={t.on}>
                <span>{t.text}</span>
                <span className="grow" />
                <button className="nx-tryit" data-testid={`trigger-try-${t.id}`} onClick={() => fireTrigger(t.id)}>
                  Try it
                </button>
                <button
                  role="switch"
                  aria-checked={t.on}
                  className={`nx-switch${t.on ? " on" : ""}`}
                  data-testid={`trigger-switch-${t.id}`}
                  aria-label={`${t.on ? "Turn off" : "Turn on"}: ${t.text}`}
                  onClick={() => setTrigger(t.id, !t.on)}
                >
                  <i />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {runs.length > 0 && (
        <section className="nx-libs" data-testid="lib-runs">
          <h4>Running now</h4>
          <ul className="nx-trigs">
            {runs.map((r) => (
              <li key={r.id} data-testid={`run-${r.id}`}>
                <b>{libOf(r.wf).name}</b>
                <span>{r.title}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** "From what?": pick what starts the work; the matching workflow is suggested, and you can change it. */
export function NewWorkDialog() {
  const L = lib.use();
  const d = L.dialog;
  if (!d.open) return null;
  const northwind = LIBS.filter((l) => l.space === "northwind");
  return (
    <div className="nw-back top" onMouseDown={() => lib.setDialog({ open: false })}>
      <div className="nw nw-work" role="dialog" aria-label="New work" data-testid="nw-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h3>From what?</h3>
        <div className="nw-src" role="radiogroup" aria-label="From what?">
          {SOURCES.map((s) => (
            <label key={s.id} className={d.source === s.id ? "on" : ""}>
              <input
                type="radio"
                name="nwsrc"
                checked={d.source === s.id}
                data-testid={`nw-src-${s.id}`}
                onChange={() => lib.setDialog({ source: s.id, wf: s.wf, title: s.title })}
              />
              {s.label}
            </label>
          ))}
        </div>
        <label className="nw-f">
          Workflow
          <select data-testid="nw-wf" value={d.wf} onChange={(e) => lib.setDialog({ wf: e.target.value })}>
            {northwind.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.id === SOURCES.find((s) => s.id === d.source)?.wf ? " (suggested)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="nw-f">
          {d.source === "question" ? "Question" : "Title"}
          <input data-testid="nw-title" value={d.title} onChange={(e) => lib.setDialog({ title: e.target.value })} />
        </label>
        <div className="nw-b">
          <button className="btn sm" onClick={() => lib.setDialog({ open: false })}>
            Cancel
          </button>
          <button
            className="btn sm primary"
            data-testid="nw-start"
            onClick={() => {
              startRun(d.wf, d.title);
              lib.setDialog({ open: false });
            }}
          >
            Start
          </button>
        </div>
      </div>
    </div>
  );
}

/** In a project's header: which version of the workflow it is on, its own changes, and an upgrade when a newer version exists. */
export function VersionLine({ pid }: { pid: string }) {
  const L = lib.use();
  useWf();
  const l = L.links[pid];
  if (!l) return null;
  const ch = changesOf(pid);
  const newer = L.latest[l.wf] > l.v;
  const [open, setOpen] = [L.upgrade === `changes:${pid}`, (v: boolean) => lib.setUpgrade(v ? `changes:${pid}` : null)];
  return (
    <span className="pj-ver" data-testid="proj-ver">
      <button
        className="pj-verb"
        data-testid="proj-version"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title="What is different from the workflow"
      >
        {projectLabel(pid)} v{l.v}
        {ch.length ? ` · ${ch.length} change${ch.length === 1 ? "" : "s"}` : ""}
      </button>
      {newer && (
        <>
          <span className="pj-vnew" data-testid="proj-newer">
            v{L.latest[l.wf]} available
          </span>
          <button className="pj-verb" data-testid="proj-upgrade" onClick={() => lib.setUpgrade(`up:${pid}`)}>
            Upgrade
          </button>
        </>
      )}
    </span>
  );
}
export function ProjectPrompts({ pid }: { pid: string }) {
  const L = lib.use();
  useWf();
  const l = L.links[pid];
  if (!l) return null;
  const ch = changesOf(pid);
  const to = L.latest[l.wf];
  return (
    <>
      {L.upgrade === `changes:${pid}` && (
        <div className="pj-pop" data-testid="proj-changes">
          <b>
            {projectLabel(pid)} v{l.v}
          </b>
          {ch.length === 0 ? (
            <p>No changes. This project follows the workflow exactly.</p>
          ) : (
            <ul>
              {ch.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          )}
          <button className="btn sm" onClick={() => lib.setUpgrade(null)}>
            Close
          </button>
        </div>
      )}
      {L.upgrade === `up:${pid}` && to > l.v && (
        <div className="pj-pop" role="dialog" aria-label="Upgrade" data-testid="upgrade-prompt">
          <b>
            Upgrade to {projectLabel(pid)} v{to}?
          </b>
          <ul>
            {diffWords(baseOf(pid), L.files[l.wf][to]).map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <p className="mut">
            {ch.length ? `Your ${ch.length} change${ch.length === 1 ? " is" : "s are"} kept. ` : ""}Work already running keeps the steps it
            has passed.
          </p>
          <div className="pj-popb">
            <button className="btn sm primary" data-testid="upgrade-confirm" onClick={() => upgradeProject(pid)}>
              Upgrade
            </button>
            <button className="btn sm" onClick={() => lib.setUpgrade(null)}>
              Not now
            </button>
          </div>
        </div>
      )}
      {L.prompt === pid && (
        <div className="pj-pop" role="dialog" aria-label="Save change" data-testid="save-prompt">
          <b>You changed this project’s workflow.</b>
          <ul>
            {ch.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <p className="mut">
            Keep it for this project only, or save it as the next version of {projectLabel(pid)} for every project that uses it.
          </p>
          <div className="pj-popb">
            <button className="btn sm primary" data-testid="save-project" onClick={() => lib.setPrompt(null)}>
              Just this project
            </button>
            <button
              className="btn sm"
              data-testid="save-workflow"
              onClick={() => {
                const doc = getWf().docs[PROJECTS[pid].doc]?.good;
                if (doc) saveVersion(l.wf, doc, false, pid);
              }}
            >
              Save to the workflow
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Above a library workflow's editor: unsaved changes can be saved as the next version, for new work only or for running projects too. */
export function LibBanner({ id }: { id: string }) {
  const L = lib.use();
  const W = useWf();
  const doc = W.docs[libDocName(id)]?.good;
  const base = L.files[id]?.[L.latest[id]];
  const ch = doc && base ? diffWords(base, doc) : [];
  const n = Object.values(L.links).filter((x) => x.wf === id).length;
  return (
    <div className="nx-libbar" data-testid="lib-banner">
      <b>{libOf(id).label}</b>
      <span className="mut">
        v{L.latest[id]} · {libOf(id).skills.length ? `skills: ${libOf(id).skills.join(", ")}` : "no skills"}
      </span>
      <span className="grow" />
      {ch.length > 0 && (
        <>
          <span className="mut" data-testid="lib-unsaved">
            {ch.length} unsaved change{ch.length === 1 ? "" : "s"}
          </span>
          <button className="btn sm primary" data-testid="lib-save" onClick={() => lib.setSavePrompt(id)}>
            Save as v{L.latest[id] + 1}
          </button>
        </>
      )}
      {L.savePrompt === id && (
        <div className="pj-pop lib-savepop" role="dialog" aria-label="Apply to" data-testid="lib-save-prompt">
          <b>Apply to</b>
          <ul>
            {ch.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="pj-popb">
            <button className="btn sm primary" data-testid="save-new-only" onClick={() => saveVersion(id, doc!, false)}>
              New work only
            </button>
            {n > 0 && (
              <button className="btn sm" data-testid="save-also-upgrade" onClick={() => saveVersion(id, doc!, true)}>
                Also upgrade {n} running project{n === 1 ? "" : "s"}
              </button>
            )}
            <button className="btn sm" onClick={() => lib.setSavePrompt(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A library workflow in any of its four views, remembering the last one used. */
export function LibEditorViews({ name }: { name: string }) {
  const v = editView.use();
  return <WorkflowViews name={name} view={v} onView={() => {}} />;
}
