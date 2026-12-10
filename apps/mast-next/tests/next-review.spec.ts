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
    for (const finding of findings.findings) await expect(page.getByTestId("evidence-pane")).toContainText(finding.text);
    await expect(page.getByTestId("evidence-pane")).not.toContainText(/printer/i);
    await expect(page.getByTestId("ev-tests")).toBeVisible();
    w.clean();
  });
  test("the merge gate shows its diff and CI, and a link into Mast", async ({ page, request }) => {
    const sc = await scenario(request);
    const merge = sc.asks.find((a) => a.kind === "readyToMerge" && a.runId && !a.resolution)!;
    await open(page);
    await inboxOpen(page);
    await openEvidence(page, merge.id);
    await expect(page.getByTestId("ev-diff")).toContainText(`Example change for ${merge.ticketId}`);
    await expect(page.getByTestId("ev-ci")).toBeVisible();
    await expect(page.getByTestId("ev-decide")).toHaveAttribute("href", /^mast:\/\//);
  });
  test("each review in the store has a diff and findings behind it", async ({ request }) => {
    const sc = await scenario(request);
    expect(sc.reviews.length).toBe(2);
    for (const r of sc.reviews) {
      const kinds = sc.evidence.filter((e) => e.ticketId === r.ticketId && e.details).map((e) => e.details!.kind);
      expect(kinds).toContain("diff");
      expect(kinds).toContain("findings");
    }
  });
});
