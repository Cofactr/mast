import { expect, test } from "@playwright/test";
import { watch } from "./helpers";

/** The mock serving only the contract, like the real bridge in slice 1: no workflow definitions, no evidence content. */
test.describe("contract only", () => {
  test("map, derived Board and evidence fall back without errors", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    await expect(page.getByTestId("live-map")).toBeVisible();
    await page.getByTestId("open-project-depot").click();
    await expect(page.getByTestId("workflow-unavailable")).toContainText("Workflow definitions aren’t available from Mast yet");
    await expect(page.getByTestId("live-board")).toBeVisible();
    // leaf tickets are the cards, grouped under their section, never the project item or a raw status
    await expect(page.getByTestId("live-section-depot-tickets")).toBeVisible();
    await expect(page.getByTestId("live-item-depot-root")).toHaveCount(0);
    await expect(page.getByTestId("live-cell-depot-tickets-needs").getByTestId("live-item-DEP-4101")).toBeVisible();
    await expect(page.getByTestId("live-board")).not.toContainText("userActionRequired");
    await page.locator("[data-testid^=live-item-] button", { hasText: "Details" }).first().click();
    await expect(page.getByTestId("evidence-pane")).toHaveAttribute("data-kind", "live");
    await expect(page.getByTestId("ev-decide")).toHaveAttribute("href", /^mast:\/\/open\//);
    await expect(page.getByTestId("tab-library:northwind")).toHaveCount(0);
    await expect(page.getByTestId("connection")).toHaveCount(0);
    w.clean();
  });

  test("inbox groups by project or container, newest first, with short descriptions", async ({ page }) => {
    await page.goto("/?bare=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    const groups = await page.locator("[data-testid^=ix-group-toggle-]").evaluateAll((e) => e.map((x) => x.textContent ?? ""));
    const at = (name: string) => groups.findIndex((g) => g.includes(name));
    expect(at("PR reviews")).toBeGreaterThan(-1);
    expect(at("PR reviews")).toBeLessThan(at("Depot dashboard"));
    expect(groups.some((g) => g.startsWith("No project"))).toBe(false);
    const other = groups.findIndex((g) => g.startsWith("Other"));
    if (other >= 0) expect(other).toBeGreaterThan(Math.max(at("PR reviews"), at("Depot dashboard")));
    const toggle = page.locator("[data-testid^=ix-group-toggle-]", { hasText: "PR reviews" });
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    const card = page.locator("[data-id=rev-d1]");
    await expect(card.getByTestId("rich-text")).toContainText("Author @dana");
    await expect(card.getByRole("link", { name: "PR #5812" })).toHaveAttribute("href", /pull\/5812/);
    await expect(card.getByTestId("rich-text")).not.toContainText("https://");
    expect((await card.boundingBox())!.height).toBeLessThan(260);
    await expect(card.getByRole("button", { name: "Details" })).toHaveCount(1);
    await expect(card.getByRole("button", { name: "View details" })).toHaveCount(0);
    await card.getByTestId("more-rev-d1").click();
    await expect(card.getByTestId("more-rev-d1")).toHaveText("Less");
    await expect(card.locator(".mn-rich-text.clamp")).toHaveCount(0);
  });

  test("⌘K lists the 15 most recent chats and Show all lists the rest", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    expect(await page.locator("[data-testid^=cmd-chat-]").count()).toBeLessThanOrEqual(15);
    await page.getByText(/^Show all \d+ chats/).click();
    expect(await page.locator("[data-testid^=cmd-chat-]").count()).toBeGreaterThan(15);
  });

  test("a chat tab streams the transcript as cards, read-only", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("Chat: DEP-4101");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("msg-you")).toContainText("alert tile");
    await expect(page.getByTestId("msg-agent")).toContainText("tile is built");
    await page.getByTestId("log-fold").getByRole("button").click();
    await expect(page.getByTestId("log-fold")).toContainText("git status --short");
    await expect(page.getByTestId("continue-in-mast")).toHaveAttribute("href", /^mast:\/\//);
    w.clean();
  });

  test("until the first complete snapshot it says it is loading, never an empty state", async ({ page }) => {
    await page.goto("/?bare=1&loading=1");
    await expect(page.getByTestId("loading").first()).toHaveText("Loading your projects…");
    await expect(page.getByTestId("live-map-empty")).toHaveCount(0);
    await page.getByTestId("tab-inbox").click();
    await expect(page.getByTestId("pane-inbox").getByTestId("loading")).toBeVisible();
  });
});
