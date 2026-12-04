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

  test("the usage pop-up draws one line per account", async ({ page }) => {
    await open(page);
    await page.getByTestId("vital-tokens").click();
    await expect(page.getByTestId("usage-card").locator(".vu-row")).toHaveCount(3);
    await expect(page.getByTestId("usage-chart").locator(".vu-line")).toHaveCount(3);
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
    await expect(page.getByTestId("panel-badge")).toHaveText("30");
  });

  test("the Layers menu has a read-only switch: on by default, pending until Mast accepts a change", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Layers" }).click();
    const sw = page.getByTestId("read-only-switch");
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-busy", "true");
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toHaveAttribute("aria-busy", "false");
    // decisions stay links into Mast either way
    await expect(page.getByTestId("decide-q-merge-docs").first()).toHaveAttribute("href", /^mast:\/\/open\//);
  });

  test("the top bar counts decisions waiting on you and agents working; the workers popover lists rows that open chats", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByTestId("v-waiting")).toHaveText(await page.getByTestId("panel-badge").innerText());
    await expect(page.getByTestId("vital-agents")).not.toContainText("idle");
    await page.getByTestId("vital-agents").click();
    const rows = page.getByTestId("workers-popover").locator(".mn-wrow");
    expect(await rows.count()).toBeGreaterThan(3);
    expect((await rows.first().boundingBox())!.height).toBeLessThanOrEqual(30);
    await expect(rows.first()).toHaveAttribute("data-state", "waiting");
    await rows.first().click();
    await expect(page.locator("[data-testid^=chat-][data-chat], [data-testid=coord-chat]").first()).toBeVisible();
  });

  test("⌘K groups Waiting, Recent and Everything else; chat rows have a dot, project and age and no prefix", async ({ page }) => {
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const groups = await page.locator(".pal li.grp").allInnerTexts();
    expect(groups).toEqual(["Waiting", "Recent", "Everything else"]);
    const row = page.getByTestId("cmd-chat-s-4101");
    await expect(row).toContainText("DEP-4101 worker");
    await expect(row).not.toContainText("Chat:");
    await expect(row).not.toContainText("open in a tab");
    await expect(row.locator(".mn-pd")).toHaveClass(/waiting/);
    await expect(row.locator("em")).toHaveText(/\d+ [mhd]/);
  });

  test("Since you were last here: counts by kind, a short list for each, and a dot on cards that arrived since", async ({ page }) => {
    // last visit 12 hours ago; the mock's recent entries are 2, 3, 5, 6 and 30 hours old
    await page.addInitScript(() => localStorage.setItem("mast-next-last-visit", String(Date.now() - 12 * 3_600_000)));
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    const since = page.getByTestId("since");
    await expect(since).toContainText("Since you were last here");
    await expect(page.getByTestId("since-itemStatusChanged")).toHaveText("2 items changed status");
    await expect(page.getByTestId("since-decisionResolved")).toHaveText("1 decision resolved");
    await expect(page.getByTestId("since-chatFinished")).toHaveText("1 chat finished");
    await expect(since).not.toContainText("An older chat");
    await page.getByTestId("since-itemStatusChanged").click();
    await expect(page.getByTestId("since-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("pane-inbox").getByTestId("new-dot").first()).toBeVisible();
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
