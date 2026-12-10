import { expect, test } from "@playwright/test";
import { open } from "./next-helpers";

test("ELK worker caches identical graphs", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const module = await import("/src/concepts/next/wf/laneLayout.ts");
    const graph = {
      id: "root",
      layoutOptions: { "elk.algorithm": "layered", "elk.direction": "DOWN", "elk.edgeRouting": "ORTHOGONAL" },
      children: [
        { id: "a", width: 100, height: 50 },
        { id: "b", width: 100, height: 50 },
      ],
      edges: [{ id: "a-b", sources: ["a"], targets: ["b"] }],
    };
    const before = module.laneLayoutCalls();
    const first = await module.layoutLanes(graph);
    const second = await module.layoutLanes(graph);
    return {
      calls: module.laneLayoutCalls() - before,
      same: first === second,
      children: first.children?.length,
      sections: first.edges?.[0].sections?.length,
    };
  });
  expect(result.calls).toBe(1);
  expect(result.same).toBe(true);
  expect(result.children).toBe(2);
  expect(result.sections).toBeGreaterThan(0);
});
