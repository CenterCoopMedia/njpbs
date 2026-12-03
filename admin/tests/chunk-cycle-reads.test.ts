import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleLoadReads } from "./chunk-cycle-reads";

// Small hand-written chunks in the shape the bundler emits. The build test runs the same check
// on the real build; these cases pin the rules that the real build may not exercise today.
let dir = "";
function chunks(files: Record<string, string>): string {
  dir = mkdtempSync(path.join(tmpdir(), "chunk-cycle-reads-"));
  for (const [name, source] of Object.entries(files)) writeFileSync(path.join(dir, name), source);
  return dir;
}
afterEach(() => { if (dir) rmSync(dir, { recursive: true }); dir = ""; });

describe("cycleLoadReads", () => {
  it("reports a load-time read from a chunk in the same cycle", () => {
    expect(cycleLoadReads(chunks({
      "a.js": `import { value } from "./b.js"; var copy = { tags: value }; export { copy };`,
      "b.js": `import { copy } from "./a.js"; var value = {}; var seen = [copy]; export { value, seen };`,
    }))).toEqual(["a.js reads value from b.js while it loads", "b.js reads copy from a.js while it loads"]);
  });

  it("follows side-effect imports when it looks for a cycle", () => {
    expect(cycleLoadReads(chunks({
      "a.js": `import { value } from "./b.js"; var copy = value; export { copy };`,
      "b.js": `import "./a.js"; var value = 42; export { value };`,
    }))).toEqual(["a.js reads value from b.js while it loads"]);
  });

  it("counts reads inside a function that is called where it is defined", () => {
    expect(cycleLoadReads(chunks({
      "a.js": `import { value } from "./b.js"; var copy = (() => value)(); export { copy };`,
      "b.js": `import "./a.js"; var value = 42; export { value };`,
    }))).toEqual(["a.js reads value from b.js while it loads"]);
  });

  it("allows reads that run later, references to function declarations, and reads outside a cycle", () => {
    expect(cycleLoadReads(chunks({
      "a.js": `import { value, helper } from "./b.js"; import { leaf } from "./c.js"; var later = () => value; var named = helper; var copy = leaf; export { later, named, copy };`,
      "b.js": `import "./a.js"; var value = 42; function helper() {} export { value, helper };`,
      "c.js": `var leaf = 1; export { leaf };`,
    }))).toEqual([]);
  });
});
