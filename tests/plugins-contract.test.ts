import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hubElectricityProblem } from "../packages/content-core/src/data-hub-electricity";
import {
  GITHUB_LINK_HINT, PluginError, checkPluginNudgeClaims, githubTagLink, parseGitHubPluginLink, pluginAccessIncrease, readPluginFeed,
  readPluginManifest, validGitRefName, validatePluginNudge, type PluginManifest, type PluginNudgeClaims,
} from "../packages/content-core/src/plugins";

// Both fixtures are the examples in docs/plugins/author-guide.md, copied unchanged.
/** Parsed JSON that a case edits freely, including into invalid shapes. */
type Parsed = ReturnType<typeof JSON.parse>;
const raw = (name: string) => readFileSync(new URL(`./fixtures/plugins/${name}.json`, import.meta.url), "utf8");
const fixture = (name: string) => JSON.parse(raw(name));
const manifestOf = (value: unknown) => readPluginManifest(JSON.stringify(value));
const feedOf = (value: unknown, against: PluginManifest, last?: string) => readPluginFeed(JSON.stringify(value), against, last);
const manifest = (): PluginManifest => fixture("data-hub-manifest");
const feed = () => fixture("electricity-feed");
const refusal = (run: () => void) => {
  try { run(); } catch (error) { if (error instanceof PluginError) return { reason: error.reason, message: error.message }; throw error; }
  throw new Error("expected a refusal");
};

describe("plugin manifest", () => {
  it("accepts the Data Hub manifest from the author guide", () => {
    expect(() => manifestOf(manifest())).not.toThrow();
  });
  it("accepts a screen that reads public content and owns no dataset", () => {
    const value: Parsed = { ...manifest(), permissions: ["content:read", "screens"], datasets: [], embeds: [] };
    expect(manifestOf(value).permissions).toEqual(["content:read", "screens"]);
  });
  it("accepts the optional branding a library card and detail view show", () => {
    const value: Parsed = { ...manifest(), summary: "Electricity prices for New Jersey, monthly.", publisher: "NJ Spotlight News",
      features: Array.from({ length: 6 }, (_, i) => `Feature ${i + 1}`), icon: "assets/icon.png", description: "d".repeat(1000) };
    expect(manifestOf(value)).toMatchObject({ publisher: "NJ Spotlight News", icon: "assets/icon.png" });
  });
  it.each<[string, (value: Parsed) => void, string]>([
    ["a staff dataset", value => { value.datasets[0].visibility = "staff"; }, "datasets.0.visibility"],
    ["an extra top-level field", value => { value.homepage = "https://example.org"; }, "manifest.homepage"],
    ["an extra dataset field", value => { value.datasets[0].owner = "x"; }, "datasets.0.owner"],
    ["an extra embed field", value => { value.embeds[0].height = 300; }, "embeds.0.height"],
    ["a missing list", value => { delete value.secrets; }, "manifest.secrets"],
    ["an unknown host API", value => { value.hostApi = "2027-06"; }, "hostApi"],
    ["an unknown permission", value => { value.permissions.push("datasets:write"); }, "permissions.5"],
    ["an id with capitals", value => { value.id = "Data-Hub"; }, "id"],
    ["a version that is not semantic", value => { value.version = "1.0"; }, "version"],
    ["an entry outside the build", value => { value.screens[0].entry = "../admin/index.html"; }, "screens.0.entry"],
    ["an embed naming another dataset", value => { value.embeds[0].datasets = ["gas-price"]; }, "embeds.0.datasets.0"],
    ["a screen without the screens permission", value => { value.permissions = value.permissions.filter((p: string) => p !== "screens"); }, "permissions"],
    ["a scripted embed without embeds:scripted", value => { value.embeds[0].scripted = true; }, "permissions"],
    ["a secret value in place of a name", value => { value.secrets = ["sk-live-123"]; }, "secrets.0"],
    ["a repeated dataset key", value => { value.datasets.push({ ...value.datasets[0], feed: "data/other.json" }); }, "datasets"],
    ["seven features", value => { value.features = Array.from({ length: 7 }, (_, i) => `Feature ${i}`); }, "features"],
    ["a feature over 80 characters", value => { value.features = ["f".repeat(81)]; }, "features.0"],
    ["a summary over 120 characters", value => { value.summary = "s".repeat(121); }, "summary"],
    ["a description over 1000 characters", value => { value.description = "d".repeat(1001); }, "description"],
    ["an SVG icon", value => { value.icon = "assets/icon.svg"; }, "icon"],
    ["an icon outside the build", value => { value.icon = "../icon.png"; }, "icon"],
  ])("refuses %s", (_name, change, path) => {
    const value: Parsed = manifest();
    change(value);
    const result = refusal(() => manifestOf(value));
    expect(result.reason).toBe("invalid");
    expect(result.message.startsWith(`${path}:`)).toBe(true);
  });
});

describe("plugin feed", () => {
  it("accepts the electricity feed from the author guide, which also meets the Data Hub electricity rules", () => {
    const value = feed();
    expect(() => feedOf(value, manifest())).not.toThrow();
    expect(hubElectricityProblem(value.data)).toBeNull();
  });
  it.each<[string, (value: Parsed) => void, string]>([
    ["an extra envelope field", value => { value.visibility = "public"; }, "feed.visibility"],
    ["an extra data field", value => { value.data.extra = 1; }, "data"],
    ["another plugin", value => { value.plugin = "gas-hub"; }, "plugin"],
    ["a dataset outside the manifest", value => { value.dataset = "gas-price"; }, "dataset"],
    ["an impossible time", value => { value.generatedAt = "2026-02-30T15:00:00Z"; }, "generatedAt"],
    ["a time with an offset", value => { value.generatedAt = "2026-11-25T10:00:00-05:00"; }, "generatedAt"],
    ["an incomplete release", value => { value.data.source.url = ""; }, "data"],
  ])("refuses %s and changes nothing", (_name, change, path) => {
    const value = feed();
    change(value);
    const result = refusal(() => feedOf(value, manifest()));
    expect(result.reason).toBe("invalid");
    expect(result.message.startsWith(`${path}:`)).toBe(true);
  });
  it("limits the received file to 200 KiB before parsing, whitespace included", () => {
    expect(() => readPluginFeed(raw("electricity-feed"), manifest())).not.toThrow();
    const padded = " ".repeat(200 * 1024) + raw("electricity-feed");
    expect(refusal(() => readPluginFeed(padded, manifest())).message).toMatch(/^feed: The file exceeds 200 KiB/);
    const paddedManifest = " ".repeat(64 * 1024) + raw("data-hub-manifest");
    expect(refusal(() => readPluginManifest(paddedManifest)).message).toMatch(/^manifest: The file exceeds 64 KiB/);
    expect(refusal(() => readPluginFeed("{", manifest())).message).toMatch(/^feed: Use valid JSON/);
    expect(refusal(() => readPluginFeed(new Uint8Array([0x7b, 0xff, 0x7d]), manifest())).message).toMatch(/^feed: Use UTF-8/);
  });
  it("holds a correction for staff instead of refusing it", () => {
    const value = feed();
    value.data.changeKind = "correction";
    value.data.changeNote = "EIA revised the September value.";
    expect(refusal(() => feedOf(value, manifest())).reason).toBe("held");
  });
  it.each([["2026-11-25T15:00:00Z"], ["2026-11-25T15:00:00.123456+00:00"], ["2026-11-25T15:00:00.123456789Z"]])("accepts the UTC time %s", time => {
    expect(() => feedOf({ ...feed(), generatedAt: time }, manifest())).not.toThrow();
  });
  it("orders feed times at full precision", () => {
    const at = (time: string, last: string) => () => feedOf({ ...feed(), generatedAt: time }, manifest(), last);
    expect(at("2026-11-25T15:00:00.000002+00:00", "2026-11-25T15:00:00.000001Z")).not.toThrow();
    expect(refusal(at("2026-11-25T15:00:00.000001Z", "2026-11-25T15:00:00.000001+00:00")).message).toMatch(/^generatedAt:/);
  });
  it("accepts only a feed newer than the last accepted one", () => {
    expect(() => feedOf(feed(), manifest(), "2026-11-25T14:59:59Z")).not.toThrow();
    expect(refusal(() => feedOf(feed(), manifest(), "2026-11-25T15:00:00Z")).message).toMatch(/^generatedAt:/);
  });
  it("requires the summary block that Boardwalk draws for a record", () => {
    const records = manifest();
    records.datasets[0].kind = "record";
    const value = { ...feed(), data: { summary: { title: "Electricity price", valueText: "22.47 cents per kWh",
      sourceName: "U.S. Energy Information Administration", sourceUrl: "https://www.eia.gov/electricity/monthly/", asOf: "2026-11-24" }, rows: [] } };
    expect(() => feedOf(value, records)).not.toThrow();
    expect(refusal(() => feedOf({ ...value, data: { rows: [] } }, records)).message).toMatch(/^data\.summary:/);
    expect(refusal(() => feedOf({ ...value, data: { ...value.data, summary: { ...value.data.summary, asOf: "2026-13-01" } } }, records)).message)
      .toMatch(/^data\.summary\.asOf:/);
    value.data.summary.sourceUrl = "http://www.eia.gov/";
    expect(refusal(() => feedOf(value, records)).message).toMatch(/^data\.summary\.sourceUrl:/);
  });
});

describe("access difference", () => {
  it("finds no increase in an unchanged version or a removal", () => {
    expect(pluginAccessIncrease(manifest(), manifest())).toEqual([]);
    const smaller = manifest();
    smaller.permissions = smaller.permissions.filter(permission => permission !== "datasets:draft");
    smaller.embeds = [];
    expect(pluginAccessIncrease(manifest(), smaller)).toEqual([]);
  });
  it("names each increase: a read permission, a dataset, a secret and a newly scripted embed", () => {
    const active = manifest();
    active.permissions = active.permissions.filter(permission => permission !== "datasets:read");
    const next = manifest();
    next.permissions.push("embeds:scripted");
    next.datasets.push({ ...next.datasets[0], key: "gas-price", feed: "data/gas-price.json" });
    next.secrets = ["EIA_API_KEY"];
    next.embeds[0].scripted = true;
    expect(pluginAccessIncrease(active, next).sort()).toEqual([
      "dataset gas-price", "permission datasets:read", "permission embeds:scripted", "scripted embed electricity-price", "secret EIA_API_KEY",
    ]);
  });
});

describe("data nudge", () => {
  const binding = { audience: "https://example.org/boardwalk-nudge", repository: "example-org/data-hub", repositoryId: "123456", defaultBranch: "main" };
  const now = 1_764_000_000;
  // Claim names and values follow GitHub's OIDC token for a workflow run on the default branch.
  const claims = (): PluginNudgeClaims => ({ iss: "https://token.actions.githubusercontent.com", aud: binding.audience,
    repository: "example-org/data-hub", repository_id: "123456", ref: "refs/heads/main",
    workflow_ref: "example-org/data-hub/.github/workflows/data.yml@refs/heads/main", exp: now + 300, nbf: now - 5 });
  it("accepts the token of the data workflow on the default branch", () => {
    expect(() => checkPluginNudgeClaims(claims(), binding, now)).not.toThrow();
  });
  it.each<[string, Partial<PluginNudgeClaims>]>([
    ["iss", { iss: "https://example.org" }],
    ["aud", { aud: "https://example.org/other" }],
    ["repository", { repository: "example-org/data-hub-fork" }],
    ["repository_id", { repository_id: "654321" }],
    ["ref", { ref: "refs/heads/feature" }],
    ["workflow_ref", { workflow_ref: "example-org/data-hub/.github/workflows/release.yml@refs/heads/main" }],
    ["exp", { exp: now }],
    ["nbf", { nbf: now + 60 }],
  ])("refuses a wrong %s claim", (claim, patch) => {
    expect(refusal(() => checkPluginNudgeClaims({ ...claims(), ...patch }, binding, now)).message).toMatch(new RegExp(`^${claim}:`));
  });
  it("accepts only the documented body with a full commit SHA", () => {
    const body = { plugin: "data-hub", dataset: "electricity-price", commit: "a".repeat(40) };
    expect(() => validatePluginNudge(body)).not.toThrow();
    expect(refusal(() => validatePluginNudge({ ...body, commit: "a".repeat(7) })).message).toMatch(/^commit:/);
    expect(refusal(() => validatePluginNudge({ ...body, ref: "main" })).message).toMatch(/^nudge\.ref:/);
  });
});

describe("plugin GitHub link", () => {
  it.each<[string, { repository: string; tag: string | null }]>([
    ["example-org/data-hub", { repository: "example-org/data-hub", tag: null }],
    ["  example-org/data-hub/  ", { repository: "example-org/data-hub", tag: null }],
    ["https://github.com/example-org/data-hub", { repository: "example-org/data-hub", tag: null }],
    ["HTTPS://GitHub.com/Example-Org/Data.Hub_2/?tab=readme#install", { repository: "Example-Org/Data.Hub_2", tag: null }],
    ["https://github.com/example-org/data-hub/releases/tag/v1.2.0", { repository: "example-org/data-hub", tag: "v1.2.0" }],
    ["https://github.com/example-org/data-hub/releases/tag/v1.2.0/", { repository: "example-org/data-hub", tag: "v1.2.0" }],
    ["https://github.com/example-org/data-hub/tree/v2.0.0-rc.1?x=1", { repository: "example-org/data-hub", tag: "v2.0.0-rc.1" }],
    ["https://github.com/example-org/data-hub/releases/tag/release/2026.12", { repository: "example-org/data-hub", tag: "release/2026.12" }],
    ["https://github.com/example-org/data-hub/releases/tag/release%2F2026.12", { repository: "example-org/data-hub", tag: "release/2026.12" }],
    ["https://github.com/example-org/data-hub/tree/v1%2B1", { repository: "example-org/data-hub", tag: "v1+1" }],
  ])("reads %s", (input, expected) => {
    expect(parseGitHubPluginLink(input)).toEqual(expected);
  });

  it.each([
    "", "   ", "data-hub", "example-org/data-hub/extra", "example-org/..", "-bad/data-hub", "example-org/data hub",
    "http://github.com/example-org/data-hub", "https://www.github.com/example-org/data-hub", "https://gist.github.com/example-org/data-hub",
    "https://github.com.example.org/example-org/data-hub", "https://github.com:443/example-org/data-hub",
    "https://user@github.com/example-org/data-hub", "https://user:secret@github.com/example-org/data-hub", "//github.com/example-org/data-hub",
    "https://github.com", "https://github.com/example-org", "https://github.com/example-org//data-hub",
    "https://github.com/example-org/data-hub/blob/main/README.md", "https://github.com/example-org/data-hub/commit/" + "a".repeat(40),
    "https://github.com/example-org/data-hub/releases", "https://github.com/example-org/data-hub/releases/latest",
    "https://github.com/example-org/data-hub/releases/tag/", "https://github.com/example-org/data-hub/tree/",
    "https://github.com/example-org/data-hub/tree/../../other/repo", "https://github.com/example-org/data-hub/tree/v1/../main",
    "https://github.com/example-org/data-hub/tree/%2e%2e/x", "https://github.com/example-org/data-hub/tree/v1%00",
    "https://github.com/example-org/data-hub/tree/v1%zz", "https://github.com/example-org/data-hub/tree/v1.lock",
    "https://github.com/example-org/data-hub/tree/.hidden", "https://github.com/example-org/data-hub/tree/a@%7B1%7D",
    "https://github.com/example-org/data-hub/tree/v1%20beta", "https://github.com/example-org/data-hub/tree/v1~1",
    "https://github.com/example-org/data-hub/tree/v1\\x", "https://github.com/example-org/data-hub/tree/v1\nx",
    `https://github.com/example-org/data-hub/tree/${"v".repeat(256)}`, `https://github.com/example-org/${"d".repeat(990)}`,
  ])("refuses %j with one plain sentence", (input) => {
    expect(refusal(() => parseGitHubPluginLink(input))).toEqual({ reason: "invalid", message: GITHUB_LINK_HINT });
  });

  it("refuses a value that is not text, and keeps the hint to one sentence", () => {
    expect(refusal(() => parseGitHubPluginLink(42)).message).toBe(GITHUB_LINK_HINT);
    expect(GITHUB_LINK_HINT.match(/\./g)).toHaveLength(1);
  });

  it("builds a tag link that reads back to the same tag", () => {
    for (const tag of ["v1.2.0", "release/2026.12", "v1+1", "build#7"]) {
      expect(parseGitHubPluginLink(githubTagLink("example-org/data-hub", tag))).toEqual({ repository: "example-org/data-hub", tag });
    }
    expect(validGitRefName("main")).toBe(true);
    expect(validGitRefName("feature/a.b")).toBe(true);
    for (const ref of ["", "@", "a/", "/a", "a//b", "a..b", "a.", "a.lock/b", "a:b", "a?b", "a*b", "a[b"]) expect(validGitRefName(ref)).toBe(false);
  });
});
