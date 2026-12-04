import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";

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

/** Open the app on the real store and wait for the first snapshots. */
export async function open(page: Page, path = "/") {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(path);
  await expect(page.getByTestId("next-app")).toBeVisible();
  return { clean: () => expect(errors, errors.join("\n")).toEqual([]) };
}
/** Turn Read-only off through the Layers menu. The bridge store is a temp directory, so writes are safe. */
export async function writable(page: Page) {
  await page.getByRole("button", { name: "Layers" }).click();
  const sw = page.getByTestId("read-only-switch");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect(sw).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Escape");
}
