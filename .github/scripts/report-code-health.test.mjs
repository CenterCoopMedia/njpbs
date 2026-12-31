import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { healthRules } from "../../scripts/lib/health-rules.mjs";
import { compare, newFindingLines, sourceLines } from "./report-code-health.mjs";

test("reports only added lint errors and type errors", () => {
  const lint = { file: "admin/src/old.ts", line: 5, rule: "no-undef", severity: 2, message: "old" };
  const kept = { file: "functions/f.js", line: 6, column: 3, rule: "TS2345", message: "old signature", text: "x" };
  const edited = { file: "functions/f.js", line: 10, column: 5, rule: "TS2322", message: "old", text: "y" };
  const base = { lint: [lint], types: { findings: [kept, edited] } };
  // Two lines inserted after line 2; line 10 edited and now at line 12.
  const changes = new Map([
    ["admin/src/new.ts", { from: lint.file, hunks: [] }],
    ["functions/f.js", { from: "functions/f.js", hunks: [
      { oldStart: 2, oldCount: 0, newStart: 3, newCount: 2 },
      { oldStart: 10, oldCount: 1, newStart: 12, newCount: 1 },
    ] }],
  ]);
  const moved = { ...lint, file: "admin/src/new.ts", line: 20 };
  const extraLint = { ...moved, line: 30 };
  const replacedLint = { ...moved, line: 40, message: "replaced name" };
  const sameName = { ...kept, line: 8, column: 6 };
  const head = {
    lint: [
      moved, extraLint, replacedLint, { ...lint, severity: 1, rule: "complexity" },
      { ...lint, rule: "max-lines-per-function", message: "Function 'f' has too many lines (201)." },
    ],
    types: { findings: [
      sameName, { ...kept, line: 8, message: "changed signature" },
      { ...edited, line: 12, column: 9 }, { ...edited, line: 4, column: 1 },
    ] },
  };

  assert.deepEqual(compare(base, head, changes), {
    lint: [extraLint, replacedLint],
    types: [sameName, { ...edited, line: 4, column: 1 }],
  });
  assert.deepEqual(compare(base, base), { lint: [], types: [] });
});

test("an existing type error on an edited line matches by rule and flagged text, whatever its message", () => {
  const message = (type) => `Argument of type 'string' is not assignable to parameter of type '${type}'.`;
  const existing = { file: "functions/f.js", line: 3, column: 9, rule: "TS2345", message: message("number"), text: "x" };
  const changes = new Map([["functions/f.js", { from: "functions/f.js", hunks: [
    { oldStart: 3, oldCount: 1, newStart: 3, newCount: 1 },
  ] }]]);
  const base = { lint: [], types: { findings: [existing] } };
  const report = (finding) => compare(base, { lint: [], types: { findings: [finding] } }, changes);

  // `numeric(x)` -> `numeric(x, 2)` while another file changes the parameter to boolean:
  // the same error under a new message stays matched.
  assert.deepEqual(report({ ...existing, column: 12, message: message("boolean") }), { lint: [], types: [] });
  // `numeric(x); boolean(true);` -> `numeric(1); boolean(x);`: also matched. A replaced
  // error with the same rule and flagged text in the same hunk is not reported.
  assert.deepEqual(report({ ...existing, column: 23, message: message("boolean") }), { lint: [], types: [] });
});

test("a signature change keeps the existing diagnostic at an unchanged call", () => {
  const existing = { file: "functions/caller.js", line: 4, column: 8, rule: "TS2345",
    message: "Argument is not assignable to boolean.", text: "value" };
  const current = { ...existing, message: "Argument is not assignable to number." };
  const changes = new Map([["functions/callee.js", { from: "functions/callee.js", hunks: [
    { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 },
  ] }]]);
  assert.deepEqual(compare({ lint: [], types: { findings: [existing] } },
    { lint: [], types: { findings: [current] } }, changes), { lint: [], types: [] });
});

test("changed type diagnostics follow the flagged expression through reflow and count new calls", () => {
  const existing = { file: "functions/f.js", line: 3, column: 6, rule: "TS2345",
    message: "Argument does not match the parameter.", text: "{ value: first }" };
  const wrapped = { ...existing, line: 5, column: 3, text: "{\n  value: first,\n}" };
  const different = { ...wrapped, line: 18, text: "{ value: second }" };
  const changes = new Map([[existing.file, { from: existing.file, hunks: [
    { oldStart: 3, oldCount: 4, newStart: 3, newCount: 8 },
    { oldStart: 14, oldCount: 1, newStart: 18, newCount: 1 },
  ] }]]);
  const baseline = { lint: [], types: { findings: [existing] } };
  const report = (findings) => compare(baseline, { lint: [], types: { findings } }, changes).types;
  assert.deepEqual(report([wrapped]), []);
  assert.deepEqual(report([different]), [different]);
  assert.deepEqual(report([wrapped, { ...wrapped, line: 18 }]), [{ ...wrapped, line: 18 }]);
});

test("a changed operator makes an edited type diagnostic a different expression", () => {
  const file = "functions/f.js";
  const changes = new Map([[file, { from: file, hunks: [
    { oldStart: 3, oldCount: 1, newStart: 3, newCount: 1 },
  ] }]]);
  for (const [previous, current] of [["+1", "!1"], ["counter++", "counter--"]]) {
    const existing = { file, line: 3, column: 6, rule: "TS2345", message: "Argument mismatch.", text: previous };
    const replacement = { ...existing, text: current };
    assert.deepEqual(compare({ lint: [], types: { findings: [existing] } },
      { lint: [], types: { findings: [replacement] } }, changes).types, [replacement]);
  }
});

test("a finding that moves to another file with its surrounding code is not new; a copy of it is", () => {
  const lint = { file: "cms-api/src/index.ts", line: 900, rule: "no-unused-vars", severity: 2,
    message: "'exhaustive' is assigned a value but never used.", source: "const exhaustive: never = block;",
    before: "default: {", after: "throw new Error(\"unknown block\");" };
  const type = { file: "functions/save.js", line: 40, column: 7, rule: "TS2345", message: "old signature", text: "x",
    source: "f(x);", before: "const x = read();", after: "return x;" };
  const base = { lint: [lint], types: { findings: [type] } };
  const changes = new Map([
    ["cms-api/src/index.ts", { from: lint.file, hunks: [{ oldStart: 850, oldCount: 100, newStart: 850, newCount: 0 }] }],
    ["cms-api/src/projection.ts", { from: null, hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 120 }] }],
    ["functions/save.js", { from: type.file, hunks: [{ oldStart: 30, oldCount: 20, newStart: 30, newCount: 0 }] }],
    ["functions/save-steps.js", { from: null, hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 20 }] }],
  ]);
  const movedLint = { ...lint, file: "cms-api/src/projection.ts", line: 50 };
  const movedType = { ...type, file: "functions/save-steps.js", line: 10 };
  const moved = { lint: [movedLint], types: { findings: [movedType] } };

  assert.deepEqual(compare(base, moved, changes), { lint: [], types: [] });
  const copied = { lint: [{ ...movedLint, line: 60 }, movedLint], types: { findings: [movedType] } };
  assert.deepEqual(compare(base, copied, changes), { lint: [movedLint], types: [] });
  // The same error on another line is a different finding, even with the same flagged text.
  const changed = { lint: [{ ...movedLint, source: "const unused: never = block;" }],
    types: { findings: [{ ...movedType, source: "g(x);" }] } };
  assert.deepEqual(compare(base, changed, changes), { lint: changed.lint, types: changed.types.findings });
  // The same line elsewhere gains the error on a line this change did not add: not a move.
  const unmoved = { lint: [], types: { findings: [{ ...movedType, file: "functions/other.js", line: 5 }] } };
  assert.deepEqual(compare(base, unmoved, changes).types, unmoved.types.findings);
  // An identical line edited into other code did not move, even when one neighbor is
  // a common line such as a closing brace; a line at the edge of the moved code, or an error
  // on another name in the same line, reads as new.
  for (const neighbors of [{ before: "const x = other();", after: "save(x);" }, { before: "g();", after: "return x;" },
    { after: null }, { text: "y" }]) {
    const elsewhere = { ...movedType, ...neighbors };
    assert.deepEqual(compare(base, { lint: [], types: { findings: [elsewhere] } }, changes).types, [elsewhere]);
  }
});

test("a finding that stays keeps its own baseline entry when a like finding moves away", () => {
  const like = { file: "admin/src/a.ts", rule: "no-undef", severity: 2, message: "'missing' is not defined." };
  const first = { ...like, line: 2, source: "a(missing);", before: "import { a } from \"./a\";", after: "export {};" };
  const second = { ...like, line: 4, source: "b(missing);", before: "export {};", after: null };
  const changes = new Map([
    ["admin/src/a.ts", { from: like.file, hunks: [{ oldStart: 2, oldCount: 1, newStart: 1, newCount: 0 }] }],
    ["admin/src/moved.ts", { from: null, hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 3 }] }],
  ]);
  const head = {
    lint: [{ ...second, line: 3 }, { ...first, file: "admin/src/moved.ts" }],
    types: { findings: [] },
  };
  assert.deepEqual(compare({ lint: [first, second], types: { findings: [] } }, head, changes), { lint: [], types: [] });
});

test("identical lines in different code keep their own baseline entries when one moves", () => {
  const like = { file: "admin/src/a.ts", rule: "no-undef", severity: 2, message: "'missing' is not defined.",
    source: "use(missing);" };
  const moving = { ...like, line: 2, before: "function first() {", after: "return 1;" };
  const staying = { ...like, line: 6, before: "function second() {", after: "return 2;" };
  const changes = new Map([
    ["admin/src/a.ts", { from: like.file, hunks: [{ oldStart: 1, oldCount: 4, newStart: 0, newCount: 0 }] }],
    ["admin/src/first.ts", { from: null, hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 4 }] }],
  ]);
  const head = { lint: [{ ...staying, line: 2 }, { ...moving, file: "admin/src/first.ts" }], types: { findings: [] } };
  assert.deepEqual(compare({ lint: [moving, staying], types: { findings: [] } }, head, changes), { lint: [], types: [] });
});

test("a finding's neighbors skip blank and punctuation-only lines", () => {
  const lines = ["if (ready) {", "", "  f(x);", "  }", "});", "save();"];
  assert.deepEqual(sourceLines(lines, 3), { source: "f(x);", before: "if (ready) {", after: "save();" });
  assert.deepEqual(sourceLines(lines, 1), { source: "if (ready) {", before: null, after: "f(x);" });
});

test("the report exits nonzero for a new lint or type error and saves the findings", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "code-health-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const candidate = join(directory, "candidate");
  const baseline = join(directory, "baseline");
  const output = join(directory, "report");
  const script = fileURLToPath(new URL("./report-code-health.mjs", import.meta.url));
  const git = (...args) => execFileSync("git", args, { cwd: candidate, stdio: "pipe" });
  const write = (name, contents) => writeFileSync(join(candidate, name), contents);
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Test contributor", "-c", "user.email=contributor@example.org", "commit", "-qm", "Fixture");
  };
  const report = () => spawnSync(process.execPath, [script, output, candidate, baseline], { encoding: "utf8" });

  mkdirSync(join(candidate, "functions"), { recursive: true });
  git("init", "-q");
  write("existing.cjs", "exports.kept = 1;\nmodule.exports = existingUndefinedName;\n");
  const pair = (call) => `/**\n * @param {number} a\n * @param {number} b\n */\nconst f = (a, b) => a + b;\nconst x = "s";\nmodule.exports = ${call};\n`;
  write("functions/pair.js", pair("[f(1, x), f(1, 1)]"));
  commit();
  git("worktree", "add", "--detach", baseline, "HEAD");

  // The existing error keeps its identity when lines move and its own line changes.
  for (const contents of [pair("[f(1, x), f(1, 1)]").replace("const x", "// moved\nconst x"), pair("[f(2, x), f(1, 1)]")]) {
    write("functions/pair.js", contents);
    commit();
    const result = report();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    git("reset", "--hard", "HEAD^1");
  }

  // Splitting files moves their existing lint and type errors into new files; one source is deleted.
  rmSync(join(candidate, "existing.cjs"));
  write("split.cjs", "exports.a = 1;\nexports.b = 2;\nexports.c = 3;\nexports.kept = 1;\nmodule.exports = existingUndefinedName;\n");
  write("functions/pair.js", pair("[f, x]"));
  write("functions/split.js", pair("[f(1, x), f(1, 1)]").replace("const f", "// split\nconst f"));
  commit();
  const split = report();
  assert.equal(split.status, 0, split.stderr || split.stdout);
  git("reset", "--hard", "HEAD^1");
  git("clean", "-fdq");

  for (const [category, file, contents] of [
    ["lint", "new.cjs", "module.exports = newUndefinedName;\n"],
    ["types", "functions/pair.js", pair("[f(1, x), f(1, x)]")],
    ["types", "functions/value.js", '/** @type {number} */\nconst value = "text";\nmodule.exports = value;\n'],
  ]) {
    write(file, contents);
    commit();
    const result = report();
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const findings = JSON.parse(readFileSync(join(output, "new-findings.json"), "utf8"));
    assert.deepEqual(findings[category].map((finding) => finding.file), [file]);
    assert.equal(Object.values(findings).flat().length, 1);
    git("reset", "--hard", "HEAD^1");
  }

  // Each line marked "raw" is one timer. A disable comment does not admit it.
  write("timers.mts", [
    'import { setTimeout as pause } from "node:timers/promises";',
    "type Handle = ReturnType<typeof setTimeout>;",
    "declare const deps: { sleep(ms: number): Promise<void> };",
    "export const handle: Handle = setTimeout(() => {}, 5); // raw",
    "globalThis.setInterval(() => {}, 5); // raw",
    "await pause(5); // raw",
    "await deps.sleep(5); // raw",
    "export const wait = pause; // raw",
    "// eslint-disable-next-line njpbs/raw-timer -- Not accepted.",
    "setTimeout(() => {}, 5); // raw",
    "clearTimeout(handle);",
    "export const local = (setTimeout: () => void) => setTimeout();",
    "",
  ].join("\n"));
  write("alias.cts", [
    'import path = require("node:path");',
    "import Parsed = path.ParsedPath;",
    'import timers = require("node:timers");',
    "timers.setTimeout(() => {}, 5); // raw",
    "export type Result = Parsed;",
    "",
  ].join("\n"));
  write("page.astro", "---\nsetTimeout(() => {}, 5);\n---\n<!-- Issue #1234 --><script>\n  const wait: number = 5;\n  setTimeout(() => {}, wait);\n</script>\n");
  mkdirSync(join(candidate, "tests"));
  write("tests/wait.cjs", "setTimeout(() => {}, 5);\n");
  commit();
  assert.equal(report().status, 1);
  const { lint } = JSON.parse(readFileSync(join(output, "new-findings.json"), "utf8"));
  assert.deepEqual(lint.map(({ file, rule, line }) => `${file}:${line} ${rule}`).sort(), [
    ...[1, 3].map((line) => `alias.cts:${line} @typescript-eslint/no-require-imports`),
    "alias.cts:4 njpbs/raw-timer",
    "page.astro:2 njpbs/raw-timer",
    "page.astro:4 njpbs/history-comment",
    "page.astro:6 njpbs/raw-timer",
    ...[10, 4, 5, 6, 7, 8].map((line) => `timers.mts:${line} njpbs/raw-timer`),
  ]);
  git("reset", "--hard", "HEAD^1");

  // An old timer can go or move. A new one fails, also when the change removes an old one from the same file.
  const timers = (...calls) => write("wait.cjs", `${calls.join("\n")}\n`);
  timers("setTimeout(exports.one, 5);", "exports.a = 1;", "setTimeout(exports.two, 5);");
  write("package.json", "{}\n");
  commit();
  execFileSync("git", ["checkout", "-q", "--detach", git("rev-parse", "HEAD").toString().trim()], { cwd: baseline });
  for (const [calls, added] of [
    [["exports.a = 1;", "setTimeout(exports.two, 5);"], []],
    [["setTimeout(exports.two, 5);", "exports.a = 1;", "exports.b = 2;", "  setTimeout(exports.one, 5);"], []],
    [["exports.a = 1;", "setTimeout(exports.two, 5);", "exports.b = 2;", "setTimeout(exports.three, 5);"], [4]],
  ]) {
    timers(...calls);
    commit();
    assert.equal(report().status, added.length ? 1 : 0);
    const found = JSON.parse(readFileSync(join(output, "new-findings.json"), "utf8")).lint;
    assert.deepEqual(found.filter(({ rule }) => rule === "njpbs/raw-timer").map(({ line }) => line), added);
    git("reset", "--hard", "HEAD^1");
  }
});

test("a comment that records history is a finding, and a fact or an example is not", () => {
  const { Linter } = createRequire(new URL("../../site/package.json", import.meta.url))("eslint");
  const found = (code) =>
    new Linter().verify(code, healthRules, "a.js").map(({ line, message }) => [line, message.split('" in a')[0].slice(1)]);
  assert.deepEqual(found("// Waits for the lock (#1234).\nrun(); /* Coordinator ruling */"),
    [[1, "#1234"], [2, "Coordinator ruling"]]);
  assert.deepEqual(found("/**\n * The dev release stopped on Dec.\n * 1, 2026.\n */\n// Checked 2026-12-01\n"),
    [[2, "Dec. 1, 2026"], [5, "2026-12-01"]]);
  assert.deepEqual(found("// See github.com/a/b/pull/7 for the review finding."),
    [[1, "github.com/a/b/pull/7"], [1, "review finding"]]);
  assert.deepEqual(found([
    '// Shows "Aug 21, 2026" for a day. WNET ran it until July 1, 2011. A non-leap Feb 29 fails.',
    "// The staff request waits. The color is #123456, and the entity is &#8217;.",
    'const text = "#1234, Dec. 1, 2026";',
  ].join("\n")), []);
});

test("names each new finding in one log line", () => {
  assert.deepEqual(newFindingLines({
    lint: [],
    types: [{ file: "functions/private-video-copies.js", line: 88, rule: "TS2339", message: "Property 'before' does not exist on type '{}'." }],
  }), ["New types problem: functions/private-video-copies.js:88 TS2339 Property 'before' does not exist on type '{}'."]);
});
