import type { KeyboardEvent } from "react";

/** J and K move focus between the board's items (anything marked data-board-item). */
export function boardKeys(e: KeyboardEvent<HTMLElement>) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if ((e.target as HTMLElement).matches("input,textarea,select")) return;
  const dir = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
  if (!dir) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-board-item]"));
  if (!items.length) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next = items[Math.max(0, Math.min(items.length - 1, i < 0 ? (dir > 0 ? 0 : items.length - 1) : i + dir))];
  next.focus();
  next.scrollIntoView({ block: "nearest" });
  e.preventDefault();
}

/** Put focus on the board when it opens, so J and K work straight away. */
export const focusOnOpen = (el: HTMLElement | null) => el?.focus({ preventScroll: true });
