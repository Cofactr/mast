import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { busiest, open, openProject, scenario, testBridge, testOrigin } from "./next-helpers";
import { layoutIssues } from "./layout-lint";

async function check(page: Page, info: TestInfo, name: string, known?: string) {
  await page.waitForTimeout(500);
  const issues = await layoutIssues(page);
  const directory = "/private/tmp/next-layout-shots";
  mkdirSync(directory, { recursive: true });
  const viewport = page.viewportSize()!;
  writeFileSync(join(directory, `fixture-${viewport.width}-${name}.json`), JSON.stringify(issues, null, 2));
  await page.screenshot({ path: join(directory, `fixture-${viewport.width}-${name}.png`) });
  await info.attach(`${name}-geometry`, { body: JSON.stringify(issues, null, 2), contentType: "application/json" });
  await info.attach(`${name}-screen`, { body: await page.screenshot(), contentType: "image/png" });
  // Only the identified defects are expected: another problem on the same
  // screen must still fail, and the fixme disappears once the defect is gone.
  const expected = (issue: (typeof issues)[number]) => {
    if (known === "next-map-header") {
      return (issue.kind === "font" && issue.element.includes("[world]")) ||
        (["text-overlap", "text-box-overlap"].includes(issue.kind) && issue.element.includes("[world]") && /region-title|\.cst/.test(issue.element));
    }
    if (known === "next-lane-layout") {
      return issue.kind === "lane-overflow" ||
        (issue.kind === "box-overlap" && /wn-answer-questions/.test(issue.element) && /wn-choose-design/.test(issue.element)) ||
        (issue.kind === "text-box-overlap" && (/wn-answer-questions|wn-choose-design/.test(issue.element) || (issue.element.includes("text /") && issue.element.includes("wn-planning")))) ||
        (issue.kind === "text-overlap" && (/Answer the Human Doc questions|answer \/ choose/.test(issue.detail) ||
          (issue.element.includes("[ticket-lane]") && /no tickets with ui details|ticket-| \/ after/.test(issue.detail))));
    }
    return false;
  };
  const unexpected = issues.filter((issue) => !expected(issue));
  expect(unexpected, `${name}: ${JSON.stringify(unexpected.slice(0, 30))}`).toEqual([]);
  if (issues.length && known) test.fixme(true, known);
}

for (const size of [{ width: 1100, height: 700 }, { width: 1440, height: 900 }]) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });
    for (const zoom of ["fit", "1x", "2x"] as const) test(`map ${zoom}`, async ({ page }, info) => {
      await open(page);
      if (zoom !== "fit") {
        await page.getByTestId(`region-${busiest.id}`).dispatchEvent("click");
        await expect(page.getByTestId("canvas-root")).toHaveAttribute("data-level", "2");
        await page.getByTestId("world").evaluate((world, k) => {
          const stage = world.parentElement!;
          for (const [name, size] of Object.entries({ "--region-title-size": 16, "--region-meta-size": 12, "--region-inset": 8, "--region-head-top": 6, "--region-head-height": 22, "--region-gap": 8, "--region-content-top": 34 })) stage.style.setProperty(name, `${size / k}px`);
          (world as HTMLElement).style.transition = "none";
          (world as HTMLElement).style.transform = `translate(40px, 100px) scale(${k})`;
        }, zoom === "1x" ? 1 : 2);
      }
      await check(page, info, `map-${zoom}`, zoom === "fit" ? undefined : "next-map-header");
    });
    test("map fit with at least 14 projects clears the zoom bar", async ({ page, request }, info) => {
      const headers = { Origin: testOrigin };
      const global = await (await request.get(`${testBridge}/next/global`, { headers })).json();
      const ids: string[] = [];
      try {
        for (let i = global.map.projects.length; i < 14; i++) {
          const projectId = crypto.randomUUID();
          const response = await request.post(`${testBridge}/next/projects/create`, { headers, data: { projectId, name: `Layout fixture ${i}`, executionRoot: "/private/tmp", workflowVersionId: null, operationId: crypto.randomUUID() } });
          expect(response.ok()).toBeTruthy();
          ids.push(projectId);
        }
        await open(page);
        const regions = page.locator(".mn-real-region");
        expect(await regions.count()).toBeGreaterThanOrEqual(14);
        const hud = await page.getByTestId("hud").boundingBox();
        expect(hud).not.toBeNull();
        for (const region of await regions.all()) {
          const box = await region.boundingBox();
          expect(box!.y + box!.height).toBeLessThanOrEqual(hud!.y - 8);
        }
        await check(page, info, "map-fit-many");
      } finally {
        for (const projectId of ids) {
          const response = await request.post(`${testBridge}/next/items/action`, { headers, data: { type: "deleteProject", projectId, operationId: crypto.randomUUID() } });
          expect(response.ok()).toBeTruthy();
        }
      }
    });
    for (const view of ["board", "tree", "form", "prose", "graph"] as const) test(`project ${view}`, async ({ page }, info) => {
      await open(page); await openProject(page, busiest.id);
      await page.getByTestId(view === "board" || view === "graph" ? `wf-${view}` : `setupsw-${view}`).click();
      await check(page, info, `project-${view}`, undefined);
    });
    test("project graph editing", async ({ page }, info) => {
      await open(page); await openProject(page, busiest.id);
      await page.getByTestId("wf-graph").click();
      await page.getByTestId("graph-edit").click();
      await expect(page.getByTestId("graph-editor").getByTestId("lane-canvas")).toHaveAttribute("data-layout-ready", "true");
      await page.getByTestId("graph-editor").getByTestId("wn-planning").click();
      const bounds = await page.getByTestId("graph-editor").evaluate((root) => {
        const canvas = root.querySelector(".graph-editor-canvas")!.getBoundingClientRect();
        return [...root.querySelectorAll(".lc-frame")].map((element) => { const box = element.getBoundingClientRect(); return { left: box.left - canvas.left, right: box.right - canvas.right }; });
      });
      for (const lane of bounds) { expect(lane.left).toBeGreaterThanOrEqual(-1); expect(lane.right).toBeLessThanOrEqual(1); }
      const clipped = await page.getByTestId("graph-editor").evaluate((root) => [...root.querySelectorAll<HTMLElement>(".lcn b")].filter((element) => element.scrollHeight > element.clientHeight + 1).map((element) => element.textContent));
      expect(clipped).toEqual([]);
      await check(page, info, "project-graph-edit");
    });
    for (const screen of ["layers", "inbox", "palette", "library", "recently-deleted"] as const) test(screen, async ({ page }, info) => {
      await open(page);
      if (screen === "layers") await page.getByRole("button", { name: "Layers", exact: true }).click();
      if (screen === "inbox") await page.getByTestId("tab-inbox").click();
      if (["palette", "library", "recently-deleted"].includes(screen)) {
        await page.keyboard.press("Control+k");
        if (screen === "library") { await page.getByTestId("palette-input").fill("Workflows"); await page.getByTestId("cmd-lib-store").click(); }
        if (screen === "recently-deleted") { await page.getByTestId("palette-input").fill("Recently deleted"); await page.getByTestId("cmd-recently-deleted").click(); }
      }
      await check(page, info, screen);
    });
    test("inbox side panel", async ({ page }, info) => {
      await open(page);
      const panel = page.getByTestId("inbox-panel-wrap");
      await expect(panel).toBeVisible();
      await check(page, info, "inbox-panel");
      const group = panel.getByTestId(`ix-group-${busiest.id}`);
      const name = group.locator(".mn-pgt b");
      await expect(name).toHaveAttribute("title", busiest.name);
      const bounds = await group.evaluate((el) => {
        const list = el.closest(".mn-ixb")!.getBoundingClientRect();
        const targets = [...el.querySelectorAll(".mn-pgt, .pl-count, .mn-tgh, .mn-rowwrap")];
        return targets.map((target) => {
          const r = target.getBoundingClientRect();
          return { kind: target.className, left: r.left - list.left, right: list.right - r.right };
        });
      });
      expect(bounds.length).toBeGreaterThan(2);
      expect(bounds.filter((r) => r.left < 8 || r.right < 8)).toEqual([]);
    });
    test("chat with tool log and image", async ({ page, request }, info) => {
      const chat = (await scenario(request)).chats.find((c) => c.role === "reviewer")!;
      await open(page); await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill(chat.name); await page.getByTestId(`cmd-chat-${chat.id}`).click();
      const log = page.getByRole("button", { name: /Log \(/ }).first(); await log.click();
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
      await page.getByTestId("composer-file").setInputFiles({ name: "layout.png", mimeType: "image/png", buffer: png });
      await page.getByTestId("composer-input").fill("Inspect image"); await page.getByTestId("composer-send").click();
      await expect(page.getByTestId("msg-you").filter({ hasText: "Inspect image" }).last().locator("img")).toBeVisible();
      await check(page, info, "chat");
    });
    test("large import preview", async ({ page }, info) => {
      const dir = process.env.MAST_NEXT_IMPORT_SOURCE!;
      const longName = `Layout ${"W".repeat(113)}`;
      const rows = [{ id: "layout-space", kind: "spaces", fields: { path: longName } }, ...Array.from({ length: 220 }, (_, i) => ({ id: `layout-${i}`, kind: "workItems", fields: { spaceId: "layout-space", title: `Ticket ${i}`, status: "active", parentWorkItemId: null, createdAt: 1, updatedAt: 1 } }))];
      const registry = join(dir, "registry.json"); writeFileSync(registry, JSON.stringify({ v: 1, rows }));
      execFileSync("sqlite3", [join(dir, "docs.sqlite3"), `DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
      await open(page); await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill("Import a project"); await page.getByTestId("cmd-import-project").click();
      const dialog = page.getByRole("dialog", { name: "Import a project" }); await dialog.getByRole("button", { name: "Read from Mast" }).click(); await dialog.getByLabel("Project").selectOption("space:layout-space");
      await expect(dialog.getByLabel("Project")).toHaveAttribute("title", longName);
      await expect(dialog.getByLabel("Project")).toHaveCSS("text-overflow", "ellipsis");
      await check(page, info, "import-selector");
      await dialog.getByRole("button", { name: "Preview" }).click(); await expect(dialog.locator("tbody tr")).toHaveCount(220);
      await check(page, info, "import-preview");
    });
  });
}

test("geometry detector catches oversized, overlapping and overflowing text", async ({ page }) => {
  await page.setContent('<div style="position:relative"><span style="font-size:50px">Large text</span><span style="position:absolute;left:0;top:0">Collision</span><div style="width:30px;white-space:nowrap;overflow:hidden">Overflowing words</div></div>');
  const issues = await layoutIssues(page);
  expect(issues.some((i) => i.kind === "font" && i.detail.includes("Large text"))).toBeTruthy();
  expect(issues.some((i) => i.kind === "text-overlap")).toBeTruthy();
  expect(issues.some((i) => i.kind === "overflow")).toBeTruthy();
  await page.setContent('<div style="position:relative"><section data-testid="frame-items" style="position:absolute;left:0;top:0;width:100px;height:100px"></section><button class="lcn" style="position:absolute;left:10px;top:10px;width:100px;height:40px">Node one</button><button class="lcn" style="position:absolute;left:50px;top:10px;width:100px;height:40px">Node two</button><span style="position:absolute;left:65px;top:20px">Edge label</span><p data-testid="lane-legend" style="position:absolute;left:80px;top:70px;width:80px">Legend</p></div>');
  const graph = await layoutIssues(page);
  expect(graph.some((i) => i.kind === "box-overlap")).toBeTruthy();
  expect(graph.some((i) => i.kind === "text-box-overlap" && i.detail.includes("Edge label"))).toBeTruthy();
  expect(graph.some((i) => i.kind === "lane-overflow")).toBeTruthy();
});
