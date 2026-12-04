import type { DecisionLinkTarget } from "../api/contract";

/** Where a decision link goes: a web address stays a web address; everything else opens in Mast. */
export function hrefOf(t: DecisionLinkTarget): { href: string; external: boolean } {
  switch (t.type) {
    case "url":
    case "pr":
      return { href: t.url, external: true };
    case "chat":
      return { href: `mast://open/chat/${encodeURIComponent(t.id)}`, external: false };
    case "artifact":
      return { href: `mast://open/artifact/${encodeURIComponent(t.id)}`, external: false };
    case "file":
      return { href: `mast://open/file?path=${encodeURIComponent(t.path)}${t.line ? `&line=${t.line}` : ""}`, external: false };
    case "diff":
      return { href: `mast://open/diff${t.branch ? `?branch=${encodeURIComponent(t.branch)}` : ""}`, external: false };
  }
}
