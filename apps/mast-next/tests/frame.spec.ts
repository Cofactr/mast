import { expect, test } from "@playwright/test";
import { open, palette, watch } from "./helpers";

test.describe("frame, tabs and vitals", () => {
  test("opens on the map with the vitals line, a quiet Read-only note and no console errors", async ({ page }) => {
    const w = watch(page);
    await open(page);
    await expect(page.getByTestId("v-disk")).toContainText("139 GB");
    await expect(page.getByTestId("vital-agents")).toContainText("working");
    await expect(page.locator(".nx-syn")).toHaveText("Read-only");
    await expect(page.getByText("Synthetic data")).toHaveCount(0);
    await expect(page.getByTestId("demo-toggle")).toHaveCount(0);
    w.clean();
  });

  test("the usage pop-up draws one line per account", async ({ page }) => {
    await open(page);
    await page.getByTestId("vital-tokens").click();
    await expect(page.getByTestId("usage-card").locator(".vu-row")).toHaveCount(3);
    await expect(page.getByTestId("usage-chart").locator(".vu-line")).toHaveCount(3);
    await page.getByTestId("usage-range-7 days").click();
    await expect(page.getByTestId("usage-chart")).toBeVisible();
  });

  test("tabs: Map and Inbox are fixed, chats pin and unpin, pinned tabs persist across a reload", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    await expect(page.getByTestId("tab-inbox")).toBeVisible();
    await expect(page.getByTestId("tab-chat:a-coord")).toHaveAttribute("data-pinned", "true");
    await palette(page, "Chat: docs-sweep");
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "false");
    await page.getByTestId("pin-chat:a-docs").click();
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "true");
    await expect(page.getByTestId("close-chat:a-docs")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "true");
  });

  test("many tabs: titles shrink, the active tab stays visible and All tabs lists every tab", async ({ page }) => {
    await open(page);
    for (const n of ["ENG-4102 build", "ENG-4113 build", "ENG-4114 build", "ENG-4101 worker", "ENG-4103 worker"])
      await palette(page, `Chat: ${n.replace("ENG", "DEP")}`);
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
});
