import { expect, test } from "@playwright/test";
import { fixture, open } from "./next-helpers";

/**
 * "New chat on this plan": a chat started in the planner's project that continues the planner's run, with the plan and decision sheet
 * pointed at in its first prompt. The planner chat keeps running. The command and the store are the fixture bridge's own; only the agent
 * catalogue is answered at the edge, because the fixture machine has no agent installed. The file name sorts last on purpose: it starts
 * a run, and earlier specs count the running chats.
 */
const origin = { Origin: "http://127.0.0.1:5180" };
interface Snap {
  project: { id: string; name: string };
  runs: { id: string; parentRunId: string | null; state: string }[];
  chatSessions?: { runId: string; chatKey: string; chatId: string }[];
}
const read = async (request: import("@playwright/test").APIRequestContext, id: string): Promise<Snap> =>
  (await request.get(`http://127.0.0.1:5185/next/projects/${id}`, { headers: origin })).json();

test("New chat on this plan starts a chat that continues the planner's run and leaves the planner chat alone", async ({
  page,
  request,
}) => {
  let planner: { runId: string; chatId: string } | undefined;
  let snap: Snap | undefined;
  for (const p of fixture.projects) {
    const s = await read(request, p.id);
    const found = s.chatSessions?.find((c) => c.chatKey === "planner");
    if (found) {
      planner = found;
      snap = s;
      break;
    }
  }
  test.skip(!planner || !snap, "the fixture has no planner chat session");
  const before = await read(request, snap!.project.id);
  const cors = { "access-control-allow-origin": "*" };
  await page.route("**/next/harnesses", (route) =>
    route.fulfill({
      headers: cors,
      json: [
        {
          id: "alpha",
          name: "Alpha",
          supportsSteering: true,
          steeringMode: "native",
          reasoningLevels: [],
          installed: true,
          canInstall: false,
          enabled: true,
        },
      ],
    }),
  );
  await page.route("**/next/harnesses/*/models", (route) =>
    route.fulfill({
      headers: cors,
      json: [{ id: "alpha-small", label: "alpha small", description: null, reasoningLevels: [], options: [] }],
    }),
  );
  const sent: { type: string; input: Record<string, unknown> }[] = [];
  page.on("request", (r) => r.url().endsWith("/next/command") && r.method() === "POST" && sent.push(r.postDataJSON()));
  await open(page);
  // from the planner's own tab
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  const global = await (await request.get("http://127.0.0.1:5185/next/global", { headers: origin })).json();
  const name = global.chats.find((c: { id: string }) => c.id === planner!.chatId).name;
  await page.getByTestId("palette-input").fill(name);
  await page.getByTestId(`cmd-chat-${planner!.chatId}`).click();
  await page.getByTestId(`chat-${planner!.chatId}`).getByTestId("new-chat-on-plan").click();
  const dialog = page.getByTestId("start-chat");
  await expect(dialog).toBeVisible();
  const prompt = dialog.getByTestId("start-prompt");
  await expect(prompt).toHaveValue(new RegExp(`mast://open/chat/${planner!.chatId}`));
  await expect(prompt).toHaveValue(/plan and decision sheet/i);
  if (await dialog.getByText("Set the project folder before starting a run.").isVisible()) {
    await dialog.getByLabel("Project folder").fill(process.cwd());
    await dialog.getByRole("button", { name: "Save folder" }).click();
    await expect(dialog.getByText("Set the project folder before starting a run.")).toHaveCount(0);
  }
  await dialog.getByTestId("start-submit").click();
  await expect(dialog).toHaveCount(0);
  // exactly one run was started, on top of the planner's run, and nothing was sent to the planner chat
  const starts = sent.filter((c) => c.type === "startRun");
  expect(starts).toHaveLength(1);
  expect((starts[0].input.run as { parentRunId: string }).parentRunId).toBe(planner!.runId);
  expect(sent.filter((c) => c.type !== "startRun" && JSON.stringify(c).includes(planner!.chatId))).toEqual([]);
  const after = await read(request, snap!.project.id);
  expect(after.runs.length).toBe(before.runs.length + 1);
  expect(after.runs.some((r) => r.parentRunId === planner!.runId)).toBe(true);
  expect(after.chatSessions?.find((c) => c.chatKey === "planner")).toEqual(before.chatSessions?.find((c) => c.chatKey === "planner"));
  expect(after.runs.find((r) => r.id === planner!.runId)?.state).toBe(before.runs.find((r) => r.id === planner!.runId)?.state);
});
