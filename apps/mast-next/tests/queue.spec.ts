import { expect, test, type Page } from "@playwright/test";
import { watch } from "./helpers";

/** The queue of messages behind a busy agent: edit under a lease, reorder, remove, send now, steer. Mock only. */
async function ready(page: Page) {
  await page.goto("/?bare=1");
  await expect(page.getByTestId("next-app")).toBeVisible();
  await page.getByRole("button", { name: "Layers" }).click();
  const sw = page.getByTestId("read-only-switch");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect(sw).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Escape");
  // a chat the mock leaves working, with two messages queued behind it
  await page.getByTestId("open-project-depot").click();
  await page.getByTestId("project-start-chat").click();
  await page.getByTestId("start-prompt").fill("Look into the label printer");
  await page.getByTestId("start-submit").click();
  await expect(page.getByTestId("composer")).toBeVisible();
  for (const t of ["First follow-up", "Second follow-up"]) {
    await page.getByTestId("composer-input").fill(t);
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("queue-panel")).toContainText(t);
  }
}
const rows = (page: Page) => page.getByTestId("queue-panel").locator("li.mn-qrow");
const turnEnd = (page: Page) =>
  page.evaluate(() => {
    const id = document.querySelector("[data-chat]")!.getAttribute("data-chat")!;
    (window as unknown as { __mockTurnEnd: (c: string) => void }).__mockTurnEnd(id);
  });
const expire = (page: Page) =>
  page.evaluate(() => {
    const id = document.querySelector("[data-chat]")!.getAttribute("data-chat")!;
    (window as unknown as { __mockExpireLease: (c: string) => void }).__mockExpireLease(id);
  });

test.describe("queue panel", () => {
  test("rows keep the order they were sent in, and Up and Down reorder them", async ({ page }) => {
    const w = watch(page);
    await ready(page);
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first()).toContainText("First follow-up");
    await expect(rows(page).first().getByRole("button", { name: "Move up" })).toBeDisabled();
    await rows(page).first().getByRole("button", { name: "Move down" }).click();
    await expect(rows(page).first()).toContainText("Second follow-up");
    // the turn ends and the first in line goes
    await turnEnd(page);
    await expect(page.getByTestId("transcript")).toContainText("Second follow-up");
    await expect(rows(page)).toHaveCount(1);
    w.clean();
  });

  test("edit holds the row back, saves your change and marks it edited", async ({ page }) => {
    await ready(page);
    const first = rows(page).first();
    await first.getByRole("button", { name: "Edit" }).click();
    await expect(first.locator("textarea")).toBeVisible();
    // while the edit is open the turn ends but this row does not go; the other one does
    await turnEnd(page);
    await expect(page.getByTestId("transcript")).toContainText("Second follow-up");
    await expect(page.getByTestId("transcript")).not.toContainText("First follow-up");
    await first.locator("textarea").fill("First follow-up, reworded");
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first).toContainText("First follow-up, reworded");
    await expect(first).toContainText("edited");
  });

  test("emptying the text removes the row; Cancel keeps it unchanged", async ({ page }) => {
    await ready(page);
    const first = rows(page).first();
    await first.getByRole("button", { name: "Edit" }).click();
    await first.locator("textarea").fill("changed my mind");
    await first.getByRole("button", { name: "Cancel" }).click();
    await expect(first).toContainText("First follow-up");
    await first.getByRole("button", { name: "Edit" }).click();
    await first.locator("textarea").fill("");
    await first.getByRole("button", { name: "Remove" }).click();
    await expect(rows(page)).toHaveCount(1);
  });

  test("an edit that ran out waits for review and refuses to save", async ({ page }) => {
    await ready(page);
    const first = rows(page).first();
    await first.getByRole("button", { name: "Edit" }).click();
    await expect(first.locator("textarea")).toBeVisible();
    await expire(page);
    await first.locator("textarea").fill("too late");
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first.getByTestId(/queue-status-/)).toHaveText("This edit ran out. Review the message again.");
    await first.getByRole("button", { name: "Cancel" }).click();
    await expect(first.getByTestId(/^review-/)).toHaveText("An edit was left open. Review this before it sends.");
    // it does not send on its own
    await turnEnd(page);
    await expect(page.getByTestId("transcript")).toContainText("Second follow-up");
    await expect(page.getByTestId("transcript")).not.toContainText("First follow-up");
    // Review takes the lease again
    await first.getByRole("button", { name: "Review" }).click();
    await first.locator("textarea").fill("First, reviewed");
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first).toContainText("First, reviewed");
  });

  test("Remove takes two presses", async ({ page }) => {
    await ready(page);
    const first = rows(page).first();
    await first.getByRole("button", { name: "Remove" }).click();
    await expect(first.getByRole("button", { name: "Press again to remove" })).toBeVisible();
    await expect(rows(page)).toHaveCount(2);
    await first.getByRole("button", { name: "Press again to remove" }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("Second follow-up");
  });

  test("Steer adds the message to the running turn", async ({ page }) => {
    await ready(page);
    await rows(page).first().getByRole("button", { name: "Steer" }).click();
    await expect(page.getByTestId("transcript")).toContainText("First follow-up");
    await expect(rows(page)).toHaveCount(1);
  });

  test("Send now stops the running turn and sends, after one more press", async ({ page }) => {
    await ready(page);
    const second = rows(page).nth(1);
    await second.getByRole("button", { name: "Send now" }).click();
    await expect(second.getByRole("button", { name: "Press again to stop the turn and send" })).toBeVisible();
    await second.getByRole("button", { name: "Press again to stop the turn and send" }).click();
    await expect(page.getByTestId("transcript")).toContainText("Second follow-up");
    await expect(page.getByTestId("composer-stop")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);
  });

  test("read-only lists the queue with the reason and no controls", async ({ page }) => {
    await ready(page);
    await page.getByRole("button", { name: "Layers" }).click();
    await page.getByTestId("read-only-switch").click();
    await expect(page.getByTestId("read-only-switch")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("queue-panel")).toContainText("First follow-up");
    await expect(page.getByTestId("queue-panel").getByTestId("read-only-hint")).toBeVisible();
    await expect(rows(page).first().getByRole("button")).toHaveCount(0);
  });

  test("a send Mast refused shows under Not sent with what it said", async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      const id = document.querySelector("[data-chat]")!.getAttribute("data-chat")!;
      (window as unknown as { __mockReject: (c: string) => void }).__mockReject(id);
    });
    await expect(page.getByTestId("rejected-sends")).toContainText("This message needs a fresh session. Use Mast to confirm.");
  });

  test("the panel has no accessibility violations", async ({ page }) => {
    await ready(page);
    await rows(page).first().getByRole("button", { name: "Edit" }).click();
    const { default: AxeBuilder } = await import("@axe-core/playwright");
    const bad = (await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
    expect(bad).toEqual([]);
  });
});
