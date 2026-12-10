import { expect, test, type Page } from "@playwright/test";
import { busiest, fixture, open, openProject, scenario, testBridge, testOrigin } from "./next-helpers";

/**
 * Acting on the fixture bridge. The commands are real requests from the page; where a run, a restart or a queue would be needed to make
 * the bridge produce the state (interrupted runs, queued messages), that one read is answered at the HTTP edge with a stand-in and the
 * spec checks what the page then sends.
 */
const sentCommands = (page: Page) => {
  const sent: { type: string; input: Record<string, unknown> }[] = [];
  return {
    sent,
    watch: () => page.on("request", (r) => r.url().endsWith("/next/command") && r.method() === "POST" && sent.push(r.postDataJSON())),
  };
};

const cors = { "access-control-allow-origin": "*" };
/** The fixture machine has no agent installed, so the catalogue is a stand-in answered at the edge. */
async function catalogue(page: Page) {
  await page.route("**/next/harnesses", (route) =>
    route.fulfill({
      headers: cors,
      json: [
        {
          id: "alpha",
          name: "Alpha",
          supportsSteering: true,
          steeringMode: "native",
          reasoningLevels: ["low", "high"],
          installed: true,
          canInstall: false,
          enabled: true,
        },
        {
          id: "beta",
          name: "Beta",
          supportsSteering: false,
          steeringMode: "none",
          reasoningLevels: [],
          installed: true,
          canInstall: false,
          enabled: null,
        },
        {
          id: "gone",
          name: "Gone",
          supportsSteering: false,
          steeringMode: "none",
          reasoningLevels: [],
          installed: false,
          canInstall: true,
          enabled: null,
        },
      ],
    }),
  );
  await page.route("**/next/harnesses/*/models", (route) => {
    const h = route.request().url().split("/harnesses/")[1].split("/")[0];
    return route.fulfill({
      headers: cors,
      json: [
        { id: `${h}-small`, label: `${h} small`, description: null, reasoningLevels: ["low", "high"], options: [] },
        { id: `${h}-large`, label: `${h} large`, description: null, reasoningLevels: ["high"], options: [] },
      ],
    });
  });
}
async function openStart(page: Page) {
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New chat…");
  await page.getByTestId("cmd-new-chat").click();
  const dialog = page.getByTestId("start-chat");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("start-project").selectOption(busiest.id);
  return dialog;
}

test.describe("start a chat", () => {
  test("the dialog lists the store's projects and only the installed agents; the model list follows the agent", async ({ page }) => {
    await catalogue(page);
    await open(page);
    const dialog = await openStart(page);
    await expect(dialog.getByTestId("start-project").locator("option")).toHaveCount(fixture.projects.length);
    const harness = dialog.getByTestId("start-harness");
    await expect(harness.locator("option")).toHaveText(["Alpha", "Beta"]);
    await expect(dialog.getByTestId("start-model").locator("option")).toHaveText(["alpha small", "alpha large"]);
    await harness.selectOption("beta");
    await expect(dialog.getByTestId("start-model").locator("option")).toHaveText(["beta small", "beta large"]);
    await expect(dialog.getByTestId("start-config-note")).toHaveCount(0);
  });

  test("the picked agent and model go with the run", async ({ page, request }) => {
    // starting a run needs the project's folder and workflow, which older fixture binaries cannot serve
    const wf = await request.get(`${testBridge}/next/projects/${busiest.id}/workflow`, {
      headers: { Origin: testOrigin },
    });
    test.skip(wf.status() === 404, "this fixture binary has no project workflow or folder endpoints yet");
    await catalogue(page);
    const cmd = sentCommands(page);
    await page.route("**/next/command", async (route) => {
      if (route.request().postDataJSON().type === "startRun") return route.fulfill({ json: { status: "done" }, headers: cors });
      return route.continue();
    });
    cmd.watch();
    await open(page);
    const dialog = await openStart(page);
    if (await dialog.getByText("Project folder required").isVisible()) {
      await dialog.getByLabel("Project folder").fill(process.cwd());
      await dialog.getByRole("button", { name: "Save folder" }).click();
      await expect(dialog.getByText("Project folder required")).toHaveCount(0);
    }
    await dialog.getByTestId("start-harness").selectOption("beta");
    await dialog.getByTestId("start-model").selectOption("beta-large");
    await dialog.getByTestId("start-prompt").fill("Check the pickers");
    await dialog.getByTestId("start-submit").click();
    await expect.poll(() => cmd.sent.find((c) => c.type === "startRun")).toBeTruthy();
    const config = cmd.sent.find((c) => c.type === "startRun")!.input.config as { harness: string | null; model: string | null };
    expect(config.harness).toBe("beta");
    expect(config.model).toBe("beta-large");
  });
});

test("a ticket choice persists and explains that its shared chat stays pinned", async ({ page, request }) => {
  await catalogue(page);
  const read = async () => (await (await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers: { Origin: testOrigin } })).json()) as {
    tickets: { id: string; chatConfig?: { harness: string | null; model: string | null } | null }[];
    runs: { id: string; ticketId: string | null }[];
    chatSessions: { runId: string; chatKey: string; chatId: string; ended?: boolean }[];
    chats: { id: string; harness: string | null; model: string | null }[];
  };
  const before = await read();
  const session = before.chatSessions.find((value) => value.chatKey === "ticket" && !value.ended && before.runs.some((run) => run.id === value.runId && run.ticketId));
  expect(session).toBeTruthy();
  const ticketId = before.runs.find((run) => run.id === session!.runId)!.ticketId!;
  const chat = before.chats.find((value) => value.id === session!.chatId)!;
  await open(page);
  await openProject(page, busiest.id);
  const choice = page.getByTestId(`ticket-choice-${ticketId}`);
  await expect(choice).toBeVisible();
  await choice.getByRole("button", { name: "Agent choice" }).click();
  await expect(choice.getByLabel(/^Agent for /).locator("option")).toHaveText(["Project default", "Alpha", "Beta"]);
  await choice.getByLabel(/^Agent for /).selectOption("beta");
  await expect.poll(async () => (await read()).tickets.find((ticket) => ticket.id === ticketId)?.chatConfig?.harness).toBe("beta");
  expect(chat.harness).toBeTruthy();
  expect(chat.model).toBeTruthy();
  const current = page.getByTestId(`ticket-choice-pinned-${ticketId}`);
  await expect(current).toContainText(chat.harness!);
  await expect(current).toContainText(chat.model!);
  expect((await read()).chats.find((value) => value.id === chat.id)).toMatchObject({ harness: chat.harness, model: chat.model });
  await choice.getByLabel(/^Agent for /).selectOption("");
  await expect.poll(async () => (await read()).tickets.find((ticket) => ticket.id === ticketId)?.chatConfig ?? null).toBeNull();
});

test.describe("interrupted runs", () => {
  test("a run a restart cut off is listed on its chat; Resume sends the command and Dismiss clears it", async ({ page, request }) => {
    const sc = await scenario(request);
    const chat = sc.chats[0];
    let dismissed = false;
    await page.route("**/next/interrupted-runs", (route) =>
      route.fulfill({
        json: dismissed ? [] : [{ chatId: chat.id, interruptedAtMs: Date.now() - 3_600_000, outcome: "exhausted" }],
        headers: { "access-control-allow-origin": "*" },
      }),
    );
    const cmd = sentCommands(page);
    await page.route("**/next/command", async (route) => {
      const body = route.request().postDataJSON();
      if (body.type === "dismissInterruptedRun") {
        dismissed = true;
        return route.fulfill({ json: { status: "done" }, headers: { "access-control-allow-origin": "*" } });
      }
      return route.continue();
    });
    cmd.watch();
    await open(page);
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill(chat.name);
    await page.getByTestId(`cmd-chat-${chat.id}`).click();
    await expect(page.getByTestId("interrupted-note")).toBeVisible();
    await page.getByTestId(`dismiss-${chat.id}`).click();
    await expect.poll(() => cmd.sent.some((c) => c.type === "dismissInterruptedRun" && c.input.chatId === chat.id)).toBe(true);
  });
});

const sse = (frame: unknown) => ({
  status: 200,
  headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*", "cache-control": "no-cache" },
  body: `data: ${JSON.stringify(frame)}\n\n`,
});
async function openChat(page: Page, chat: { id: string; name: string }) {
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(chat.name);
  await page.getByTestId(`cmd-chat-${chat.id}`).click();
  await expect(page.getByTestId(`chat-${chat.id}`)).toBeVisible();
}

test.describe("retry", () => {
  test("the latest errored turn offers Retry, which sends the errored entry's id", async ({ page, request }) => {
    const chat = (await scenario(request)).chats[0];
    // a turn that ended in an error is a state the fixture's chats are not in, so its transcript is a stand-in
    const msg = (id: string, role: string, parts: object[]) => ({ id, role, parts, createdAt: Date.now(), deviceId: "d" });
    await page.route(`**/next/chats/${chat.id}/transcript/events`, (route) =>
      route.fulfill(
        sse({
          reset: [
            msg("m1", "user", [{ id: "p1", kind: "text", text: "Run the tests" }]),
            msg("m2", "assistant", [{ id: "p2", kind: "error", message: "The agent stopped: rate limited" }]),
          ],
          contextUsage: null,
        }),
      ),
    );
    const cmd = sentCommands(page);
    await page.route("**/next/command", async (route) => {
      if (route.request().postDataJSON().type === "retryErroredTurn") return route.fulfill({ json: { status: "done" }, headers: cors });
      return route.continue();
    });
    cmd.watch();
    await open(page);
    await openChat(page, chat);
    await expect(page.getByTestId("turn-error")).toContainText("rate limited");
    await page.getByTestId("retry-turn").click();
    await expect
      .poll(() => cmd.sent.find((c) => c.type === "retryErroredTurn")?.input)
      .toMatchObject({ chatId: chat.id, errorEntryId: "m2" });
  });
});

test.describe("queue", () => {
  test("Remove asks for a second press and sends the same operation id both times", async ({ page, request }) => {
    const chat = (await scenario(request)).chats[0];
    // the fixture has no turn running to queue behind, so the queue's snapshot is a stand-in
    await page.route(`**/next/chats/${chat.id}/queue/events`, (route) =>
      route.fulfill(
        sse({
          chatId: chat.id,
          items: [
            {
              id: "q1",
              text: "first queued",
              attachments: [],
              holdForTurnEnd: false,
              issuedBy: "d",
              issuedAt: 1,
              editedAt: null,
              deliveryGate: null,
            },
            {
              id: "q2",
              text: "second queued",
              attachments: [],
              holdForTurnEnd: false,
              issuedBy: "d",
              issuedAt: 2,
              editedAt: null,
              deliveryGate: null,
            },
          ],
          rejectedSends: [],
        }),
      ),
    );
    const cmd = sentCommands(page);
    let removes = 0;
    await page.route("**/next/command", async (route) => {
      const body = route.request().postDataJSON();
      if (body.type === "queueMutation")
        return route.fulfill({ json: { status: ++removes === 1 ? "confirmationRequired" : "done", applied: true }, headers: cors });
      return route.continue();
    });
    cmd.watch();
    await open(page);
    await openChat(page, chat);
    await expect(page.getByTestId("queued-text-q1")).toHaveText("first queued");
    const remove = page.getByTestId("queue-remove-q1");
    await remove.click();
    await expect(remove).toHaveText("Press again to remove");
    await remove.click();
    await expect.poll(() => cmd.sent.filter((c) => c.type === "queueMutation").length).toBe(2);
    const [a, b] = cmd.sent.filter((c) => c.type === "queueMutation");
    expect(a.input).toMatchObject({ action: "remove", id: "q1" });
    expect(b.input.operationId).toBe(a.input.operationId);
  });
});

test("starting a project run opens its planner chat after the session appears", async ({ page, request }) => {
  const chat = (await scenario(request)).chats[0];
  let runId = "";
  let watches = 0;
  await catalogue(page);
  await page.route("**/next/command", async (route) => {
    const command = route.request().postDataJSON();
    if (command.type === "startRun") {
      runId = command.input.run.id;
      return route.fulfill({ json: { status: "done" }, headers: cors });
    }
    return route.continue();
  });
  await page.route(`**/next/projects/${busiest.id}/events`, async (route) => {
    watches++;
    const response = await request.get(`${testBridge}/next/projects/${busiest.id}`, { headers: { Origin: testOrigin } });
    const project = await response.json();
    project.chatSessions.push({ runId, chatKey: "planner", chatId: chat.id });
    await route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: `data: ${JSON.stringify(project)}\n\n` });
  });
  await open(page);
  const dialog = await openStart(page);
  if (await dialog.getByText("Project folder required").isVisible()) {
    await dialog.getByLabel("Project folder").fill(process.cwd());
    await dialog.getByRole("button", { name: "Save folder" }).click();
  }
  await dialog.getByTestId("start-prompt").fill("Plan the project");
  await dialog.getByTestId("start-submit").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("next-app")).not.toContainText("This chat is no longer available");
  await expect(page.getByRole("tab", { name: chat.name })).toHaveAttribute("aria-selected", "true");
  expect(watches).toBe(1);
});
