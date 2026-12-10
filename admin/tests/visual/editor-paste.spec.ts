import { readFileSync } from "node:fs";
import { expect, test, type Locator } from "./fixtures";

// Word-processor paste into the Post body (#5146). The expected blocks are the source document's
// paragraphs; a blank line in the source is not a block of its own.
const fixture = (name: string) => readFileSync(new URL(`../fixtures/clipboard/${name}`, import.meta.url), "utf8");

async function paste(body: Locator, data: Record<string, string>) {
  await body.focus();
  await body.press("Control+a");
  await body.evaluate((element, entries) => {
    const clipboardData = new DataTransfer();
    for (const [type, value] of Object.entries(entries)) clipboardData.setData(type, value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, data);
}

const blocks = (body: Locator) =>
  body.evaluate((element) =>
    Array.from(element.children, (child) => [child.tagName.replace(/^H\d$/, "H"), child.textContent]),
  );

test("Post body keeps pasted Google Docs, Word and Pages copy to the source paragraphs", async ({ page }) => {
  await page.route("https://njpbs.org/**", (route) => route.abort());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/gallery.html?embed=study-reference-post&presentation=icons");
  await page.getByRole("heading", { name: "Edit post", exact: true }).waitFor();
  const body = page.getByRole("textbox", { name: "Body", exact: true }).first();

  await paste(body, { "text/html": fixture("google-docs.html"), "text/plain": "unused" });
  await expect
    .poll(() => blocks(body))
    .toEqual([
      ["H", "Council votes on the budget"],
      ["P", "TRENTON — The council met on Tuesday to vote on the 2027 budget."],
      ["P", "Read the plan on the Treasury site."],
      ["UL", "SchoolsRoads"],
      ["P", "The vote is final."],
      ["P", "Next year's vote is in March.— Staff report"],
    ]);
  await expect(body.locator("strong")).toHaveText("2027 budget");
  await expect(body.getByRole("link", { name: "Treasury site" })).toHaveAttribute(
    "href",
    "https://www.nj.gov/treasury/",
  );
  await expect(body.locator("p br")).toHaveCount(1);

  await paste(body, { "text/html": fixture("word.html"), "text/plain": "unused" });
  await expect
    .poll(() => blocks(body))
    .toEqual([
      ["P", "TRENTON — The council met on Tuesday."],
      ["P", "The vote is final."],
    ]);

  await paste(body, { "text/html": fixture("pages.html"), "text/plain": "unused" });
  await expect
    .poll(() => blocks(body))
    .toEqual([
      ["P", "TRENTON — The council met on Tuesday."],
      ["P", "The vote is final."],
    ]);
  await expect(body.locator("strong")).toHaveText("The vote");

  await paste(body, { "text/plain": "First line\n\nSecond line" });
  await expect
    .poll(() => blocks(body))
    .toEqual([
      ["P", "First line"],
      ["P", "Second line"],
    ]);
});
