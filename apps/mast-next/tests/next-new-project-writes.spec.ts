import { expect, test } from "@playwright/test";
import { open, testBridge, testOrigin } from "./next-helpers";

/** The fixture bridge starts on a fresh data directory with no write-policy.json: New project saves with nothing to switch first. */
test("New project saves on a fresh data directory with no setting to change", async ({ page, request }) => {
  const name = `Fresh project ${Date.now()}`;
  const w = await open(page);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New project");
  await page.getByTestId("cmd-create-project").click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Project folder").fill(process.cwd());
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog).toBeHidden();
  const global = await (await request.get(`${testBridge}/next/global`, { headers: { Origin: testOrigin } })).json();
  expect(global.map.projects.some((entry: { project: { name: string } }) => entry.project.name === name)).toBe(true);
  w.clean();
});
