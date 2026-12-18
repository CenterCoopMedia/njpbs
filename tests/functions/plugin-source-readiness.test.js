// Functions test group: unit
import { describe, expect, it } from "vitest";
import readiness from "../../functions/lib/plugin-source-readiness.js";
import { datasetRelease } from "../fixtures/dataset-release.js";

const repository = "example-org/boardwalk-test";
const commit = "a".repeat(40);
const root = `https://raw.githubusercontent.com/${repository}/${commit}/`;
const manifestPath = "boardwalk-plugin.json";
const schemaPath = "schemas/electricity.json";
const samplePath = "samples/electricity.json";
const manifest = {
  manifestVersion: 1, id: "fixture-plugin", name: "Electricity", description: "Sample plugin",
  maintainers: ["example"], version: "0.1.0", hostApi: "2026-12", permissions: ["datasets:connect"],
  datasets: [{ key: "electricity", title: "Electricity price", kind: "dataset-release", visibility: "public",
    schema: schemaPath, feed: "data/electricity.json" }], screens: [], embeds: [], secrets: [],
};
const files = {
  [manifestPath]: manifest,
  [schemaPath]: { type: "object" },
  [samplePath]: { feedVersion: 1, plugin: manifest.id, dataset: "electricity", generatedAt: "2026-11-25T15:00:00Z", data: datasetRelease() },
  "package.json": { scripts: { "build:plugin": "node build.mjs" } },
  "package-lock.json": { lockfileVersion: 3 },
};

const check = (tree, { build = true, unavailableFile } = {}) => readiness.readPluginSource({ repository, commit,
  fetchImpl: async (url) => {
    expect(url.startsWith(root)).toBe(true);
    const path = url.slice(root.length);
    if (path === unavailableFile) return new Response(null, { status: 503 });
    if (!Object.hasOwn(tree, path)) return new Response(null, { status: 404 });
    return new Response(JSON.stringify(tree[path]));
  },
}, { checkBuildFiles: build });

describe("plugin repository readiness", () => {
  it("checks the same pinned manifest and schema as install and accepts a ready tree", async () => {
    const result = await check(files);
    expect(result.source.manifest).toEqual(manifest);
    expect(result.source.schemas.electricity.schema).toEqual(files[schemaPath]);
    expect(result.sourceProblems).toEqual([]);
    expect(result.buildProblems).toEqual([]);
  });

  it("lists the missing root files together when the repository has no manifest", async () => {
    const result = await check({});
    expect(result.source).toBeNull();
    expect(result.sourceProblems.map(problem => problem.path)).toEqual([manifestPath]);
    expect(result.buildProblems.map(problem => problem.path)).toEqual(["package.json", "package-lock.json"]);
  });

  it("names an invalid schema, a missing build script and a sample for another plugin", async () => {
    const result = await check({ ...files, [schemaPath]: { type: "object", maxLenght: 10 },
      "package.json": { scripts: {} }, "package-lock.json": {}, [samplePath]: { ...files[samplePath], plugin: "another-plugin" } });
    expect(result.source).toBeNull();
    expect(result.sourceProblems.map(problem => problem.path)).toEqual([schemaPath]);
    expect(result.buildProblems.map(problem => problem.path)).toEqual(["package.json", "package-lock.json", samplePath]);
  });

  it("keeps an older manifest-only install available while reporting its missing build files", async () => {
    const tree = { [manifestPath]: manifest, [schemaPath]: files[schemaPath] };
    const result = await check(tree);
    expect(result.source.manifest.id).toEqual(manifest.id);
    expect(result.buildProblems.map(problem => problem.path)).toEqual(["package.json", "package-lock.json", samplePath]);
    expect((await check(tree, { build: false })).buildProblems).toEqual([]);
  });

  it("keeps the install preview when GitHub cannot read an advisory build file", async () => {
    const result = await check(files, { unavailableFile: "package-lock.json" });
    expect(result.source.manifest.id).toBe(manifest.id);
    expect(result.buildProblems).toEqual([{
      path: "package-lock.json", status: 409, repair: expect.stringContaining("GitHub could not read this file"),
    }]);
  });

  it("names an unreadable file when the install check stops", async () => {
    await expect(check(files, { build: false, unavailableFile: schemaPath })).rejects.toMatchObject({
      status: 409, message: expect.stringContaining(`Could not use ${schemaPath}. GitHub could not read`),
    });
  });
});
