import { useEffect, useState } from "react";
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

/** Tabs: Map and Inbox are fixed; others can be pinned (kept, no ×) or closed (× or middle-click). Right-click opens the tab menu. */
export function NextTabs({
  tabs,
  active,
  onPick,
  onClose,
  onTogglePin,
  onNew,
}: {
  tabs: NTab[];
  active: string;
  onPick: (id: string) => void;
  onClose: (id: string) => void;
  onTogglePin: (id: string) => void;
  onNew?: () => void;
}) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!all) return;
    const f = () => setAll(false);
    window.addEventListener("mousedown", f);
    window.addEventListener("keydown", f);
    return () => {
      window.removeEventListener("mousedown", f);
      window.removeEventListener("keydown", f);
    };
  }, [all]);
  useEffect(() => {
    if (!menu) return;
    const f = () => setMenu(null);
    window.addEventListener("mousedown", f);
    window.addEventListener("keydown", f);
    return () => {
      window.removeEventListener("mousedown", f);
      window.removeEventListener("keydown", f);
    };
  }, [menu]);
  const mt = menu ? tabs.find((t) => t.id === menu.id) : undefined;
  return (
    <div className="cc-tabs mn-tabs" role="tablist" data-testid="tabs">
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tab"
          aria-selected={active === t.id}
          className={`cc-tab mn-tab${active === t.id ? " on" : ""}${t.pinned ? " mn-pinned" : ""}${t.preview ? " mn-preview" : ""}${t.fixed ? " mn-fixed" : ""}`}
          data-testid={`tab-${t.id}`}
          data-pinned={!!t.pinned}
          onContextMenu={(e) => {
            if (t.fixed) return;
            e.preventDefault();
            setMenu({ id: t.id, x: e.clientX, y: e.clientY });
          }}
          onAuxClick={(e) => {
            if (e.button === 1 && !t.fixed && !t.pinned) {
              e.preventDefault();
              onClose(t.id);
            }
          }}
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
        >
          <button className="cc-tabb" title={t.title} onClick={() => onPick(t.id)}>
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
              aria-label={t.pinned ? `Unpin ${t.title}` : `Pin ${t.title}`}
              aria-pressed={!!t.pinned}
              title={t.pinned ? "Unpin tab" : "Pin tab"}
              data-testid={`pin-${t.id}`}
              onClick={() => onTogglePin(t.id)}
            >
              <Pin on={!!t.pinned} />
            </button>
          )}
          {!t.fixed && !t.pinned && (
            <button className="cc-x" aria-label={`Close ${t.title}`} data-testid={`close-${t.id}`} onClick={() => onClose(t.id)}>
              <Icon n="x" />
            </button>
          )}
        </div>
      ))}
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
          aria-label="Open a chat, project or workflow"
          title="Open… (⌘K)"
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
          <button
            role="menuitem"
            data-testid="menu-pin"
            onClick={() => {
              onTogglePin(mt.id);
              setMenu(null);
            }}
          >
            {mt.pinned ? "Unpin tab" : "Pin tab"}
          </button>
          <button
            role="menuitem"
            data-testid="menu-close"
            disabled={mt.pinned}
            title={mt.pinned ? "Unpin it first" : undefined}
            onClick={() => {
              onClose(mt.id);
              setMenu(null);
            }}
          >
            Close tab
          </button>
        </div>
      )}
    </div>
  );
}
