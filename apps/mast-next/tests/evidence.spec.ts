import { expect, test, type Page } from "@playwright/test";
import { open, palette, watch } from "./helpers";

/** Open the evidence of the first inbox item of a kind and check it shows real content with a way to decide in Mast. */
async function openKind(page: Page, kind: string) {
  const link = page.locator(`[data-testid^="evidence-"][data-ev="${kind}"]`).first();
  await link.scrollIntoViewIfNeeded();
  await link.click();
  const pane = page.getByTestId("evidence-pane");
  await expect(pane).toBeVisible();
  await expect(pane).toHaveAttribute("data-kind", kind);
  expect((await page.getByTestId("evidence-body").innerText()).length).toBeGreaterThan(80);
  return pane;
}

test.describe("evidence is one click from every decision", () => {
  test("choose a design: both mocks side by side, deciding is a link into Mast", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await page.getByTestId("evidence-q-depot-choose-design-103").click();
    await expect(page.getByTestId("tab-evidence:q-depot-choose-design-103")).toBeVisible();
    await expect(page.getByTestId("mock-a").locator("svg")).toBeVisible();
    await expect(page.getByTestId("mock-b").locator("svg")).toBeVisible();
    const a = (await page.getByTestId("mock-a").boundingBox())!;
    const b = (await page.getByTestId("mock-b").boundingBox())!;
    expect(Math.abs(a.y - b.y)).toBeLessThan(4);
    expect(b.x).toBeGreaterThan(a.x + a.width - 2);
    await expect(page.getByTestId("choose-b")).toHaveAttribute("href", /^mast:\/\//);
    await expect(page.locator("[data-testid=ev-decide], [data-testid^=decide-]").first()).toHaveAttribute("href", /^mast:\/\//);
    w.clean();
  });

  test("every kind of inbox item has evidence", async ({ page }) => {
    const w = watch(page);
    await open(page);
    const closed = page.locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await closed.count()) await closed.first().click();
    const kinds = await page
      .locator('[data-testid^="evidence-"][data-ev]')
      .evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute("data-ev")))]);
    for (const k of ["design", "row", "pr", "review", "merge", "question"]) expect(kinds, k).toContain(k);
    for (const k of kinds as string[]) {
      await page.getByTestId("tab-map").click();
      await openKind(page, k);
    }
    w.clean();
  });

  test("batch actions point to Mast and expanded agent text is plain quoted text", async ({ page }) => {
    await open(page);
    await expect(page.locator("a.mn-batch").first()).toHaveAttribute("href", /^mast:\/\//);
    await page.getByTestId("expand-q-preview").click();
    const p = page.locator("[data-id=q-preview] .ix-ex p").first();
    await expect(p).toBeVisible();
    const s = await p.evaluate((e) => {
      const c = getComputedStyle(e);
      return { bg: c.backgroundColor, bw: c.borderLeftWidth, bt: c.borderTopWidth };
    });
    expect(s).toEqual({ bg: "rgba(0, 0, 0, 0)", bw: "0px", bt: "0px" });
  });
});

test.describe("flows", () => {
  test("Inbox tab → evidence tab → the chat behind it", async ({ page }) => {
    await open(page);
    await page.getByTestId("tab-inbox").click();
    await page.getByTestId("evidence-q-depot-ask-pr-101").first().click();
    await expect(page.getByTestId("evidence-pane")).toHaveAttribute("data-kind", "pr");
    await palette(page, "DEP-4101 worker");
    await expect(page.locator("[data-testid^=chat-][data-chat]").first()).toBeVisible();
  });

  test("Board → ticket → its inbox item and evidence; Graph is read-only", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await palette(page, "Project: Depot dashboard");
    await expect(page.getByTestId("project-hub")).toBeVisible();
    await page.getByTestId("wf-board").click();
    await page.locator("[data-testid^=cell-DEP-4101][data-state=needs]").first().click();
    await expect(page.locator("[data-id=q-depot-ask-pr-101]").first()).toBeVisible();
    await page.getByTestId("evidence-q-depot-ask-pr-101").first().click();
    await expect(page.getByTestId("evidence-pane")).toHaveAttribute("data-kind", "pr");
    await page.getByTestId("tab-project:depot").click();
    // a ticket's title opens the chat that built it
    await page.getByTestId("open-chat-DEP-4101").click();
    await expect(page.locator("[data-testid^=chat-][data-chat]").first()).toBeVisible();
    await page.getByTestId("tab-project:depot").click();
    await page.getByTestId("wf-graph").click();
    await expect(page.getByTestId("view-graph")).toHaveAttribute("data-edit", "false");
    w.clean();
  });

  test("code review screen opens from a review item and submitting is a link into Mast", async ({ page }) => {
    await open(page);
    await page.getByTestId("evidence-q-depot-review-109").first().click();
    await expect(page.getByTestId("evidence-pane")).toHaveAttribute("data-kind", "review");
    await expect(page.locator("[data-testid=ev-decide], [data-testid^=decide-]").first()).toHaveAttribute("href", /^mast:\/\//);
  });

  test("evidence opens in one replaceable preview tab; pin keeps it; J and K move it; unpinned previews do not survive a reload", async ({
    page,
  }) => {
    await open(page);
    const ev = page.locator('[role=tab][data-pinned][id], [data-testid^="tab-evidence:"]');
    await page.getByTestId("evidence-q-depot-ask-pr-101").first().click();
    await expect(page.getByTestId("tab-evidence:q-depot-ask-pr-101")).toBeVisible();
    await page.getByTestId("evidence-q-depot-ask-row-102").first().click();
    await expect(page.getByTestId("tab-evidence:q-depot-ask-row-102")).toBeVisible();
    await expect(page.getByTestId("tab-evidence:q-depot-ask-pr-101")).toHaveCount(0);
    await expect(page.getByTestId("tab-evidence:q-depot-ask-row-102")).toHaveClass(/mn-preview/);
    expect(await ev.count()).toBe(1);
    // J moves the preview with the focused card
    await page.getByTestId("tab-inbox").click();
    await page.getByTestId("inbox-tab").focus();
    const before = await page.locator('[data-testid^="tab-evidence:"]').getAttribute("data-testid");
    await page.keyboard.press("j");
    await expect.poll(() => page.locator('[data-testid^="tab-evidence:"]').getAttribute("data-testid")).not.toBe(before);
    // pinning keeps it; the next evidence opens beside it
    const id = (await page.locator('[data-testid^="tab-evidence:"]').getAttribute("data-testid"))!.replace("tab-", "");
    await page.getByTestId(`pin-${id}`).click({ force: true });
    await page.getByTestId("evidence-q-depot-ask-pr-105").first().click();
    expect(await page.locator('[data-testid^="tab-evidence:"]').count()).toBe(2);
    // only the pinned one comes back after a reload
    await page.reload();
    expect(await page.locator('[data-testid^="tab-evidence:"]').count()).toBe(1);
    await expect(page.getByTestId(`tab-${id}`)).toBeVisible();
  });

  test("the mock Board tiles only the cells that need you", async ({ page }) => {
    await open(page);
    await palette(page, "Project: Depot dashboard");
    const plain = await page
      .locator(".pj-table .cell.done")
      .first()
      .evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(plain).toBe("rgba(0, 0, 0, 0)");
    const need = await page
      .locator(".pj-table .cell.pj-need")
      .first()
      .evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(need).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("the release evidence lists its steps as a plain list: same width, no overlap", async ({ page }) => {
    await open(page);
    await page.locator("[data-testid=evidence-rel]").first().click();
    await page.waitForTimeout(500); // the steps settle after a short transition
    const rows = await page.locator("[data-testid^=deck-step-]").evaluateAll((els) =>
      els.map((e) => {
        const b = e.getBoundingClientRect();
        return { x: Math.round(b.x), w: Math.round(b.width), y: b.y, h: b.height };
      }),
    );
    expect(rows.length).toBeGreaterThan(2);
    for (const r of rows) expect(r.x).toBe(rows[0].x);
    for (const r of rows) expect(r.w).toBe(rows[0].w);
    for (let i = 1; i < rows.length; i++) expect(rows[i].y).toBeGreaterThanOrEqual(rows[i - 1].y + rows[i - 1].h - 1);
  });

  test("a Map tile title opens its project, and each tile says in one line what is in it", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("region-sum-depot")).toHaveText(/^\d+ workflows? · \d+ decisions? · \d+ agents?$/);
    await page.getByTestId("region-title-depot").click();
    await expect(page.getByTestId("project-hub")).toBeVisible();
  });

  test("the Details of a plain question do not repeat the card text", async ({ page }) => {
    await open(page);
    const detail = (await page.locator("[data-id=q-preview] .ix-s").first().innerText()).trim().slice(0, 40);
    await page.getByTestId("evidence-q-preview").first().click();
    await expect(page.getByTestId("evidence-body")).not.toContainText(detail);
    await expect(page.getByTestId("ev-options")).toBeVisible();
  });
});
