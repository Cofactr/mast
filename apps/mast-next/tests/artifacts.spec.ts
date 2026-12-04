import { expect, test, type Page } from "@playwright/test";
import { watch } from "./helpers";

/** Decision sheets, plans and option pages in Evidence, against the mock. Writes wait for Read-only to go off. */
async function start(page: Page, readOnlyOff: boolean) {
  await page.goto("/?bare=1");
  await expect(page.getByTestId("next-app")).toBeVisible();
  if (readOnlyOff) {
    await page.getByRole("button", { name: "Layers" }).click();
    const sw = page.getByTestId("read-only-switch");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toHaveAttribute("aria-busy", "false");
    await page.keyboard.press("Escape");
  }
}
const evidence = async (page: Page, id: string) => {
  await page.getByTestId("tab-inbox").click();
  const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
  while (await closed.count()) await closed.first().click();
  await page.getByTestId("pane-inbox").getByTestId(`evidence-${id}`).click();
  await expect(page.getByTestId("linked-artifact")).toBeVisible();
};

test.describe("decision sheet", () => {
  test("read-only: rows and recorded decisions show, with a hint and no controls", async ({ page }) => {
    await start(page, false);
    await evidence(page, "dep-sheet");
    const sheet = page.getByTestId("sheet");
    await expect(sheet).toContainText("5 of 6 rows need a decision");
    await expect(sheet.getByTestId("read-only-hint")).toHaveText("Read-only: turn off in Layers to decide here");
    await expect(sheet.getByTestId("decided-r6")).toContainText("Decided: Yes");
    await expect(page.getByTestId("sheet-submit")).toHaveCount(0);
    await expect(page.locator("[data-testid^=choice-]")).toHaveCount(0);
    // an existing comment is still readable
    await expect(page.getByTestId("comment-C-1")).toContainText("Does this clear");
  });

  test("choose per row with a note, then submit them together", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await evidence(page, "dep-sheet");
    await expect(page.getByTestId("sheet-submit")).toBeDisabled();
    await page.getByTestId("choice-r1-cases").click();
    await page.getByTestId("note-r1").fill("Each case is what the floor sees");
    await page.getByTestId("choice-r4-reject").click();
    await expect(page.getByTestId("sheet-submit")).toHaveText("Submit 2 decisions");
    await page.getByTestId("sheet-submit").click();
    await expect(page.getByTestId("sheet-status")).toHaveText("Sent 2 decisions.");
    await expect(page.getByTestId("decided-r1")).toContainText("Each case");
    await expect(page.getByTestId("decided-r4")).toContainText("Rejected");
    await expect(page.getByTestId("sheet")).toContainText("3 of 6 rows need a decision");
    w.clean();
  });

  test("bulk: select several rows, accept their recommendations, submit once", async ({ page }) => {
    await start(page, true);
    await evidence(page, "dep-sheet");
    for (const r of ["r2", "r3", "r5"]) await page.getByTestId(`select-${r}`).check();
    await expect(page.getByTestId("sheet-bulk")).toContainText("3 selected");
    await page.getByTestId("bulk-accept").click();
    await expect(page.getByTestId("sheet-bulk")).toHaveCount(0);
    await expect(page.getByTestId("choice-r2-yes")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("sheet-submit")).toHaveText("Submit 3 decisions");
    await page.getByTestId("sheet-submit").click();
    await expect(page.getByTestId("sheet-status")).toHaveText("Sent 3 decisions.");
    await expect(page.getByTestId("decided-r2")).toBeVisible();
    await expect(page.getByTestId("sheet")).toContainText("2 of 6 rows need a decision");
  });

  test("a sheet that changed since it loaded refuses, and Reload brings the new one", async ({ page }) => {
    await start(page, true);
    await evidence(page, "dep-sheet");
    await page.getByTestId("choice-r2-yes").click();
    await page.evaluate(() => (window as unknown as { __mockDrift: (id: string) => void }).__mockDrift("art-sheet"));
    await page.getByTestId("sheet-submit").click();
    await expect(page.getByTestId("sheet-status")).toHaveText("This sheet changed. Reload it.");
    await expect(page.getByTestId("sheet")).toHaveAttribute("data-revision", "11");
    await page.getByTestId("sheet-reload").click();
    await expect(page.getByTestId("sheet")).toHaveAttribute("data-revision", "12");
    await expect(page.getByTestId("sheet-status")).toHaveCount(0);
    // the choice made before is kept, so it can be sent against the new revision
    await page.getByTestId("sheet-submit").click();
    await expect(page.getByTestId("sheet-status")).toHaveText("Sent 1 decision.");
  });

  test("a refused submit keeps the choices", async ({ page }) => {
    await start(page, true);
    await evidence(page, "dep-sheet");
    await page.getByTestId("choice-r2-yes").click();
    await page.getByTestId("note-r2").fill("fail this");
    await page.getByTestId("sheet-submit").click();
    await expect(page.getByTestId("sheet-status")).toHaveText("Mast could not record those decisions. Try again.");
    await expect(page.getByTestId("note-r2")).toHaveValue("fail this");
  });

  test("add a comment on a row, then resolve it and reopen it", async ({ page }) => {
    await start(page, true);
    await evidence(page, "dep-sheet");
    await page.getByTestId("comment-add-r2").click();
    await page.getByTestId("comment-input-r2").fill("Which docks count?");
    await page.getByTestId("comment-send-r2").click();
    await expect(page.getByTestId("comments-r2")).toContainText("Which docks count?");
    await page.getByTestId("resolve-C-2").click();
    await expect(page.getByTestId("comment-C-2")).toContainText("Resolved");
    await page.getByTestId("resolve-C-2").click();
    await expect(page.getByTestId("comment-C-2")).not.toContainText("Resolved");
  });
});

test.describe("plan and options page", () => {
  test("a plan reads by section; its questions take an option or your own words, sent together", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await evidence(page, "rev-d3");
    await expect(page.getByTestId("plan-section-s2")).toContainText("Add a print action");
    await page.getByTestId("qopt-q1-Dock printer").click();
    await page.getByTestId("qtext-q2").fill("Retry twice, then show the failure");
    await expect(page.getByTestId("plan-submit")).toHaveText("Send 2 answers");
    await page.getByTestId("plan-submit").click();
    await expect(page.getByTestId("plan-status")).toHaveText("Sent 2 answers.");
    await expect(page.getByTestId("answer-q1")).toHaveText("Answered: Dock printer");
    await expect(page.getByTestId("plan-submit")).toHaveCount(0);
    w.clean();
  });

  test("a plan that changed refuses with its own wording", async ({ page }) => {
    await start(page, true);
    await evidence(page, "rev-d3");
    await page.getByTestId("qopt-q1-Dock printer").click();
    await page.evaluate(() => (window as unknown as { __mockDrift: (id: string) => void }).__mockDrift("art-plan"));
    await page.getByTestId("plan-submit").click();
    await expect(page.getByTestId("plan-status")).toHaveText("This plan changed. Reload it.");
    await page.getByTestId("plan-reload").click();
    await expect(page.getByTestId("plan")).toHaveAttribute("data-revision", "5");
    await page.getByTestId("plan-submit").click();
    await expect(page.getByTestId("plan-status")).toHaveText("Sent 1 answer.");
  });

  test("an options page: pick, then clear the pick", async ({ page }) => {
    await start(page, true);
    await evidence(page, "rule-1");
    await page.getByTestId("pick-b").click();
    await expect(page.getByTestId("option-row-b")).toContainText("Your pick");
    await page.getByTestId("pick-b").click();
    await expect(page.getByTestId("option-row-b")).not.toContainText("Your pick");
  });

  test("read-only plan: sections and a hint, no inputs", async ({ page }) => {
    await start(page, false);
    await evidence(page, "rev-d3");
    await expect(page.getByTestId("plan").getByTestId("read-only-hint")).toHaveText("Read-only: turn off in Layers to answer here");
    await expect(page.getByTestId("qtext-q2")).toHaveCount(0);
  });

  test("the new surfaces have no accessibility violations", async ({ page }) => {
    await start(page, true);
    await evidence(page, "dep-sheet");
    await page.getByTestId("choice-r1-cases").click();
    await page.getByTestId("select-r2").check();
    const { default: AxeBuilder } = await import("@axe-core/playwright");
    const bad = async () => (await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
    expect(await bad()).toEqual([]);
  });
});
