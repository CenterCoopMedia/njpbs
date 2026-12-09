// Counts the timers on the release path for #651: the files the release path
// runs and each place where they stop or pace work by a clock or a count.
//   node scripts/release-path-timers.mjs          counts by construct and file
//   node scripts/release-path-timers.mjs --list   every site
// This is a report, not a gate. It matches text, so it has known limits:
// - A wait whose duration is a variable, such as sleep(intervalMs), is missed.
// - A timer in code reached only through configuration or a computed path is
//   missed unless its file is in RELEASE_ENTRIES.
// Delete this script when #651 closes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
// Tracked files only: build outputs differ between machines.
const TRACKED = new Set(
  execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean),
);

// The release run, the candidate build, the publish path, the confirmation and
// recovery functions, and the dev and production deploy workflows.
const RELEASE_ENTRIES = [
  ".github/workflows/cms-dev-deploy.yml",
  ".github/workflows/cms-dev-publish.yml",
  ".github/workflows/cms-deploy.yml",
  ".github/workflows/cms-staging-deploy.yml",
  ".github/workflows/promote.yml",
  ".github/workflows/publisher-image.yml",
  "functions/publish.js",
  "functions/scheduled-publish.js",
  "functions/publish-reconcile.js",
  "functions/recheck-publication.js",
  "functions/no-build-post-confirmation.js",
  "functions/no-build-cloud-wake.js",
  // The publisher image build names its Worker entry in configuration
  // (.github/scripts/publisher-image.mjs config.main), not in an import.
  "publisher/worker.ts",
];

const CODE = /\.(?:c|m)?[jt]s$/;
const EXTENSIONS = ["", ".js", ".mjs", ".cjs", ".ts", ".mts", "/index.js", "/index.mjs", "/index.ts"];

function resolveLocal(from, spec) {
  const base = spec.startsWith(".") ? resolve(dirname(join(ROOT, from)), spec) : join(ROOT, spec);
  for (const suffix of EXTENSIONS) {
    const path = relative(ROOT, base + suffix);
    if (TRACKED.has(path)) return path;
  }
  return null;
}

function npmScriptCommands(prefix, name) {
  const file = join(prefix, "package.json");
  if (!TRACKED.has(file)) return [];
  const command = JSON.parse(readFileSync(join(ROOT, file), "utf8")).scripts?.[name];
  return command ? [{ prefix, command }] : [];
}

// Repository paths named by a workflow, shell script or npm script command.
function namedPaths(text, prefix = "") {
  const found = [];
  const pathPattern =
    /(?:^|[\s"'=/])((?:site\/)?(?:\.github\/scripts|scripts|functions|publisher|deploy|ops)\/[\w./-]+\.(?:mjs|cjs|js|ts|mts|sh))/g;
  // A command can name a site script from the root or from inside site/.
  for (const [, path] of text.matchAll(pathPattern)) found.push(join(prefix, path), join("site", path));
  for (const [, runPrefix = "", name] of text.matchAll(/npm\s+(?:--prefix\s+([\w./-]+)\s+)?run\s+([\w:.-]+)/g)) {
    for (const script of npmScriptCommands(runPrefix || prefix, name))
      found.push(...namedPaths(script.command, script.prefix));
  }
  return found.filter((path) => TRACKED.has(path));
}

function codeImports(file, text) {
  const specs = [];
  const pattern =
    /\brequire\(\s*["']([^"']+)["']\s*\)|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm;
  for (const match of text.matchAll(pattern)) {
    const spec = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (!spec.startsWith(".")) continue;
    const path = resolveLocal(file, spec);
    if (path) specs.push(path);
  }
  return specs;
}

// Code can also run a file that it names in a table, a URL or a process
// argument, so a quoted file name counts as a call. A relative name starts at
// the file. A bare name is any file of that name in its directory or one above. A root
// path counts only as the script of a child process: other root paths are data.
function namedCode(file, text) {
  const found = [];
  for (const [, name] of text.matchAll(/["'`]((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:(?:c|m)?[jt]s|sh))["'`]/g)) {
    if (name.startsWith(".")) found.push(relative(ROOT, resolve(dirname(join(ROOT, file)), name)));
    else if (!name.includes("/"))
      for (let directory = dirname(file); directory !== "."; directory = dirname(directory)) {
        found.push(join(directory, name));
      }
  }
  for (const [, name] of text.matchAll(/process\.execPath,\s*\[\s*["']([\w@./-]+)["']/g)) found.push(name);
  return found.filter((path) => TRACKED.has(path) && !path.startsWith("tests/"));
}

function listReleasePathFiles() {
  const seen = new Set(),
    queue = [...RELEASE_ENTRIES];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !TRACKED.has(file)) continue;
    seen.add(file);
    const text = readFileSync(join(ROOT, file), "utf8");
    if (CODE.test(file)) queue.push(...codeImports(file, text), ...namedCode(file, text));
    else queue.push(...namedPaths(text));
  }
  return [...seen].sort();
}

// Each construct is a way for code to stop work by a clock or a count.
const CODE_CONSTRUCTS = [
  ["setTimeout", /\bsetTimeout\s*\(/],
  ["setInterval", /\bsetInterval\s*\(/],
  ["timers/promises", /["']node:timers\/promises["']|["']timers\/promises["']/],
  // A local pause helper called with a number or a named constant.
  ["sleep call", /\b(?:sleep|delay|pause|wait)\s*\(\s*(?:\d|[A-Z][A-Z0-9_]*\b)/],
  ["AbortSignal.timeout", /AbortSignal\.timeout\s*\(/],
  ["timeoutSeconds", /\btimeoutSeconds\b/],
  ["timeout option", /\btimeout(?:Ms|MS|Millis|Seconds|Minutes)?\s*[:=]\s*[\d(]/],
  // Not wait limits: lock leases, credential, cache and session expiry, clock
  // skew, retention and media lengths. Their names say which.
  [
    "duration constant",
    /\b(?![A-Z0-9_]*(?:LEASE|TTL|SKEW|RETENTION|LIFETIME|SESSION|DURATION|TIMESTAMP|PASSAGE|AUDIO_SECONDS|_AGE))[A-Z][A-Z0-9_]*(?:_MS|_SECONDS|_MINUTES|TIMEOUT|DEADLINE|STALL|BUDGET|BACKSTOP)\b[A-Z0-9_]*\s*=/,
  ],
  [
    "attempt cap",
    /\b[A-Z][A-Z0-9_]*(?:ATTEMPTS|RETRIES|ROUNDS|POLLS|ATTEMPT_LIMIT|RETRY_LIMIT)\b[A-Z0-9_]*\s*=\s*[\d(]|\bmax(?:Attempts|Retries|Rounds|Polls)\b|\b(?:attempts?|failures|retries|tries|rounds|polls)\s*(?:>=|>|===|<=|<)\s*(?:[2-9]|[1-9]\d+)\b/,
  ],
  // "deadline-exceeded" is a gRPC status name, not a limit. Text in quotes,
  // such as an editorial tag, is content (see codeOutsideStrings).
  ["deadline", /\bdeadline\b(?!-exceeded)/i, { outsideStrings: true }],
];
const SHELL_CONSTRUCTS = [
  ["timeout-minutes", /\btimeout-minutes\s*:/],
  ["timeout command", /(?:^|[\s;|&(])timeout\s+(?:-\w+\s+)*\d/],
  ["sleep", /(?:^|[\s;|&(])sleep\s+\d/],
  ["curl limit", /--max-time\b|--connect-timeout\b|--retry(?:-max-time)?\s+\d/],
  ["counted loop", /\bseq\s+(?:1\s+)?\d+|\bfor\s*\(\(\s*\w+\s*=\s*\d+;\s*\w+\s*<=?\s*\d+/],
  ["--timeout flag", /--timeout[=\s]+\d/],
];

// Quoted text becomes "", so a construct marked outsideStrings ignores content.
function codeOutsideStrings(line) {
  return line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
}

function timeSites(files) {
  const sites = [];
  for (const file of files) {
    const constructs = CODE.test(file) ? CODE_CONSTRUCTS : SHELL_CONSTRUCTS;
    readFileSync(join(ROOT, file), "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (/^\s*(?:\/\/|\/?\*|#)/.test(line)) return;
        for (const [name, pattern, options] of constructs) {
          if (pattern.test(options?.outsideStrings ? codeOutsideStrings(line) : line)) {
            sites.push({ file, line: index + 1, construct: name, text: line.trim().slice(0, 160) });
            break;
          }
        }
      });
  }
  return sites;
}

const tally = (sites, key) =>
  Object.fromEntries(
    Object.entries(Object.groupBy(sites, (site) => site[key]))
      .map(([name, group]) => [name, group.length])
      .sort(([, a], [, b]) => b - a),
  );
const files = listReleasePathFiles(),
  sites = timeSites(files);
console.log(
  JSON.stringify(
    { files: files.length, sites: sites.length, byConstruct: tally(sites, "construct"), byFile: tally(sites, "file") },
    null,
    1,
  ),
);
if (process.argv.includes("--list"))
  for (const site of sites) console.log(`${site.file}:${site.line}\t${site.construct}\t${site.text}`);
