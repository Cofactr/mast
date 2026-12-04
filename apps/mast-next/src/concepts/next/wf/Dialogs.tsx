import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../../ui";
import { PRESETS } from "./schema";
import { useWf, wf } from "./store";

/** "New workflow": pick a preset (copied into the project, so it stays editable) or start blank. */
export function NewWorkflowDialog() {
  const { dialog, docs } = useWf();
  const [name, setName] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (dialog.open) {
      setName("");
      ref.current?.focus();
    }
  }, [dialog.open]);
  if (!dialog.open) return null;
  return (
    <div
      className={`nw-back${dialog.highlight ? " chap" : ""}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) wf.dialog(false);
      }}
    >
      <div
        className="nw"
        ref={ref}
        role="dialog"
        aria-label="New workflow"
        data-testid="new-dialog"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            wf.dialog(false);
          }
        }}
      >
        <header>
          <b>New workflow</b>
          <span className="mut">
            Each template is copied into <code>.mast/workflows/</code>, so you can edit your copy.
          </span>
          <span className="grow" />
          <button className="mn-ib" aria-label="Close" onClick={() => wf.dialog(false)}>
            <Icon n="x" />
          </button>
        </header>
        <label className="nw-name">
          File name{" "}
          <input
            value={name}
            placeholder="(template name)"
            data-testid="new-name"
            onChange={(e) => setName(e.target.value.replace(/[^a-z0-9-]/gi, "-").toLowerCase())}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <code>.json</code>
        </label>
        <div className="nw-grid">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              className={`nw-tile${dialog.highlight === p.id ? " hi" : ""}`}
              data-testid={`preset-${p.id}`}
              onClick={() => wf.create(p.id, name || undefined)}
            >
              <b>{p.name}</b>
              <span>{p.blurb}</span>
              <small>
                {Object.keys(p.file.nodes).length} steps · starts{" "}
                {(
                  {
                    ticket: "from a Linear ticket",
                    linear: "from a Linear project",
                    webhook: "from a webhook",
                    queue: "from a queue",
                    manual: "by hand",
                    schedule: "on a schedule",
                  } as Record<string, string>
                )[p.file.trigger.kind] ?? p.file.trigger.kind}
                {p.id !== "blank" && p.file.name in docs ? " · your copy gets a new name" : ""}
              </small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export interface Cmd {
  id: string;
  label: string;
  hint?: string;
  /** Listed only when something is typed. */
  hidden?: boolean;
  run: () => void;
}
/** ⌘K command palette. */
export function Palette({ cmds, onClose, initial = "" }: { cmds: Cmd[]; onClose: () => void; initial?: string }) {
  const [q, setQ] = useState(initial);
  const [i, setI] = useState(0);
  const list = useMemo(
    () => cmds.filter((c) => (q || !c.hidden) && (c.label + " " + (c.hint ?? "")).toLowerCase().includes(q.toLowerCase())),
    [cmds, q],
  );
  const go = (c?: Cmd) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div
      className="nw-back top"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pal" role="dialog" aria-label="Command palette" data-testid="palette">
        <input
          autoFocus
          value={q}
          placeholder="Type a command…"
          data-testid="palette-input"
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setI((n) => Math.min(list.length - 1, n + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setI((n) => Math.max(0, n - 1));
            } else if (e.key === "Enter") go(list[i]);
          }}
        />
        <ul>
          {list.map((c, n) => (
            <li key={c.id} className={n === i ? "on" : ""} data-testid={`cmd-${c.id}`} onMouseEnter={() => setI(n)} onClick={() => go(c)}>
              <span>{c.label}</span>
              {c.hint && <small>{c.hint}</small>}
            </li>
          ))}
          {list.length === 0 && <li className="none">No match</li>}
        </ul>
      </div>
    </div>
  );
}
