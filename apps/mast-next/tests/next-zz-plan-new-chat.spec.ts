import { expect, test, type APIRequestContext } from "@playwright/test";
import { fixture, open } from "./next-helpers";

/**
 * "New chat on this plan": a chat opened beside the planner chat, with the prompt and a pointer to the planner chat as its first message.
 * The command, the store and the runtime are the fixture bridge's own; only the agent catalogue is answered at the edge, because the
 * fixture machine has no agent installed (it offers the mock agent). The file name sorts last on purpose: it adds a chat, and earlier
 * specs count the chats.
 */
const origin = { Origin: "http://127.0.0.1:5180" };
interface Snap {
  project: { id: string; name: string };
  runs: { id: string; state: string }[];
  chatSessions?: { runId: string; chatKey: string; chatId: string }[];
}
const read = async (request: APIRequestContext, id: string): Promise<Snap> =>
  (await request.get(`http://127.0.0.1:5185/next/projects/${id}`, { headers: origin })).json();

test("New chat on this plan opens a chat beside the planner with the prompt and a pointer to the planner chat, and the planner chat is left alone", async ({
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
          id: "mock",
          name: "Mock",
          supportsSteering: false,
          steeringMode: "none",
          reasoningLevels: [],
          installed: true,
          canInstall: false,
          enabled: true,
        },
      ],
    }),
  );
  await page.route("**/next/harnesses/*/models", (route) =>
    route.fulfill({ headers: cors, json: [{ id: "mock-1", label: "mock 1", description: null, reasoningLevels: [], options: [] }] }),
  );
  const sent: { type: string; input: Record<string, unknown> }[] = [];
  page.on("request", (r) => r.url().endsWith("/next/command") && r.method() === "POST" && sent.push(r.postDataJSON()));
  await open(page);
  const global = await (await request.get("http://127.0.0.1:5185/next/global", { headers: origin })).json();
  const name = global.chats.find((c: { id: string }) => c.id === planner!.chatId).name;
  // the planner chat's own tab, and how many messages of yours it holds
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(name);
  await page.getByTestId(`cmd-chat-${planner!.chatId}`).click();
  const plannerPane = page.getByTestId(`chat-${planner!.chatId}`);
  await expect(plannerPane.getByTestId("msg-you").first()).toBeVisible();
  const yours = await plannerPane.getByTestId("msg-you").count();
  await plannerPane.getByTestId("new-chat-on-plan").click();
  const dialog = page.getByTestId("start-chat");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("side-chat-note")).toContainText("no plan or decision sheet records");
  await dialog.getByTestId("start-prompt").fill("Rethink the cases column");
  if (await dialog.getByText("Set the project folder before starting a run.").isVisible()) {
    await dialog.getByLabel("Project folder").fill(process.cwd());
    await dialog.getByRole("button", { name: "Save folder" }).click();
    await expect(dialog.getByText("Set the project folder before starting a run.")).toHaveCount(0);
  }
  await dialog.getByTestId("start-submit").click();
  await expect(dialog).toHaveCount(0);
  // exactly one command went out, and it names the planner chat only as the chat to sit beside
  expect(sent.filter((c) => c.type === "startSideChat")).toHaveLength(1);
  expect(sent.filter((c) => c.type === "sendMessage" || c.type === "startRun")).toEqual([]);
  // the store has the side chat as a session on the planner's run, under its own key; the planner session is unchanged
  const after = await read(request, snap!.project.id);
  const side = after.chatSessions!.find((c) => c.chatKey.startsWith("plan-side-"))!;
  expect(side.runId).toBe(planner!.runId);
  expect(after.chatSessions!.find((c) => c.chatKey === "planner")).toEqual(before.chatSessions!.find((c) => c.chatKey === "planner"));
  expect(after.runs).toEqual(before.runs);
  // the new chat opened in its own tab, and its first message is the prompt with the pointer to the planner chat
  await expect(page.getByTestId(`tab-chat:${side.chatId}`)).toBeVisible();
  const sidePane = page.getByTestId(`chat-${side.chatId}`);
  const first = sidePane.getByTestId("msg-you").first();
  await expect(first).toContainText("Rethink the cases column");
  await expect(first).toContainText(planner!.chatId);
  await expect(first).toContainText(snap!.project.name);
  // the planner chat got no new message of yours
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(name);
  await page.getByTestId(`cmd-chat-${planner!.chatId}`).click();
  await expect(plannerPane.getByTestId("msg-you").first()).toBeVisible();
  await expect(plannerPane.getByTestId("msg-you")).toHaveCount(yours);
});
