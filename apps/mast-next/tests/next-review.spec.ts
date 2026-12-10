import { expect, test } from "@playwright/test";
import { inboxOpen, open, openEvidence, scenario } from "./next-helpers";

/** Review and evidence on the Cofactr scenario: two reviews, each with a diff and findings, and a merge gate that has a diff and CI. */
test.describe("review and evidence", () => {
  test("a review ask shows the ticket's diff from the store", async ({ page, request }) => {
    const sc = await scenario(request);
    const review = sc.asks.find((a) => a.title.startsWith("Ready for review") && !a.resolution)!;
    const w = await open(page);
    await inboxOpen(page);
    await openEvidence(page, review.id);
    await expect(page.getByTestId("evidence-pane")).toContainText(review.title);
    await expect(page.getByTestId("ev-diff")).toBeVisible();
    await expect(page.getByTestId("ev-diff")).toContainText("example.txt");
    await expect(page.getByTestId("ev-diff")).toContainText(`Example change for ${review.ticketId}`);
    const findings = sc.evidence.find((entry) => entry.ticketId === review.ticketId && entry.details?.kind === "findings")?.details;
    expect(findings?.kind).toBe("findings");
    if (findings?.kind !== "findings") throw new Error("Expected findings");
    expect(findings.findings).toMatchObject([{ file: "example.txt", line: 1, text: "Check the example change." }, { file: "outside-diff.txt", line: 3, text: "Check the related behavior." }]);
    await expect(page.getByTestId("review-line-1").locator("..")).toContainText("Check the example change.");
    await expect(page.getByTestId("evidence-pane").getByRole("heading", { name: "General" }).locator("..")).toContainText("Check the related behavior.");
    await expect(page.getByTestId("evidence-pane")).not.toContainText(/printer/i);
    await expect(page.getByRole("complementary", { name: "Files" }).locator("button")).toHaveText(["example.txt"]);
    w.clean();
  });
  test("the merge gate shows its diff and CI, and a link into Mast", async ({ page, request }) => {
    const sc = await scenario(request);
    const merge = sc.asks.find((a) => a.kind === "readyToMerge" && a.runId && !a.resolution)!;
    await open(page);
    await inboxOpen(page);
    await openEvidence(page, merge.id);
    await expect(page.getByTestId("ev-diff")).toContainText(`Example change for ${merge.ticketId}`);
    const ci = sc.evidence.find((entry) => entry.ticketId === merge.ticketId && entry.details?.kind === "ci");
    if (ci) await expect(page.getByTestId("ev-ci")).toBeVisible();
    else await expect(page.getByTestId("ev-ci")).toHaveCount(0);
    await expect(page.getByTestId("ev-decide")).toHaveAttribute("href", /^mast:\/\//);
  });
  test("each review in the store has a diff and findings behind it", async ({ page, request }) => {
    const sc = await scenario(request);
    expect(sc.reviews.length).toBe(2);
    await open(page);
    for (const review of sc.reviews) {
      const ask = sc.asks.find((entry) => entry.ticketId === review.ticketId && !entry.resolution);
      expect(ask).toBeDefined();
      const diff = sc.evidence.find((entry) => entry.ticketId === review.ticketId && entry.details?.kind === "diff")?.details;
      const findings = sc.evidence.find((entry) => entry.ticketId === review.ticketId && entry.details?.kind === "findings")?.details;
      if (diff?.kind !== "diff" || findings?.kind !== "findings") throw new Error("Expected stored diff and findings");
      await inboxOpen(page);
      await openEvidence(page, ask!.id);
      const pane = page.getByTestId("evidence-pane");
      await expect(pane.getByRole("complementary", { name: "Files" }).locator("button")).toHaveText(diff.files.map((file) => file.path));
      for (const finding of findings.findings) await expect(pane).toContainText(finding.text);
      await expect(pane).not.toContainText(/printer/i);
    }
  });
});
