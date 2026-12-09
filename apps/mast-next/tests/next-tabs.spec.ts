import { expect, test, type Page } from "@playwright/test";
import { busiest, open, openProject } from "./next-helpers";

/** Tabs on the real store: no prototype tab, stale saved tabs dropped, a pinned tab can be closed, and ⌘⇧T brings it back. */
const SYNTHETIC = [
  "chat:a-coord",
  "chat:orch-depot",
  "chat:orch-quotes",
  "chat:orch-portal",
  "project:depot",
  "project:quotes",
  "project:portal",
  "project:mast",
];
const tabIds = (page: Page) =>
  page.locator('[data-testid^="tab-"][data-pinned]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.slice(4)));

test.describe("tabs on the real store", () => {
  test("a fresh store shows only Map and Inbox, and no prototype tab appears, even after C", async ({ page }) => {
    const seen = new Set<string>();
    await page.exposeFunction("seenTab", (id: string) => seen.add(id));
    await page.addInitScript(() => {
      new MutationObserver(() =>
        document
          .querySelectorAll('[data-testid^="tab-"][data-pinned]')
          .forEach((e) => (window as never as { seenTab(id: string): void }).seenTab(e.getAttribute("data-testid")!.slice(4))),
      ).observe(document, { subtree: true, childList: true, attributes: true });
    });
    await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    expect(await tabIds(page)).toEqual(["map", "inbox"]);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("c");
    // C opens a chat of the store (the one that needs you most), never the prototype's coordinator
    const ids = await tabIds(page);
    for (const id of ids) expect(SYNTHETIC).not.toContain(id);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    for (const id of seen) expect(SYNTHETIC).not.toContain(id);
  });

  test("saved tabs for chats and projects the store does not have are dropped on load; real ones stay", async ({ page }) => {
    await page.addInitScript((real) => {
      localStorage.setItem(
        "mast-next-tabs",
        JSON.stringify([
          { id: "chat:a-coord", pinned: true },
          { id: "chat:orch-depot", pinned: true },
          { id: "project:depot", pinned: true },
          { id: `project:${real}`, pinned: true },
        ]),
      );
    }, busiest.id);
    await open(page);
    await expect(page.getByTestId(`tab-project:${busiest.id}`)).toBeVisible();
    await expect(page.getByTestId("tab-chat:a-coord")).toHaveCount(0);
    await expect(page.getByTestId("tab-chat:orch-depot")).toHaveCount(0);
    await expect(page.getByTestId("tab-project:depot")).toHaveCount(0);
    expect(await tabIds(page)).toEqual(["map", "inbox", `project:${busiest.id}`]);
  });

  test("a pinned project tab closes from its menu, and ⌘⇧T reopens it", async ({ page }) => {
    await open(page);
    await openProject(page, busiest.id);
    const tab = page.getByTestId(`tab-project:${busiest.id}`);
    await page.keyboard.press("p");
    await expect(tab).toHaveAttribute("data-pinned", "true");
    await expect(tab.getByRole("tab")).toHaveAttribute("title", /pinned.*P unpins.*Unpin or Close/);
    await tab.click({ button: "right" });
    const menu = page.getByTestId("tab-menu");
    await expect(menu.getByTestId("menu-pin")).toContainText("Unpin");
    await expect(menu.getByTestId("menu-close")).toBeEnabled();
    await menu.getByTestId("menu-close").click();
    await expect(tab).toHaveCount(0);
    await expect(page.getByTestId("shortcut-reopen")).toContainText("Reopen closed tab");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+Shift+T");
    await expect(tab).toBeVisible();
    await expect(tab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  });

  test("the Map and ⌘K list the real projects and open one in a tab", async ({ page }) => {
    await open(page);
    await openProject(page, busiest.id);
    await expect(page.getByTestId(`tab-project:${busiest.id}`)).toBeVisible();
    await page.getByTestId("tab-map").getByRole("tab").click();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill(busiest.name);
    await page.getByTestId(`cmd-project:${busiest.id}`).first().click();
    await expect(page.getByTestId("pane-project")).toBeVisible();
  });
});
