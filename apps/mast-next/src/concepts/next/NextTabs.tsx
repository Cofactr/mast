import { useEffect, useState } from "react";
import { useEscapeLayer } from "../../escape";
import { Icon } from "../../ui";

export interface NTab {
  id: string;
  title: string;
  icon?: string;
  dot?: "working" | "waiting" | "idle";
  badge?: number;
  pinned?: boolean;
  /** The one replaceable evidence tab: italic title. */
  preview?: boolean;
  fixed?: boolean;
}
const Pin = ({ on }: { on: boolean }) => (
  <svg className="mn-pinic" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M9 4h6l-1 6 3 3v2h-5v5l-1 0v-5H6v-2l3-3z"
      fill={on ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
  </svg>
);

/** Tabs: Map and Inbox are fixed; others can be pinned (kept, no ×) or closed (× or middle-click). Right-click opens the tab menu, with Unpin and Close for a pinned tab. */
export function NextTabs({
  tabs,
  active,
  onPick,
  onClose,
  onTogglePin,
  onNew,
  onRenameChat,
}: {
  tabs: NTab[];
  active: string;
  onPick: (id: string, viaKeyboard?: boolean) => void;
  onClose: (id: string) => void;
  onTogglePin: (id: string) => void;
  onNew?: () => void;
  onRenameChat?: (id: string, name: string) => Promise<void>;
}) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [all, setAll] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const [renameError, setRenameError] = useState("");
  useEffect(() => {
    if (!all) return;
    const f = () => setAll(false);
    window.addEventListener("mousedown", f);
    return () => window.removeEventListener("mousedown", f);
  }, [all]);
  useEffect(() => {
    if (!menu) return;
    const f = () => { setMenu(null); setRename(null); };
    window.addEventListener("mousedown", f);
    return () => window.removeEventListener("mousedown", f);
  }, [menu]);
  useEscapeLayer(() => setAll(false), all);
  useEscapeLayer(() => setMenu(null), menu !== null);
  const mt = menu ? tabs.find((t) => t.id === menu.id) : undefined;
  /** Arrow keys, Home and End move between tabs; Delete closes a tab and P pins or unpins it. */
  const onTabKey = (e: React.KeyboardEvent, t: NTab) => {
    const i = tabs.findIndex((x) => x.id === t.id);
    const go = (n: number) => {
      const next = tabs[(n + tabs.length) % tabs.length];
      onPick(next.id, true);
      document.getElementById(`tabbtn-${next.id}`)?.focus();
    };
    if (e.key === "ArrowRight") go(i + 1);
    else if (e.key === "ArrowLeft") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(tabs.length - 1);
    else if ((e.key === "Delete" || e.key === "Backspace") && !t.fixed) onClose(t.id);
    else if ((e.key === "p" || e.key === "P") && !t.fixed) onTogglePin(t.id);
    else return;
    e.preventDefault();
  };
  return (
    <nav className="cc-tabs mn-tabs" id="tabs" aria-label="Tabs" data-testid="tabs">
      <div role="tablist" aria-label="Open tabs" style={{ display: "contents" }}>
        {tabs.map((t) => (
          <div
            key={t.id}
            role="presentation"
            className={`cc-tab mn-tab${active === t.id ? " on" : ""}${t.pinned ? " mn-pinned" : ""}${t.preview ? " mn-preview" : ""}${t.fixed ? " mn-fixed" : ""}`}
            data-testid={`tab-${t.id}`}
            data-pinned={!!t.pinned}
            onContextMenu={(e) => {
              if (t.fixed) return;
              e.preventDefault();
              setMenu({ id: t.id, x: e.clientX, y: e.clientY });
            }}
            onAuxClick={(e) => {
              if (e.button === 1 && !t.fixed) {
                e.preventDefault();
                onClose(t.id);
              }
            }}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
          >
            <button
              className="cc-tabb"
              role="tab"
              id={`tabbtn-${t.id}`}
              aria-selected={active === t.id}
              aria-controls={active === t.id ? (t.id === "map" ? "tabpanel-map" : "tabpanel") : undefined}
              aria-keyshortcuts={t.fixed ? undefined : "Delete P"}
              tabIndex={active === t.id ? 0 : -1}
              title={
                t.pinned ? `${t.title} · pinned. P unpins it; right-click for Unpin or Close` : t.fixed ? t.title : `${t.title} · P pins it`
              }
              onClick={() => onPick(t.id)}
              onKeyDown={(e) => onTabKey(e, t)}
            >
              {t.dot ? (
                <i className={`mn-sd mn-sd-${t.dot}`} data-testid={`dot-${t.id}`} data-dot={t.dot} />
              ) : t.icon ? (
                <Icon n={t.icon} />
              ) : null}
              <span>{t.title}</span>
              {t.badge ? <em>{t.badge}</em> : null}
            </button>
            {!t.fixed && (
              <button
                className={`mn-pin${t.pinned ? " on" : ""}`}
                aria-hidden="true"
                tabIndex={-1}
                title={t.pinned ? "Unpin tab" : "Pin tab"}
                data-testid={`pin-${t.id}`}
                onClick={() => onTogglePin(t.id)}
              >
                <Pin on={!!t.pinned} />
              </button>
            )}
            {!t.fixed && !t.pinned && (
              <button className="cc-x" aria-hidden="true" tabIndex={-1} data-testid={`close-${t.id}`} onClick={() => onClose(t.id)}>
                <Icon n="x" />
              </button>
            )}
          </div>
        ))}
      </div>
      {tabs.length > 6 && (
        <div className="mn-alltabs" onMouseDown={(e) => e.stopPropagation()}>
          <button
            className="mn-newtab"
            data-testid="tabs-all"
            aria-haspopup="menu"
            aria-expanded={all}
            title={`All ${tabs.length} tabs`}
            onClick={() => setAll(!all)}
          >
            {tabs.length}
          </button>
          {all && (
            <ul className="mn-tabmenu mn-alllist" role="menu" data-testid="tabs-all-list">
              {tabs.map((t) => (
                <li key={t.id}>
                  <button
                    role="menuitem"
                    className={active === t.id ? "on" : ""}
                    onClick={() => {
                      onPick(t.id);
                      setAll(false);
                    }}
                  >
                    {t.title}
                    {t.pinned ? " · pinned" : ""}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {onNew && (
        <button
          className="mn-newtab"
          data-testid="tab-new"
          aria-label="New chat, or open a chat, project or workflow"
          title="New chat… (⌘K opens anything). Pinned tabs stay after a reload; the others do not."
          onClick={onNew}
        >
          +
        </button>
      )}
      {menu && mt && (
        <div
          className="mn-tabmenu"
          role="menu"
          data-testid="tab-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {mt.id.startsWith("chat:") && onRenameChat && (rename === null ? <button role="menuitem" data-testid="menu-rename-chat" onClick={() => { setRename(mt.title); setRenameError(""); }}>Rename chat</button> : <form onSubmit={(event) => { event.preventDefault(); const name = rename.trim(); if (!name) return; void onRenameChat(mt.id.slice(5), name).then(() => { setRename(null); setMenu(null); }).catch((error: unknown) => setRenameError((error as Error).message)); }}><input autoFocus aria-label="New chat name" value={rename} onChange={(event) => setRename(event.target.value)} /><button type="submit">Rename</button>{renameError && <span role="alert">{renameError}</span>}</form>)}
          <button
            role="menuitem"
            data-testid="menu-pin"
            onClick={() => {
              onTogglePin(mt.id);
              setMenu(null);
            }}
          >
            {mt.pinned ? "Unpin" : "Pin"} <kbd>P</kbd>
          </button>
          <button
            role="menuitem"
            data-testid="menu-close"
            onClick={() => {
              onClose(mt.id);
              setMenu(null);
            }}
          >
            Close
          </button>
        </div>
      )}
    </nav>
  );
}
