// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fingerprintRendererGraph } from "../../scripts/lib/cms-renderer-graph.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const siteRequire = createRequire(new URL("../package.json", import.meta.url));
// Each case fingerprints a whole commit that differs from the baseline in one
// file, so the pinned parsers would re-parse the same unchanged sources about
// 60 times. These wrappers keep the real parsers and reuse a parse only when
// every argument, source text included, is identical. That halves this file.
const parses = new Map<string, unknown>();
const reuse = <T>(key: string, parse: () => T): T => {
  if (!parses.has(key)) parses.set(key, parse());
  return parses.get(key) as T;
};
const typescript = siteRequire("typescript");
const astroCompiler = siteRequire("@astrojs/compiler");
const parsers: Record<string, unknown> = {
  typescript: Object.create(typescript, {
    createSourceFile: {
      value: (...args: unknown[]) =>
        reuse(JSON.stringify(["typescript", ...args]), () => typescript.createSourceFile(...args)),
    },
  }),
  "@astrojs/compiler": {
    ...astroCompiler,
    parse: (...args: unknown[]) => reuse(JSON.stringify(["astro", ...args]), () => astroCompiler.parse(...args)),
  },
};
const parserRequire = Object.assign((id: string) => parsers[id] ?? siteRequire(id), siteRequire);
let cwd: string, baseline: string, original: Awaited<ReturnType<typeof fingerprintRendererGraph>>;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const content = (path: string) => git("show", `${baseline}:${path}`);
function commitAll(edits: Record<string, string>) {
  const env = {
    ...process.env,
    GIT_INDEX_FILE: join(cwd, "test-index"),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const command = (args: string[], input?: string) =>
    execFileSync("git", args, { cwd, env, input, encoding: "utf8" }).trim();
  command(["read-tree", baseline]);
  for (const [path, source] of Object.entries(edits)) {
    const blob = command(["hash-object", "-w", "--stdin"], source);
    command(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
  }
  const tree = command(["write-tree"]);
  return command(["commit-tree", tree, "-p", baseline], "fixture\n");
}
const commit = (path: string, source: string) => commitAll({ [path]: source });
const apiOrigin = (CMS_PRODUCTION_API_ORIGIN: string) => ({ CMS_PRODUCTION_API_ORIGIN });
const graph = (sha: string, env = apiOrigin("https://api.fixture.test")) =>
  fingerprintRendererGraph(sha, { cwd, parserRequire, env });
beforeAll(async () => {
  cwd = mkdtempSync(join(tmpdir(), "cms-renderer-graph-"));
  git("init", "--bare", "-q");
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: root, encoding: "utf8" }).trim();
  mkdirSync(join(cwd, "objects/info"), { recursive: true });
  writeFileSync(join(cwd, "objects/info/alternates"), resolve(root, common, "objects") + "\n");
  baseline = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  original = await graph(baseline);
}, 20000);
afterAll(() => {
  if (cwd) rmSync(cwd, { recursive: true, force: true });
});

describe("committed renderer inputs", () => {
  it("does not replace Preview for independent policy, repair and Functions edits", async () => {
    // One commit edits every file: any of them entering the graph changes the fingerprint.
    const paths = [
      "firestore.rules",
      "firestore.indexes.json",
      "storage.rules",
      "scripts/backfill-media-discovery.mjs",
      "functions/lib/video-transcript-elevenlabs.js",
    ];
    expect(original).not.toBeNull();
    for (const path of paths) expect(original!.dependencyPaths).not.toContain(path);
    const edited = commitAll(Object.fromEntries(paths.map((path) => [path, content(path) + "\n "])));
    expect((await graph(edited))?.fingerprint).toBe(original!.fingerprint);
  });
  it.each(["scripts/lib/cms-component-receipt.mjs", "scripts/lib/cms-renderer-graph.mjs"])(
    "keeps a planner edit in the stored fingerprint and out of the source comparison (%s)",
    async (path) => {
      const edited = await graph(commit(path, content(path) + "\n// planner edit\n"));
      expect(edited!.fingerprint).not.toBe(original!.fingerprint);
      expect(edited!.sourceFingerprint).toBe(original!.sourceFingerprint);
    },
  );
  it.each([
    "package.json",
    "site/src/lib/admin-docs.ts",
    "scripts/functions-contract-sources.json",
    "functions/package.json",
  ])("counts a renderer source or declared build input in the source comparison (%s)", async (path) => {
    const edited = await graph(commit(path, content(path) + "\n "));
    expect(edited!.sourceFingerprint).not.toBe(original!.sourceFingerprint);
  });
  it("resolves actual renderer and retained-reader closures without running them", () => {
    expect(original).not.toBeNull();
    for (const path of [
      "functions/lib/home-retained-sources.js",
      "functions/lib/current-public-code-source.js",
      "functions/lib/media-usage.js",
    ]) {
      expect(original!.dependencyPaths).toContain(path);
    }
  });
  it("tracks a retained-reader dependency", async () => {
    const retained = "functions/lib/current-public-code-source.js";
    expect((await graph(commit(retained, content(retained) + "\n// retained-reader edit\n")))?.fingerprint).not.toBe(
      original!.fingerprint,
    );
  });
  // The graph reads the last path first. A path at the end of site/src shows its fault before the other sources are read.
  it.each([
    ["import(process.env.RENDERER_MODULE);", "site/src/zz/unknown-input.ts"],
    ['import "../../../functions/missing-module.js";', "site/src/zz/unknown-input.ts"],
    ['const inputs = import.meta.glob("../../../functions/**/*.js");', "site/src/zz/unknown-input.ts"],
    ["const inputs = import.meta.glob(process.env.MODULE_GLOB);", "site/src/zz/unknown-input.ts"],
    [
      'import { createRequire as load } from "module"; const req = load(import.meta.url); req("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'import * as loader from "module"; const req = loader.createRequire(import.meta.url); req("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const loader = require("module"); const req = loader["create" + "Require"](import.meta.url); req("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const loader = await import("module"); const req = loader["create" + "Require"](import.meta.url); req("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    ["functions/\n", ".dockerignore"],
    [
      'const load = require; load("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    ['require.call(null, "../../../functions/lib/video-transcript-elevenlabs");', "site/src/zz/unknown-input.ts"],
    ["const execute = eval; execute(process.env.MODULE_CODE);", "site/src/zz/unknown-input.ts"],
    ["const execute = Function; execute(process.env.MODULE_CODE)();", "site/src/zz/unknown-input.ts"],
    [
      'process.getBuiltinModule("node:module")["createRequire"](import.meta.url)("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const load = process.mainModule.require; load("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'import { createRequire } from "node:module"; export const requireLocal = createRequire(import.meta.url);',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'import { createRequire } from "node:module"; export default createRequire(import.meta.url);',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'import { createRequire } from "node:module"; let r; r = createRequire(import.meta.url); r("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'import { createRequire } from "node:module"; let r = createRequire(import.meta.url); r("../../../functions/lib/video-transcript-elevenlabs");',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'import { createRequire } from "node:module"; const req = createRequire(import.meta.url); const resolver = req.resolve;',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'let mod = "../lib/public-content-links.ts"; mod = "../../../functions/lib/video-transcript-elevenlabs"; import(mod);',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const mod = "../lib/public-content-links.ts"; async function load(mod) { return import(mod); }',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const mod = "../lib/public-content-links.ts"; try { throw 1; } catch (mod) { import(mod); }',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const mod = "../lib/public-content-links.ts"; function load({mod}) { return import(mod); }',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const mod = "../lib/public-content-links.ts"; for (const mod of process.argv) { import(mod); }',
      "site/src/zz/unknown-input.ts",
    ],
    ['var mod = "../lib/public-content-links.ts"; import(mod);', "site/src/zz/unknown-input.ts"],
    [
      'const mod = "../lib/public-content-links.ts"; const {mod: target} = process.env; import(target);',
      "site/src/zz/unknown-input.ts",
    ],
    [
      'const mod = "../lib/public-content-links.ts"; for (const mod in process.env) { import(mod); }',
      "site/src/zz/unknown-input.ts",
    ],
    ['const modules = import.meta.glob("/../functions/lib/*.js");', "site/src/zz/unknown-input.ts"],
    ['const modules = import.meta.glob("/scripts/*.ts");', "site/src/zz/unknown-input.ts"],
    ['const modules = import.meta.glob("./*.ts", {base: "../../functions"});', "site/src/zz/unknown-input.ts"],
    ['function load(Astro) { return Astro.glob("./*.js"); }', "site/src/zz/unknown-input.ts"],
  ])("fails closed for unsupported source edges (%s)", async (source, path) => {
    const refused: string[] = [];
    const onUnknown = (_code: string, file: string) => refused.push(file);
    expect(await fingerprintRendererGraph(commit(path, source), { cwd, parserRequire, onUnknown })).toBeNull();
    expect(refused).toEqual([path]);
  });
  it.each([
    "site/scripts/compiled-renderer-adapter.mjs",
    "preview-renderer/worker.ts",
    "scripts/prepare-preview-renderer.mjs",
    "site/scripts/deploy-cms-preview-cloud.ts",
    "site/src/lib/data-hub-embed-pages.ts",
    "site/scripts/cms-publication-runtime-guard.ts",
    "scripts/lib/functions-contracts.mjs",
  ])("rejects changed launch contracts (%s)", async (launcher) => {
    const reasons: unknown[] = [];
    expect(
      await fingerprintRendererGraph(commit(launcher, content(launcher) + "\n// changed launcher\n"), {
        cwd,
        parserRequire,
        onUnknown: (code: string, file: string) => reasons.push({ code, file }),
      }),
    ).toBeNull();
    expect(reasons).toEqual([{ code: "build_launch_contract", file: launcher }]);
  });
  // Dependabot refreshes the base image digest (#928 failed every graph case on that alone).
  it("keeps the renderer Dockerfile contract across a base image digest refresh and redeploys on it", async () => {
    const path = "preview-renderer/Dockerfile";
    const refreshed = content(path).replace(/^(FROM [^@\s]+)@sha256:[a-f0-9]{64}/m, `$1@sha256:${"a".repeat(64)}`);
    expect(refreshed).not.toBe(content(path));
    const edited = await graph(commit(path, refreshed + "\n"));
    expect(edited).not.toBeNull();
    expect(edited!.sourceFingerprint).not.toBe(original!.sourceFingerprint);
    const reasons: unknown[] = [];
    expect(
      await fingerprintRendererGraph(
        commit(path, refreshed.replace(/^FROM /m, "FROM --platform=linux/amd64 ") + "\n"),
        { cwd, parserRequire, onUnknown: (code: string, file: string) => reasons.push({ code, file }) },
      ),
    ).toBeNull();
    expect(reasons).toEqual([{ code: "build_launch_contract", file: path }]);
  });
  it("fingerprints retained-reader source changes and rejects an opaque require", async () => {
    const source = "site/scripts/cms-current-code-context.ts";
    const changed = content(source).replace("Qualified current CODE bytes differ", "Changed fixture diagnostic");
    expect((await graph(commit(source, changed)))?.fingerprint).not.toBe(original!.fingerprint);
    expect(await graph(commit(source, `${changed}\nrequire(process.argv[2]);\n`))).toBeNull();
  });
  it("includes a new static Functions edge discovered from an Astro frontmatter", async () => {
    const sha = commit(
      "site/src/components/GraphProbe.astro",
      '---\nimport "../../../functions/lib/video-transcript-elevenlabs.js";\n---\n<p>Graph probe</p>',
    );
    const result = await graph(sha);
    expect(result).not.toBeNull();
    expect(result!.dependencyPaths).toContain("functions/lib/video-transcript-elevenlabs.js");
  });
  it("resolves the actual lexical const even when a separate function shadows its name", async () => {
    const sha = commit(
      "site/src/lib/lexical-target.ts",
      'const mod = "../../../functions/lib/video-transcript-elevenlabs"; function echo(mod) { return mod; } import(mod);',
    );
    expect((await graph(sha))?.dependencyPaths).toContain("functions/lib/video-transcript-elevenlabs.js");
  });
});

it("binds resolved API inputs into the graph", async () => {
  const changed = await graph(baseline, apiOrigin("https://other-api.fixture.test"));
  expect(changed).not.toBeNull();
  expect(changed!.fingerprint).not.toBe(original!.fingerprint);
});
it.each(["scripts/render-development-config.mjs", "config/development-inputs.json"])(
  "binds a rendering source dependency into the graph (%s)",
  async (path) => {
    const result = await graph(commit(path, content(path) + "\n \n"));
    expect(result).not.toBeNull();
    expect(result!.fingerprint).not.toBe(original!.fingerprint);
  },
);
