import { expect, test, type Page } from "@playwright/test";
import { open, watch } from "./helpers";

interface Box {
  kind: string;
  where: string;
  label: string;
  x: number;
  y: number;
  r: number;
  b: number;
}
/** The boxes that must never overlap: nodes, edge labels, workflow titles. Footers must sit inside their node. */
async function boxes(page: Page): Promise<{ all: Box[]; footers: { id: string; inside: boolean }[] }> {
  return page.evaluate(() => {
    const out: Box[] = [];
    const rect = (e: Element) => e.getBoundingClientRect();
    const add = (kind: string, where: string, e: Element, label: string) => {
      const q = rect(e);
      out.push({ kind, where, label, x: q.x, y: q.y, r: q.right, b: q.bottom });
    };
    document.querySelectorAll('[data-testid^="wf-"][data-live]').forEach((wf) => {
      const id = wf.getAttribute("data-testid")!;
      wf.querySelectorAll(".cn").forEach((n) => add("node", id, n, n.getAttribute("aria-label") ?? ""));
      wf.querySelectorAll(".we text").forEach((n) => add("label", id, n, n.textContent ?? ""));
      const t = wf.querySelector(".wf-title");
      if (t) add("title", id, t, t.textContent ?? "");
    });
    document.querySelectorAll(".rg-note").forEach((n) => add("note", "region", n, n.textContent ?? ""));
    const footers = [...document.querySelectorAll(".na")].map((f) => {
      const id = f.getAttribute("data-testid")!.slice(3);
      const a = rect(f);
      const b = rect(document.querySelector(`[data-testid="node-${id}"]`)!);
      return { id, inside: a.x >= b.x - 1 && a.right <= b.right + 1 && a.y >= b.y - 1 && a.bottom <= b.bottom + 1 };
    });
    return { all: out, footers };
  });
}
const hit = (a: Box, b: Box) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;

test.describe("map layout", () => {
  test("nodes, edge labels and titles never overlap, footers stay inside their node", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await expect(page.getByTestId("canvas-root")).toHaveAttribute("data-level", "1");
    await page.waitForTimeout(500);
    const { all, footers } = await boxes(page);
    expect(all.filter((b) => b.kind === "node").length).toBeGreaterThan(20);
    expect(all.filter((b) => b.kind === "label").length).toBeGreaterThan(0);
    const clashes: string[] = [];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i];
        const b = all[j];
        if ((a.where === b.where || a.kind !== "node" || b.kind !== "node") && hit(a, b))
          clashes.push(`${a.kind} "${a.label}" overlaps ${b.kind} "${b.label}" in ${a.where}`);
      }
    expect(clashes, clashes.join("\n")).toEqual([]);
    expect(footers.filter((f) => !f.inside).map((f) => f.id)).toEqual([]);
    w.clean();
  });

  test("level names are plain, and the minimap stays clear of the project and the shortcuts", async ({ page }) => {
    await open(page);
    await page.waitForTimeout(1200);
    await expect(page.getByTestId("hud")).not.toContainText(/L[1-4]/);
    await expect(page.getByTestId("lvl-1")).toHaveText("All projects");
    await expect(page.getByTestId("lvl-2")).toHaveText("Project");
    for (const r of ["mast", "nextgen", "depot", "bench", "ops", "quotes"]) {
      if (await page.getByTestId("zoom-out").isEnabled()) await page.getByTestId("zoom-out").click();
      await page.waitForTimeout(600);
      const box = (await page.getByTestId(`region-${r}`).boundingBox())!;
      await page.getByTestId(`region-${r}`).click({ position: { x: box.width * 0.5, y: box.height * 0.6 } });
      await expect(page.getByTestId("canvas-root")).toHaveAttribute("data-level", "2");
      await page.waitForTimeout(900);
      const o = await page.evaluate((id) => {
        const q = (e: Element | null) => e!.getBoundingClientRect();
        const reg = q(document.querySelector(`[data-testid=region-${id}]`));
        const mini = q(document.querySelector(".cv-mini"));
        const foot = q(document.querySelector("[data-testid=shortcuts]"));
        const hits = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        return { mini: hits(reg, mini), footMini: hits(foot, mini) };
      }, r);
      expect(o, r).toEqual({ mini: false, footMini: false });
    }
  });
});
