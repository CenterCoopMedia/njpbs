import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { renderRichText } from "../../../packages/content-core/src/content-model";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const shared = read("packages/content-core/src/component-blocks.css");
// Astro adds one attribute to a component selector. The Post fixture keeps that extra weight.
const post = (read("site/src/components/PostPage.astro").match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "")
  .replace(/:global\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g, "$1")
  .replace(/\.post-body\b/g, ".post-body[data-scope]");

const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const heading = (level: number) => ({ type: "heading", attrs: { level }, content: [{ type: "text", text: "Heading" }] });
const item = (...content: object[]) => ({ type: "listItem", content });
const list = (...content: object[]) => ({ type: "bulletList", content });
const body = renderRichText({
  type: "doc",
  content: [
    heading(2), text("First paragraph"), text("Second paragraph"),
    heading(3), text("Third paragraph"),
    list(item(text("One")), item(text("Two"), text("More of two"), list(item(text("Nested")))), item(text("Three"))),
    text("Last paragraph"),
  ],
} as Parameters<typeof renderRichText>[0]);

for (const [name, open] of [
  ["Page", '<div class="cms-page__blocks" data-cms-page-blocks>'],
  ["Post", '<div class="post-body" data-scope>'],
] as const) {
  test(`${name} text keeps one spacing rhythm`, async ({ page }) => {
    await page.setContent(
      `<!doctype html><style>${shared}</style><style>${post}</style>${open}<div class="cms-block cms-block--prose">${body}</div></div>`,
    );
    const gaps = await page.locator(".cms-block--prose").evaluate((root) => {
      const gap = (first: string, second: string) =>
        Math.round(root.querySelector(second)!.getBoundingClientRect().top - root.querySelector(first)!.getBoundingClientRect().bottom);
      return {
        heading2: gap("h2", "h2 + p"),
        heading3: gap("h3", "h3 + p"),
        paragraphs: gap("h2 + p", "h2 + p + p"),
        items: gap("ul > li:first-child", "ul > li:nth-child(2)"),
        itemParagraphs: gap("li:nth-child(2) > p", "li:nth-child(2) > p + p"),
        nested: gap("li:nth-child(2) > p + p", "li:nth-child(2) > ul"),
        afterNested: gap("li:nth-child(2)", "li:nth-child(3)"),
      };
    });
    expect(gaps).toEqual({
      heading2: 8, heading3: 8, paragraphs: 18, items: 8, itemParagraphs: 8, nested: 8, afterNested: 8,
    });
  });
}
