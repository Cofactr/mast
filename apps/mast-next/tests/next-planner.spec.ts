import { expect, test, type APIRequestContext } from "@playwright/test";
import { fixture, inboxOpen, open, openProject, testBridge, testOrigin } from "./next-helpers";

/**
 * Held tickets, the plan-change feed and the planner chat, drawn from the store's own records. What a project holds is read from the
 * bridge, so the specs follow the fixture; when the fixture has no such records yet they skip, and nothing is stubbed in the page.
 */
interface Snap {
  project: { id: string };
  tickets: { id: string; title: string; hold?: { reason: string } | null }[];
  planChanges?: { id: string; ticketId: string; summary: string; state: "filed" | "routed" | "resolved"; plannerResponse: string | null }[];
  chatSessions?: { chatKey: string; chatId: string }[];
}
const snapshots = async (request: APIRequestContext): Promise<Snap[]> =>
  Promise.all(
    fixture.projects.map(async (p) =>
      (await request.get(`${testBridge}/next/projects/${p.id}`, { headers: { Origin: testOrigin } })).json(),
    ),
  );
const open_ = (s: Snap) => (s.planChanges ?? []).filter((c) => c.state !== "resolved");

test.describe("planner records", () => {
  test("the Board shows a held badge with its reason, and counts open plan changes per project and per ticket", async ({
    page,
    request,
  }) => {
    const snap = (await snapshots(request)).find((s) => s.tickets.some((t) => t.hold) || open_(s).length > 0);
    test.skip(!snap, "the fixture has no held ticket or plan change yet");
    await open(page);
    await openProject(page, snap!.project.id);
    for (const t of snap!.tickets.filter((x) => x.hold)) {
      await expect(page.getByTestId(`held-${t.id}`)).toBeVisible();
      await expect(page.getByTestId(`held-reason-${t.id}`)).toHaveText(t.hold!.reason);
    }
    const total = open_(snap!).length;
    if (total > 0) await expect(page.getByTestId("board-plan-changes")).toHaveAttribute("data-count", String(total));
    for (const t of snap!.tickets) {
      const n = open_(snap!).filter((c) => c.ticketId === t.id).length;
      if (n > 0) await expect(page.getByTestId(`plan-changes-${t.id}`)).toHaveAttribute("data-count", String(n));
      else await expect(page.getByTestId(`plan-changes-${t.id}`)).toHaveCount(0);
    }
  });

  test("the project hub lists every plan change with its ticket, summary, state and the planner's response", async ({ page, request }) => {
    const snap = (await snapshots(request)).find((s) => (s.planChanges ?? []).length > 0);
    test.skip(!snap, "the fixture has no plan change yet");
    await open(page);
    await openProject(page, snap!.project.id);
    const feed = page.getByTestId("plan-change-feed");
    await expect(feed).toHaveAttribute("data-open", String(open_(snap!).length));
    for (const c of snap!.planChanges!) {
      await expect(feed.getByTestId(`plan-change-ticket-${c.id}`)).toHaveText(c.ticketId);
      await expect(feed.getByTestId(`plan-change-summary-${c.id}`)).toHaveText(c.summary);
      await expect(feed.getByTestId(`plan-change-${c.id}`)).toHaveAttribute("data-state", c.state);
      if (c.plannerResponse) await expect(feed.getByTestId(`plan-change-response-${c.id}`)).toContainText(c.plannerResponse);
      else await expect(feed.getByTestId(`plan-change-response-${c.id}`)).toHaveCount(0);
    }
  });

  test("the planner chat is pinned in its project and opens in a tab", async ({ page, request }) => {
    const snap = (await snapshots(request)).find((s) => (s.chatSessions ?? []).some((c) => c.chatKey === "planner"));
    test.skip(!snap, "the fixture has no planner chat session yet");
    const planner = snap!.chatSessions!.find((c) => c.chatKey === "planner")!;
    await open(page);
    await openProject(page, snap!.project.id);
    await page.getByTestId("planner-chat").click();
    await expect(page.getByTestId(`tab-chat:${planner.chatId}`)).toBeVisible();
  });

  test("the Inbox and the Map count the open plan changes of their project", async ({ page, request }) => {
    const snap = (await snapshots(request)).find((s) => open_(s).length > 0);
    test.skip(!snap, "the fixture has no open plan change yet");
    const n = open_(snap!).length;
    await open(page);
    await expect(page.getByTestId(`region-plan-changes-${snap!.project.id}`)).toHaveAttribute("data-count", String(n));
    await inboxOpen(page);
    await expect(page.getByTestId(`ix-plan-changes-${snap!.project.id}`)).toHaveAttribute("data-count", String(n));
    for (const c of open_(snap!)) await expect(page.getByTestId(`plan-change-${c.id}`).first()).toBeVisible();
  });
});
