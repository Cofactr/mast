import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { inboxOpen, open, openEvidence, scenario, busiest, testBridge, testOrigin } from "./next-helpers";

const profile = process.env.MAST_NEXT_TEST_PROFILE;
test.skip(!profile || !process.env.MAST_NEXT_PERSISTENCE_RESTART, "Run after the persistence write phase against the same scratch profile");
const sql = (query: string) => execFileSync("sqlite3", ["-readonly", join(profile!, "mast-next.sqlite3"), query], { encoding: "utf8" }).trim();

test("stored review draft and project choices survive a bridge restart", async ({ page, request }) => {
  const projects = sql("SELECT json FROM records WHERE collection='projects' AND json_extract(json,'$.lastStartConfig.worktree')='shared'").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const saved = projects.find((entry) => entry.name.startsWith("Persistence "));
  expect(saved?.lastStartConfig.harness).toBe("mock");
  expect(saved?.lastStartConfig.model).toBe("dialog-model");
  const chats = sql("SELECT json FROM records WHERE collection='chats'").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  expect(chats.some((chat) => chat.projectId === saved.id && chat.harness === "mock" && chat.model === "mock-1")).toBe(true);
  const reviews = sql("SELECT json FROM records WHERE collection='reviews' AND json_array_length(json_extract(json,'$.drafts')) > 0").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const review = reviews.find((entry) => entry.drafts.some((draft: any) => draft.text.startsWith("Draft ")));
  expect(review).toBeTruthy();
  const draft = review.drafts[0];
  const sc = await scenario(request), ask = sc.asks.find((entry) => entry.ticketId === review.ticketId && !entry.resolution)!;
  await open(page); await inboxOpen(page); await openEvidence(page, ask.id);
  await expect(page.getByText(draft.text)).toBeVisible();
  const snapshot = await (await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers: { Origin: testOrigin } })).json();
  expect(snapshot.reviews.find((entry: any) => entry.id === review.id).drafts).toContainEqual(draft);
  await page.route("**/next/harnesses/mock/models", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: [{ id: "dialog-model", label: "Dialog model", description: null, reasoningLevels: ["high"], options: [] }] }));
  await page.keyboard.press("Control+k"); await page.getByTestId("palette-input").fill("New chat…"); await page.getByTestId("cmd-new-chat").click();
  await page.getByTestId("start-project").selectOption(saved.id);
  await expect(page.getByTestId("start-harness")).toHaveValue("mock");
  await expect(page.getByTestId("start-worktree")).toHaveValue("shared");
  await expect(page.getByTestId("start-model")).toHaveValue("dialog-model");
});
