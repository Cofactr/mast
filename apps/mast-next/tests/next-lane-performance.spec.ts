import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { open, openProject, testBridge, testOrigin } from "./next-helpers";

test("warm v3 layout is fast and selection does not relayout", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const headers = { Origin: testOrigin };
  const library = await (await request.get(`${testBridge}/next/workflows`, { headers })).json();
  const version = structuredClone(library.versions.find((item: { id: string }) => item.id === "cofactr-project-initial"));
  version.id = `perf-${crypto.randomUUID()}`;
  version.definition = JSON.parse(readFileSync("../../crates/workflow/tests/fixtures/cofactr-project.json", "utf8"));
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
      name: `Layout perf ${projectId}`,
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
  await expect(graph).toHaveAttribute("data-layout-ready", "true");
  const oldWidth = await graph.getAttribute("data-layout-width");
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(() => graph.getAttribute("data-layout-width")).not.toBe(oldWidth);
  const duration = Number(await graph.getAttribute("data-layout-ms"));
  console.log(`Warm v3 layout: ${duration.toFixed(1)} ms`);
  expect(duration, `warm v3 layout took ${duration.toFixed(1)} ms`).toBeLessThan(150);
  await graph.getByTestId("wn-planning").click();
  await expect(graph.getByTestId("wn-planning")).toHaveClass(/sel/);
  const calls = await page.evaluate(async () => (await import("/src/concepts/next/wf/laneLayout.ts")).laneLayoutCalls());
  await graph.getByTestId("wn-choose-design").click();
  await expect(graph.getByTestId("wn-choose-design")).toHaveClass(/sel/);
  const after = await page.evaluate(async () => (await import("/src/concepts/next/wf/laneLayout.ts")).laneLayoutCalls());
  expect(after).toBe(calls);
});
