// Contract test of the drift check at the network boundary, with states recorded from production
// (tests/scripts/fixtures/release-drift/recorded-states.json names each source).
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkReleaseDrift } from "../../scripts/lib/release-drift.mjs";
import { restorePreviewSmokeFixture } from "../../scripts/seed-preview-smoke-fixture.mjs";

const fixtures = new URL("./fixtures/release-drift/", import.meta.url);
const recorded = JSON.parse(readFileSync(new URL("recorded-states.json", fixtures), "utf8"));
// The Oct. 8 snippet file, as the Snippets API returned it inside its multipart answer before the Nov. 26 deploy.
const oct8Snippet = readFileSync(new URL("snippet-oct8.js", fixtures));
const multipart = () => { const form = new FormData(); form.append("files", new Blob([oct8Snippet], { type: "application/javascript+module" }), "legacy_redirects_260.js"); return form; };
const registry = JSON.parse(readFileSync(new URL("../../config/release-surfaces.json", import.meta.url), "utf8"));
const main = "ec7f48a199b53b42e7aa66d43f83c7fdf7963561", functionsCommit = "a83aed8924b63d2e4d078e62cf5b7eaac1f0141f";
const exported = new Set(registry.functions.find(row => row.entrypoint === "functions/index.js").exports.map(e => e.name));

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = {
  FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ type: "service_account", project_id: "njpbs-site", client_email: "deploy@example.test",
    token_uri: "https://oauth2.example.test/token", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }),
  CLOUDFLARE_ACCOUNT_ID: "test-account", CMS_ANALYTICS_CF_ZONE_ID: "test-zone",
  CLOUDFLARE_API_TOKEN: "cloudflare-test-token", CMS_ADMIN_ACCESS_API_TOKEN: "access-test-token",
  CMS_PREVIEW_SMOKE_TARGET: JSON.stringify({ editor: "/content/post/6afdc0cf0abb8dba4e23441deab3f47a/edit", heading: "Fixture" }),
};
// The function graph stands in for git: code deployed at the Functions commit equals the source's.
const closure = async live => ({ all: null, stale: live.filter(fn => fn.revision !== functionsCommit) });
const source = (snippetSha256 = recorded.snippetSourceSha256, staleFunctions = closure) => ({
  sha: main, exported, rendererSha: functionsCommit, staleFunctions,
  files: { "firestore.rules": "rules_version = '2';", "storage.rules": "rules_version = '2';" },
  snippetSha256, exportsAt: async () => exported, behind: async () => ({ commits: 0, days: 0 }),
});

// One fake provider: answers the reads the check makes, from the recorded states.
function provider({ functions = recorded.functions, fixture = recorded.fixtureArchived, workerVariables = recorded.workerVariables,
  pointer = recorded.pointer, writeMarker, deploymentBatch, lists = {} } = {}) {
  const calls = [];
  const json = body => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const cf = result => json({ success: true, result });
  const http = async (url, init = {}) => {
    calls.push(`${init.method ?? "GET"} ${url}`);
    const u = new URL(url), path = u.pathname;
    if (u.host === "oauth2.example.test") return json({ access_token: "google-test-token" });
    if (u.host === "cloudfunctions.googleapis.com") return json(functions);
    if (u.host === "firestore.googleapis.com") {
      if (path.endsWith("/cmsPosts/6afdc0cf0abb8dba4e23441deab3f47a")) return json(fixture);
      if (path.endsWith("/system/publicDeployment")) return json(pointer);
      if (path.endsWith("/system/publicDeployment/deploymentWrites/cms-held") && writeMarker) return json(writeMarker);
      if (path.endsWith("/system/publicDeployment/buildBatches/cms-held") && deploymentBatch) return json(deploymentBatch);
      if (path.endsWith("/system/cmsPublicationRuntime")) return json(recorded.runtime);
      if (path.endsWith("/system/cmsPreviewRuntime")) return json(recorded.previewRuntime);
    }
    if (url.includes(":testIamPermissions")) return json({ permissions: JSON.parse(init.body).permissions });
    if (u.host === "firebaserules.googleapis.com") {
      if (path.endsWith("/releases")) return json({ releases: [{ name: "projects/njpbs-site/releases/cloud.firestore", rulesetName: "projects/njpbs-site/rulesets/f" },
        { name: "projects/njpbs-site/releases/firebase.storage/njpbs-site.firebasestorage.app", rulesetName: "projects/njpbs-site/rulesets/s" }] });
      return json({ source: { files: [{ content: "rules_version = '2';" }] } });
    }
    if (u.host === "njpbs.org") return json({ commitSha: recorded.publicationCommit });
    if (u.host === "api.cloudflare.com") {
      const script = /\/workers\/scripts\/([^/]+)\/settings$/.exec(path)?.[1];
      if (script) return cf({ bindings: (workerVariables[script] ?? []).map(([name, text]) => ({ type: "plain_text", name, text })) });
      if (path.endsWith("/snippets/snippet_rules")) return cf(recorded.snippetRulesBefore.result);
      if (path.endsWith("/content")) return new Response(multipart());
      if (path.endsWith("/access/apps")) return cf([{ id: "app", type: "self_hosted", domain: "admin.njpbs.org" }]);
      if (/\/pages\/projects\/[^/]+$/.test(path)) return cf({ canonical_deployment: { latest_stage: { name: "deploy", status: "success" }, deployment_trigger: { metadata: { commit_hash: main } } } });
      const list = Object.keys(lists).find(end => path.endsWith(end));
      if (list) return lists[list](u.searchParams);
      return cf([]);
    }
    return new Response("not recorded", { status: 404 });
  };
  return { http, calls };
}
const run = (fake, options = {}) => checkReleaseDrift({ target: { environment: "production", projectId: "njpbs-site", publicOrigin: "https://njpbs.org" },
  registry, source: source(options.snippetSha256, options.staleFunctions), env: { ...env, ...options.env }, http: fake.http, after: options.after ?? false,
  seedFixture: options.seedFixture });
const line = (lines, start) => lines.find(text => text.includes(start)) ?? "";

test("the Nov. 25-26 production states stop the release and name each cause", async () => {
  const fake = provider();
  const { lines, failed } = await run(fake);
  assert.equal(failed, true);
  assert.match(line(lines, "check 1"), /^FAIL check 1 leftover Functions: cmsGetBroadcastSchedule, cmsGetPublishedSettings are live/);
  assert.doesNotMatch(line(lines, "check 1"), /billingKillSwitch/, "a Function the registry lists outside the release is not a leftover");
  assert.equal(line(lines, "check 2"), "FAIL check 2 smoke fixture: the fixture is archived, not draft");
  assert.equal(line(lines, "check 3"), "ok   check 3 publication idle");
  assert.equal(line(lines, "check 5"), "ok   check 5 release credentials read");
  assert.match(line(lines, "Edge snippet"), /^diff Edge snippet: differs: live [0-9a-f]{12}, source bc9ede7fcefe$/);
  assert.match(line(lines, "CMS API Worker"), /^diff CMS API Worker: differs: live no CMS_API_SOURCE_SHA/);
  assert.equal(line(lines, "Public site"), "info Public site: equal ec7f48a199b5");
  assert.ok(fake.calls.every(call => call.startsWith("GET ") || call.includes(":testIamPermissions") || call.startsWith("POST https://oauth2.")),
    "the check makes no write");
});

test("pre-release drift seeds the configured fixture before reading it", async () => {
  const fixture = structuredClone(recorded.fixtureArchived);
  const fake = provider({ fixture });
  const { lines, facts } = await run(fake, { seedFixture: async (target) => {
    const { editor } = JSON.parse(env.CMS_PREVIEW_SMOKE_TARGET);
    assert.equal(editor, ["/content/post", target.id, "edit"].join("/"));
    assert.equal(target.collection, "cmsPosts");
    assert.equal(fake.calls.some(call => call.includes("/cmsPosts/")), false);
    const writes = [];
    const result = await restorePreviewSmokeFixture({
      fixture: target,
      firestore: {
        collection: name => ({ doc: id => ({ path: [name, id ?? "receipt"].join("/") }) }),
        runTransaction: async callback => callback({
          get: async () => ({ exists: true, data: () => ({ type: "post", status: "archived", version: 3 }) }),
          set: (ref, value) => writes.push([ref.path, value]),
        }),
      },
    });
    assert.equal(writes[0][1].version, 4);
    assert.equal(writes[1][1].action, "restore");
    assert.equal(writes[2][1].action, "cms.restore");
    fixture.fields.status.stringValue = writes[0][1].status;
    return result;
  } });
  assert.equal(line(lines, "check 2"), "ok   check 2 smoke fixture");
  assert.equal(facts.fixture, "draft");
  assert.equal(line(lines, "fixture restore"), "info smoke fixture restore: archived fixture restored to draft");
});

test("the preview seed leaves absent, deleted, and retired records alone", async () => {
  for (const [record, state] of [
    [null, "missing"],
    [{ status: "archived", deleted: true }, "deleted"],
    [{ status: "archived", type: "article" }, "retired type"],
  ]) {
    const result = await restorePreviewSmokeFixture({
      fixture: { collection: "cmsPosts", id: "fixture" },
      firestore: {
        collection: name => ({ doc: id => ({ path: [name, id].join("/") }) }),
        runTransaction: async callback => callback({
          get: async () => ({ exists: record !== null, data: () => record }),
          set: () => assert.fail("The seed wrote an unrecoverable fixture"),
        }),
      },
    });
    assert.equal(result, state);
  }
});

test("an unlisted NJ PBS part stops the release; another project's part and an unread list do not", async () => {
  // Cloudflare refuses a Pages page above 10 with HTTP 400, so the second page holds the unlisted project.
  const projects = [...Array(10).fill({ name: "njpbs-admin" }), { name: "njpbs-forgotten" }, { name: "example-project" }];
  const pages = query => {
    const page = Number(query.get("page") ?? 1);
    if (Number(query.get("per_page") ?? 10) > 10) return new Response("{}", { status: 400 });
    return new Response(JSON.stringify({ success: true, result: projects.slice((page - 1) * 10, page * 10),
      result_info: { page, total_pages: 2, total_count: projects.length } }));
  };
  const drift = await run(provider({ lists: { "/pages/projects": pages } }));
  assert.match(line(drift.lines, "check 4"), /^FAIL check 4 every NJ PBS live part has a row: 1 Pages projects with no row \(/);
  assert.match(line(drift.lines, "Parts of other projects"), /^info Parts of other projects: 1 Pages projects with no row \(/);
  assert.doesNotMatch(drift.lines.join("\n"), /njpbs-forgotten|example-project/, "the workflow log is public");

  const refused = { "/pages/projects": () => new Response("{}", { status: 503 }) };
  const before = await run(provider({ lists: refused }));
  assert.equal(line(before.lines, "check 4"), "ok   check 4 every NJ PBS live part has a row");
  assert.equal(line(before.lines, "Live part list"), "diff Live part list: not read: Pages projects: HTTP 503");
  const after = await run(provider({ lists: refused }), { after: true });
  assert.equal(line(after.lines, "Live part list"), "FAIL Live part list: not read: Pages projects: HTTP 503");
});

test("post-release drift reads the fixture without calling its seed", async () => {
  let seeded = false;
  const { lines } = await run(provider(), { after: true, seedFixture: async () => { seeded = true; } });
  assert.equal(seeded, false);
  assert.equal(line(lines, "check 2"), "FAIL check 2 smoke fixture: the fixture is archived, not draft");
});

test("drift checks the stored fixture after a seed error", async () => {
  const seedError = Object.assign(new Error("Fixture seed unavailable"), { code: 14 });
  const seedFixture = async () => { throw seedError; };
  const draft = structuredClone(recorded.fixtureArchived);
  draft.fields.status.stringValue = "draft";
  const { lines } = await run(provider({ fixture: draft }), { seedFixture });
  assert.equal(line(lines, "fixture restore"), "info smoke fixture restore: seed failed (Firestore status 14)");
  assert.equal(line(lines, "check 2"), "ok   check 2 smoke fixture");
  const archived = await run(provider(), { seedFixture });
  assert.equal(line(archived.lines, "check 2"), "FAIL check 2 smoke fixture: the fixture is archived, not draft");
});

test("a missing export fails after a release, except the cloud wake Functions", async () => {
  const { lines } = await run(provider(), { after: true });
  assert.match(line(lines, "FAIL Functions: "), /^FAIL Functions: differs: live not live: .*cmsGetContent/);
  assert.doesNotMatch(line(lines, "FAIL Functions: "), /onNoBuildCloudState/);
  assert.match(line(lines, "Cloud wake Functions not live"), /^info Cloud wake Functions not live: onNoBuildCloudCandidate, onNoBuildCloudRelease, onNoBuildCloudState$/);
});

test("after a release every part that differs fails", async () => {
  const { lines, failed } = await run(provider({ fixture: { fields: { type: { stringValue: "post" }, status: { stringValue: "draft" } } },
    functions: { functions: recorded.functions.functions.filter(fn => exported.has(fn.name.split("/").at(-1)) || fn.name.endsWith("/billingKillSwitch")) } }),
  { after: true });
  assert.equal(failed, true);
  assert.equal(line(lines, "check 1"), "ok   check 1 leftover Functions");
  assert.match(line(lines, "Edge snippet"), /^FAIL Edge snippet: differs/);
  assert.match(line(lines, "CMS API Worker"), /^FAIL CMS API Worker: differs/);
});

test("a target that equals the source passes, also after a release", async () => {
  // The source bundle equals the live one.
  const oct8 = createHash("sha256").update(oct8Snippet).digest("hex");
  const fake = provider({ fixture: { fields: { type: { stringValue: "post" }, status: { stringValue: "draft" } } },
    // Every export of the source live at the Functions commit, plus the Function the registry lists outside the release.
    functions: { functions: [...exported, "billingKillSwitch"].map(name => ({ name: `projects/njpbs-site/locations/us-central1/functions/${name}`,
      serviceConfig: { environmentVariables: name === "billingKillSwitch" ? {} : { CMS_ADMIN_BUILD_REVISION: functionsCommit } } })) },
    workerVariables: { ...recorded.workerVariables, "njpbs-cms-api": [["CMS_API_SOURCE_SHA", main]] } });
  const { lines, failed } = await run(fake, { after: true, snippetSha256: oct8 });
  assert.deepEqual(lines.filter(text => /^(FAIL|diff)/.test(text)), []);
  assert.equal(failed, false);
});

test("a private setting without its secret stops the release, and no line shows a value", async () => {
  const name = "CMS_BUG_REPORT_EMAIL_BCC", value = "copy@example.test";
  const functions = { functions: [...exported].map(fn => ({ name: `projects/njpbs-site/locations/us-central1/functions/${fn}`,
    serviceConfig: { environmentVariables: { CMS_ADMIN_BUILD_REVISION: functionsCommit, [name]: JSON.stringify([value]) } } })) };
  const read = async (environment, after) => {
    const { lines } = await run(provider({ functions }), { env: environment, after });
    assert.doesNotMatch(lines.join("\n"), /example\.test/);
    return [line(lines, "check 6"), line(lines, "private settings: differs")];
  };
  const passed = "ok   check 6 private settings";
  assert.deepEqual(await read({ [name]: "" }), [`FAIL check 6 private settings: ${name} is live and this environment has no secret for it`, ""]);
  assert.deepEqual(await read({ [name]: value }), [passed, ""]);
  assert.deepEqual(await read({ [name]: "other@example.test" }), [passed, `diff private settings: differs: ${name}`]);
  assert.deepEqual(await read({ [name]: "other@example.test" }, true), [passed, `FAIL private settings: differs: ${name}`]);
  const [refused] = await read({ [name]: value, CMS_DEPLOYMENT_VARIABLES_JSON: JSON.stringify({ [name]: value }) });
  assert.match(refused, /^FAIL check 6 private settings: Private configuration found in repository variables: CMS_BUG_REPORT_EMAIL_BCC\./);
});

test("a Function counts as current when its code at the deploy commit equals the source's", async () => {
  const live = { functions: [...exported].map((name, index) => ({ name: `projects/njpbs-site/locations/us-central1/functions/${name}`,
    serviceConfig: { environmentVariables: { CMS_ADMIN_BUILD_REVISION: index % 2 ? functionsCommit : main } } })) };
  const read = async staleFunctions => line((await run(provider({ functions: live }), { after: true, staleFunctions })).lines, "Functions: ");
  assert.equal(await read(async () => ({ all: null, stale: [] })), `info Functions: equal ${main.slice(0, 12)}`);
  assert.match(await read(async rows => ({ all: null, stale: rows.slice(0, 2) })), /^FAIL Functions: differs: live 2 Functions at [0-9a-f]{12}/);
  assert.match(await read(async rows => ({ all: "shared_inputs_changed", stale: rows })), /^FAIL Functions: differs: live \d+ Functions at .* \(shared_inputs_changed\)/);
  assert.match(await read(async () => ({ all: "function_graph_unavailable", stale: [] })), /^FAIL Functions: not read: the function graph/);
});

test("a reconciling lease stops a release unless its write is proven unsent", async () => {
  const fields = recorded.pointer.fields;
  const pointer = { fields: { ...fields, state: { stringValue: "reconciling" }, newestEligibleGeneration: { integerValue: "346" },
    lastReservedGeneration: { integerValue: "346" }, candidateGeneration: { integerValue: "346" },
    candidateBuildBatchId: { stringValue: "cms-held" }, candidateCommitSha: { stringValue: main }, leaseToken: { stringValue: "held-lease" },
    reconcilingAt: { timestampValue: "2026-12-03T18:00:00.000Z" } } };
  const writeMarker = sent => ({ fields: { schemaVersion: { integerValue: "1" },
    leaseToken: { stringValue: "held-lease" }, sent: { booleanValue: sent } } });
  const before = await run(provider({ pointer, writeMarker: writeMarker(false) }));
  assert.equal(line(before.lines, "check 3"), "ok   check 3 publication idle");
  assert.equal(line(before.lines, "reconciling_lease"),
    `info reconciling_lease: the write for cms-held (generation 346, ${main.slice(0, 12)}) is proven unsent. Lease acquisition checks it again`);
  for (const [writeState, marker] of [["sent", writeMarker(true)], ["unknown", undefined]]) {
    const refused = await run(provider({ pointer, writeMarker: marker }));
    assert.equal(line(refused.lines, "check 3"),
      `FAIL check 3 publication idle: the public pointer is reconciling cms-held with a deployment write in state ${writeState}. Recheck with node scripts/check-release-drift.mjs production`);
  }
  const deploying = await run(provider({ pointer: { fields: { ...pointer.fields, state: { stringValue: "deploying" } } } }));
  assert.match(line(deploying.lines, "check 3"), /^FAIL check 3 publication idle: the public pointer is deploying/);
  const after = await run(provider({ pointer }), { after: true });
  assert.match(line(after.lines, "check 3"), /^FAIL check 3 publication idle: the public pointer is reconciling/);
  assert.equal(after.failed, true);
});

test("an idle release can advance past its exact terminal provider rejection", async () => {
  const batchId = "cms-held";
  const predecessor = "00000000-0000-4000-8000-000000000001";
  const pointer = { fields: { ...recorded.pointer.fields, activeGeneration: { integerValue: "345" },
    activeDeploymentId: { stringValue: predecessor }, lastReservedGeneration: { integerValue: "346" },
    newestEligibleGeneration: { integerValue: "346" }, newestEligibleBuildBatchId: { stringValue: batchId } } };
  const digest = createHash("sha256")
    .update('{"action":"terminal-failure","buildBatchId":"cms-held","outcome":"fail","deploymentRefused":true}')
    .digest("hex");
  const batch = { fields: { status: { stringValue: "failed" }, buildBatchId: { stringValue: batchId },
    generation: { integerValue: "346" }, terminalOutcome: { stringValue: "fail" }, cloudflareEvidenceDigest: { stringValue: digest },
    predecessorGeneration: { integerValue: "345" }, predecessorDeploymentId: { stringValue: predecessor },
    predecessorCommitSha: pointer.fields.activeCommitSha } };
  const confirmed = await run(provider({ pointer, deploymentBatch: batch }));
  assert.equal(line(confirmed.lines, "check 3"), "ok   check 3 publication idle");
  assert.equal(line(confirmed.lines, "rejected_deployment"), "info rejected_deployment: the latest batch cms-held ended on a provider rejection");

  const withoutProof = await run(provider({ pointer, deploymentBatch: { fields: {
    ...batch.fields, cloudflareEvidenceDigest: { stringValue: "a".repeat(64) },
  } } }));
  assert.match(line(withoutProof.lines, "check 3"), /^FAIL check 3 publication idle/);
  const newerReservation = await run(provider({ deploymentBatch: batch, pointer: { fields: {
    ...pointer.fields, lastReservedGeneration: { integerValue: "347" },
  } } }));
  assert.match(line(newerReservation.lines, "check 3"), /^FAIL check 3 publication idle/);
  const after = await run(provider({ pointer, deploymentBatch: batch }), { after: true });
  assert.match(line(after.lines, "check 3"), /^FAIL check 3 publication idle/);
});
