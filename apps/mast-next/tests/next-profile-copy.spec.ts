import { expect, test, type Page } from "@playwright/test";
import { open, testBridge, testOrigin } from "./next-helpers";

test.skip(!process.env.MAST_NEXT_TEST_PROFILE, "Requires a dedicated SQLite backup profile.");
const headers = { Origin: testOrigin };
const markers = [
  "A Northwind project. It starts from a Linear project",
  "Orchestrator: watching, never approves for you",
  "A chat on the project. It starts a worker on each section",
  "back to Map, Inbox, Mast Dev",
  "Mast and the agent processes, on 8 cores",
  "The project’s brief is the Human Doc.",
  "One map of all your projects, with your decisions",
  "drawn from the project's workflow",
  "No ticket source: the coordinator splits your request",
  "Items from a list typed into the project",
  "Tickets from the Linear project",
];
async function checkCopy(page: Page) {
  const text = await page.locator("body").evaluate((body) => [body.innerText, ...Array.from(body.querySelectorAll<HTMLElement>("*")).filter((node) => node.getClientRects().length > 0).flatMap((node) => [node.title, node.getAttribute("aria-label") ?? ""])].join("\n"));
  for (const marker of markers) expect(text, marker).not.toContain(marker);
  expect(text).not.toMatch(/Issues in .+ labelled “agent-ready”/);
}

test("first-use project and ticket actions on a store copy", async ({ page, request }) => {
  const global = await (await request.get(`${testBridge}/next/global`, { headers })).json();
  const suffix = process.env.MAST_NEXT_TEST_PROJECT_SUFFIX;
  const project = global.map.projects.map((entry: { project: { executionRoot?: string } }) => entry.project)
    .find((entry: { executionRoot?: string }) => !suffix || entry.executionRoot?.endsWith(suffix));
  expect(project).toBeTruthy();
  await open(page);
  await checkCopy(page);
  await page.getByTestId("vital-cpu").click();
  await checkCopy(page);
  await page.getByTestId("vital-cpu").click();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Reset tabs");
  await checkCopy(page);
  await page.getByTestId("palette-input").fill(project.name);
  await page.getByTestId(`cmd-project:${project.id}`).click();
  await expect(page.getByTestId("project-title")).toBeVisible();
  await page.getByTestId(`actions-btn-${project.id}`).click();
  await page.getByTestId("act-rename").click();
  await page.getByTestId("act-input").fill("First-use project");
  await page.getByTestId("act-submit").click();
  await expect(page.getByTestId("project-title")).toHaveText("First-use project");
  for (const view of ["wf-board", "wf-graph", "setupsw-tree", "setupsw-form", "setupsw-prose"]) {
    await page.getByTestId(view).click();
    await checkCopy(page);
  }
  await page.getByTestId("wf-graph").click();
  await page.getByTestId("graph-edit").click();
  await expect(page.getByTestId("graph-editor")).toBeVisible();
  await checkCopy(page);
  await page.getByTestId("graph-editor").getByRole("button", { name: "Cancel" }).click();
  await page.getByTestId("wf-board").click();
  await page.getByTestId(`actions-btn-${project.id}`).click();
  await page.getByTestId("act-child").click();
  await page.getByTestId("act-input").fill("First-use ticket");
  await page.getByTestId("act-submit").click();
  let ticketId = "";
  await expect.poll(async () => {
    const snapshot = await (await request.get(`${testBridge}/next/projects/${project.id}`, { headers })).json();
    ticketId = snapshot.tickets.find((ticket: { title: string }) => ticket.title === "First-use ticket")?.id ?? "";
    return ticketId;
  }).not.toBe("");
  await page.getByTestId(`actions-btn-${ticketId}`).click();
  await page.getByTestId("act-archive-ticket").click();
  await page.getByTestId("board-archived-filter").click();
  await page.getByTestId(`actions-btn-${ticketId}`).click();
  await page.getByTestId("act-archive-ticket").click();
  await page.getByTestId("board-archived-filter").click();
  await page.getByTestId(`actions-btn-${ticketId}`).click();
  await page.getByTestId("act-delete-ticket").click();
  await page.getByTestId("act-delete-ticket").click();
  await expect(page.getByTestId(`row-${ticketId}`)).toHaveCount(0);
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Recently deleted");
  await page.getByTestId("cmd-recently-deleted").click();
  await page.getByLabel("Search deleted items").fill("First-use ticket");
  await page.getByTestId(`deleted-ticket-${ticketId}`).getByRole("button", { name: "Restore" }).click();
  await expect(page.getByTestId(`row-${ticketId}`)).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("First-use ticket");
  await expect(page.getByTestId(`cmd-ticket-actions:${ticketId}`)).toBeVisible();
});
