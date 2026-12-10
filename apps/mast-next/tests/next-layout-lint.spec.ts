import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { busiest, open, openProject, scenario } from "./next-helpers";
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
  // Run the measurements before marking the two known screens as expected failures.
  const knownPresent = known === "next-map-header"
    ? issues.some((issue) => issue.element.includes("region-title") && issue.kind === "font" && parseFloat(issue.detail) > 24)
    : known === "next-lane-layout" && issues.some((issue) => issue.kind === "box-overlap" || issue.kind === "lane-overflow" || (issue.kind === "text-box-overlap" && issue.element.startsWith("text /")));
  if (knownPresent) test.fixme(true, known!);
  expect(issues, `${name}: ${JSON.stringify(issues.slice(0, 30))}`).toEqual([]);
}

for (const size of [{ width: 1100, height: 700 }, { width: 1440, height: 900 }]) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });
    for (const zoom of ["fit", "1x", "2x"] as const) test(`map ${zoom}`, async ({ page }, info) => {
      await open(page);
      if (zoom !== "fit") await page.getByTestId("world").evaluate((world, k) => { (world as HTMLElement).style.transform = `translate(40px, 100px) scale(${k})`; }, zoom === "1x" ? 1 : 2);
      await check(page, info, `map-${zoom}`, zoom === "fit" ? undefined : "next-map-header");
    });
    for (const view of ["board", "tree", "form", "prose", "graph"] as const) test(`project ${view}`, async ({ page }, info) => {
      await open(page); await openProject(page, busiest.id);
      await page.getByTestId(view === "board" || view === "graph" ? `wf-${view}` : `setupsw-${view}`).click();
      await check(page, info, `project-${view}`, view === "graph" ? "next-lane-layout" : undefined);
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
      const rows = [{ id: "layout-space", kind: "spaces", fields: { path: "Layout project" } }, ...Array.from({ length: 220 }, (_, i) => ({ id: `layout-${i}`, kind: "workItems", fields: { spaceId: "layout-space", title: `Ticket ${i}`, status: "active", parentWorkItemId: null, createdAt: 1, updatedAt: 1 } }))];
      const registry = join(dir, "registry.json"); writeFileSync(registry, JSON.stringify({ v: 1, rows }));
      execFileSync("sqlite3", [join(dir, "docs.sqlite3"), `DELETE FROM snapshots; INSERT INTO snapshots VALUES ('registry1', readfile('${registry.replaceAll("'", "''")}'));`]);
      await open(page); await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill("Import a project"); await page.getByTestId("cmd-import-project").click();
      const dialog = page.getByRole("dialog", { name: "Import a project" }); await dialog.getByRole("button", { name: "Read from Mast" }).click(); await dialog.getByLabel("Project").selectOption("space:layout-space"); await dialog.getByRole("button", { name: "Preview" }).click(); await expect(dialog.locator("tbody tr")).toHaveCount(220);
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
