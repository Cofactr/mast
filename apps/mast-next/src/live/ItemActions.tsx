import { useEffect, useRef, useState } from "react";
import { useActions } from "../api/actions";
import { useBridge } from "../api/bridge";
import { useEscapeLayer } from "../escape";
import { ReadOnlyHint, RunLine, useRun, useTwoPress } from "./act";
import { startChat } from "./StartChat";
import "./act.css";

const DONE = /done|complete|merged|closed|shipped|cancel/i;
type Mode = "menu" | "rename" | "child";

/**
 * The actions menu of an item, a project or a chat: start a chat, mark done or active, add a child, rename, archive the chat. It opens
 * in read-only too, with one line saying why nothing can be changed. Destructive actions take two presses.
 */
export function ItemActions({
  itemId,
  projectId,
  chatId,
  label,
}: {
  itemId?: string;
  projectId?: string;
  chatId?: string;
  label?: string;
}) {
  const { snapshot } = useBridge();
  const { api, readOnly } = useActions();
  const chat = chatId ? snapshot.chats.find((c) => c.id === chatId) : undefined;
  const iid = itemId ?? snapshot.items.find((i) => chatId && i.chatIds.includes(chatId))?.id;
  const item = iid ? snapshot.items.find((i) => i.id === iid) : undefined;
  const project = projectId && snapshot.projects.some((p) => p.id === projectId) ? projectId : undefined;
  const [shown, setShown] = useState(false);
  const [mode, setMode] = useState<Mode>("menu");
  const [text, setText] = useState("");
  const run = useRun(3000);
  const two = useTwoPress();
  const box = useRef<HTMLDivElement>(null);
  useEscapeLayer(() => close(), shown);
  useEffect(() => {
    if (!shown) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && close();
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [shown]); // eslint-disable-line
  const close = () => {
    setShown(false);
    setMode("menu");
    setText("");
    two.disarm();
  };
  if (!item && !project && !chat) return null;
  const done = item ? DONE.test(item.status) : false;
  const target = item ? ({ kind: "item", id: item.id } as const) : project ? ({ kind: "project", id: project } as const) : null;
  const name = item?.title ?? chat?.title ?? "";
  const doIt = async <T,>(fn: () => Promise<T>, text: string) => {
    const r = await run.go(fn, text);
    if (r.ok) close();
    return r;
  };
  return (
    <div className="mn-iactions" ref={box} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        className="mn-more"
        aria-haspopup="menu"
        aria-expanded={shown}
        aria-label={label ?? `Actions for ${name || "this project"}`}
        data-testid={`actions-btn-${iid ?? chatId ?? projectId}`}
        onClick={() => setShown(!shown)}
      >
        ⋯
      </button>
      {shown && (
        <div className="mn-imenu" role="menu" data-testid="item-menu" aria-label="Actions">
          {readOnly || !api ? (
            <ReadOnlyHint />
          ) : mode === "menu" ? (
            <>
              {target && (
                <button
                  role="menuitem"
                  data-testid="act-start-chat"
                  onClick={() => {
                    close();
                    startChat.open(target);
                  }}
                >
                  Start a chat
                </button>
              )}
              {item && (
                <button
                  role="menuitem"
                  data-testid="act-done"
                  onClick={() => void doIt(() => api.setItemDone(item.id, !done), done ? "Marked active." : "Marked done.")}
                >
                  {done ? "Mark active" : "Mark done"}
                </button>
              )}
              {target && (
                <button role="menuitem" data-testid="act-child" onClick={() => setMode("child")}>
                  Add a child item
                </button>
              )}
              {item && (
                <button
                  role="menuitem"
                  data-testid="act-rename"
                  onClick={() => {
                    setText(item.title);
                    setMode("rename");
                  }}
                >
                  Rename
                </button>
              )}
              {chat && (
                <button
                  role="menuitem"
                  data-testid="act-archive"
                  onClick={() => two.press(() => void doIt(() => api.archiveChat(chat.id), "Archived."))}
                >
                  {two.armed ? "Press again to archive" : "Archive chat"}
                </button>
              )}
            </>
          ) : (
            <form
              data-testid={`act-form-${mode}`}
              onSubmit={(e) => {
                e.preventDefault();
                const t = text.trim();
                if (!t || !target) return;
                if (mode === "rename" && item) void doIt(() => api.renameItem(item.id, t), "Renamed.");
                else void doIt(() => api.addChildItem(target, t), "Added.");
              }}
            >
              <input
                autoFocus
                aria-label={mode === "rename" ? "New name" : "Title of the new item"}
                data-testid="act-input"
                placeholder={mode === "rename" ? "New name" : "Title"}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <button className="btn sm primary" data-testid="act-submit" disabled={!text.trim() || run.run.t === "sending"}>
                {mode === "rename" ? "Rename" : "Add"}
              </button>
            </form>
          )}
          <RunLine run={run.run} testid="act-status" />
        </div>
      )}
      {!shown && run.run.t === "done" && <RunLine run={run.run} testid="act-done-line" />}
    </div>
  );
}
