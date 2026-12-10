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
      if (version === "v3" && width === 1440 && process.env.MAST_NEXT_LANE_SCREENSHOT === "1") {
        // Scale only the capture to show the whole graph in the scrollable viewport.
        await graph.screenshot({
          path: "/private/tmp/next-lane-layout-after.png",
          style: ".lc[data-testid='lane-canvas'] { zoom: 0.8 !important; }",
        });
      }
      if (version === "v3") {
        const approval = graph.locator('[data-edge-from="pre:approve-plan"][data-edge-to="fan-anchor"]');
        await expect(approval.locator("text")).toHaveText("approved");
        const answer = graph.locator('[data-edge-from="pre:planning"][data-edge-to="side:answer-questions"]');
        const design = graph.locator('[data-edge-from="pre:planning"][data-edge-to="side:choose-design"]');
        const channel = async (path: typeof answer) => {
          const d = await path.locator("path").getAttribute("d");
          return Number(d!.match(/L(-?[0-9.]+),/)![1]);
        };
        const [answerX, designX] = await Promise.all([channel(answer), channel(design)]);
        expect(designX - answerX).toBeGreaterThanOrEqual(8);
        expect(designX - answerX).toBeLessThanOrEqual(12);
      }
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
        const routes = new Map<
          string,
          { fromLane: string; toLane: string; fromNode: string; toNode: string; parts: Map<string, DOMPoint[]> }
        >();
        for (const path of root.querySelectorAll<SVGPathElement>(".lc-e path")) {
          const owner = path.parentElement!;
          const from = owner.getAttribute("data-edge-from"),
            to = owner.getAttribute("data-edge-to");
          const matrix = path.getScreenCTM();
          if (!matrix) continue;
          const points = [...(path.getAttribute("d") ?? "").matchAll(/[ML](-?[0-9.]+),(-?[0-9.]+)/g)].map((match) =>
            new DOMPoint(Number(match[1]), Number(match[2])).matrixTransform(matrix),
          );
          const fromLane = owner.getAttribute("data-edge-from-lane"),
            toLane = owner.getAttribute("data-edge-to-lane"),
            part = owner.getAttribute("data-edge-part");
          if (from && to && fromLane && toLane && fromLane !== toLane && part) {
            const routeId = owner.getAttribute("data-edge-route");
            if (!routeId) {
              crossings.push(`${from} → ${to}: missing route id`);
              continue;
            }
            const routeKey = `${from} → ${to} (${routeId})`;
            const route = routes.get(routeKey) ?? { fromLane, toLane, fromNode: from, toNode: to, parts: new Map<string, DOMPoint[]>() };
            route.parts.set(part, points);
            routes.set(routeKey, route);
          }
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
        const routeErrors: string[] = [];
        for (const [name, route] of routes) {
          const source = frames.find((frame) => frame.name === `frame-${route.fromLane.replace(/-lane$/, "")}`);
          const target = frames.find((frame) => frame.name === `frame-${route.toLane.replace(/-lane$/, "")}`);
          if (!source || !target) {
            routeErrors.push(`${name}: missing lane`);
            continue;
          }
          const bounds = {
            x: Math.min(source.x, target.x),
            y: Math.min(source.y, target.y),
            right: Math.max(source.right, target.right),
            bottom: Math.max(source.bottom, target.bottom),
          };
          const points = route.parts.get("whole") ?? ["source", "bridge", "target"].flatMap((part) => route.parts.get(part) ?? []);
          if (points.length < 4) {
            routeErrors.push(`${name}: incomplete route`);
            continue;
          }
          if (points.some((p) => p.x < bounds.x - 1 || p.x > bounds.right + 1 || p.y < bounds.y - 1 || p.y > bounds.bottom + 1))
            routeErrors.push(`${name}: outside lane bounds`);
          const sourceNode = nodeBoxes.find((node) => node.id === route.fromNode);
          const targetNode = nodeBoxes.find((node) => node.id === route.toNode);
          const forward = source.x < target.x;
          if (sourceNode && Math.abs(points[0].x - (forward ? sourceNode.right : sourceNode.x)) > 1)
            routeErrors.push(`${name}: does not leave source side`);
          if (targetNode && Math.abs(points.at(-1)!.x - (forward ? targetNode.x : targetNode.right)) > 1)
            routeErrors.push(`${name}: does not enter target side`);
          const intermediate = frames.filter(
            (frame) =>
              frame.name !== source.name &&
              frame.name !== target.name &&
              frame.x >= Math.min(source.right, target.right) &&
              frame.right <= Math.max(source.x, target.x),
          );
          for (let i = 1; i < points.length; i++) {
            const a = points[i - 1],
              b = points[i];
            for (const frame of intermediate) {
              const horizontal =
                Math.abs(a.y - b.y) < 0.5 &&
                a.y > frame.y + 0.5 &&
                a.y < frame.bottom - 0.5 &&
                Math.max(a.x, b.x) > frame.x + 0.5 &&
                Math.min(a.x, b.x) < frame.right - 0.5;
              const vertical =
                Math.abs(a.x - b.x) < 0.5 &&
                a.x > frame.x + 0.5 &&
                a.x < frame.right - 0.5 &&
                Math.max(a.y, b.y) > frame.y + 0.5 &&
                Math.min(a.y, b.y) < frame.bottom - 0.5;
              if (horizontal || vertical) routeErrors.push(`${name}: crosses ${frame.name}`);
            }
          }
          const turns: string[] = [];
          for (let i = 1; i < points.length; i++) {
            const dx = points[i].x - points[i - 1].x,
              dy = points[i].y - points[i - 1].y;
            if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
            const direction = Math.abs(dx) > Math.abs(dy) ? "h" : "v";
            if (turns.at(-1) !== direction) turns.push(direction);
          }
          const limit = name.startsWith("pre:planning → side:") ? 2 : 3;
          if (turns.length - 1 > limit) routeErrors.push(`${name}: ${turns.length - 1} bends (maximum ${limit})`);
        }
        const legend = root.querySelector('[data-testid="lane-legend"]');
        const footer = root.querySelector('[data-testid="lane-count"]');
        return {
          frames,
          objects,
          nested,
          crossings,
          routeErrors,
          crossLaneRoutes: routes.size,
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
      expect(geometry.crossLaneRoutes).toBeGreaterThan(0);
      expect(geometry.routeErrors).toEqual([]);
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
