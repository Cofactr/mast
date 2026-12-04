import { expect, test } from "@playwright/test";

test("bound review loads file contents and saves a guarded draft", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as any).reviewCalls = calls;
    (window as any).__TAURI__ = {
      core: {
        invoke: async (command: string, args: any) => {
          calls.push(command);
          if (command === "get_snapshot") {
            const load = new Function("return import('/src/api/mock.ts')");
            const mock = await load();
            const snapshot = await mock.createMockApi({ bare: true }).getSnapshot();
            snapshot.readOnly = false;
            const decision = snapshot.decisions.find((item: any) => item.id === "rev-d1");
            decision.chatId = "review-chat";
            decision.links = [{ label: "Pull request", target: { type: "pr", url: "https://github.com/example/repo/pull/1" } }];
            return snapshot;
          }
          if (command === "get_vitals")
            return {
              working: 0,
              waiting: 0,
              idle: 0,
              cpuPercent: null,
              memoryUsedBytes: null,
              memoryTotalBytes: null,
              diskFreeBytes: null,
              accounts: [],
            };
          if (command === "get_review")
            return {
              target: { label: "PR #1", headBranch: "feature", baseBranch: "main", prUrl: "https://github.com/example/repo/pull/1" },
              diff: {
                files: [{ path: "src/example.ts", additions: 1, deletions: 1, binary: false }],
                checksum: "checksum",
                truncated: false,
                patch: args.since ? "@@\n+since line" : undefined,
              },
              state: { viewedFiles: [], reviewedHead: "abcdef012345" },
              pr: { state: "open", ciStatus: "passing", myReviewState: "none" },
              threads: [
                {
                  id: "thread",
                  path: "src/example.ts",
                  line: 1,
                  resolved: false,
                  outdated: false,
                  comments: [{ id: "comment", author: "reviewer", body: "Check this" }],
                },
              ],
              drafts: [],
              since: args.since,
            };
          if (command === "get_review_file")
            return { oldText: "old line", newText: "new line", stale: false, binary: false, truncated: false };
          if (command === "add_review_draft") {
            if (args.body !== "Please check") throw new Error("Unexpected comment");
            return { status: "saved" };
          }
          if (command === "watch_transcript") return 1;
          return null;
        },
      },
      event: { listen: async () => () => {} },
    };
  });
  await page.goto("/?bare=1");
  await page.getByTestId("tab-inbox").click();
  const toggle = page.locator("[data-testid^=ix-group-toggle-]", { hasText: "PR reviews" });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await page.getByTestId("pane-inbox").getByTestId("evidence-rev-d1").click();
  const review = page.getByTestId("linked-review");
  await expect(review).toContainText("CI: passing");
  await expect(review).toContainText("reviewer: Check this");
  expect(await page.evaluate(() => (window as any).reviewCalls.includes("get_review_file"))).toBe(false);
  await review.getByRole("button", { name: "src/example.ts" }).click();
  await expect(review).toContainText("+new line");
  await review.getByLabel("Comment").fill("Please check");
  await review.getByRole("button", { name: "Save draft" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).reviewCalls.includes("add_review_draft"))).toBe(true);
  await review.getByRole("button", { name: "Changes since your last review" }).click();
  await expect(review).toContainText("All changes");
  await review.getByText("Show changes since your last review").click();
  await expect(review).toContainText("+since line");
});
