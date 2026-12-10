import { expect, test } from "@playwright/test";
import { activeRunOf, busiest, counts, fixture, open, openProject, scenario, ticketsOf } from "./next-helpers";
import type { Page } from "@playwright/test";

async function projectControl(page: Page, id: string) {
  const title = page.getByTestId(`region-title-${id}`);
  return await title.isVisible() ? title : page.getByTestId(`region-overview-${id}`);
}

/** The canvas Map on the real-shaped fixture. */
test.describe("map", () => {
  test("every project is a region, laid out without positions in the store", async ({ page }) => {
    const w = await open(page);
    await expect(page.getByTestId("tab-map")).toBeVisible();
    for (const p of fixture.projects) {
      const control = await projectControl(page, p.id);
      await expect(control).toBeVisible();
      await expect(control).toHaveAccessibleName(p.name);
      const font = await control.evaluate((element) => parseFloat(getComputedStyle(element.querySelector('.rg-overview-name') ?? element).fontSize) * new DOMMatrix(getComputedStyle(element.closest('[data-testid="world"]')!).transform).a);
      expect(font).toBeGreaterThanOrEqual(11);
    }
    w.clean();
  });
  test("each region says how many decisions are waiting in its project", async ({ page, request }) => {
    const by = (await counts(request)).byProject;
    await open(page);
    for (const p of fixture.projects.slice(0, 4)) {
      const n = by[p.id] ?? 0;
      await expect(page.getByTestId(`region-sum-${p.id}`)).toContainText(`${n} ${n === 1 ? "decision" : "decisions"}`);
    }
  });
  test("a region title opens its project", async ({ page }) => {
    await open(page);
    const p = fixture.projects.find((x) => ticketsOf(x.id).length > 0)!;
    await openProject(page, p.id);
  });
  test("the Map starts with project summaries and shows the current step after zooming in", async ({ page, request }) => {
    expect(activeRunOf(await scenario(request))).toBeTruthy();
    const w = await open(page);
    await expect(page.locator("[data-level]").first()).toHaveAttribute("data-level", "1");
    const current = page.locator(`[data-testid^="node-flow-${busiest.id}-"].cur`);
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAttribute("data-state", /running|waiting/);
    await expect(current).toBeHidden();
    await expect(page.getByTestId(`region-overview-${busiest.id}`)).toBeVisible();
    await page.getByTestId(`region-${busiest.id}`).dispatchEvent("click");
    await expect(current).toBeVisible();
    w.clean();
  });
  test("zooming back into a workflow starts on the run's current step", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("follow")).toHaveAttribute("aria-pressed", "true");
    const level = page.locator("[data-level]").first();
    const lane = page.locator(`[data-testid^="node-flow-${busiest.id}-"]`);
    const current = (await lane.locator("xpath=self::*[contains(@class,' cur')]").first().getAttribute("data-testid"))!;
    // Open a project summary, then zoom to the run's current step.
    await page.getByTestId(`region-${busiest.id}`).dispatchEvent("click");
    await expect(level).toHaveAttribute("data-level", "2");
    await page.getByTestId("zoom-in").click();
    await expect(level).toHaveAttribute("data-level", "3");
    await expect(page.getByTestId(current)).toHaveClass(/\bsel\b/);
  });
});

test("project titles are readable and clickable at 1100 pixels with Inbox open", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page);
  const title = await projectControl(page, busiest.id);
  await expect(title).toBeVisible();
  await expect(title).toHaveAccessibleName(busiest.name);
  const fontSize = await title.evaluate((element) => parseFloat(getComputedStyle(element.querySelector('.rg-overview-name') ?? element).fontSize) * new DOMMatrix(getComputedStyle(element.closest('[data-testid="world"]')!).transform).a);
  expect(fontSize).toBeGreaterThanOrEqual(10);
  await title.click();
  await expect(page.getByTestId("project-hub")).toBeVisible();
  await expect(page.getByTestId("project-title")).toHaveText(busiest.name);
});

test("a project summary opens its project with Enter", async ({ page }) => {
  await open(page);
  const card = page.getByTestId(`region-overview-${busiest.id}`);
  await expect(card).toBeVisible();
  await expect(card).toHaveAccessibleName(busiest.name);
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("project-hub")).toBeVisible();
  await expect(page.getByTestId("project-title")).toHaveText(busiest.name);
});

test("a detailed project title opens its project with Enter", async ({ page }) => {
  await open(page);
  await page.getByTestId(`region-${busiest.id}`).dispatchEvent("click");
  await expect(page.getByTestId("canvas-root")).toHaveAttribute("data-level", "2");
  const title = page.getByTestId(`region-title-${busiest.id}`);
  await expect(title).toBeVisible();
  await expect(title).toHaveAccessibleName(busiest.name);
  await title.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("project-title")).toHaveText(busiest.name);
});

test("project headers stay inside their regions and above nodes at every scale", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page);
  await expect(page.getByTestId("inbox-panel-wrap")).toBeVisible();
  const region = page.getByTestId(`region-${busiest.id}`);
  const title = page.getByTestId(`region-title-${busiest.id}`);
  const verify = async (expectTruncation = false, summary = false) => {
    const geometry = await region.evaluate((element, isSummary) => {
      const name = element.querySelector<HTMLElement>(isSummary ? ".rg-overview-name" : ".mn-region-title")!;
      const rect = (node: Element) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
      const world = element.closest<HTMLElement>('[data-testid="world"]')!;
      const status = element.querySelector<HTMLElement>(isSummary ? ".rg-overview-meta" : ".rg-head .cst")!;
      const workflow = element.querySelector<HTMLElement>(".rg-head .rg-workflow")!;
      return { region: rect(element), title: rect(name), workflow: rect(workflow), nodes: [...element.querySelectorAll(".cn")].filter((node) => getComputedStyle(node.closest(".wfb")!).display !== "none").map(rect), scale: new DOMMatrix(getComputedStyle(world).transform).a, font: parseFloat(getComputedStyle(name).fontSize), statusFont: parseFloat(getComputedStyle(status).fontSize), weight: getComputedStyle(name).fontWeight, overflow: getComputedStyle(name).textOverflow, scrollWidth: name.scrollWidth, clientWidth: name.clientWidth, tooltip: isSummary ? name.parentElement!.title : name.title, text: name.textContent };
    }, summary);
    expect(geometry.font * geometry.scale).toBeGreaterThanOrEqual(11);
    expect(geometry.font * geometry.scale).toBeLessThanOrEqual(18);
    expect(geometry.statusFont * geometry.scale).toBeGreaterThanOrEqual(11);
    expect(geometry.statusFont * geometry.scale).toBeLessThanOrEqual(13);
    expect(geometry.weight).toBe("600");
    expect(geometry.title.left).toBeGreaterThanOrEqual(geometry.region.left);
    expect(geometry.title.right).toBeLessThanOrEqual(geometry.region.right);
    expect(geometry.title.top).toBeGreaterThanOrEqual(geometry.region.top);
    expect(geometry.title.bottom).toBeLessThanOrEqual(geometry.region.bottom);
    if (summary) expect(geometry.nodes.length).toBe(0); else expect(geometry.nodes.length).toBeGreaterThan(0);
    for (const node of geometry.nodes) {
      expect(geometry.title.bottom).toBeLessThanOrEqual(node.top);
      expect(geometry.workflow.bottom).toBeLessThanOrEqual(node.top);
    }
    expect(geometry.overflow).toBe("ellipsis");
    if (expectTruncation) expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
    expect(geometry.tooltip).toBe(geometry.text);
  };
  await verify(true, true); // the real fit-all camera at 1100 px with Inbox open
  await region.dispatchEvent("click");
  await expect(page.getByTestId("canvas-root")).toHaveAttribute("data-level", "2");
  await expect.poll(() => page.getByTestId("world").evaluate((world) => Math.abs(new DOMMatrix(getComputedStyle(world).transform).a - Number((world as HTMLElement).dataset.k)))).toBeLessThan(0.005);
  await verify(); // the semantic Project zoom uses the application's computed scale
  for (const scale of [1, 2]) {
    // Exercise exact scales, including 2x, which the current semantic zoom controls do not expose.
    await region.evaluate((element, k) => {
      const world = element.closest<HTMLElement>('[data-testid="world"]')!;
      const stage = world.parentElement!;
      for (const [name, size] of Object.entries({ "--region-title-size": 16, "--region-meta-size": 12, "--region-inset": 8, "--region-head-top": 6, "--region-head-height": 22, "--region-gap": 8, "--region-content-top": 34 })) stage.style.setProperty(name, `${size / k}px`);
      world.style.transition = "none";
      world.style.transform = `translate(${30 - (element as HTMLElement).offsetLeft * k}px, ${90 - (element as HTMLElement).offsetTop * k}px) scale(${k})`;
    }, scale);
    await verify();
    if (scale === 1 && process.env.MAST_NEXT_CAPTURE_MAP_HEADER) await page.screenshot({ path: "/private/tmp/next-map-header-after.png" });
  }
});
