import { expect, test } from "@playwright/test";
import { open, palette, watch } from "./helpers";

test.describe("frame, tabs and vitals", () => {
  test("opens on the map with the vitals line, a quiet Read-only note and no console errors", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await expect(page.getByTestId("v-disk")).toContainText("139 GB");
    await expect(page.getByTestId("vital-agents")).toContainText("working");
    await expect(page.locator(".mn-syn")).toHaveText("Read-only");
    await expect(page.getByText("Synthetic data")).toHaveCount(0);
    await expect(page.getByTestId("demo-toggle")).toHaveCount(0);
    w.clean();
  });

  test("tabs: Map and Inbox are fixed, chats pin and unpin, pinned tabs persist across a reload", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    await expect(page.getByTestId("tab-inbox")).toBeVisible();
    await expect(page.getByTestId("tab-chat:a-coord")).toHaveAttribute("data-pinned", "true");
    await palette(page, "docs-sweep");
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "false");
    await page.getByTestId("pin-chat:a-docs").click();
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "true");
    await expect(page.getByTestId("close-chat:a-docs")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "true");
  });

  test("many tabs: titles shrink, the active tab stays visible and All tabs lists every tab", async ({ page }) => {
    await open(page);
    for (const n of ["DEP-4102 build", "DEP-4113 build", "DEP-4114 build", "DEP-4101 worker", "DEP-4103 worker"]) await palette(page, n);
    await expect(page.getByTestId("tabs-all")).toBeVisible();
    const strip = (await page.getByTestId("tabs").boundingBox())!;
    const active = (await page.locator("[role=tab][aria-selected=true]").boundingBox())!;
    expect(active.x + active.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
    await page.getByTestId("tabs-all").click();
    await expect(page.getByTestId("tabs-all-list").getByRole("menuitem")).toHaveCount(10);
  });

  test("⌘K lists chats, projects and workflow libraries; the footer lists the shortcuts and no approve key", async ({ page }) => {
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("palette-input")).toBeVisible();
    await page.getByTestId("palette-input").fill("Project");
    await expect(page.locator("[data-testid^=cmd-project]")).toHaveCount(7);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("shortcuts")).toContainText("Inbox panel");
    await expect(page.getByTestId("shortcuts")).not.toContainText("Approve");
    await palette(page, "Workflows: Mast");
    await expect(page.getByTestId("library-page")).toHaveAttribute("data-space", "mast");
  });

  test("nothing in the app changes anything: a decision is a deep link into Mast", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("decide-q-merge-docs").first()).toHaveAttribute("href", /^mast:\/\/open\//);
    await expect(page.getByTestId("panel-badge")).toHaveText("29");
  });

  test("the top bar counts decisions and agents working; the popover lists the working agents, links to the decisions, and sits above the panel", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByTestId("v-waiting")).toHaveText(await page.getByTestId("panel-badge").innerText());
    await expect(page.getByTestId("vital-agents")).not.toContainText("idle");
    const working = Number(await page.getByTestId("v-working").innerText());
    await page.getByTestId("vital-agents").click();
    const pop = page.getByTestId("workers-popover");
    const rows = pop.locator(".mn-wrow");
    await expect(rows).toHaveCount(working);
    expect((await rows.first().boundingBox())!.height).toBeLessThanOrEqual(30);
    // nothing is clipped, and the Inbox panel does not cover it
    const box = (await pop.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1725);
    const covered = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest("[data-testid=workers-popover]"),
      [box.x + box.width - 20, box.y + 20],
    );
    expect(covered).toBe(true);
    await expect(pop.getByTestId("workers-waiting")).toContainText(/\d+ decisions? waiting/);
    await rows.first().click();
    await expect(page.locator("[data-testid^=chat-][data-chat], [data-testid=coord-chat]").first()).toBeVisible();
    await page.getByTestId("vital-agents").click();
    await page.getByTestId("workers-waiting").click();
    await expect(page.getByRole("tab", { name: /^Inbox/ })).toHaveAttribute("aria-selected", "true");
  });

  test("on a first visit nothing is marked new", async ({ page }) => {
    await open(page);
    await page.getByTestId("tab-inbox").click();
    await expect(page.getByTestId("since")).toHaveCount(0);
    await expect(page.getByTestId("new-dot")).toHaveCount(0);
  });

  test("a coordinator chat has a one-line status, no chips, and shows three decisions with the rest counted", async ({ page }) => {
    await open(page);
    await palette(page, "Depot dashboard coordinator");
    const status = page.getByTestId("orch-status");
    await expect(status).toContainText("decisions");
    expect((await status.boundingBox())!.height).toBeLessThan(60);
    await expect(page.locator(".mn-chip")).toHaveCount(0);
    expect(await page.locator("[data-testid^=ask-]").count()).toBeLessThanOrEqual(3);
    await expect(page.getByTestId("questions-more")).toContainText("more in the Inbox");
  });

  test("the top bar stays on one row", async ({ page }) => {
    await open(page);
    expect((await page.locator("header.mn-top").boundingBox())!.height).toBeLessThan(60);
    const [layers, inbox] = [await page.getByTestId("layers-btn").boundingBox(), await page.getByTestId("panel-toggle").boundingBox()];
    expect(Math.abs(layers!.y - inbox!.y)).toBeLessThan(4);
  });

  test("last here is when you last left the Inbox", async ({ page }) => {
    await open(page);
    await page.getByTestId("tab-inbox").click();
    expect(await page.evaluate(() => localStorage.getItem("mast-next-last-visit"))).toBeNull();
    await page.getByTestId("tab-map").click();
    expect(Number(await page.evaluate(() => localStorage.getItem("mast-next-last-visit")))).toBeGreaterThan(Date.now() - 10_000);
  });

  for (const width of [1280, 1440, 1725]) {
    test(`the top bar stays on one row at ${width} px with real-length labels`, async ({ page }) => {
      await page.setViewportSize({ width, height: 890 });
      await page.goto("/?bare=1&long=1");
      await expect(page.getByTestId("next-app")).toBeVisible();
      await page.getByTestId("tab-inbox").click();
      const top = page.locator("header.mn-top");
      expect((await top.boundingBox())!.height).toBeLessThan(60);
      const layers = (await page.getByTestId("layers-btn").boundingBox())!;
      const inbox = (await page.getByTestId("panel-toggle").boundingBox())!;
      expect(Math.abs(layers.y - inbox.y)).toBeLessThan(4);
      expect(inbox.x + inbox.width).toBeLessThanOrEqual(width);
      // nothing in the bar runs past the window
      const over = await page
        .locator("header.mn-top *")
        .evaluateAll((els, w) => els.filter((e) => e.getBoundingClientRect().right > (w as number) + 1).length, width);
      expect(over).toBe(0);
    });
  }
});
