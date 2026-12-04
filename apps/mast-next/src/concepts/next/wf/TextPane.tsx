import { useEffect, useRef, useState } from "react";
import { wf, useWf, type Doc } from "./store";

/** The JSON file next to the canvas. Edit either side; the other follows. The layout sidecar holds positions. */
export function TextPane({ doc }: { doc: Doc }) {
  const { sel, textTab } = useWf();
  const [draft, setDraft] = useState(doc.text);
  const ta = useRef<HTMLTextAreaElement>(null);
  const pushed = useRef(doc.text);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (doc.text !== pushed.current) {
      pushed.current = doc.text;
      setDraft(doc.text);
    }
  }, [doc.text]);
  useEffect(() => {
    pushed.current = doc.text;
    setDraft(doc.text);
  }, [doc.name]); // eslint-disable-line
  // canvas selection → highlight the node's range in the text
  useEffect(() => {
    const el = ta.current;
    if (!el || sel?.t !== "node" || textTab !== "file" || document.activeElement === el) return;
    const i = doc.text.indexOf(`\n    "${sel.id}": {`);
    if (i < 0) return;
    const start = i + 1;
    let end = doc.text.indexOf('\n    "', start + 6);
    if (end < 0) end = doc.text.indexOf("\n  }", start);
    el.setSelectionRange(start, end < 0 ? start : end);
    el.scrollTop = Math.max(0, doc.text.slice(0, start).split("\n").length * 15.5 - 60);
  }, [sel?.id, sel?.t, textTab]); // eslint-disable-line
  const onChange = (v: string) => {
    setDraft(v);
    pushed.current = v;
    if (t.current) clearTimeout(t.current);
    t.current = setTimeout(() => wf.setText(doc.name, v), 200);
  };
  // text cursor → select the node it is in
  const onCursor = () => {
    const el = ta.current;
    if (!el) return;
    const before = doc.text.slice(0, el.selectionStart);
    const ms = [...before.matchAll(/^ {4}"([^"]+)": \{/gm)];
    const m = ms[ms.length - 1];
    if (m && m[1] in doc.good.nodes && before.indexOf('"edges"') < 0) wf.select({ t: "node", id: m[1] });
  };
  const layout = JSON.stringify(doc.layout, null, 2);
  return (
    <div className="tp" data-testid="text-pane">
      <div className="tp-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={textTab === "file"}
          className={textTab === "file" ? "on" : ""}
          data-testid="tp-file"
          onClick={() => wf.textTab("file")}
        >
          {doc.name}.json
        </button>
        <button
          role="tab"
          aria-selected={textTab === "layout"}
          className={textTab === "layout" ? "on" : ""}
          data-testid="tp-layout"
          onClick={() => wf.textTab("layout")}
        >
          {doc.name}.layout.json
        </button>
        <span className="grow" />
        <small>.mast/workflows/</small>
      </div>
      {doc.err && (
        <div className="tp-err" role="alert" data-testid="text-error">
          Text has an error at line {doc.err.line}: {doc.err.msg}. The canvas keeps the last good graph and is read-only until this is
          fixed.
        </div>
      )}
      {textTab === "file" ? (
        <textarea
          ref={ta}
          className="tp-ta"
          spellCheck={false}
          data-testid="wf-text"
          value={draft}
          aria-label={`${doc.name}.json`}
          onChange={(e) => onChange(e.target.value)}
          onClick={onCursor}
          onKeyUp={(e) => {
            if (e.key.startsWith("Arrow")) onCursor();
          }}
          onKeyDown={(e) => e.stopPropagation()}
        />
      ) : (
        <textarea className="tp-ta" readOnly spellCheck={false} data-testid="wf-layout" value={layout} aria-label="layout sidecar" />
      )}
    </div>
  );
}
