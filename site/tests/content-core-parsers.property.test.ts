// Property tests for the parsers that read stored or third-party JSON: the plugin manifest and
// feed (packages/content-core/src/plugins.ts) and the page block parser (parseBlocks). Random and
// mutated inputs must never escape the validator with another error, never come back accepted in
// an invalid shape, and never get past the byte limits.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BLOCK_TYPES, parseBlocks } from "../../packages/content-core/src/content-model";
import { defaultDataHubBlocks } from "../../packages/content-core/src/data-hub-composition";
import { MAX_DATASET_BYTES } from "../../packages/content-core/src/datasets";
import {
  MAX_PLUGIN_DATASETS, MAX_PLUGIN_MANIFEST_BYTES, PLUGIN_DATASET_KINDS, PLUGIN_PERMISSIONS, PLUGIN_SCREEN_ICONS,
  PluginError, checkPluginNudgeClaims, readPluginFeed, readPluginManifest, validatePluginNudge,
  type PluginManifest, type PluginNudgeClaims,
} from "../../packages/content-core/src/plugins";
import { createBlock } from "../../admin/src/lib/block-factory";

type Json = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Json =>
  JSON.parse(readFileSync(path.resolve(__dirname, `../../tests/fixtures/plugins/${name}.json`), "utf8"));
const MANIFEST: PluginManifest = fixture("data-hub-manifest");
const FEED: Json = fixture("electricity-feed");
const RUNS = { numRuns: 300 };

/** Run a reader; a PluginError is a refusal, any other throw fails the property. */
function outcome<T>(read: () => T): { ok: true; value: T } | { ok: false; error: PluginError } {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof PluginError) return { ok: false, error };
    throw error;
  }
}

// Every path to a value inside a JSON tree, root first.
function paths(value: Json, at: (string | number)[] = []): (string | number)[][] {
  const children = Array.isArray(value) ? value.map((_, i) => i)
    : value && typeof value === "object" ? Object.keys(value) : [];
  return [at, ...children.flatMap(key => paths(value[key], [...at, key]))];
}

const oddValue = fc.oneof(
  fc.jsonValue({ maxDepth: 2 }),
  fc.constantFrom("", " ", "__proto__", "constructor", "-", "a/../b.json", "../x.html", "x".repeat(5000), "\u0000", "\ud800",
    -1, 0, 1, 1.5, 1e308, -0, true, false, null, [], {}),
);
type Mutation = { pick: number; op: "replace" | "delete" | "add" | "duplicate"; value: Json; key: string };
const mutation: fc.Arbitrary<Mutation> = fc.record({
  pick: fc.nat(),
  op: fc.constantFrom("replace", "delete", "add", "duplicate"),
  value: oddValue,
  key: fc.oneof(fc.string({ maxLength: 12 }), fc.constantFrom("__proto__", "constructor", "toString", "summary")),
});

/** Apply one structural edit at a random place in a copy of the seed. */
function mutate(seed: Json, edits: Mutation[]): Json {
  let doc = structuredClone(seed);
  for (const edit of edits) {
    const { pick, op, key } = edit;
    const value = structuredClone(edit.value);
    const all = paths(doc);
    const at = all[pick % all.length];
    if (!at.length) { if (op === "replace") doc = value; continue; }
    const parent = at.slice(0, -1).reduce((node, part) => node[part], doc);
    const last = at[at.length - 1];
    if (op === "replace") parent[last] = value;
    else if (op === "delete") {
      if (Array.isArray(parent)) parent.splice(Number(last), 1);
      else delete parent[last];
    }
    else if (op === "duplicate" && Array.isArray(parent)) parent.push(structuredClone(parent[Number(last)]));
    else if (op === "add" && parent[last] && typeof parent[last] === "object" && !Array.isArray(parent[last])) {
      Object.defineProperty(parent[last], key, { value, enumerable: true, configurable: true, writable: true });
    } else parent[last] = value;
  }
  return doc;
}
const edits = fc.array(mutation, { minLength: 1, maxLength: 3 });

// An independent statement of what an accepted manifest must look like.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isText = (value: unknown, limit: number) => typeof value === "string" && value.trim() !== "" && value.length <= limit;
const isBuildPath = (value: unknown, extension: string) =>
  typeof value === "string" && value.length <= 200 && value.endsWith(extension) &&
  !value.startsWith("/") && value.split("/").every(part => part !== "" && part !== "." && part !== ".." && !part.startsWith("."));
const distinct = (values: unknown[]) => new Set(values).size === values.length;
function manifestProblems(m: PluginManifest): string[] {
  const keys = m.datasets.map(d => d.key);
  const checks: [boolean, string][] = [
    [m.manifestVersion === 1, "version"],
    [SLUG.test(m.id) && m.id.length >= 3 && m.id.length <= 40, "id"],
    [isText(m.name, 60) && isText(m.description, 200), "text"],
    [m.maintainers.length > 0 && m.maintainers.every(login => typeof login === "string" && login.length <= 39), "maintainers"],
    [m.permissions.every(p => PLUGIN_PERMISSIONS.includes(p)) && distinct(m.permissions), "permissions"],
    [m.datasets.length <= MAX_PLUGIN_DATASETS && distinct(keys) && distinct(m.datasets.map(d => d.feed)), "datasets"],
    [m.datasets.every(d => SLUG.test(d.key) && isText(d.title, 120) && PLUGIN_DATASET_KINDS.includes(d.kind) &&
      d.visibility === "public" && isBuildPath(d.schema, ".json") && isBuildPath(d.feed, ".json")), "dataset fields"],
    [m.screens.every(s => SLUG.test(s.id) && isText(s.title, 60) && isBuildPath(s.entry, ".html") &&
      PLUGIN_SCREEN_ICONS.includes(s.icon)) && distinct(m.screens.map(s => s.id)), "screens"],
    [m.embeds.every(e => SLUG.test(e.id) && isText(e.title, 60) && isBuildPath(e.entry, ".html") &&
      typeof e.scripted === "boolean" && e.datasets.length > 0 && distinct(e.datasets) &&
      e.datasets.every(key => keys.includes(key))) && distinct(m.embeds.map(e => e.id)), "embeds"],
    [m.secrets.every(s => typeof s === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(s)) && distinct(m.secrets), "secrets"],
    [!m.screens.length || m.permissions.includes("screens"), "screens permission"],
    [!m.embeds.length || m.permissions.includes("embeds"), "embeds permission"],
    [!m.embeds.some(e => e.scripted) || m.permissions.includes("embeds:scripted"), "scripted permission"],
  ];
  return checks.filter(([ok]) => !ok).map(([, name]) => name);
}

describe("plugin manifest reader under random input", () => {
  it("refuses arbitrary bytes and JSON only with a PluginError", () => {
    fc.assert(fc.property(fc.oneof(
      fc.uint8Array({ maxLength: 512 }),
      fc.jsonValue().map(value => JSON.stringify(value) ?? ""),
      fc.string({ unit: "binary", maxLength: 256 }),
    ), raw => {
      const result = outcome(() => readPluginManifest(raw));
      if (result.ok) expect(manifestProblems(result.value)).toEqual([]);
    }), RUNS);
  });

  it("accepts a mutated manifest only in a valid shape", () => {
    fc.assert(fc.property(edits, list => {
      const result = outcome(() => readPluginManifest(JSON.stringify(mutate(MANIFEST, list))));
      if (result.ok) expect(manifestProblems(result.value)).toEqual([]);
    }), RUNS);
  });

  it("refuses a manifest over the byte limit before parsing, whatever its content", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 4096 }), fc.boolean(), (extra, asBytes) => {
      const text = JSON.stringify(MANIFEST);
      const padded = text + " ".repeat(MAX_PLUGIN_MANIFEST_BYTES - text.length + extra);
      const result = outcome(() => readPluginManifest(asBytes ? new TextEncoder().encode(padded) : padded));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain("exceeds");
    }), { numRuns: 50 });
    const atLimit = JSON.stringify(MANIFEST);
    expect(() => readPluginManifest(atLimit + " ".repeat(MAX_PLUGIN_MANIFEST_BYTES - atLimit.length))).not.toThrow();
  });
});

describe("plugin feed reader under random input", () => {
  const recordManifest: PluginManifest = {
    ...MANIFEST, datasets: [...MANIFEST.datasets, { ...MANIFEST.datasets[0], key: "record", kind: "record", feed: "data/record.json" }],
  };
  const RECORD_FEED = {
    feedVersion: 1, plugin: "data-hub", dataset: "record", generatedAt: "2026-11-25T15:00:00.5+00:00",
    data: { summary: { title: "T", valueText: "1", sourceName: "S", sourceUrl: "https://example.org/x", asOf: "2026-11-25" } },
  };
  const utc = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/;

  it("starts from feeds the reader accepts", () => {
    expect(() => readPluginFeed(JSON.stringify(FEED), recordManifest)).not.toThrow();
    expect(() => readPluginFeed(JSON.stringify(RECORD_FEED), recordManifest)).not.toThrow();
  });

  it("accepts a mutated feed only in a valid envelope", () => {
    fc.assert(fc.property(fc.constantFrom(FEED, RECORD_FEED), edits, fc.option(fc.oneof(fc.string(), fc.date({ noInvalidDate: true })
      .map(date => date.toISOString()))), (seed, list, last) => {
      const result = outcome(() => readPluginFeed(JSON.stringify(mutate(seed, list)), recordManifest, last ?? undefined));
      if (!result.ok) {
        expect(["invalid", "held"]).toContain(result.error.reason);
        return;
      }
      const feed = result.value;
      expect(Object.keys(feed).sort()).toEqual(["data", "dataset", "feedVersion", "generatedAt", "plugin"]);
      expect(feed.feedVersion).toBe(1);
      expect(feed.plugin).toBe(recordManifest.id);
      const dataset = recordManifest.datasets.find(d => d.key === feed.dataset);
      expect(dataset).toBeDefined();
      expect(utc.test(feed.generatedAt) && !Number.isNaN(Date.parse(feed.generatedAt))).toBe(true);
      if (last && utc.test(last) && !Number.isNaN(Date.parse(last))) expect(Date.parse(feed.generatedAt)).toBeGreaterThanOrEqual(Date.parse(last));
      expect(feed.data && typeof feed.data === "object" && !Array.isArray(feed.data)).toBe(true);
      if (dataset?.kind === "record") {
        const summary: Record<string, unknown> = { ...(feed.data as { summary: object }).summary };
        expect(Object.keys(summary).sort()).toEqual(["asOf", "sourceName", "sourceUrl", "title", "valueText"]);
        expect(new URL(String(summary.sourceUrl)).protocol).toBe("https:");
      } else {
        expect((feed.data as { changeKind?: unknown }).changeKind).not.toBe("correction");
      }
    }), RUNS);
  });

  it("refuses arbitrary bytes and feeds over the byte limit only with a PluginError", () => {
    fc.assert(fc.property(fc.oneof(fc.uint8Array({ maxLength: 512 }), fc.jsonValue().map(value => JSON.stringify(value) ?? "")), raw => {
      outcome(() => readPluginFeed(raw, recordManifest));
    }), RUNS);
    const over = JSON.stringify(FEED) + " ".repeat(MAX_DATASET_BYTES);
    expect(outcome(() => readPluginFeed(over, recordManifest)).ok).toBe(false);
  });
});

describe("plugin nudge checks under random input", () => {
  const binding = { audience: "boardwalk", repository: "o/r", repositoryId: "1", defaultBranch: "main" };
  it("refuse arbitrary bodies and claims only with a PluginError", () => {
    fc.assert(fc.property(fc.jsonValue(), fc.dictionary(fc.constantFrom("iss", "aud", "repository", "repository_id", "ref",
      "workflow_ref", "exp", "nbf"), fc.jsonValue({ maxDepth: 1 })), fc.integer(), (body, claims, now) => {
      outcome(() => validatePluginNudge(body));
      outcome(() => checkPluginNudgeClaims(claims as PluginNudgeClaims, binding, now));
    }), RUNS);
  });
});

// The Cloud Functions mirror re-validates saved blocks on the server and must agree with parseBlocks.
const { parseBlocks: serverParseBlocks } = createRequire(import.meta.url)("../../functions/lib/content-blocks.js");

// Valid seeds: draft blocks from the admin factory for every type, and the Data Hub layout on its page.
const FACTORY_BLOCKS: Json[] = BLOCK_TYPES
  .filter(type => type !== "row" && type !== "data_hub_section")
  .map((type, i) => createBlock(type, `b${i}`, i));
const SEEDS = fc.oneof(
  fc.subarray(FACTORY_BLOCKS, { minLength: 1, maxLength: 4 }).map(blocks => ({ blocks, pageId: undefined, complete: false })),
  fc.constant({ blocks: defaultDataHubBlocks() as Json[], pageId: "data-hub", complete: true }),
);

describe("parseBlocks under random input", () => {
  it("matches the server mirror on arbitrary JSON and never throws", () => {
    fc.assert(fc.property(fc.jsonValue(), fc.option(fc.constantFrom("home", "kids", "data-hub", "about")), fc.boolean(),
      (input, pageId, complete) => {
        const result = parseBlocks(input, { complete, pageId: pageId ?? undefined });
        expect(serverParseBlocks(input, { complete, pageId: pageId ?? undefined })).toEqual(result);
        expect(typeof result.ok).toBe("boolean");
        if (!result.ok) expect(typeof result.error).toBe("string");
      }), RUNS);
  });

  it("accepts mutated blocks only with a valid envelope, as the server mirror does", () => {
    expect(FACTORY_BLOCKS.every(block => parseBlocks([block], { complete: false }).ok)).toBe(true);
    expect(parseBlocks(defaultDataHubBlocks(), { pageId: "data-hub" }).ok).toBe(true);
    fc.assert(fc.property(SEEDS, edits, ({ blocks, pageId, complete }, list) => {
      const input = mutate(blocks, list);
      const result = parseBlocks(input, { complete, pageId });
      expect(serverParseBlocks(input, { complete, pageId })).toEqual(result);
      if (!result.ok) {
        expect(typeof result.error).toBe("string");
        return;
      }
      expect(result.blocks).toBe(input);
      const ids = result.blocks.map(block => block.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const block of result.blocks) {
        expect(typeof block.id === "string" && block.id.length > 0).toBe(true);
        expect(BLOCK_TYPES).toContain(block.type);
        expect(Number.isFinite(block.order)).toBe(true);
        expect(typeof block.visible).toBe("boolean");
        expect(block.section === undefined || typeof block.section === "string").toBe(true);
        expect(block.data && typeof block.data === "object" && !Array.isArray(block.data)).toBe(true);
      }
    }), RUNS);
  });
});
