import { expect, test } from "@playwright/test";
import { watch } from "./helpers";

/** The mock serving only the contract, like the real bridge in slice 1: no workflow definitions, no evidence content. */
test.describe("contract only", () => {
  test("map, derived Board and evidence fall back without errors", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    await expect(page.getByTestId("live-map")).toBeVisible();
    // projects with the most waiting on you come first, the card is the link, and the count is decisions
    const counts = await page
      .locator("[data-testid^=state-]")
      .evaluateAll((e) => e.map((x) => Number((x.textContent ?? "").match(/^(\d+) decision/)?.[1] ?? 0)));
    expect(counts[0]).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: "Open project" })).toHaveCount(0);
    // items outside a project are a card named for their container, not "No project"
    await expect(page.getByTestId("open-project-i:reviews")).toContainText("PR reviews");
    await expect(page.getByTestId("state-i:reviews")).toHaveText(/\d+ decisions?/);
    await expect(page.getByText("No project")).toHaveCount(0);
    await expect(page.getByTestId("state-depot")).toHaveText(/\d+ decisions?/);
    await page.getByTestId("open-project-depot").click();
    // "Open in Mast" on a ticket card uses its chat's link, else an ancestor's, else nothing
    await expect(page.getByTestId("live-item-DEP-4101").getByRole("link", { name: "Open item in Mast" })).toHaveAttribute(
      "href",
      /^mast:\/\/open\/chat\//,
    );
    await expect(page.getByTestId("live-item-DEP-4105").getByRole("link", { name: "Open item in Mast" })).toHaveCount(0);
    // the whole card opens its latest chat; several chats are labelled by role
    await page.getByTestId("live-item-DEP-4101").click();
    await expect(page.locator("[data-testid^=chat-][data-chat]").first()).toBeVisible();
    await page.getByTestId("tab-project:depot").click();
    await expect(page.getByTestId("live-board")).toBeVisible();
    // leaf tickets are the cards, grouped under their section, never the project item or a raw status
    await expect(page.getByTestId("live-section-depot-tickets")).toBeVisible();
    await expect(page.getByTestId("live-item-depot-root")).toHaveCount(0);
    await expect(page.getByTestId("live-cell-depot-tickets-needs").getByTestId("live-item-DEP-4101")).toBeVisible();
    await expect(page.getByTestId("live-board")).not.toContainText("userActionRequired");
    await page.locator("[data-testid^=board-details-]").first().click();
    await expect(page.getByTestId("evidence-pane")).toHaveAttribute("data-kind", "live");
    await expect(page.getByTestId("ev-decide")).toHaveAttribute("href", /^mast:\/\/open\//);
    await expect(page.getByTestId("tab-library:northwind")).toHaveCount(0);
    await expect(page.getByTestId("connection")).toHaveCount(0);
    w.clean();
  });

  test("inbox groups by project or container, newest first, with short descriptions", async ({ page }) => {
    await page.goto("/?bare=1");
    await expect(page.getByTestId("next-app")).toBeVisible();
    const groups = await page.locator("[data-testid^=ix-group-toggle-]").evaluateAll((e) => e.map((x) => x.textContent ?? ""));
    const at = (name: string) => groups.findIndex((g) => g.includes(name));
    expect(at("PR reviews")).toBeGreaterThan(-1);
    // the Inbox lists groups in the Map's order
    const mapOrder = await page.locator("[data-testid^=open-project-] h3").allInnerTexts();
    const inboxOrder = await page.locator("[data-testid=inbox-panel] [data-testid^=ix-group-toggle-] b").allInnerTexts();
    const uniq = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) === i);
    const shared = uniq(inboxOrder.filter((n) => mapOrder.includes(n)));
    expect(shared.length).toBeGreaterThan(1);
    expect(shared).toEqual(uniq(mapOrder).filter((n) => shared.includes(n)));
    expect(groups.some((g) => g.startsWith("No project"))).toBe(false);
    const other = groups.findIndex((g) => g.startsWith("Other"));
    if (other >= 0) expect(other).toBeGreaterThan(Math.max(at("PR reviews"), at("Depot dashboard")));
    const toggle = page.locator("[data-testid^=ix-group-toggle-]", { hasText: "PR reviews" });
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    const card = page.locator("[data-id=rev-d1]");
    await expect(card.getByTestId("rich-text")).toContainText("Author @dana");
    await expect(card.getByRole("link", { name: "PR #5812" })).toHaveAttribute("href", /pull\/5812/);
    await expect(card.getByTestId("rich-text")).not.toContainText("https://");
    expect((await card.boundingBox())!.height).toBeLessThan(260);
    await expect(card.getByRole("button", { name: "Details" })).toHaveCount(1);
    await expect(card.getByRole("button", { name: "View details" })).toHaveCount(0);
    await card.getByTestId("more-rev-d1").click();
    await expect(card.getByTestId("more-rev-d1")).toHaveText("Less");
    await expect(card.locator(".mn-rich-text.clamp")).toHaveCount(0);
  });

  test("⌘K lists the 15 most recent chats and Show all lists the rest", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    // every waiting chat, plus the 15 most recent of the rest
    const rows = page.locator("[data-testid^=cmd-chat-]");
    const waiting = await rows.locator(".mn-pd.waiting").count();
    expect((await rows.count()) - waiting).toBeLessThanOrEqual(15);
    await page.getByText(/^Show all \d+ chats/).click();
    await expect(page.getByTestId("palette-input")).toBeVisible();
    expect(await page.locator("[data-testid^=cmd-chat-]").count()).toBeGreaterThan(15);
  });

  test("a chat tab streams the transcript as cards, read-only", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("msg-you").first()).toContainText("alert tile");
    await expect(page.getByTestId("msg-agent").first()).toContainText("tile is built");
    await page.getByTestId("log-fold").first().getByRole("button").click();
    await expect(page.getByTestId("log-fold").first()).toContainText("git status --short");
    await expect(page.getByTestId("continue-in-mast")).toHaveAttribute("href", /^mast:\/\//);
    w.clean();
  });

  test("until the first complete snapshot it says it is loading, never an empty state", async ({ page }) => {
    await page.goto("/?bare=1&loading=1");
    await expect(page.getByTestId("loading").first()).toHaveText("Loading your projects…");
    await expect(page.getByTestId("live-map-empty")).toHaveCount(0);
    await page.getByTestId("tab-inbox").click();
    await expect(page.getByTestId("pane-inbox").getByTestId("loading")).toBeVisible();
  });

  test("display cards render as cards, with links into tabs and tool output in the log", async ({ page }) => {
    const w = watch(page);
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    const kinds = ["status", "workers", "system", "release", "job", "tests", "worker_report", "compare", "questions"];
    for (const k of kinds) await expect(page.getByTestId(`display-card-display_${k}`).first()).toBeVisible();
    // none of them is shown as prose
    await expect(page.getByTestId("transcript")).not.toContainText("mast-item:");
    // each row type is drawn
    for (const r of ["status", "keyValue", "progress", "table", "checklist", "compare", "options"])
      await expect(page.locator(`[data-testid^=display-card-] [data-row=${r}]`).first()).toBeVisible();
    // state line on top
    await expect(page.getByTestId("display-card-display_status").first().locator("header")).toContainText(
      "Release 123 is ready to restart",
    );
    // a link whose chat is in the snapshot opens its tab; one that is not falls back to Open in Mast
    await page.getByTestId("display-card-display_workers").first().getByRole("button", { name: "Open" }).first().click();
    await expect(page.locator("[data-testid^=tab-chat-], [data-testid^='tab-chat:']").first()).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("display-card-display_workers").first().getByRole("link", { name: "Open in Mast" })).toHaveAttribute(
      "href",
      /^mast:\/\//,
    );
    // tool output: three lines, then More
    await page.getByTestId("log-fold").first().getByRole("button").click();
    const step = page.getByTestId("tool-step").first();
    expect((await step.getByTestId("tool-output").innerText()).split("\n")).toHaveLength(3);
    await step.getByTestId("tool-more").click();
    expect((await step.getByTestId("tool-output").innerText()).split("\n")).toHaveLength(5);
    w.clean();
  });

  test("evidence renders the description with real lists, and Details is offered only when there is more to show", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    const toggle = page.locator("[data-testid^=ix-group-toggle-]", { hasText: "PR reviews" });
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    await expect(page.getByTestId("pane-inbox").getByTestId("evidence-rev-d3")).toHaveCount(0);
    // Details only when there is evidence beyond the text: rev-d1 has a link and a fact, rev-d2 has neither
    await expect(page.getByTestId("pane-inbox").getByTestId("evidence-rev-d2")).toHaveCount(0);
    await page.getByTestId("pane-inbox").getByTestId("evidence-rev-d1").click();
    await expect(page.getByTestId("evidence-body").locator("ol li")).toHaveCount(3);
    await expect(page.getByTestId("evidence-body")).not.toContainText("1. The empty state. 2.");
    // a readable measure, one revision marked latest, supporting data after the question
    expect((await page.locator(".mn-md").first().boundingBox())!.width).toBeLessThanOrEqual(70 * 9);
    await expect(page.getByTestId("evidence-pane")).toContainText(/revision \d+ · latest/);
    const order = await page
      .getByTestId("evidence-body")
      .evaluate((e) => [e.querySelector(".mn-md")?.compareDocumentPosition(e.querySelector(".mn-live-facts")!) ?? 0]);
    expect(order[0] & 4).toBeTruthy(); // DOCUMENT_POSITION_FOLLOWING
  });

  test("the Board leaves out empty columns and keeps Done folded until asked", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-depot").click();
    await expect(page.getByTestId("live-col-needs")).toBeVisible();
    await expect(page.getByTestId("live-col-done")).toHaveCount(0);
    await page.getByTestId("live-show-done").click();
    await expect(page.getByTestId("live-col-done")).toBeVisible();
  });

  test("a long transcript scrolls to its end, keeps the cards and folds each turn's tool steps", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("msg-you")).toHaveCount(31);
    expect(await page.getByTestId("log-fold").count()).toBeGreaterThanOrEqual(30);
    const box = await page.getByTestId("msg-agent").last().boundingBox();
    const scroller = (await page.locator(".cx-scroll").boundingBox())!;
    expect(box!.y).toBeLessThan(scroller.y + scroller.height);
  });

  test("with many waiting chats, ⌘K shows 8 then counts the rest, and the workers popover stops at 20", async ({ page }) => {
    await page.goto("/?bare=1&long=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    const waiting = page.locator(".pal li:has(.mn-pd.waiting)");
    await expect(waiting).toHaveCount(8);
    await expect(page.getByTestId("cmd-more-waiting")).toHaveText(/\d+ more waiting/);
    await page.getByTestId("cmd-more-waiting").click();
    expect(await page.locator(".pal li:has(.mn-pd.waiting)").count()).toBeGreaterThan(8);
    await page.keyboard.press("Escape");
    await page.getByTestId("vital-agents").click();
    await expect(page.getByTestId("workers-popover").locator(".mn-wrow")).toHaveCount(20);
    await page.getByTestId("workers-show-all").click();
    await expect(page.getByTestId("pane-map")).toBeVisible();
  });

  test("a 300-message transcript shows the latest 100, with earlier ones one click away", async ({ page }) => {
    await page.goto("/?bare=1&scale=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("Chat 12 ");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("show-earlier")).toHaveText("Show 100 of 200 earlier messages");
    expect(await page.locator("[data-testid=msg-you], [data-testid=msg-agent]").count()).toBe(100);
    await page.getByTestId("show-earlier").click();
    expect(await page.locator("[data-testid=msg-you], [data-testid=msg-agent]").count()).toBe(200);
  });

  test("real mode shows no invented Done or Rules rows, and the counts exclude them", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    await expect(page.getByTestId("view-rules")).toHaveCount(0);
    await expect(page.getByTestId("view-done").locator("em")).toHaveText("0");
    await page.getByTestId("view-done").click();
    await expect(page.getByTestId("done-empty")).toHaveText("Nothing resolved since you opened this window.");
    await expect(page.getByTestId("done-list").locator("li:not(.none)")).toHaveCount(0);
  });

  test("one vocabulary: decisions and agents working, and a chat with a decision open is waiting", async ({ page }) => {
    await page.goto("/?bare=1");
    // the top bar and the Inbox badge count the same decisions
    await expect(page.getByTestId("v-waiting")).toHaveText(await page.getByTestId("panel-badge").innerText());
    await expect(page.getByTestId("vital-agents")).toContainText("agents working");
    await expect(page.getByTestId("vital-agents")).toContainText("decisions");
    // a Board column header counts tickets and says how many decisions
    await page.getByTestId("open-project-depot").click();
    await expect(page.getByTestId("live-col-needs")).toContainText(/\d+ tickets? · \d+ decisions?/);
    // a chat waiting on a decision is called waiting, not idle
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-testid^=chat-][data-chat] .mn-chath")).toContainText("waiting on you");
  });

  test("the Board has no black: decisions are dot-and-grey-verb rows, black only on the focused card, an umbrella is one row", async ({
    page,
  }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-depot").click();
    const dark = await page.locator(".mn-live-decision a").evaluateAll(
      (els) =>
        els.filter((e) => {
          const [r, g, b] = getComputedStyle(e).backgroundColor.match(/\d+/g)!.map(Number);
          return getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)" && r + g + b < 200;
        }).length,
    );
    expect(dark).toBe(0);
    await expect(page.locator(".mn-live-decision .mn-wdot").first()).toBeVisible();
    await expect(page.getByTestId("board-decision-dep-sheet")).toContainText("7 questions");
    await expect(page.getByTestId("board-decision-dep-sheet")).not.toContainText("open rows");
    // the focused card shows its decision verb in black
    await page.getByTestId("live-item-DEP-4103").focus();
    const bg = await page
      .getByTestId("live-item-DEP-4103")
      .locator(".mn-live-decision a")
      .first()
      .evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("copy: verbs only on the cards, 'in Mast' once on the focused card, rules as a plain question, no word cut in half", async ({
    page,
  }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    const toggle = page.locator("[data-testid^=ix-group-toggle-]", { hasText: "PR reviews" });
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    const rule = page.locator("[data-id=rule-1]");
    await expect(rule.locator("h3")).toHaveText("Allow Codex to run headless Playwright tests in prototype worktrees?");
    await expect(rule).not.toContainText("{");
    await expect(rule).toContainText("Command npx playwright test");
    // quiet verbs: no "in Mast" on an unfocused card
    const closed = page.getByTestId("pane-inbox").locator('[data-testid^="ix-group-toggle-"][aria-expanded=false]');
    while (await closed.count()) await closed.first().click();
    const merge = page.locator("[data-testid=inbox-tab] [data-id=q-merge-docs]");
    await expect(merge.getByTestId("decide-q-merge-docs")).toHaveText("Merge");
    // the focused card says it once, in its hint
    await merge.focus();
    await expect(merge.getByTestId("card-keys")).toContainText("Merge in Mast");
    expect(await page.locator("[data-testid=inbox-tab] a", { hasText: /in Mast/ }).count()).toBeLessThanOrEqual(3);
    // no description ends in a half word: a clipped text ends at a space boundary plus an ellipsis
    const clipped = await page
      .locator("[data-testid=inbox-tab] .mn-rich-text")
      .evaluateAll((els) => els.map((e) => e.textContent ?? "").filter((t) => t.endsWith("…")));
    for (const t of clipped) expect(t.slice(0, -1)).toMatch(/[\w.,;:!?)]$/);
  });

  test("no blue: links are ink with an underline", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    const colours = await page
      .locator("[data-testid=inbox-tab] a:not(.btn):not(.ix-b):not(.mn-quiet):not(.mn-batch), [data-testid=inbox-tab] .mn-ev-link")
      .evaluateAll((els) => els.map((e) => getComputedStyle(e).color + "|" + getComputedStyle(e).textDecorationLine));
    expect(colours.length).toBeGreaterThan(0);
    for (const c of colours) {
      const [rgb, deco] = c.split("|");
      const [r, g, b] = rgb.match(/\d+/g)!.map(Number);
      expect(b - Math.max(r, g)).toBeLessThan(25);
      expect(deco).toContain("underline");
    }
  });

  test("the log groups repeated tools and caps its rows, and the pending decision is a card at the end of the chat", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("DEP-4101 worker");
    await page.keyboard.press("Enter");
    // the last turns repeat five commands: they become rows like "npm test ×N"
    const fold = page.getByTestId("log-fold").last();
    await fold.getByRole("button").first().click();
    expect(await fold.getByTestId("tool-group").count()).toBeGreaterThan(0);
    await expect(fold.getByTestId("tool-group").first()).toContainText("×");
    expect((await fold.getByTestId("tool-group").count()) + (await fold.getByTestId("tool-step").count())).toBeLessThanOrEqual(12);
    // a chat that is waiting on a decision ends with that decision as a card
    await page.getByTestId("next-app").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("docs-sweep");
    await page.keyboard.press("Enter");
    const pending = page.getByTestId("pending-asks");
    await expect(pending).toBeVisible();
    const lastIsPending = await page
      .locator(".cx-scroll")
      .evaluate(
        (e) =>
          e.lastElementChild?.previousElementSibling?.getAttribute("data-testid") === "pending-asks" ||
          e.lastElementChild?.getAttribute("data-testid") === "pending-asks",
      );
    expect(lastIsPending).toBe(true);
    await expect(pending).not.toContainText("http");
  });

  test("quiet verbs are grey, never blue", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("tab-inbox").click();
    const rgb = await page
      .locator("[data-testid=inbox-tab] a.mn-quiet")
      .first()
      .evaluate((e) => getComputedStyle(e).color.match(/\d+/g)!.map(Number));
    expect(rgb[2] - Math.max(rgb[0], rgb[1])).toBeLessThan(20);
  });

  test("a card's chats are labelled by role and age, and Done is a collapsed row at the bottom", async ({ page }) => {
    await page.goto("/?bare=1");
    await page.getByTestId("open-project-depot").click();
    await expect(
      page
        .getByTestId("live-item-DEP-4101")
        .getByRole("button", { name: /^(Build|Review|Plan|Chat) · \d+ [mhd]$/ })
        .first(),
    ).toBeVisible();
    const done = page.getByTestId("live-show-done");
    await expect(done).toHaveText(/^Done · \d+ tickets?$/);
    const y = (await done.boundingBox())!.y;
    const lastCard = (await page.locator("[data-testid^=live-item-]").last().boundingBox())!;
    expect(y).toBeGreaterThan(lastCard.y);
    await done.click();
    await expect(done).toHaveText("Hide done");
  });

  test("Map cards say what is waiting where, when it was last active, and how old the oldest decision is", async ({ page }) => {
    await page.goto("/?bare=1");
    await expect(page.getByTestId("state-depot")).toHaveText(/^\d+ decisions?( · \d+ agents? working)?$/);
    await expect(page.getByTestId("active-depot")).toHaveText(/^Active (now|\d+ [mhd] ago)$/);
    await expect(page.getByTestId("where-depot")).toHaveText(/^.+: \d+ decisions?( · .+ done)?$/);
    await expect(page.getByTestId("where-depot")).toContainText("Planning done");
    await expect(page.getByTestId("oldest-depot")).toHaveText(/^Oldest decision: 3 d$/);
    // a project with nothing older than a day does not mention it
    await expect(page.getByTestId("oldest-i:reviews")).toHaveCount(0);
  });
});
