import { expect, test, type Page } from "@playwright/test";
import { busiest, open, setReadOnly } from "./next-helpers";

/** Read-only is shown where it is in the way: the top bar, and every form that writes, before anything is submitted. */
const palette = async (page: Page, label: string, id: string) => {
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(label);
  await page.getByTestId(`cmd-${id}`).click();
};
const readOnlyOn = async (page: Page) => {
  await open(page);
  await setReadOnly(page, true);
};

test.describe("read-only, where it is in the way", () => {
  test("the top bar shows a Read-only chip that turns it off in one click", async ({ page }) => {
    await readOnlyOn(page);
    const chip = page.getByTestId("read-only-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("Read-only");
    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByText("Can decide here")).toBeVisible();
    // the Layers menu switch agrees
    await page.getByRole("button", { name: "Layers" }).click();
    await expect(page.getByTestId("read-only-switch")).toHaveAttribute("aria-checked", "false");
  });

  test("New project says it is read-only before you submit, and the button inside it turns it off", async ({ page }) => {
    await readOnlyOn(page);
    await palette(page, "New project", "create-project");
    const dialog = page.getByRole("dialog", { name: "New project" });
    const notice = dialog.getByTestId("read-only-notice");
    await expect(notice).toContainText("read-only");
    await notice.getByTestId("turn-off-read-only").click();
    await expect(dialog.getByTestId("read-only-notice")).toHaveCount(0);
    await expect(page.getByTestId("read-only-chip")).toHaveCount(0);
  });

  test("New workflow, Import and Start each say it before you submit", async ({ page }) => {
    await readOnlyOn(page);
    await palette(page, "New workflow", "create-workflow");
    await expect(page.getByTestId("new-dialog").getByTestId("read-only-notice")).toBeVisible();
    await page.keyboard.press("Escape");
    await palette(page, "Import a project", "import-project");
    await expect(page.getByTestId("import-project").getByTestId("read-only-notice")).toBeVisible();
    await page.keyboard.press("Escape");
    await palette(page, "New chat…", "new-chat");
    const start = page.getByTestId("start-chat");
    await expect(start.getByTestId("read-only-notice")).toBeVisible();
    await expect(start.getByTestId("read-only-notice").getByTestId("turn-off-read-only")).toBeVisible();
  });

  test("a write the bridge refuses as read-only says so in plain words with the button, not a raw error", async ({ page }) => {
    await readOnlyOn(page);
    await page.getByTestId("read-only-chip").click();
    await expect(page.getByTestId("read-only-chip")).toHaveCount(0);
    await page.route("**/next/projects/create", (route) =>
      route.fulfill({
        status: 403,
        headers: { "access-control-allow-origin": "*" },
        json: { code: "readOnly", message: "Mast Next is read-only." },
      }),
    );
    await palette(page, "New project", "create-project");
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByLabel("Name").fill("Read-only check");
    await dialog.getByLabel("Project folder").fill(process.cwd());
    await dialog.getByRole("button", { name: "Create project" }).click();
    const failed = dialog.getByTestId("read-only-failed");
    await expect(failed).toContainText("Mast Next is read-only.");
    await expect(failed).not.toContainText("ActionError");
    await expect(failed.getByTestId("turn-off-read-only-failed")).toBeVisible();
  });
});

test("folder save and workflow creation show a read-only refusal", async ({ page }) => {
  await open(page);
  await setReadOnly(page, false);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Project:");
  await page.locator('[data-testid^="cmd-project:"]').first().click();
  await page.getByTestId("setupsw-tree").click();
  const folder = page.getByTestId("project-folder");
  await page.route("**/next/workflows/folder", (route) => route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, json: { code: "readOnly", message: "Mast Next is read-only." } }));
  await folder.getByLabel("Project folder").fill("/tmp");
  await folder.getByRole("button", { name: "Save folder" }).click();
  await expect(folder.getByTestId("read-only-failed")).toContainText("Mast Next is read-only.");
  await expect(folder.getByTestId("turn-off-read-only-failed")).toBeVisible();
  await palette(page, "New workflow", "create-workflow");
  const dialog = page.getByTestId("new-dialog");
  await page.route("**/next/workflows/action", (route) => route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, json: { code: "readOnly", message: "Mast Next is read-only." } }));
  await dialog.getByTestId("new-name").fill("Read-only workflow");
  await dialog.getByTestId("preset-blank").click();
  await expect(dialog.getByTestId("read-only-failed")).toContainText("Mast Next is read-only.");
});


test("the workflow library explains a read-only attachment refusal", async ({ page }) => {
  await open(page);
  await setReadOnly(page, false);
  await palette(page, "Workflows", "lib-store");
  const library = page.getByTestId("library-page");
  await library.getByRole("combobox", { name: "Project", exact: true }).selectOption(busiest.id);
  const versions = library.getByRole("combobox", { name: "Workflow version" });
  await expect(versions.locator("option").nth(1)).toBeAttached();
  await versions.selectOption((await versions.locator("option").nth(1).getAttribute("value"))!);
  await library.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(library.getByRole("dialog", { name: "Preview workflow upgrade" })).toBeVisible();
  await page.route("**/next/workflows/action", (route) => route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, json: { code: "readOnly", message: "Mast Next is read-only." } }));
  await library.getByRole("button", { name: "Attach version" }).click();
  await expect(library.getByTestId("read-only-failed")).toContainText("Mast Next is read-only.");
  await expect(library.getByTestId("turn-off-read-only-failed")).toBeVisible();
});
