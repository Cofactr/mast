import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { busiest, open, openProject, testBridge, testOrigin } from "./next-helpers";

for (const width of [1100, 1440]) {
  for (const version of ["v1", "v2", "v3", "fixture"]) {
    test(`lane geometry ${version} at ${width}px`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 900 });
      let projectId = busiest.id;
      if (version !== "fixture") {
        const library = await (await request.get(`${testBridge}/next/workflows`, { headers: { Origin: testOrigin } })).json();
        const source = library.versions.find((item: { id: string }) => item.id === "cofactr-project-initial");
        expect(source).toBeTruthy();
        const workflow = structuredClone(source);
        workflow.id = `geometry-${version}-${crypto.randomUUID()}`;
        const definitionPath =
          version === "v3"
            ? "../../crates/workflow/tests/fixtures/cofactr-project.json"
            : `../../crates/next-core/fixtures/cofactr-project-${version}.json`;
        workflow.definition = JSON.parse(readFileSync(definitionPath, "utf8"));
        const saved = await request.post(`${testBridge}/next/workflows/action`, {
          headers: { Origin: testOrigin },
          data: { type: "saveVersion", version: workflow, operationId: crypto.randomUUID() },
        });
        expect(saved.ok(), await saved.text()).toBeTruthy();
        projectId = crypto.randomUUID();
        const response = await request.post(`${testBridge}/next/projects/create`, {
          headers: { Origin: testOrigin },
          data: {
            projectId,
            name: `Geometry ${version} ${width}`,
            executionRoot: "/private/tmp",
            workflowVersionId: workflow.id,
            operationId: crypto.randomUUID(),
          },
        });
        expect(response.ok(), await response.text()).toBeTruthy();
      }
      await open(page);
      await openProject(page, projectId);
      await page.getByTestId("wf-graph").click();
      const graph = page.getByTestId("lane-canvas");
      await expect(graph).toBeVisible();
      await expect(graph).toHaveAttribute("data-layout-ready", "true");
      if (version === "v3" && width === 1440 && process.env.MAST_NEXT_LANE_SCREENSHOT === "1")
        await graph.screenshot({ path: "/private/tmp/next-lane-layout-after.png" });
      const geometry = await graph.evaluate((root) => {
        const rect = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
        };
        const describe = (el: Element) => ({
          name: el.getAttribute("data-testid") || el.textContent?.trim() || el.className.toString(),
          ...rect(el),
        });
        const visible = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const frames = [...root.querySelectorAll(".lc-frame")].filter(visible).map(describe);
        const objects = [...root.querySelectorAll(".lcn, .lc-doc, .lc-lane, .lc-end, .lc-frame header, .lc-empty, .lc-e text")]
          .filter(visible)
          .map(describe);
        const nested = [...root.querySelectorAll(".lcn, .lc-doc, .lc-lane")].filter(visible).map((parent) => ({
          parent: describe(parent),
          children: [...parent.querySelectorAll("b, span, .lc-flag")].filter(visible).map(describe),
        }));
        const nodeBoxes = [...root.querySelectorAll("[data-graph-id]")]
          .filter(visible)
          .map((node) => ({ id: node.getAttribute("data-graph-id"), ...describe(node) }));
        const crossings: string[] = [];
        for (const path of root.querySelectorAll<SVGPathElement>(".lc-e path")) {
          const owner = path.parentElement!;
          const from = owner.getAttribute("data-edge-from"),
            to = owner.getAttribute("data-edge-to");
          const matrix = path.getScreenCTM();
          if (!matrix) continue;
          const points = [...(path.getAttribute("d") ?? "").matchAll(/[ML](-?[0-9.]+),(-?[0-9.]+)/g)].map((match) =>
            new DOMPoint(Number(match[1]), Number(match[2])).matrixTransform(matrix),
          );
          for (const [index, point] of points.slice(0, -1).entries()) {
            const end = points[index + 1];
            if (Math.abs(point.x - end.x) > 0.5 && Math.abs(point.y - end.y) > 0.5) crossings.push(`${from} → ${to} is not orthogonal`);
            for (const box of nodeBoxes) {
              if (box.id === from || box.id === to) continue;
              const horizontal =
                Math.abs(point.y - end.y) < 0.5 &&
                point.y > box.y + 0.5 &&
                point.y < box.bottom - 0.5 &&
                Math.max(point.x, end.x) > box.x + 0.5 &&
                Math.min(point.x, end.x) < box.right - 0.5;
              const vertical =
                Math.abs(point.x - end.x) < 0.5 &&
                point.x > box.x + 0.5 &&
                point.x < box.right - 0.5 &&
                Math.max(point.y, end.y) > box.y + 0.5 &&
                Math.min(point.y, end.y) < box.bottom - 0.5;
              if (horizontal || vertical) crossings.push(`${from} → ${to} crosses ${box.name}`);
            }
          }
        }
        const legend = root.querySelector('[data-testid="lane-legend"]');
        const footer = root.querySelector('[data-testid="lane-count"]');
        return {
          frames,
          objects,
          nested,
          crossings,
          legend: legend && visible(legend) ? describe(legend) : null,
          footer: footer && visible(footer) ? describe(footer) : null,
        };
      });
      if (version === "fixture") {
        const lanes = graph.locator('[data-testid^="lane-"]').filter({ has: page.locator(".lc-lane") });
        expect(await lanes.count()).toBeGreaterThan(0);
        for (const lane of await lanes.all()) {
          const id = (await lane.getAttribute("data-testid"))!.slice("lane-".length);
          await expect(graph.getByTestId(`lane-edges-${id}`)).toHaveCount(1);
          expect(await lane.locator(".lcn").count()).toBeGreaterThan(0);
        }
      }
      expect(geometry.frames.length).toBeGreaterThan(0);
      expect(geometry.crossings).toEqual([]);
      for (const frame of await graph.locator(".lc-frame").all()) await expect(frame.locator("header b")).not.toBeEmpty();
      const top = Math.min(...geometry.frames.map((frame) => frame.y));
      for (const frame of geometry.frames) expect.soft(Math.abs(frame.y - top), `${frame.name} top alignment`).toBeLessThanOrEqual(2);
      expect(geometry.objects.length).toBeGreaterThan(0);
      const intersects = (a: (typeof geometry.objects)[number], b: (typeof geometry.objects)[number]) =>
        Math.min(a.right, b.right) - Math.max(a.x, b.x) > 0 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 0;
      for (const [i, object] of geometry.objects.entries()) {
        const frame = geometry.frames.find(
          (f) => object.x >= f.x - 1 && object.y >= f.y - 1 && object.right <= f.right + 1 && object.bottom <= f.bottom + 1,
        );
        expect.soft(frame, `${object.name} must fit inside a lane`).toBeTruthy();
        for (const other of geometry.objects.slice(i + 1))
          expect.soft(intersects(object, other), `${object.name} overlaps ${other.name}`).toBeFalsy();
      }
      for (const { parent, children } of geometry.nested) {
        for (const [i, child] of children.entries()) {
          expect
            .soft(
              child.x >= parent.x - 1 && child.y >= parent.y - 1 && child.right <= parent.right + 1 && child.bottom <= parent.bottom + 1,
              `${child.name} must fit in ${parent.name}`,
            )
            .toBeTruthy();
          for (const other of children.slice(i + 1))
            expect.soft(intersects(child, other), `${child.name} overlaps ${other.name}`).toBeFalsy();
        }
      }
      expect(geometry.legend).toBeNull();
      if (geometry.footer) for (const frame of geometry.frames) expect.soft(geometry.footer.y).toBeGreaterThanOrEqual(frame.bottom);
      if (version !== "fixture") expect(geometry.footer).toBeNull();
    });
  }
}
