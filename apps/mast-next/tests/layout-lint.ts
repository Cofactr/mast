import type { Page } from "@playwright/test";

export interface LayoutIssue { kind: string; element: string; detail: string }

/** Measure on-screen text and graph boxes, not CSS font sizes before transforms. */
export async function layoutIssues(page: Page): Promise<LayoutIssue[]> {
  return page.evaluate(() => {
    type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
    type Text = { el: Element; rect: Rect; text: string };
    const issues: LayoutIssue[] = [];
    const texts: Text[] = [];
    const label = (el: Element) => `${el.closest('[data-testid="world"]') ? "[world] " : ""}${el.closest('[data-testid^="lane-"]') ? "[ticket-lane] " : ""}${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.getAttribute("data-testid") ? `[data-testid=${el.getAttribute("data-testid")}]` : ""}${el.classList.length ? `.${[...el.classList].slice(0, 2).join(".")}` : ""}`;
    const intersects = (a: Rect, b: Rect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const clipped = (rect: DOMRect, el: Element): Rect | null => {
      let left = Math.max(rect.left, 0), top = Math.max(rect.top, 0), right = Math.min(rect.right, innerWidth), bottom = Math.min(rect.bottom, innerHeight);
      for (let parent: Element | null = el; parent; parent = parent.parentElement) {
        const s = getComputedStyle(parent), r = parent.getBoundingClientRect();
        if (/(hidden|clip|auto|scroll)/.test(s.overflowX)) { left = Math.max(left, r.left); right = Math.min(right, r.right); }
        if (/(hidden|clip|auto|scroll)/.test(s.overflowY)) { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
      }
      return right - left > 1 && bottom - top > 1 ? { left, top, right, bottom, width: right - left, height: bottom - top } : null;
    };
    const visible = (el: Element) => {
      const s = getComputedStyle(el), r = el.getBoundingClientRect();
      return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    };
    const scale = (el: Element) => {
      let n: Element | null = el, k = 1;
      while (n) { const s = getComputedStyle(n); if (s.transform !== "none") { const m = new DOMMatrix(s.transform); k *= Math.hypot(m.c, m.d); } const z = parseFloat(s.zoom); if (Number.isFinite(z)) k *= z; n = n.parentElement; }
      return k;
    };
    // A modal's backdrop deliberately covers the rest of the app.
    const root = document.querySelector('[role="dialog"][aria-modal="true"], [data-testid="palette"], [data-testid="layers-menu"]') ?? document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode, el = node.parentElement;
      const text = node.textContent?.replace(/\s+/g, " ").trim();
      if (!el || !text || !visible(el) || el.closest("script,style,svg title,[aria-hidden=true],.mn-sr,.sr-only")) continue;
      const closedDetails = el.closest("details:not([open])");
      if (closedDetails && !el.closest("summary")) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const rects = [...range.getClientRects()].map((r) => clipped(r, el)).filter((r): r is Rect => r !== null);
      if (!rects.length) continue;
      const font = parseFloat(getComputedStyle(el).fontSize) * scale(el);
      if ((font < 10 || font > 24) && !el.closest("h1,h2,[data-layout-font-allow]")) issues.push({ kind: "font", element: label(el), detail: `${font.toFixed(1)}px: ${text.slice(0, 80)}` });
      const style = getComputedStyle(el), ellipsis = style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none";
      if (!ellipsis && el instanceof HTMLElement && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && style.overflowX !== "auto" && style.overflowX !== "scroll") issues.push({ kind: "overflow", element: label(el), detail: `${el.scrollWidth} > ${el.clientWidth}: ${text.slice(0, 80)}` });
      const parent = el.getBoundingClientRect();
      for (const r of rects) {
        if (!ellipsis && (r.left < parent.left - 2 || r.right > parent.right + 2 || r.top < parent.top - 2 || r.bottom > parent.bottom + 2)) {
          // A wrapped Range can include the advance of trailing whitespace outside
          // the block even though no glyph is painted there. Check words instead.
          const content = node.textContent ?? "";
          for (const word of content.matchAll(/\S+/g)) {
            const part = document.createRange(); part.setStart(node, word.index!); part.setEnd(node, word.index! + word[0].length);
            for (const raw of part.getClientRects()) {
              const glyph = clipped(raw, el);
              if (glyph && (glyph.left < parent.left - 2 || glyph.right > parent.right + 2 || glyph.top < parent.top - 2 || glyph.bottom > parent.bottom + 2)) issues.push({ kind: "bounds", element: label(el), detail: `${word[0]} extends outside its container` });
            }
          }
        }
        texts.push({ el, rect: r, text });
      }
    }
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i], b = texts[j]; if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (intersects(a.rect, b.rect)) issues.push({ kind: "text-overlap", element: `${label(a.el)} / ${label(b.el)}`, detail: `${a.text.slice(0, 40)} / ${b.text.slice(0, 40)}` });
    }
    const boxes = [...root.querySelectorAll('.lcn,.lc-extra,.lc-doc,[data-testid^="node-flow-"]')].filter(visible);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]; if (a.contains(b) || b.contains(a)) continue;
      const ar = clipped(a.getBoundingClientRect(), a), br = clipped(b.getBoundingClientRect(), b);
      if (ar && br && intersects(ar, br)) issues.push({ kind: "box-overlap", element: `${label(a)} / ${label(b)}`, detail: "graph boxes intersect" });
    }
    for (const t of texts) for (const box of boxes) {
      if (box.contains(t.el) || t.el.contains(box)) continue;
      const rect = clipped(box.getBoundingClientRect(), box);
      if (rect && intersects(t.rect, rect)) issues.push({ kind: "text-box-overlap", element: `${label(t.el)} / ${label(box)}`, detail: t.text.slice(0, 80) });
    }
    const legend = root.querySelector('[data-testid="lane-legend"]');
    const lane = root.querySelector('[data-testid="frame-items"]');
    if (legend && lane && visible(legend)) {
      const a = legend.getBoundingClientRect(), b = lane.getBoundingClientRect();
      if (a.left < b.left - 1 || a.right > b.right + 1 || a.top < b.top - 1 || a.bottom > b.bottom + 1) issues.push({ kind: "lane-overflow", element: label(legend), detail: "legend extends outside the items frame" });
    }
    return issues;
  });
}
