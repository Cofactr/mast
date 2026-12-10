import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { fixture, open, openProject, testBridge, testOrigin } from "./next-helpers";

for (const withSource of [true, false]) {
  test(`graph copy ${withSource ? "with" : "without"} a source`, async ({ page, request }) => {
    const headers = { Origin: testOrigin };
    const library = await (await request.get(`${testBridge}/next/workflows`, { headers })).json();
    const version = structuredClone(library.versions.find((item: { id: string }) => item.id === "cofactr-project-initial"));
    version.id = `copy-${crypto.randomUUID()}`;
    version.definition = JSON.parse(readFileSync("../../crates/workflow/tests/fixtures/cofactr-project.json", "utf8"));
    if (!withSource) version.definition.trigger = { kind: "none" };
    const saved = await request.post(`${testBridge}/next/workflows/action`, {
      headers,
      data: { type: "saveVersion", version, operationId: crypto.randomUUID() },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const projectId = crypto.randomUUID();
    const created = await request.post(`${testBridge}/next/projects/create`, {
      headers,
      data: {
        projectId,
        name: `Graph copy ${projectId}`,
        executionRoot: "/private/tmp",
        workflowVersionId: version.id,
        operationId: crypto.randomUUID(),
      },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
    await open(page);
    await openProject(page, projectId);
    await page.getByTestId("wf-graph").click();
    const graph = page.getByTestId("lane-canvas");
    await expect(graph).toBeVisible();
    await expect(graph.getByTestId("orch-band")).toHaveText("Planner");
    await expect(graph.getByTestId("lane-legend")).toHaveCount(0);
    await expect(graph.getByTestId("spoke-planning")).toHaveCount(0);
    await expect(graph.getByTestId("spoke-items")).toHaveCount(0);
    await expect(graph.getByTestId("doclink")).toHaveCount(0);
    await expect(graph.locator(".lc-doc-chip")).toHaveCount(3);
    await expect(graph.locator(".lc-flag").first()).toHaveAttribute("title", "You act here");
    await expect(graph.locator(".lc-e.loop title").first()).toHaveText(/answered|chosen/);
    // A preset trigger is not a project source; neither case should invent one.
    await expect(graph.getByText(/come from|created from the source/)).toHaveCount(0);
  });
}

test("the graph header opens the real planner chat and shows its status", async ({ page, request }) => {
  const headers = { Origin: testOrigin };
  const snapshots = await Promise.all(
    fixture.projects.map(async (project) => (await request.get(`${testBridge}/next/projects/${project.id}`, { headers })).json()),
  );
  const project = snapshots.find((snapshot) =>
    snapshot.chatSessions?.some((session: { chatKey: string }) => session.chatKey === "planner"),
  );
  expect(project, "fixture project with a planner session").toBeTruthy();
  const planner = project.chatSessions.find((session: { chatKey: string }) => session.chatKey === "planner");
  const global = await (await request.get(`${testBridge}/next/global`, { headers })).json();
  const chat = global.chats.find((entry: { id: string }) => entry.id === planner.chatId);
  expect(chat).toBeTruthy();
  const status =
    chat.state === "working"
      ? "working"
      : chat.state === "waiting" || chat.state === "needs"
        ? "needs you"
        : chat.state === "error"
          ? "error"
          : "idle";
  await open(page);
  await openProject(page, project.project.id);
  await page.getByTestId("wf-graph").click();
  const header = page.getByTestId("orch-band");
  await expect(header).toHaveText(`${chat.name} · ${status}`);
  await header.click();
  await expect(page.getByTestId(`tab-chat:${chat.id}`)).toBeVisible();
});
