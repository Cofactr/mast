import { expect, test, type Page } from "@playwright/test";
import { watch } from "./helpers";

/** Acting from the chat, project and item screens, against the mock. Everything waits for Read-only to go off. */
async function start(page: Page, readOnlyOff: boolean, path = "/?bare=1") {
  await page.goto(path);
  await expect(page.getByTestId("next-app")).toBeVisible();
  if (readOnlyOff) {
    await page.getByRole("button", { name: "Layers" }).click();
    const sw = page.getByTestId("read-only-switch");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toHaveAttribute("aria-busy", "false");
    await page.keyboard.press("Escape");
  }
}
const openChat = async (page: Page, item = "DEP-4101") => {
  await page.getByTestId("open-project-depot").click();
  await page.getByTestId(`live-item-${item}`).click();
  await expect(page.getByTestId("composer")).toBeVisible();
};

const asking = async (page: Page) => {
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("docs-sweep");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pending-asks")).toBeVisible();
};
/** The agent's turn ends: the first message in the queue that is free to go is sent. */
const turnEnd = (page: Page) =>
  page.evaluate(() => {
    const id = document.querySelector("[data-chat]")!.getAttribute("data-chat")!;
    (window as unknown as { __mockTurnEnd: (c: string) => void }).__mockTurnEnd(id);
  });
/** A chat the mock leaves working: one this window just started. */
const workingChat = async (page: Page) => {
  await page.getByTestId("open-project-depot").click();
  await page.getByTestId("project-start-chat").click();
  await page.getByTestId("start-prompt").fill("Look into the label printer");
  await page.getByTestId("start-submit").click();
  await expect(page.getByTestId("composer")).toBeVisible();
};

test.describe("chat composer", () => {
  test("read-only: the box says why it can't send", async ({ page }) => {
    await start(page, false);
    await openChat(page);
    await expect(page.getByTestId("composer-input")).toBeDisabled();
    await expect(page.getByTestId("composer").getByTestId("read-only-hint")).toHaveText("Read-only: turn off in Layers to act here");
    await expect(page.getByTestId("composer-send")).toHaveCount(0);
  });

  test("send, the agent is busy so it queues, then reads it", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await workingChat(page);
    const input = page.getByTestId("composer-input");
    await input.fill("Please also check the empty state");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("composer-status")).toContainText("Queued");
    await expect(input).toHaveValue("");
    // it waits in the queue, not the transcript, until the agent's turn ends
    await expect(page.getByTestId("queue-panel")).toContainText("Please also check the empty state");
    await expect(page.getByTestId("transcript")).not.toContainText("Please also check the empty state");
    await turnEnd(page);
    await expect(page.getByTestId("queue-panel")).toHaveCount(0);
    await expect(page.getByTestId("transcript")).toContainText("Please also check the empty state");
    w.clean();
  });

  test("a message Mast refuses says so, keeps the text and can be retried", async ({ page }) => {
    await start(page, true);
    await openChat(page);
    await page.getByTestId("composer-input").fill("fail this one");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("composer-status")).toHaveAttribute("data-state", "failed");
    await expect(page.getByTestId("composer-status")).toHaveText("Mast could not send that. Try again.");
    await expect(page.getByTestId("composer-input")).toHaveValue("fail this one");
  });

  test("attach an image with the button: it is listed, can be removed, and goes with the message", async ({ page }) => {
    await start(page, true);
    await openChat(page);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("composer-file").setInputFiles({ name: "dock.png", mimeType: "image/png", buffer: png });
    await expect(page.getByTestId("composer-files")).toContainText("dock.png");
    await page.getByTestId("composer-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await expect(page.getByTestId("composer-file-error")).toHaveText("Only images can be attached.");
    await page.getByTestId("file-remove-dock.png").click();
    await expect(page.getByTestId("composer-files")).toHaveCount(0);
    await page.getByTestId("composer-file").setInputFiles({ name: "dock.png", mimeType: "image/png", buffer: png });
    // an image alone can be sent
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("composer-status")).toContainText("Sent");
    await expect(page.getByTestId("transcript")).toContainText("[Image: dock.png]");
    await expect(page.getByTestId("composer-files")).toHaveCount(0);
  });

  test("/ lists cards, Enter fills the message", async ({ page }) => {
    await start(page, true);
    await openChat(page);
    const input = page.getByTestId("composer-input");
    await input.fill("/te");
    await expect(page.getByTestId("composer-slash").getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue(/tests card/);
    await input.fill("/");
    await expect(page.getByTestId("composer-slash").getByRole("option").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("composer-slash")).toHaveCount(0);
  });

  test("Stop takes two presses", async ({ page }) => {
    await start(page, true);
    await workingChat(page);
    const stop = page.getByTestId("composer-stop");
    await expect(stop).toHaveText("Stop");
    await stop.click();
    await expect(stop).toHaveText("Press again to stop");
    await stop.click();
    await expect(page.getByTestId("stop-status")).toHaveText("Stopped.");
    await expect(page.getByTestId("composer-stop")).toHaveCount(0);
  });
});

test.describe("the agent's own question", () => {
  test("it sits at the end of the chat; an option or your own words answer it", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await workingChat(page);
    const q = page.getByTestId("agent-input");
    await expect(q).toContainText("Which printer queue should I check?");
    await expect(page.getByTestId("answer-submit")).toBeDisabled();
    await q.getByLabel("Dock printer").check();
    await page.getByTestId("answer-submit").click();
    await expect(page.getByTestId("answer-status")).toHaveText("Answer sent.");
    await expect(page.getByTestId("transcript")).toContainText("Carrying on with that");
    await expect(q).toHaveCount(0);
    w.clean();
  });
  test("a refused answer says so and keeps the choice", async ({ page }) => {
    await start(page, true);
    await workingChat(page);
    const q = page.getByTestId("agent-input");
    await q.getByPlaceholder("Or your own answer").fill("fail now");
    await page.getByTestId("answer-submit").click();
    await expect(page.getByTestId("answer-status")).toHaveText("Mast could not send that answer. Try again.");
    await expect(q.getByPlaceholder("Or your own answer")).toHaveValue("fail now");
  });
  test("read-only: no Answer button, only why", async ({ page }) => {
    await start(page, true);
    await workingChat(page);
    await page.getByRole("button", { name: "Layers" }).click();
    await page.getByTestId("read-only-switch").click();
    await expect(page.getByTestId("read-only-switch")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("agent-input").getByTestId("read-only-hint")).toHaveText("Read-only: turn off in Layers to answer here");
    await expect(page.getByTestId("answer-submit")).toHaveCount(0);
  });
});

test.describe("a turn that ended in an error", () => {
  const crashed = async (page: Page, prompt: string) => {
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("project-start-chat").click();
    await page.getByTestId("start-prompt").fill(prompt);
    await page.getByTestId("start-submit").click();
    await expect(page.getByTestId("turn-error")).toContainText("The agent stopped");
  };
  test("Retry starts the turn again", async ({ page }) => {
    await start(page, true);
    await crashed(page, "crash on the first try");
    await page.getByTestId("retry-turn").click();
    await expect(page.getByTestId("retry-status")).toHaveText("Retrying.");
    await expect(page.getByTestId("transcript")).toContainText("Trying that turn again");
  });
  test("when Mast says it can't be retried, the page says so", async ({ page }) => {
    await start(page, true);
    await crashed(page, "crash final");
    await page.getByTestId("retry-turn").click();
    await expect(page.getByTestId("retry-status")).toHaveText("Mast can’t retry this turn.");
  });
  test("read-only: the error shows with a hint, no Retry", async ({ page }) => {
    await start(page, true);
    await crashed(page, "crash quietly");
    await page.getByRole("button", { name: "Layers" }).click();
    await page.getByTestId("read-only-switch").click();
    await expect(page.getByTestId("read-only-switch")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("turn-error").getByTestId("read-only-hint")).toHaveText("Read-only: turn off in Layers to retry here");
    await expect(page.getByTestId("retry-turn")).toHaveCount(0);
  });
});

test.describe("interrupted runs", () => {
  test("the inbox lists them with Resume and Dismiss; read-only gives only the reason", async ({ page }) => {
    await start(page, false);
    await page.getByTestId("tab-inbox").click();
    const list = page.getByTestId("interrupted-list");
    await expect(list).toContainText("Interrupted runs");
    await expect(list.getByTestId("read-only-hint").first()).toHaveText("Read-only: turn off in Layers to resume here");
    await expect(list.getByRole("button", { name: "Resume" })).toHaveCount(0);
  });
  test("Resume and Dismiss from the inbox, and from the chat's own header", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await page.getByTestId("tab-inbox").click();
    const rows = page.getByTestId("interrupted-list").locator(".mn-interrupted");
    await expect(rows).toHaveCount(2);
    await rows.first().getByRole("button", { name: "Resume" }).click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByTestId("interrupted-list")).toHaveCount(0);
    w.clean();
  });
  test("the chat header carries the same note", async ({ page }) => {
    await start(page, true);
    await page.getByTestId("tab-inbox").click();
    await page.getByTestId("interrupted-list").getByRole("button", { name: "card-polish" }).click();
    await expect(page.getByTestId("interrupted-note")).toContainText("cut this run off");
    await page.getByTestId("interrupted-note").getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByTestId("interrupted-note")).toHaveCount(0);
  });
});

test.describe("start a chat", () => {
  test("project header: prompt, agent, model and worktree, then the chat opens", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("project-start-chat").click();
    const d = page.getByTestId("start-chat");
    await expect(d).toContainText("Start a chat on");
    await expect(page.getByTestId("start-submit")).toBeDisabled();
    await page.getByTestId("start-prompt").fill("Check the label printer settings");
    // Mast's own defaults: Claude Code, its built-in model, High reasoning
    await expect(page.getByTestId("start-harness")).toHaveValue("claude-code");
    await expect(page.getByTestId("start-model")).toHaveValue("claude-opus-5-5");
    await expect(page.getByTestId("start-reasoning")).toHaveValue("high");
    await expect(page.getByTestId("start-option-context")).toHaveValue("200k");
    await page.getByTestId("start-harness").selectOption("codex");
    await expect(page.getByTestId("start-model")).toHaveValue("terra");
    await expect(page.getByTestId("start-reasoning")).toHaveValue("high");
    await expect(page.getByTestId("start-option-context")).toHaveCount(0);
    await page.getByTestId("start-worktree").selectOption("shared");
    await page.getByTestId("start-submit").click();
    await expect(d).toHaveCount(0);
    await expect(page.getByTestId("transcript")).toContainText("Check the label printer settings");
    w.clean();
  });

  test("the next chat starts the way the last one on that item did, then its project", async ({ page }) => {
    await start(page, true);
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("actions-btn-DEP-4105").click();
    await page.getByTestId("act-start-chat").click();
    await page.getByTestId("start-prompt").fill("First one");
    await page.getByTestId("start-harness").selectOption("codex");
    await page.getByTestId("start-reasoning").selectOption("medium");
    await page.getByTestId("start-worktree").selectOption("shared");
    await page.getByTestId("start-submit").click();
    await expect(page.getByTestId("transcript")).toContainText("First one");
    // the same item remembers it
    await page.getByTestId("tab-project:depot").click();
    await page.getByTestId("actions-btn-DEP-4105").click();
    await page.getByTestId("act-start-chat").click();
    await expect(page.getByTestId("start-harness")).toHaveValue("codex");
    await expect(page.getByTestId("start-model")).toHaveValue("terra");
    await expect(page.getByTestId("start-reasoning")).toHaveValue("medium");
    await expect(page.getByTestId("start-worktree")).toHaveValue("shared");
    await page.keyboard.press("Escape");
    // another item in the project starts from the project's last setup
    await page.getByTestId("actions-btn-DEP-4104").click();
    await page.getByTestId("act-start-chat").click();
    await expect(page.getByTestId("start-harness")).toHaveValue("codex");
    await page.keyboard.press("Escape");
  });

  test("read-only shows the hint instead of a Start button", async ({ page }) => {
    await start(page, false);
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("project-start-chat").click();
    await expect(page.getByTestId("start-chat").getByTestId("read-only-hint")).toBeVisible();
    await expect(page.getByTestId("start-submit")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("start-chat")).toHaveCount(0);
  });

  test("⌘K and the + tab both reach it; a failed start keeps the dialog open", async ({ page }) => {
    await start(page, true);
    await page.getByTestId("tab-new").click();
    await page.getByTestId("palette-input").fill("New chat on Depot");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("start-chat")).toContainText("Depot");
    await page.getByTestId("start-prompt").fill("fail please");
    await page.getByTestId("start-submit").click();
    await expect(page.getByTestId("start-status")).toHaveText("Mast could not start that chat. Try again.");
    await expect(page.getByTestId("start-chat")).toBeVisible();
  });

  test("from a Board card's menu it is aimed at that item", async ({ page }) => {
    await start(page, true);
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("actions-btn-DEP-4105").click();
    await page.getByTestId("act-start-chat").click();
    await expect(page.getByTestId("start-chat")).toContainText("Start a chat on");
    await page.getByTestId("start-prompt").fill("Take this one");
    await page.getByTestId("start-submit").click();
    await expect(page.getByTestId("transcript")).toContainText("Take this one");
  });
});

test.describe("item actions", () => {
  test("read-only: the menu says why", async ({ page }) => {
    await start(page, false);
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("actions-btn-DEP-4105").click();
    await expect(page.getByTestId("item-menu").getByTestId("read-only-hint")).toBeVisible();
    await expect(page.getByTestId("act-done")).toHaveCount(0);
  });

  test("rename, add a child and mark done from a card", async ({ page }) => {
    const w = watch(page);
    await start(page, true);
    await page.getByTestId("open-project-depot").click();
    const card = page.getByTestId("live-item-DEP-4105");
    await page.getByTestId("actions-btn-DEP-4105").click();
    await page.getByTestId("act-rename").click();
    await page.getByTestId("act-input").fill("Reprint the dock labels");
    await page.getByTestId("act-submit").click();
    await expect(page.getByTestId("live-item-DEP-4105")).toContainText("Reprint the dock labels");
    await expect(page.getByTestId("act-done-line")).toHaveText("Renamed.");
    // a leaf that gets a child stops being a card; the child is the card
    await page.getByTestId("actions-btn-DEP-4104").click();
    await page.getByTestId("act-child").click();
    await page.getByTestId("act-input").fill("Check the printer queue");
    await page.getByTestId("act-submit").click();
    await expect(page.getByTestId("live-board")).toContainText("Check the printer queue");
    await page.getByTestId("actions-btn-DEP-4105").click();
    // the card has a request open, so Mast asks first
    await page.getByTestId("act-done").click();
    await expect(page.getByTestId("act-done")).toContainText("Press again to mark done");
    await page.getByTestId("act-done").click();
    await expect(card).toHaveCount(0);
    await page.getByTestId("live-show-done").click();
    await expect(page.getByTestId("live-item-DEP-4105")).toBeVisible();
    w.clean();
  });

  test("a failed rename says so in the menu", async ({ page }) => {
    await start(page, true);
    await page.getByTestId("open-project-depot").click();
    await page.getByTestId("actions-btn-DEP-4105").click();
    await page.getByTestId("act-rename").click();
    await page.getByTestId("act-input").fill("fail it");
    await page.getByTestId("act-submit").click();
    await expect(page.getByTestId("act-status")).toHaveText("Mast could not rename that. Try again.");
  });

  test("archiving a chat takes two presses", async ({ page }) => {
    await start(page, true);
    await openChat(page);
    await page.locator('[data-testid^="actions-btn-"]').last().click();
    const archive = page.getByTestId("act-archive");
    await expect(archive).toHaveText("Archive chat");
    await archive.click();
    await expect(archive).toHaveText("Press again to archive");
    await archive.click();
    await expect(page.getByTestId("chat-missing")).toBeVisible();
  });

  test("a pending ask sits at the end of the chat: a hint when read-only, its options when not", async ({ page }) => {
    await start(page, false);
    await asking(page);
    await expect(page.getByTestId("pending-asks").getByTestId("read-only-hint")).toHaveText("Read-only: turn off in Layers to answer here");
    await expect(page.locator("[data-testid^=option-]")).toHaveCount(0);
    await start(page, true);
    await asking(page);
    await expect(page.locator('[data-testid="pending-asks"] [data-testid^=option-]').first()).toBeVisible();
  });

  test("the new surfaces have no accessibility violations", async ({ page }) => {
    await start(page, true);
    await workingChat(page);
    await page.getByTestId("composer-input").fill("/");
    const { default: AxeBuilder } = await import("@axe-core/playwright");
    const bad = async () => (await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
    expect(await bad()).toEqual([]);
    await page.getByTestId("tab-project:depot").click();
    await page.getByTestId("actions-btn-DEP-4105").click();
    expect(await bad()).toEqual([]);
    await page.keyboard.press("Escape");
    await page.getByTestId("project-start-chat").click();
    expect(await bad()).toEqual([]);
  });
});
