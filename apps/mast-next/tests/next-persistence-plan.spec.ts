import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { open, testBridge, testOrigin } from "./next-helpers";

test("approved plan tickets survive bridge restart", async ({ page, request }) => {
  const profile = process.env.MAST_NEXT_TEST_PROFILE!;
  const sql = (query: string) => execFileSync("sqlite3", [join(profile, "mast-next.sqlite3"), query], { encoding: "utf8" }).trim();
  const ticket = JSON.parse(sql("SELECT json FROM records WHERE collection='tickets' AND json_extract(json,'$.title')='Build the approved interface' LIMIT 1"));
  expect(ticket.description).toBe("Add the approved interface.");
  const headers = { Origin: testOrigin };
  const snapshot = await (await request.get(`${testBridge}/next/projects/${ticket.projectId}`, { headers })).json();
  expect(snapshot.tickets.find((entry: { id: string }) => entry.id === ticket.id)?.description).toBe(ticket.description);
  expect(snapshot.dependencies.some((entry: { ticketId: string }) => entry.ticketId === ticket.id)).toBe(true);
  expect(snapshot.asks.some((ask: { nodeId: string; resolution: unknown }) => ask.nodeId === "approve-plan" && ask.resolution)).toBe(true);
  await open(page);
  await page.getByTestId(`region-title-${ticket.projectId}`).dispatchEvent("click");
  await expect(page.getByTestId(`row-${ticket.id}`)).toContainText(ticket.title);
});
