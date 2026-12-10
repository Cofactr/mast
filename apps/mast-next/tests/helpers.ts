import { expect, type Page } from "@playwright/test";

/** Collect console errors and page errors; assert there are none at the end of a test. */
export function watch(page: Page) {
  const problems: string[] = [];
  // the walkthrough has no bridge: the workflow setup's read of a project's workflow gets a refused connection, which is not a fault of the page
  page.on("console", (m) => {
    if ((m.type() === "error" || m.type() === "warning") && !/ERR_CONNECTION_REFUSED/.test(m.text())) problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  return { clean: () => expect(problems, problems.join("\n")).toEqual([]) };
}
export const open = async (page: Page, path = "/") => {
  await page.goto(path);
  // Same allowance as next-helpers.ts appReadyTimeout (startup variance, item d0507816).
  await expect(page.getByTestId("next-app")).toBeVisible({ timeout: 15_000 });
};
export const palette = async (page: Page, query: string) => {
  await page.getByTestId("next-app").focus();
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill(query);
  await page.keyboard.press("Enter");
};
export const links = (page: Page) => page.evaluate(() => (window as unknown as { __mnLinks?: string[] }).__mnLinks ?? []);
