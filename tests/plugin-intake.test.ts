import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { checkPluginArchive, readPluginTar } from "../packages/content-core/src/plugin-archive";
import { pluginContentPolicy, pluginResponseHeaders, type PluginFrameKind } from "../packages/content-core/src/plugin-headers";
import { acceptPluginReviewResult, manualPluginActivation, newPluginReviewJob, pluginActivation, validatePluginReviewResult,
  type PluginAuthorProvider, type PluginReviewResult } from "../packages/content-core/src/plugin-review";
import { PluginError, type PluginManifest } from "../packages/content-core/src/plugins";

const raw = (name: string) => readFileSync(new URL(`./fixtures/plugins/${name}.json`, import.meta.url), "utf8");
const encoder = new TextEncoder();
// A real JSON Schema 2020-12 validator, the kind the host passes in for samples and live feeds.
const ajv = addFormats(new Ajv2020({ allErrors: true, strict: true }), ["date"]);
const validateSchema = (schema: unknown, data: unknown): string[] => {
  try {
    const validate = ajv.compile(schema as object);
    return validate(data) ? [] : (validate.errors ?? []).map(error => `data${error.instancePath}: ${error.message}`);
  } catch (error) {
    return [`schema: ${(error as Error).message}`];
  }
};

/** A ustar archive, written the way `tar --format=ustar` lays out headers. */
function tar(entries: { name: string; body?: string; type?: string; size?: number }[], end = true): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const { name, body = "", type = "0", size } of entries) {
    const data = encoder.encode(body);
    const header = new Uint8Array(512);
    const put = (offset: number, text: string) => header.set(encoder.encode(text), offset);
    put(0, name); put(100, "0000644\0"); put(108, "0000000\0"); put(116, "0000000\0");
    put(124, `${(size ?? data.length).toString(8).padStart(11, "0")}\0`); put(136, "00000000000\0");
    put(148, "        "); put(156, type); put(257, "ustar\0"); put(263, "00");
    put(148, `${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `);
    blocks.push(header);
    if (data.length) {
      const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
      padded.set(data);
      blocks.push(padded);
    }
  }
  if (end) blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0));
  let offset = 0;
  for (const block of blocks) { out.set(block, offset); offset += block.length; }
  return out;
}

// The embed is the unscripted example in docs/plugins/author-guide.md, section 8.
const embed = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Electricity price - NJ PBS</title>
<link rel="stylesheet" href="number.css"><main><h1>{{electricity-price:label}}</h1>
<p class="value">{{electricity-price:value}} cents per kilowatt-hour</p>
<p>{{electricity-price:period.label}}. {{electricity-price:reuse.note}}.</p>
<p>Data approved {{electricity-price:$approvedOn}}.</p>
<p><a href="https://www.eia.gov/electricity/monthly/">Source</a></p><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></main></html>`;
const screen = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Data Hub</title>
<script type="module" src="editor.js"></script><main id="app"></main></html>`;
type Files = Record<string, string>;
const build = (): Files => ({
  "./boardwalk-plugin.json": raw("data-hub-manifest"),
  "./schemas/electricity-price.schema.json": raw("electricity-price.schema"),
  "./samples/electricity-price.json": raw("electricity-feed"),
  "./screens/editor.html": screen,
  "./screens/editor.js": "import { start } from \"./start.js\";\nstart();\n",
  "./embeds/number.html": embed,
  "./embeds/number.css": "main { font-family: system-ui; }\n",
});
const archive = (files: Files) => readPluginTar(tar([{ name: "./", type: "5" }, ...Object.entries(files).map(([name, body]) => ({ name, body }))]));
const manifest = (): PluginManifest => JSON.parse(raw("data-hub-manifest"));
const check = (files: Files, active: PluginManifest | null = null) => checkPluginArchive(archive(files), "data-hub", active, validateSchema);
const messages = (files: Files) => check(files).problems.map(problem => `${problem.check} ${problem.path}: ${problem.message}`);

describe("plugin archive", () => {
  it("passes a clean Data Hub build", () => {
    const result = check(build());
    expect(result.problems).toEqual([]);
    expect(result.manifest?.id).toBe("data-hub");
    expect(result.accessIncrease).toEqual([]);
  });
  it.each([
    ["a symbolic link", [{ name: "./link", type: "2" }]],
    ["a path that leaves the root", [{ name: "../escape.html", body: "x" }]],
    ["an extension header", [{ name: "./PaxHeaders/x", type: "x", body: "30 path=long" }]],
    ["a file larger than the unpacked limit", [{ name: "./big.js", size: 26 * 1024 * 1024 }]],
  ])("refuses %s", (_name, entries) => {
    expect(() => readPluginTar(tar(entries))).toThrow(PluginError);
  });
  it("refuses an archive without an end marker", () => {
    expect(() => readPluginTar(tar([{ name: "./a.txt", body: "a" }], false))).toThrow(/end marker/);
  });
  it("names each static problem in the file that has it", () => {
    const files = build();
    files["./screens/editor.html"] = screen.replace("</main>", "</main><script src=\"https://cdn.example.org/lib.js\"></script><script>start()</script><button onclick=\"go()\">Go</button>");
    files["./embeds/number.css"] = "@import url(//fonts.example.org/font.css);\n";
    files["./screens/editor.js"] = "import lib from \"https://cdn.example.org/lib.js\";\neval(lib);\nconst key = \"ghp_abcdefghijklmnopqrstuvwx\";\n";
    files["./screens/editor.js.map"] = "{\"sourcesContent\":[\"const key = 'ghp_abcdefghijklmnopqrstuvwx';\"]}";
    expect(messages(files).sort()).toEqual([
      "static embeds/number.css: Load styles, fonts and images only from the build.",
      "static screens/editor.html: Load scripts, styles, images and frames only from the build.",
      "static screens/editor.html: Move inline event handlers and javascript: addresses into script files.",
      "static screens/editor.html: Move inline scripts into files.",
      "static screens/editor.js.map: Remove the text that looks like a credential.",
      "static screens/editor.js: Remove eval and new Function.",
      "static screens/editor.js: Remove the text that looks like a credential.",
    ]);
  });
  it.each(["vbscript:msgbox(1)", "data:text/html,<script>alert(1)</script>", " JaVaScript:go()"])("refuses the code address %s", address => {
    const files = build();
    files["./screens/editor.html"] = screen.replace("</main>", `</main><a href="${address}">Go</a>`);
    expect(messages(files)).toEqual(["static screens/editor.html: Move inline event handlers and javascript: addresses into script files."]);
  });
  it("reads HTML and CSS as the browser decodes them", () => {
    const files = build();
    files["./screens/editor.html"] = screen.replace("editor.js", "https&#58;//cdn.example.org/lib.js");
    files["./embeds/number.css"] = "main { background: url(\\68 ttps://img.example.org/a.png); }\n";
    files["./embeds/icon.svg"] = "<svg xmlns=\"http://www.w3.org/2000/svg\"><rect fill=\"url(https://cdn.example.org/paint.svg#p)\"/><rect fill=\"url(#local)\"/></svg>";
    expect(messages(files).sort()).toEqual([
      "static embeds/icon.svg: Load styles, fonts and images only from the build.",
      "static embeds/number.css: Load styles, fonts and images only from the build.",
      "static screens/editor.html: Load scripts, styles, images and frames only from the build.",
    ]);
  });
  it("scans long runs of whitespace in linear time", () => {
    const files = build();
    const spaces = " ".repeat(500_000);
    files["./screens/editor.js"] = `import${spaces}x`;
    files["./embeds/number.css"] = `a { b: url(${spaces}x`;
    files["./screens/editor.html"] = `${screen}<img${spaces}x`;
    const started = performance.now();
    expect(messages(files)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
  it("keeps data images and deep nesting working", () => {
    const files = build();
    files["./embeds/number.css"] = "main { background: url(data:image/gif;base64,R0lGODlhAQABAAAAACw=); }\n";
    files["./screens/editor.html"] = `${screen}${"<div>".repeat(20_000)}${"<i></i>".repeat(200_000)}<span style="background: url('data:image/png;base64,AA==')"></span>`;
    expect(messages(files)).toEqual([]);
  });
  it("checks each sample against its own dataset and schema", () => {
    const wrongDataset = build();
    const feed = JSON.parse(raw("electricity-feed"));
    wrongDataset["./samples/electricity-price.json"] = JSON.stringify({ ...feed, dataset: "gas-price" });
    expect(messages(wrongDataset)).toEqual(["data samples/electricity-price.json: dataset: Use a dataset key from the manifest."]);
    const rejectAll = build();
    rejectAll["./schemas/electricity-price.schema.json"] = "false";
    expect(messages(rejectAll)).toEqual(["data samples/electricity-price.json: data: boolean schema is false"]);
    const brokenSchema = build();
    brokenSchema["./schemas/electricity-price.schema.json"] = "{";
    expect(messages(brokenSchema)).toEqual(["data schemas/electricity-price.schema.json: Use a valid JSON Schema file."]);
    const extraPoint = build();
    feed.data.points.unshift({ period: "2024-09-01", value: 19.1 });
    extraPoint["./samples/electricity-price.json"] = JSON.stringify(feed);
    expect(messages(extraPoint)).toEqual(["data samples/electricity-price.json: data/points: must NOT have more than 2 items"]);
  });
  it("allows the empty data element of a scripted embed", () => {
    const files = build();
    files["./embeds/number.html"] = "<!doctype html><script id=\"boardwalk-data\" type=\"application/json\"></script><script src=\"number.js\"></script>";
    expect(messages(files)).toEqual([]);
  });
  it("finds a missing entry, a missing sample, a held sample and a token with no sample value", () => {
    const files = build();
    delete files["./screens/editor.html"];
    expect(messages(files)).toEqual(["static screens/editor.html: The file named in the manifest is not in the build."]);
    const noSample = build();
    delete noSample["./samples/electricity-price.json"];
    expect(messages(noSample)).toContain("data samples/electricity-price.json: Each dataset needs a sample feed.");
    const correction = build();
    const feed = JSON.parse(raw("electricity-feed"));
    feed.data.changeKind = "correction"; feed.data.changeNote = "Revised.";
    correction["./samples/electricity-price.json"] = JSON.stringify(feed);
    expect(messages(correction)).toEqual(["data samples/electricity-price.json: data.changeKind: A correction waits for staff."]);
    const token = build();
    token["./embeds/number.html"] = embed.replace("{{electricity-price:value}}", "{{electricity-price:price}}");
    expect(messages(token)).toEqual(["static embeds/number.html: {{electricity-price:price}} does not match a text or number in the sample feed."]);
  });
  it("requires the icon the manifest names to be in the build", () => {
    const files = build();
    files["./boardwalk-plugin.json"] = JSON.stringify({ ...JSON.parse(raw("data-hub-manifest")), icon: "assets/icon.png" });
    expect(messages(files)).toEqual(["static assets/icon.png: The file named in the manifest is not in the build."]);
  });
  it("stops at a manifest problem and checks the installed id", () => {
    const files = build();
    files["./boardwalk-plugin.json"] = raw("data-hub-manifest").replace("\"public\"", "\"staff\"");
    expect(check(files).manifest).toBeNull();
    expect(messages(files)).toEqual(["manifest boardwalk-plugin.json: datasets.0.visibility: Version 1 carries public data only."]);
    expect(checkPluginArchive(archive(build()), "gas-hub", null, validateSchema).problems.map(problem => problem.message)).toEqual(["id: Use the installed id gas-hub."]);
  });
  it("reports an access increase against the active version", () => {
    const active = manifest();
    active.permissions = active.permissions.filter(permission => permission !== "datasets:draft");
    expect(check(build(), active).accessIncrease).toEqual(["permission datasets:draft"]);
  });
});

describe("plugin review jobs", () => {
  const now = new Date("2026-12-03T15:00:00Z");
  const job = () => newPluginReviewJob({ id: "job_abcdefghijklmnopqrstu", plugin: "data-hub",
    baseCommit: "a".repeat(40), commit: "b".repeat(40), digest: "c".repeat(64), runId: "9001", authorProvider: "claude" }, now);
  const result =(patch: Partial<PluginReviewResult> = {}): PluginReviewResult => ({ jobId: "job_abcdefghijklmnopqrstu", plugin: "data-hub",
    baseCommit: "a".repeat(40), commit: "b".repeat(40), digest: "c".repeat(64), verdict: "pass", blockingFindings: 0, ...patch });

  it("opens a job that ends 48 hours later", () => {
    expect(job()).toMatchObject({ state: "open", runId: "9001", createdAt: "2026-12-03T15:00:00.000Z", expiresAt: "2026-12-05T15:00:00.000Z" });
  });
  it("names the intake run that built the candidate and who wrote the plugin", () => {
    const open = (runId: string, authorProvider = "claude") => newPluginReviewJob({ id: "job_abcdefghijklmnopqrstu", plugin: "data-hub",
      baseCommit: "a".repeat(40), commit: "b".repeat(40), digest: "c".repeat(64), runId, authorProvider: authorProvider as PluginAuthorProvider }, now);
    for (const runId of ["", "0", "12a", "1".repeat(21)]) expect(() => open(runId)).toThrow(/runId/);
    expect(() => open("9001", "gemini")).toThrow(/authorProvider/);
    expect(open("9001", "unknown")).toMatchObject({ runId: "9001", authorProvider: "unknown" });
  });
  it("closes the job with the verdict, one time", () => {
    const closed = acceptPluginReviewResult(job(), result(), now);
    expect(closed).toMatchObject({ state: "closed", verdict: "pass" });
    expect(() => acceptPluginReviewResult(closed, result(), now)).toThrow(/already has a result/);
  });
  it.each<[string, Partial<PluginReviewResult>]>([
    ["another job", { jobId: "job_zzzzzzzzzzzzzzzzzzzzz" }],
    ["another plugin", { plugin: "gas-hub" }],
    ["another base", { baseCommit: "d".repeat(40) }],
    ["another commit", { commit: "d".repeat(40) }],
    ["another digest", { digest: "d".repeat(64) }],
  ])("refuses a result for %s", (_name, patch) => {
    expect(() => acceptPluginReviewResult(job(), result(patch), now)).toThrow(PluginError);
  });
  it("refuses a result after the job expired", () => {
    expect(() => acceptPluginReviewResult(job(), result(), new Date("2026-12-05T15:00:00Z"))).toThrow(/expired/);
  });
  it("accepts only the documented result body", () => {
    expect(() => validatePluginReviewResult(result())).not.toThrow();
    expect(() => validatePluginReviewResult({ ...result(), reviewer: "x" })).toThrow(/result\.reviewer/);
    expect(() => validatePluginReviewResult(result({ blockingFindings: 1 }))).toThrow(/verdict/);
    expect(() => validatePluginReviewResult(result({ verdict: "maybe" as "pass" }))).toThrow(/verdict/);
  });
  it("activates only a checked, reviewed version that asks for no more access", () => {
    const install = { enabled: true, requireVersionApproval: false };
    const version = { checksPassed: true, accessIncrease: [], reviewVerdict: "pass" as const };
    expect(pluginActivation(version, install)).toEqual({ activate: true });
    expect(pluginActivation({ ...version, reviewVerdict: undefined }, install)).toEqual({ activate: false, reason: "Waiting for review." });
    expect(pluginActivation({ ...version, reviewVerdict: "fail" }, install).activate).toBe(false);
    expect(pluginActivation({ ...version, checksPassed: false }, install).activate).toBe(false);
    expect(pluginActivation({ ...version, accessIncrease: ["permission embeds:scripted"] }, install))
      .toEqual({ activate: false, reason: "Waits for an admin: permission embeds:scripted." });
    expect(pluginActivation(version, { ...install, requireVersionApproval: true }).activate).toBe(false);
    expect(pluginActivation(version, { ...install, enabled: false }).activate).toBe(false);
  });
  it("lets an admin approve the access increase by hand, never a failed check, a missing or failed review, or a plugin that is off", () => {
    const version = { checksPassed: true, accessIncrease: ["permission embeds:scripted"], reviewVerdict: "pass" as const };
    expect(manualPluginActivation(version, { enabled: true })).toEqual({ activate: true });
    expect(manualPluginActivation({ ...version, reviewVerdict: undefined }, { enabled: true })).toEqual({ activate: false, reason: "Waiting for review." });
    expect(manualPluginActivation({ ...version, reviewVerdict: "fail" }, { enabled: true }).activate).toBe(false);
    expect(manualPluginActivation({ ...version, checksPassed: false }, { enabled: true }).activate).toBe(false);
    expect(manualPluginActivation(version, { enabled: false })).toEqual({ activate: false, reason: "The plugin is off." });
  });
});

describe("plugin frame headers", () => {
  const directives = (policy: string) => new Map(policy.split(";").map(part => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name, values] as const;
  }));
  // The content policy is the guard against remote code; the archive checks do not parse JavaScript.
  it.each<PluginFrameKind>(["screen", "embed", "scripted-embed"])("lets a %s run only its own scripts and reach no network", kind => {
    const policy = directives(pluginContentPolicy(kind, "https://admin.example.org/path"));
    const scripts = policy.get("script-src") ?? policy.get("default-src");
    expect(scripts).toEqual(kind === "embed" ? ["'none'"] : ["'self'"]);
    expect(policy.get("worker-src") ?? policy.get("script-src") ?? policy.get("default-src")).toEqual(kind === "embed" ? ["'none'"] : ["'self'"]);
    expect(policy.get("connect-src")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'none'"]);
    expect(policy.get("default-src")).toEqual(["'none'"]);
    for (const values of policy.values()) expect(values).not.toContain("'unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-inline'");
  });
  it("lets only Boardwalk frame a screen and sends the other headers", () => {
    expect(directives(pluginContentPolicy("screen", "https://admin.example.org/path")).get("frame-ancestors")).toEqual(["https://admin.example.org"]);
    expect(directives(pluginContentPolicy("screen", "https://admin.example.org")).get("sandbox")).toEqual(["allow-scripts"]);
    // An embed's address is on the public site, so the header itself must take its origin away.
    expect(directives(pluginContentPolicy("embed", "https://njpbs.org")).get("sandbox")).toEqual([]);
    expect(directives(pluginContentPolicy("scripted-embed", "https://njpbs.org")).get("sandbox")).toEqual(["allow-scripts"]);
    expect(pluginResponseHeaders("embed", "https://admin.example.org")).toMatchObject({ "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
  });
});
