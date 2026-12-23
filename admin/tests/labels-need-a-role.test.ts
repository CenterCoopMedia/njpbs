import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

// #1947, WCAG 4.1.2: a plain div or span has no role, and screen readers skip a name on it. ARIA
// does not allow one there. Give the element a role such as "group", or put the words in the text.
const NO_ROLE = new Set(["div", "span", "p", "strong", "em", "code", "small", "b", "i"]);
const source = join(import.meta.dirname, "../src");

function roleless(file: string): string[] {
  const text = readFileSync(file, "utf8");
  if (!text.includes("aria-label")) return [];
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && NO_ROLE.has(node.tagName.getText())) {
      const names = node.attributes.properties.map((item) => (ts.isJsxAttribute(item) ? item.name.getText() : "..."));
      const named = names.includes("aria-label") || names.includes("aria-labelledby");
      if (named && !names.includes("role") && !names.includes("...")) {
        found.push(`${relative(source, file)}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

it("puts an accessible name only on elements that have a role", () => {
  const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".tsx") && !file.startsWith("dev/"),
  );
  expect(files.length).toBeGreaterThan(100);
  expect(files.flatMap((file) => roleless(join(source, file)))).toEqual([]);
});
