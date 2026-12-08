import { useEffect, useId, useRef, useState } from "react";
import { nextApi, type FolderResults } from "../api/engine";

const RECENT_KEY = "mast-next-recent-folders";
function recentFolders(): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string").slice(0, 20) : []; } catch { return []; }
}
export function rememberFolder(path: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([path, ...recentFolders().filter((entry) => entry !== path)].slice(0, 20))); } catch { /* optional history */ }
}
export function FolderInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [results, setResults] = useState<FolderResults>({ suggestions: [], exists: null });
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const [revision, setRevision] = useState(0);
  const listId = useId();
  const sequence = useRef(0);
  useEffect(() => {
    const id = ++sequence.current;
    if (!value.trim()) { setResults({ suggestions: [], exists: null }); return; }
    const timer = window.setTimeout(() => {
      void nextApi.searchFolders(value, recentFolders()).then((result) => { if (id === sequence.current) { setResults(result); setSelected(0); } }, () => { if (id === sequence.current) setResults({ suggestions: [], exists: null }); });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [value, revision]);
  const choose = (index: number, descend: boolean) => {
    const item = results.suggestions[index];
    if (!item) return;
    rememberFolder(item.path);
    onChange(descend ? `${item.path.replace(/\/$/, "")}/` : item.path);
    setOpen(descend);
    setRevision((previous) => previous + 1);
  };
  return <div className="folder-input">
    <label>Project folder <input role="combobox" aria-autocomplete="list" aria-expanded={open && results.suggestions.length > 0} aria-controls={listId} aria-activedescendant={open && results.suggestions[selected] ? `${listId}-${selected}` : undefined} value={value} placeholder="/path/to/project" onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)} onChange={(event) => { setResults({ suggestions: [], exists: null }); onChange(event.target.value); setOpen(true); }} onKeyDown={(event) => {
      if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
      else if (event.key === "ArrowDown" && results.suggestions.length) { event.preventDefault(); setOpen(true); setSelected((previous) => Math.min(previous + 1, results.suggestions.length - 1)); }
      else if (event.key === "ArrowUp" && results.suggestions.length) { event.preventDefault(); setOpen(true); setSelected((previous) => Math.max(previous - 1, 0)); }
      else if (event.key === "Tab" && open && results.suggestions[selected]) { event.preventDefault(); choose(selected, true); }
      else if (event.key === "Enter" && open && results.suggestions[selected]) { event.preventDefault(); choose(selected, false); }
    }} /></label>
    {value.trim() && results.exists === false && <small role="status">Folder doesn't exist.</small>}
    {open && results.suggestions.length > 0 && <ul id={listId} role="listbox" className="folder-suggestions">{results.suggestions.map((item, index) => <li id={`${listId}-${index}`} role="option" aria-selected={selected === index} key={item.path} onMouseEnter={() => setSelected(index)} onMouseDown={(event) => { event.preventDefault(); choose(index, false); }}><b>{item.name}</b> <small>{item.displayPath}</small>{item.git && <small> git</small>}</li>)}</ul>}
  </div>;
}
