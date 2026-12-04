import { expect, test } from "@playwright/test";
import { open, palette } from "./helpers";

test.describe("keyboard", () => {
  test("arrow keys move between tabs; P pins and Delete closes the focused tab", async ({ page }) => {
    await open(page);
    await palette(page, "docs-sweep");
    const docs = page.getByTestId("tab-chat:a-docs");
    await expect(docs).toBeVisible();
    await page.getByTestId("tab-map").getByRole("tab").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: /^Inbox/ })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(docs.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await expect(docs.getByRole("tab")).toBeFocused();
    await page.keyboard.press("p");
    await expect(docs).toHaveAttribute("data-pinned", "true");
    await page.keyboard.press("p");
    await expect(docs).toHaveAttribute("data-pinned", "false");
    await page.keyboard.press("Delete");
    await expect(docs).toHaveCount(0);
  });

  test("Escape closes only the top-most layer", async ({ page }) => {
    await open(page);
    await page.getByTestId("vital-agents").click();
    await expect(page.getByTestId("workers-popover")).toBeVisible();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("palette")).toHaveCount(0);
    await expect(page.getByTestId("workers-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("workers-popover")).toHaveCount(0);
    // the Layers menu closes with Escape too
    await page.getByTestId("layers-btn").click();
    await expect(page.getByTestId("layers-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("layers-menu")).toHaveCount(0);
  });

  test("⌘K moves with the arrow keys and Ctrl+N / Ctrl+P, and Enter opens the row", async ({ page }) => {
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const rows = page.getByRole("option");
    await expect(rows.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+n");
    await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Control+p");
    await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("palette")).toHaveCount(0);
  });

  test("J and K move through the Inbox cards, the Board's items, and the whole flow runs without a mouse", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    await page.getByTestId("inbox-tab").focus();
    const sel = page.locator('[data-testid=inbox-tab] [aria-current="true"]');
    const first = await sel.getAttribute("data-id");
    await page.keyboard.press("j");
    await expect(sel).not.toHaveAttribute("data-id", first!);
    await page.keyboard.press("k");
    await expect(sel).toHaveAttribute("data-id", first!);
    // the Board
    await page.getByTestId("tab-map").click();
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("project-hub").focus();
    await page.keyboard.press("j");
    await expect(page.locator("[data-board-item]").first()).toBeFocused();
    await page.keyboard.press("j");
    expect(await page.locator("[data-board-item]").evaluateAll((els) => els.indexOf(document.activeElement as HTMLElement))).toBe(1);
    await page.keyboard.press("k");
    await expect(page.locator("[data-board-item]").first()).toBeFocused();
    // Enter opens the chat of the focused item that has one
    for (let i = 0; i < 8 && !(await page.evaluate(() => document.activeElement?.classList.contains("clickable"))); i++)
      await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-testid^=chat-][data-chat]").first()).toBeVisible();
  });

  test("Tab visits the page in reading order: top bar, tabs, main, inbox panel", async ({ page }) => {
    await open(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const seen: string[] = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => document.activeElement?.closest("header, nav, main, aside, footer")?.tagName ?? "");
      if (where && seen[seen.length - 1] !== where) seen.push(where);
    }
    const order = ["HEADER", "NAV", "MAIN", "ASIDE"].filter((t) => seen.includes(t));
    expect(seen.filter((t) => order.includes(t)).slice(0, order.length)).toEqual(order);
  });

  test("every button and link has an accessible name", async ({ page }) => {
    await open(page);
    await page.getByTestId("tab-inbox").click();
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll("button, a[href]")]
        .filter((e) => !(e.closest("[aria-hidden=true]") || (e as HTMLElement).hidden))
        .filter(
          (e) => !((e.getAttribute("aria-label") ?? "").trim() || (e.textContent ?? "").trim() || (e.getAttribute("title") ?? "").trim()),
        )
        .map((e) => e.outerHTML.slice(0, 80)),
    );
    expect(unnamed).toEqual([]);
  });

  test("J and K move between the needs-you cells of the mock Board", async ({ page }) => {
    await open(page);
    await palette(page, "Project: Depot dashboard");
    await page.getByTestId("project-hub").focus();
    await page.keyboard.press("j");
    await expect(page.locator("[data-board-item]").first()).toBeFocused();
    await page.keyboard.press("j");
    expect(await page.locator("[data-board-item]").evaluateAll((els) => els.indexOf(document.activeElement as HTMLElement))).toBe(1);
  });

  test("T puts focus on the first Inbox card, J/K move real focus, V opens evidence and Esc comes back to the same card", async ({
    page,
  }) => {
    await page.goto("/?bare=1");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("t");
    const activeId = () => page.evaluate(() => document.activeElement?.getAttribute("data-id") ?? null);
    await expect.poll(activeId).not.toBeNull();
    const first = await activeId();
    await expect(page.getByTestId("card-keys")).toHaveCount(1);
    await page.keyboard.press("j");
    await expect.poll(activeId).not.toBe(first);
    const second = await activeId();
    // one current indicator: the focused card is the selected one
    await expect(page.locator(`[data-testid=inbox-tab] [data-id="${second}"]`)).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("v");
    await expect(page.locator('[role=tab][aria-selected=true][id^="tabbtn-evidence:"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tab", { name: /^Inbox/ })).toHaveAttribute("aria-selected", "true");
    await expect.poll(activeId).toBe(second);
    // clicking the Inbox tab does the same
    await page.getByTestId("tab-map").getByRole("tab").click();
    await page.getByTestId("tab-inbox").getByRole("tab").click();
    await expect.poll(activeId).not.toBeNull();
    // the footer lists the keys
    for (const key of ["T", "H", "P"]) await expect(page.getByTestId("shortcuts")).toContainText(key);
  });

  test("P pins the active tab even when the tab itself has no focus", async ({ page }) => {
    await open(page);
    await palette(page, "docs-sweep");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("p");
    await expect(page.getByTestId("tab-chat:a-docs")).toHaveAttribute("data-pinned", "true");
  });
});
