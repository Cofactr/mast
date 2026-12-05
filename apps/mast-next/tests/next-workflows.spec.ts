import { expect, test } from "@playwright/test";
import { busiest, open, openProject, writable } from "./next-helpers";

const bridge = "http://127.0.0.1:5195";
const headers = { Origin: "http://127.0.0.1:5196" };

test("project edits survive reload and keep running runs pinned", async ({ page, request }) => {
  const beforeResponse = await request.get(`${bridge}/next/projects/${busiest.id}/workflow`, { headers });
  expect(beforeResponse.ok()).toBeTruthy();
  const before = await beforeResponse.json();
  const beforeProject = await (await request.get(`${bridge}/next/projects/${busiest.id}`, { headers })).json();
  const pinned = beforeProject.runs.map((run: { id: string; workflowVersionId: string }) => [run.id, run.workflowVersionId]);
  await open(page);
  await writable(page);
  await openProject(page, busiest.id);
  await page.getByTestId("setupsw-tree").click();
  const field = page.locator('[data-testid^="name-"]').first();
  const updated = `${await field.inputValue()} updated`;
  await field.fill(updated);
  await page.getByTestId("setupsw-form").click();
  await expect(page.locator('[data-testid^="fname-"]').first()).toHaveValue(updated);
  await page.getByTestId("setupsw-prose").click();
  await expect(page.getByTestId("prose-text")).toContainText(updated);
  await page.getByRole("button", { name: "Keep in this project" }).click();
  await expect(page.getByTestId("workflow-preview")).toBeVisible();
  await page.getByRole("button", { name: "Confirm project change" }).click();
  await expect(page.getByTestId("workflow-preview")).toHaveCount(0);
  const afterResponse = await request.get(`${bridge}/next/projects/${busiest.id}/workflow`, { headers });
  expect(afterResponse.ok()).toBeTruthy();
  const after = await afterResponse.json();
  const afterProject = await (await request.get(`${bridge}/next/projects/${busiest.id}`, { headers })).json();
  expect(afterProject.runs.map((run: { id: string; workflowVersionId: string }) => [run.id, run.workflowVersionId])).toEqual(pinned);
  expect(after.versionId).toBe(before.versionId);
  expect(after.effectiveVersionId).not.toBe(before.effectiveVersionId);
  await page.reload();
  await openProject(page, busiest.id);
  await page.getByTestId("setupsw-tree").click();
  await expect(page.locator('[data-testid^="name-"]').first()).toHaveValue(updated);
});

test("invalid definitions are refused by inspection", async ({ request }) => {
  const response = await request.post(`${bridge}/next/workflows/inspect`, { headers, data: { text: "{" } });
  expect(response.ok()).toBeTruthy();
  const result = await response.json();
  expect(result.definition).toBeNull();
  expect(result.problems.length).toBeGreaterThan(0);
});
