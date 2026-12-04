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
/** The tool steps of one agent turn, folded; each shows the first three lines of its output with More. */
export function ToolLog({ steps }: { steps: ToolStep[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`mn-fold${open ? " open" : ""}`} data-testid="log-fold">
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon n="chevron" />
        Log ({steps.length} step{steps.length > 1 ? "s" : ""})
      </button>
      {open && steps.map((s, i) => <Step key={i} s={s} />)}
    </div>
  );
}
