import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { inboxOpen, open, openEvidence, scenario, busiest, openProject, testBridge, testOrigin, waitForNextApp } from "./next-helpers";

const headers = { Origin: testOrigin };
const screens = "/tmp/next-persistence-fixes-screens";
mkdirSync(screens, { recursive: true });

test("review draft survives reload and another window and can be discarded", async ({ page, context, request }) => {
  const sc = await scenario(request);
  const ask = sc.asks.find((a) => a.title.startsWith("Ready for review") && !a.resolution)!;
  const review = sc.reviews.find((r) => r.ticketId === ask.ticketId)!;
  const text = `Draft ${crypto.randomUUID()}`;
  await open(page); await inboxOpen(page); await openEvidence(page, ask.id);
  await page.screenshot({ path: `${screens}/review-before.png` });
  await page.getByTestId("review-line-1").click();
  await page.getByLabel("Comment", { exact: true }).fill(text);
  await page.getByTestId("review-save").click();
  await expect(page.getByText(text)).toBeVisible();
  await page.screenshot({ path: `${screens}/review-after.png` });
  await expect.poll(async () => (await (await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers })).json()).reviews.find((r: any) => r.id === review.id).drafts.some((d: any) => d.text === text)).toBe(true);
  await page.reload(); await waitForNextApp(page); await inboxOpen(page); await openEvidence(page, ask.id);
  await expect(page.getByText(text)).toBeVisible();
  const second = await context.newPage(); await open(second); await inboxOpen(second); await openEvidence(second, ask.id);
  await expect(second.getByText(text)).toBeVisible();
  if (!process.env.MAST_NEXT_PERSISTENCE_KEEP) {
    await second.getByText(text).getByRole("button", { name: "Delete" }).click();
    await expect(second.getByText(text)).toHaveCount(0);
  }
  await second.close();
});

test("start choices persist per project", async ({ page, request }) => {
  test.setTimeout(90000);
  const id = crypto.randomUUID(), projectId = `persistence-${id}`;
  const create = await request.post(`${testBridge}/next/projects/create`, { headers, data: { projectId, name: `Persistence ${id}`, executionRoot: "/private/tmp", workflowVersionId: "cofactr-project-initial", operationId: crypto.randomUUID() } });
  expect(create.ok(), await create.text()).toBeTruthy();
  await open(page); await openProject(page, projectId); await page.getByTestId("start-planning").click();
  await page.screenshot({ path: `${screens}/start-before.png` });
  await page.getByTestId("start-prompt").fill("Test stored choices");
  await page.getByTestId("start-harness").selectOption("mock");
  await page.getByTestId("start-worktree").selectOption("shared");
  await page.screenshot({ path: `${screens}/start-after.png` });
  await page.getByTestId("start-submit").click();
  await expect.poll(async () => (await (await request.get(`${testBridge}/next/projects/${projectId}`, { headers })).json()).project.lastStartConfig?.worktree).toBe("shared");
  await page.reload(); await waitForNextApp(page);
  await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill("New chat…"); await page.getByTestId("cmd-new-chat").click();
  await page.getByTestId("start-project").selectOption(projectId);
  await expect(page.getByTestId("start-harness")).toHaveValue("mock");
  await expect(page.getByTestId("start-worktree")).toHaveValue("shared");
});
