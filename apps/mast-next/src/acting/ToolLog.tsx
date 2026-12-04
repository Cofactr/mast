import { useState } from "react";
import { Icon } from "../ui";
import "./cards.css";

export interface ToolStep {
  label: string;
  output: string;
  failed?: boolean;
}
function Step({ s }: { s: ToolStep }) {
  const [more, setMore] = useState(false);
  const lines = s.output.split("\n");
  const long = lines.length > 3;
  return (
    <div className="mn-tool-step" data-testid="tool-step">
      <code>{s.label}</code>
      {s.output && (
        <pre data-testid="tool-output" className={s.failed ? "mn-dc-worse" : undefined}>
          {(more ? lines : lines.slice(0, 3)).join("\n")}
        </pre>
      )}
      {long && (
        <button className="mn-rich-more" data-testid="tool-more" onClick={() => setMore(!more)}>
          {more ? "Less" : `More (${lines.length - 3} lines)`}
        </button>
      )}
    </div>
  );
}
/** Steps with the same label are one row: "Skill ×7", with the steps inside and any failures marked. */
function Group({ label, steps }: { label: string; steps: ToolStep[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 1) return <Step s={steps[0]} />;
  const failed = steps.filter((s) => s.failed).length;
  return (
    <div className="mn-tool-group" data-testid="tool-group">
      <button className="mn-tool-gh" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon n="chevron" className={open ? "open" : ""} />
        <code>{label}</code> <span>×{steps.length}</span>
        {failed > 0 && <span className="mn-dc-worse"> · {failed} failed</span>}
      </button>
      {open && steps.map((s, i) => <Step key={i} s={s} />)}
    </div>
  );
}
const CAP = 12;
/** The tool steps of one agent turn, folded and grouped by tool; at most 12 rows until you ask for all. */
export function ToolLog({ steps }: { steps: ToolStep[] }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const groups: { label: string; steps: ToolStep[] }[] = [];
  for (const s of steps) {
    const g = groups.find((x) => x.label === s.label);
    if (g) g.steps.push(s);
    else groups.push({ label: s.label, steps: [s] });
  }
  const failed = steps.filter((s) => s.failed).length;
  const shown = all ? groups : groups.slice(0, CAP);
  return (
    <div className={`mn-fold${open ? " open" : ""}`} data-testid="log-fold">
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon n="chevron" />
        Log ({steps.length} step{steps.length > 1 ? "s" : ""}
        {failed > 0 ? `, ${failed} failed` : ""})
      </button>
      {open && shown.map((g) => <Group key={g.label} label={g.label} steps={g.steps} />)}
      {open && groups.length > shown.length && (
        <button className="mn-rich-more" data-testid="tool-show-all" onClick={() => setAll(true)}>
          Show all {groups.length} tools
        </button>
      )}
    </div>
  );
}
