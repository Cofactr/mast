import { expect, test } from "@playwright/test";
import { open, writable } from "./next-helpers";

const bridge = process.env.MAST_NEXT_TEST_BRIDGE ?? "http://127.0.0.1:5185";
const origin = { Origin: "http://127.0.0.1:5180" };
const home = process.env.MAST_NEXT_FOLDER_HOME!;

test("folder search handles paths, fuzzy names, hidden entries and loops", async ({ request }) => {
  const search = async (query: string, recent: string[] = []) => {
    const response = await request.post(`${bridge}/next/folders/search`, { headers: origin, data: { query, recent } });
    expect(response.ok()).toBeTruthy();
    return response.json() as Promise<{ suggestions: { path: string; name: string; git: boolean }[]; exists: boolean | null }>;
  };
  const entries = await search("~/Projects/");
  expect(entries.suggestions.map((item) => item.name)).toContain("mast-app");
  expect(entries.suggestions.map((item) => item.name)).not.toContain(".hidden");
  for (const name of ["Mast.app", "Mast.bundle", "Mast.framework"]) expect(entries.suggestions.map((item) => item.name)).not.toContain(name);
  expect((await search("~/Projects/Mast.app/")).suggestions).toHaveLength(0);
  expect((await search("mastnested")).suggestions.map((item) => item.name)).not.toContain("MastNested");
  expect((await search("~/Projects/.")).suggestions.map((item) => item.name)).toContain(".hidden");
  const fuzzy = await search("cofactr ui");
  expect(fuzzy.suggestions.some((item) => item.name === "ui" && item.git)).toBeTruthy();
  expect((await search("does-not-exist/")).suggestions).toHaveLength(0);
  expect((await search(`${home}/missing`)).exists).toBe(false);
  const ranked = await search("mast", [`${home}/Projects/mast-app/nested`]);
  expect(ranked.suggestions.some((item) => item.name === "mast-app" && item.git)).toBeTruthy();
  expect(ranked.suggestions.length).toBeLessThanOrEqual(40);
});

test("folder field completes with keyboard and allows a custom path", async ({ page }) => {
  await open(page);
  await writable(page);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  const input = dialog.getByRole("combobox", { name: "Project folder" });
  await input.fill("~/Projects/mast");
  const option = dialog.getByRole("option", { name: /mast-app/ });
  await expect(option).toBeVisible();
  await input.press("Tab");
  await expect(input).toHaveValue(/mast-app\/$/);
  await expect(dialog.getByRole("option", { name: /nested/ })).toBeVisible();
  await input.press("Escape");
  await expect(dialog.getByRole("listbox")).toHaveCount(0);
  await input.fill(`${home}/not-present`);
  await expect(dialog.getByText("Folder doesn't exist.")).toBeVisible();
  await expect(input).toHaveValue(`${home}/not-present`);
});

test("project Setup uses the same folder suggestions", async ({ page }) => {
  await open(page);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Project:");
  await page.locator('[data-testid^="cmd-project:"]').first().click();
  await page.getByTestId("setupsw-tree").click();
  const field = page.getByTestId("project-folder").getByRole("combobox", { name: "Project folder" });
  await field.fill("~/Projects/mast");
  await expect(page.getByTestId("project-folder").getByRole("option", { name: /mast-app/ })).toBeVisible();
});
