import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const testBridge = process.env.MAST_NEXT_TEST_BRIDGE ?? "http://127.0.0.1:5185";
export const testOrigin = process.env.MAST_NEXT_TEST_VITE ?? "http://127.0.0.1:5180";

/** The real-shaped fixture the dev bridge is seeded from: 8 projects, 944 tickets, 1,477 asks. Names are placeholders. */
interface Fixture {
  projects: { id: string; name: string; workflowId: string }[];
  tickets: { id: string; projectId: string; title: string; nodeId: string | null; status: string }[];
  dependencies: { ticketId: string; dependsOnTicketId: string }[];
  asks: {
    id: string;
    projectId: string;
    ticketId: string | null;
    kind: string;
    title: string;
    destructive?: boolean;
    options: { key: string; label: string; danger: boolean }[];
    resolution: unknown | null;
  }[];
}
export const fixture: Fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../crates/next-core/tests/fixtures/real/fixture.json"), "utf8"),
);
export const openAsks = fixture.asks.filter((a) => !a.resolution);
export const openByProject = (pid: string) => openAsks.filter((a) => a.projectId === pid).length;
export const ticketsOf = (pid: string) => fixture.tickets.filter((t) => t.projectId === pid);
/** The project with the most open asks, so every screen has something to show. */
export const busiest = [...fixture.projects].sort((a, b) => openByProject(b.id) - openByProject(a.id))[0];

/** How long to wait for the app after navigation or reload. Startup is bimodal (about 0.5 s or 1.2 s
 * on the Cofactr fixture, already so on 204d3fadf; item d0507816) and slower still under a parallel
 * gate, so the default 5 s gave one-off timeouts. Startup speed is checked by next-perf.spec.ts. */
export const appReadyTimeout = 15_000;

/** Wait for the app and its keyboard handler after navigation or reload. */
export async function waitForNextApp(page: Page, errorMessage = "") {
  await expect(page.getByTestId("next-app"), errorMessage).toBeVisible({ timeout: appReadyTimeout });
  await expect(page.getByTestId("next-app"), errorMessage).toHaveAttribute("data-shortcuts-ready", "true", { timeout: appReadyTimeout });
}
/** Open the app on the real store and wait for the first snapshots. */
export async function open(page: Page, path = "/") {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  // the stable fixture bridge predates the recovery endpoints, so its missing /next/projects/<id>/workflow, /next/interrupted-runs and /next/chats/<id>/queue/events are not a failure of the page yet
  page.on(
    "console",
    (m) =>
      m.type() === "error" &&
      !/interrupted-runs|queue\/events|projects\/[^/]+\/workflow|ERR_FAILED/.test(m.text()) &&
      errors.push(`console: ${m.text().slice(0, 300)}`),
  );
  await page.goto(path);
  // if the app does not come up, say why
  await waitForNextApp(page, errors.join("\n"));
  return { clean: () => expect(errors, errors.join("\n")).toEqual([]) };
}
/** Open a project from the Map. With eight projects the whole map is small, so the title is pressed in place rather than scrolled to. */
export async function projectControl(page: Page, id: string) {
  const title = page.getByTestId(`region-title-${id}`);
  return await title.isVisible() ? title : page.getByTestId(`region-overview-${id}`);
}

export async function openProject(page: Page, id: string) {
  await page.getByTestId(`region-title-${id}`).dispatchEvent("click");
  await expect(page.getByTestId("project-hub")).toBeVisible();
}

interface ScenarioAsk {
  id: string;
  kind: string;
  title: string;
  ticketId: string | null;
  runId: string | null;
  nodeId: string | null;
  destructive: boolean;
  inputs: string[];
  options: { key: string; label: string; danger: boolean }[];
  resolution: unknown | null;
}
/** The version of the workflow with the most steps: the scenario's, not the one-step sample under it. */
export const richest = (sc: { workflowVersions: { definition: { nodes: Record<string, unknown> } }[] }) =>
  [...sc.workflowVersions].sort((a, b) => Object.keys(b.definition.nodes).length - Object.keys(a.definition.nodes).length)[0].definition;
export interface Scenario {
  chats: { id: string; name: string; state: string; role: string | null; ticketId: string | null; waitingOnAskId: string | null }[];
  runs: { id: string; state: string; currentNode: string | null; startedAt: string | null }[];
  tickets: { id: string; nodeId: string | null; status: string }[];
  asks: ScenarioAsk[];
  evidence: { ticketId: string | null; kind: string; details: { kind: string } | null }[];
  reviews: { id: string; ticketId: string | null; state: string }[];
  workflowVersions: { definition: { name: string; start: string; nodes: Record<string, { title?: string }> } }[];
}
/** What the Cofactr scenario left in the busiest project, read from the bridge: the runs, chats, reviews and gates the specs check. */
export async function scenario(request: APIRequestContext): Promise<Scenario> {
  const r = await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers: { Origin: testOrigin } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()) as Scenario;
}
/** The open asks the bridge holds right now, in all and by project. The specs answer asks, so what a test expects is read at its start. */
export async function counts(request: APIRequestContext): Promise<{ total: number; byProject: Record<string, number> }> {
  const r = await request.get(`${testBridge}/next/global`, { headers: { Origin: testOrigin } });
  const g = (await r.json()) as { inbox: { groups: { projectId: string; asks: unknown[] }[] } };
  const byProject = Object.fromEntries(g.inbox.groups.map((x) => [x.projectId, x.asks.length]));
  return { total: Object.values(byProject).reduce((n, x) => n + x, 0), byProject };
}
/** The inbox with every group open. */
export async function inboxOpen(page: Page) {
  await page.getByTestId("tab-inbox").click();
  const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
  while (await closed.count()) await closed.first().click();
}
/** Open a piece of evidence from its inbox card. */
export async function openEvidence(page: Page, askId: string) {
  await page.getByTestId(`evidence-${askId}`).dispatchEvent("click");
  await expect(page.getByTestId("evidence-pane")).toBeVisible();
}

/** The run a project's lane shows: its most recently started one that is running or waiting. */
export const activeRunOf = (sc: Scenario) =>
  [...sc.runs]
    .filter((r) => (r.state === "waiting" || r.state === "running") && r.currentNode)
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))[0];
