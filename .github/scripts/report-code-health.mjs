import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { COUNTED_RULES } from "../../scripts/lib/counted-rules.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const project = join(root, "functions/tsconfig.checkjs.json");
const require = createRequire(join(root, "site/package.json"));
const ts = require("typescript");
const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx|astro|css)$/;
const excluded = /^(?:archive|docs|proof|evidence|wiki|tasks)\/|(?:^|\/)(?:vendor|node_modules|dist)\/|\.(?:generated|min)\./;
const testFile = /(?:^|\/)(?:fixtures?|tests?|__tests__|e2e|browser-tests)\/|\.(?:test|spec)\./;
const generated = /^\s*(?:\/\/|\/\*|\*)\s*(?:generated (?:from|by)|(?:this file is )?auto[- ]generated|do not edit)/im;
const sizeLimit = 1_000;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 30 });
}

function sourceSizes(cwd) {
  const sizes = new Map();
  for (const file of git(cwd, "ls-files", "-z").split("\0")) {
    if (!sourceFile.test(file) || excluded.test(file)) continue;
    const lines = readFileSync(join(cwd, file), "utf8").split(/\r\n|[\r\n\u2028\u2029]/);
    if (lines.at(-1) === "") lines.pop();
    if (!generated.test(lines.slice(0, 5).join("\n"))) sizes.set(file, lines.length);
  }
  return sizes;
}

// The whole source lines a finding flags, trimmed, and the nearest line above and
// below with a word character: code that moves keeps its lines and their neighbors.
// Lines of bare punctuation, such as a closing brace, are skipped as too common.
const word = (text) => /\w/.test(text);

export function sourceLines(lines, line, endLine = line) {
  if (!line) return { source: null, before: null, after: null };
  const trimmed = lines.map((text) => text.trim());
  return {
    source: trimmed.slice(line - 1, endLine).join("\n"),
    before: trimmed.slice(0, line - 1).findLast(word) ?? null,
    after: trimmed.slice(endLine).find(word) ?? null,
  };
}

function checkFunctions(ts, cwd, sizes) {
  const host = {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => cwd,
    getNewLine: () => "\n",
  };
  const config = ts.readConfigFile(project, ts.sys.readFile);
  if (config.error) throw new Error(ts.formatDiagnostics([config.error], host));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, join(cwd, "functions"));
  if (parsed.errors.length) throw new Error(ts.formatDiagnostics(parsed.errors, host));

  const files = parsed.fileNames.filter((file) => sizes.has(relative(cwd, file)));
  const checked = new Set(files.map((file) => relative(cwd, file)));
  const compilerHost = ts.createCompilerHost(parsed.options);
  compilerHost.getCurrentDirectory = () => join(cwd, "functions");
  const program = ts.createProgram(files, parsed.options, compilerHost);
  const findings = [];
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    const file = diagnostic.file ? relative(cwd, diagnostic.file.fileName) : null;
    if (file && !checked.has(file)) continue;
    const { file: source, start, length = 0 } = diagnostic;
    const { line, character } = start === undefined || !source ? {} : source.getLineAndCharacterOfPosition(start);
    const endLine = line === undefined ? undefined : source.getLineAndCharacterOfPosition(start + length).line;
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n").replaceAll(cwd + "/", "");
    findings.push({
      file, line: line === undefined ? null : line + 1, column: line === undefined ? null : character + 1,
      rule: "TS" + diagnostic.code, message, text: source?.text.slice(start, start + length) ?? null,
      ...sourceLines(source?.text.split(/\r?\n/) ?? [], line === undefined ? null : line + 1, endLine + 1),
    });
  }
  return { files: files.length, findings };
}

async function capture(cwd, ESLint, ts) {
  const sizes = sourceSizes(cwd);
  const lintFiles = [...sizes.keys()].filter((file) => !file.endsWith(".css"));
  const eslint = new ESLint({ cwd, overrideConfigFile: join(root, "eslint.config.mjs") });
  const results = await eslint.lintFiles(lintFiles);
  const lint = results.flatMap(({ filePath, messages: reported, suppressedMessages }) => {
    // An inline disable comment does not hide a finding of a counted rule.
    const messages = [...reported, ...suppressedMessages.filter(({ ruleId }) => COUNTED_RULES.includes(ruleId))];
    const lines = messages.length ? readFileSync(filePath, "utf8").split(/\r?\n/) : [];
    return messages.map(({ ruleId, severity, line, endLine, message }) => ({
      file: relative(cwd, filePath), line, rule: ruleId ?? "parse", severity, message,
      ...sourceLines(lines, line, endLine ?? line),
    }));
  });

  return {
    sha: git(cwd, "rev-parse", "HEAD").trim(),
    lintFiles: results.length,
    lint,
    types: checkFunctions(ts, cwd, sizes),
    lines: Object.fromEntries([...sizes].filter(([file]) => !testFile.test(file) && !/\.d\.[cm]?ts$/.test(file))),
  };
}

// Changed files between base and HEAD: head path -> { from: base path, hunks }.
// A new file has from === null; its one hunk covers every line. A deleted file
// is kept under its base path, with one hunk that removes every line.
function changedFiles(cwd, base) {
  const files = new Map();
  let file;
  let header = false;
  const diff = git(cwd, "-c", "core.quotePath=false", "diff", "-U0", "--find-renames", "--no-prefix",
    "--no-color", "--no-ext-diff", base, "HEAD");
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = { from: undefined, to: undefined, hunks: [] };
      header = true;
    } else if (header && /^(?:--- |rename from )/.test(line)) {
      file.from = line.replace(/^(?:--- |rename from )/, "").replace(/\t$/, "");
    } else if (header && /^(?:\+\+\+ |rename to )/.test(line)) {
      file.to = line.replace(/^(?:\+\+\+ |rename to )/, "").replace(/\t$/, "");
      files.set(file.to === "/dev/null" ? file.from : file.to, file);
    } else if (line.startsWith("@@ ")) {
      header = false;
      const [, oldStart, oldCount = "1", newStart, newCount = "1"] =
        line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      file.hunks.push({ oldStart: +oldStart, oldCount: +oldCount, newStart: +newStart, newCount: +newCount });
    }
  }
  for (const file of files.values()) if (file.from === "/dev/null") file.from = null;
  return files;
}

// Where a type error sits: on an unchanged line (as its base line number) or
// inside a changed hunk (by index). Unchanged lines map exactly across the diff.
function basePosition(hunks, line) {
  const index = hunks.findIndex(({ oldStart, oldCount }) => line >= oldStart && line < oldStart + oldCount);
  return index < 0 ? `line ${line}` : `hunk ${index}`;
}

function headPosition(hunks, line) {
  let offset = 0;
  for (const [index, { oldCount, newStart, newCount }] of hunks.entries()) {
    if (line >= newStart && line < newStart + newCount) return `hunk ${index}`;
    if (newCount ? newStart + newCount <= line : newStart < line) offset += newCount - oldCount;
  }
  return `line ${line - offset}`;
}

function flaggedExpression(text) {
  if (!text) return text;
  const file = ts.createSourceFile("diagnostic.ts", `(${text})`, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) return text.trim();

  // The syntax tree keeps operators and literal values while ignoring layout,
  // optional trailing commas and redundant grouping parentheses.
  function shape(node) {
    if (ts.isParenthesizedExpression(node)) return shape(node.expression);
    const children = [];
    ts.forEachChild(node, (child) => { children.push(shape(child)); });
    // The compiler stores some operators on their node as numeric kinds.
    return [node.kind, node.operator ?? null, children.length ? children : (node.text ?? node.getText(file))];
  }
  return shape(file);
}

// Pair current findings with baseline findings of the same key; returns both sides' leftovers.
function unmatched(baseline, current, key) {
  const pending = new Map();
  for (const finding of baseline) {
    const id = key(finding, false);
    pending.set(id, [...(pending.get(id) ?? []), finding]);
  }
  const added = current.filter((finding) => !pending.get(key(finding, true))?.shift());
  return { removed: [...pending.values()].flat(), added };
}

// A finding matches its baseline by position in its own file first. A baseline finding
// on a line this change removed, and a finding on a line it added with the same rule,
// message, source lines and the same neighbors above and below, are one finding that
// moved with its surrounding code, as when a file is split. A finding whose neighbors
// differ after the move, as on the edge of the moved code, is reported as new.
// Accepted limit (Dec. 1, 2026, PR #890): an identical line with identical neighbors,
// fixed in one file and added in another, reads as a move. No content rule can tell
// the two apart; the alternative is that every file split fails code health.
function addedDiagnostics(baseline, current, key, changed) {
  // A finding whose source lines and neighbors also match keeps its own baseline entry,
  // so a like finding that moved away leaves its entry for the move match.
  const exact = unmatched(baseline, current, (finding, head) =>
    JSON.stringify([key(finding, head), finding.source ?? null, finding.before ?? null, finding.after ?? null]));
  const { removed, added } = unmatched(exact.removed, exact.added, key);
  const moved = ({ rule, message, text, source, before, after }) =>
    JSON.stringify([rule, message, text ?? null, source ?? null, before ?? null, after ?? null]);
  const arrivals = new Set(added.filter((finding) => changed(finding, true)));
  const departures = removed.filter((finding) => changed(finding, false));
  const unmoved = new Set(unmatched(departures, [...arrivals], moved).added);
  return added.filter((finding) => !arrivals.has(finding) || unmoved.has(finding));
}

// One line per new finding, so the job log names what failed without the artifact.
export function newFindingLines(findings) {
  return Object.entries(findings).flatMap(([check, entries]) =>
    entries.map(({ file, line, rule, message }) => `New ${check} problem: ${file}:${line ?? 0} ${rule} ${message}`));
}

// Function length and file size are review aids, reported in the totals only:
// a long function or file runs the same as a short one.
export function compare(baseline, current, changes = new Map()) {
  const errors = (lint) => lint.filter(({ severity, rule }) =>
    severity === 2 && rule !== "max-lines-per-function");
  const byBase = new Map([...changes.values()].filter(({ from }) => from).map((file) => [file.from, file]));
  const basePath = (file, head) => (head ? changes.get(file)?.from : file) ?? file;
  // Whether a finding sits on a line the change removed (base) or added (head).
  const changed = ({ file, line }, head) => {
    const hunks = (head ? changes.get(file) : byBase.get(file))?.hunks;
    return Boolean(hunks && line !== null && (head ? headPosition : basePosition)(hunks, line).startsWith("hunk"));
  };
  // A type message can quote a callee's signature from another file. Keep the
  // position for unchanged lines and compare flagged expressions in edited code.
  const typeKey = ({ file, line, column, rule, message, text }, head) => {
    if (line === null) return JSON.stringify([basePath(file, head), rule, message]);
    const hunks = (head ? changes.get(file) : byBase.get(file))?.hunks ?? [];
    const position = (head ? headPosition : basePosition)(hunks, line);
    return position.startsWith("hunk")
      ? JSON.stringify([basePath(file, head), rule, "changed", flaggedExpression(text)])
      : JSON.stringify([basePath(file, head), rule, position, column]);
  };
  return {
    lint: addedDiagnostics(errors(baseline.lint), errors(current.lint),
      ({ file, rule, message }, head) => JSON.stringify([basePath(file, head), rule, message]), changed),
    types: addedDiagnostics(baseline.types.findings, current.types.findings, typeKey, changed),
  };
}

// The findings of each counted rule against the number eslint-suppressions.json records for
// each file. A new finding is already a new lint problem, so a raised number does not admit one.
export function countFindings(lint, recorded) {
  const findings = Map.groupBy(lint, ({ file }) => file);
  return [...new Set([...Object.keys(recorded), ...findings.keys()])].flatMap((file) =>
    COUNTED_RULES.flatMap((rule) => {
      const count = findings.get(file)?.filter((finding) => finding.rule === rule).length ?? 0;
      const limit = recorded[file]?.[rule]?.count ?? 0;
      if (count === limit) return [];
      const message = count < limit
        ? `${count} found, ${limit} recorded. Run npx eslint --prune-suppressions ${file}, or remove the entry of a deleted file.`
        : `${count} found, ${limit} recorded. Remove the new one. If the code only moved here, move its number too.`;
      return [{ file: "eslint-suppressions.json", line: null, rule, message: `${file}: ${message}` }];
    }));
}

function lintSuppressions(lint) {
  const files = new Map();
  for (const finding of lint) {
    if (finding.severity !== 2 || finding.rule === "parse") continue;
    const rules = files.get(finding.file) ?? new Map();
    const count = (rules.get(finding.rule)?.count ?? 0) + 1;
    rules.set(finding.rule, { count });
    files.set(finding.file, rules);
  }
  return Object.fromEntries([...files].map(([file, rules]) => [file, Object.fromEntries(rules)]));
}

async function main(output, candidate, base) {
  const { ESLint } = require("eslint");
  mkdirSync(output, { recursive: true });
  const save = (name, data) => writeFileSync(join(output, name + ".json"), JSON.stringify(data) + "\n");
  const summarize = ({ sha, lintFiles, lint, types, lines }) => ({
    sha,
    lintFiles,
    lintErrors: lint.filter(({ severity }) => severity === 2).length,
    lintWarnings: lint.filter(({ severity }) => severity === 1).length,
    longFunctions: lint.filter(({ rule }) => rule === "max-lines-per-function").length,
    complexFunctions: lint.filter(({ rule }) => rule === "complexity").length,
    functionsFiles: types.files,
    typeErrors: types.findings.length,
    oversizedFiles: Object.values(lines).filter((count) => count > sizeLimit).length,
  });
  const current = await capture(resolve(candidate), ESLint, ts);
  save("current", current);
  console.log("Current code health:", summarize(current));

  const baseline = base ? await capture(resolve(base), ESLint, ts) : current;
  save("baseline", baseline);
  save("eslint-suppressions", lintSuppressions(baseline.lint));
  console.log("Baseline code health:", summarize(baseline));

  const recorded = JSON.parse(readFileSync(join(candidate, "eslint-suppressions.json"), "utf8"));
  const findings = {
    ...compare(baseline, current, base ? changedFiles(candidate, baseline.sha) : new Map()),
    counts: countFindings(current.lint, recorded),
  };
  save("new-findings", findings);
  console.log("New problems:", Object.fromEntries(
    Object.entries(findings).map(([check, entries]) => [check, entries.length])));
  for (const text of newFindingLines(findings)) console.log(text);
  if (base && Object.values(findings).some((entries) => entries.length > 0)) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(...process.argv.slice(2));
}
