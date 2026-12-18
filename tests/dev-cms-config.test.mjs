import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { repositoryFixture } from "./helpers/repository-identity.mjs";
import { devDeploymentEnvironment, devFunctionsEnvironment } from "./helpers/dev-deployment-config.mjs";
Object.assign(process.env, devDeploymentEnvironment);
const { assertDevConfigs: assertSourceDevConfigs, assertDevTargets, DEV_TARGETS } = await import("../scripts/assert-dev-cms-targets.mjs");
const configDirectory = mkdtempSync(join(tmpdir(), "dev-config-source-"));
const configRoot = pathToFileURL(`${configDirectory}/`);
const readConfigSource = path => path === "functions/.env.njpbs-site-dev"
  ? Buffer.from(devFunctionsEnvironment(DEV_TARGETS))
  : readFileSync(new URL(`../${path}`, import.meta.url));
for (const path of ["cms-api/wrangler.dev.jsonc", "preview-renderer/wrangler.dev.jsonc", "workers/wrangler.preview.dev.jsonc",
  "workers/wrangler.staff-preview.dev.jsonc", "firebase.dev.json", "functions/.env.njpbs-site-dev"]) {
  mkdirSync(dirname(join(configDirectory, path)), { recursive: true });
  writeFileSync(join(configDirectory, path), readConfigSource(path));
}
for (const path of ["scripts/assert-dev-cms-targets.mjs", "scripts/lib/repository-identity.mjs"]) {
  mkdirSync(dirname(join(configDirectory, path)), { recursive: true });
  writeFileSync(join(configDirectory, path), readFileSync(new URL(`../${path}`, import.meta.url)));
}
writeFileSync(join(configDirectory, "wrangler.jsonc"), '{"name":"fixture-production"}');
after(() => rmSync(configDirectory, { recursive: true, force: true }));
const assertDevConfigs = (root = configRoot, env = process.env) => assertSourceDevConfigs(root, env);
import { previewOutputTarget } from "../site/scripts/preview-output-target.mjs";

const require = createRequire(import.meta.url);

test("the existing dev index deployment enables the report evidence TTL policy", async () => {
  const { FirestoreApi } = require("firebase-tools/lib/firestore/api");
  const config = JSON.parse(readFileSync(new URL("../firebase.dev.json", import.meta.url), "utf8"));
  const indexes = JSON.parse(readFileSync(new URL(`../${config.firestore.indexes}`, import.meta.url), "utf8"));
  const evidence = indexes.fieldOverrides.find(field => field.collectionGroup === "bugReportEvidence" && field.fieldPath === "expireAt");
  const api = new FirestoreApi();
  const calls = [];
  // Exercise the installed deployment serializer; fake only its HTTP transport.
  api.apiClient = { patch: async (...args) => { calls.push(args); return {}; } };
  api.validateField(evidence);
  await api.patchField("njpbs-site-dev", evidence);
  assert.deepEqual(calls, [[
    "/projects/njpbs-site-dev/databases/(default)/collectionGroups/bugReportEvidence/fields/expireAt",
    { indexConfig: { indexes: [] }, ttlConfig: {} },
  ]]);
});

test("the complete dev target tuple rejects each replaced or production value", () => {
  assert.equal(assertDevTargets(DEV_TARGETS), true);
  const productionValues = {
    FIREBASE_PROJECT_ID: "njpbs-site",
    FIREBASE_WEB_APP_ID: "production-web-app",
    CMS_API_WORKER: "njpbs-cms-api",
    CMS_PREVIEW_WORKER: "njpbs-cms-preview",
    CMS_PREVIEW_RENDERER: "njpbs-cms-preview-renderer",
    CMS_PREVIEW_STAFF_WORKER: "njpbs-staff-sites",
    CMS_SITE_PAGES: "njpbs-production",
    CMS_ADMIN_PAGES: "njpbs-admin",
    CMS_MEDIA_BUCKET: "njpbs-media",
    CMS_PREVIEW_BUCKET: "njpbs-cms-previews",
    CMS_ADMIN_ORIGIN: "https://admin.njpbs.org",
    CMS_API_ORIGIN: "https://api.example.org",
    CMS_PREVIEW_ORIGIN: "https://preview.njpbs.org",
    CMS_SITE_ORIGIN: "https://njpbs.org",
    CMS_MEDIA_ORIGIN: "https://media.njpbs.org",
    FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site.cloudfunctions.net",
    CMS_DEPLOYMENT_ENVIRONMENT: "production",
    CLOUDFLARE_ACCOUNT_ID: "another-account",
    CMS_ADMIN_PAGES_BRANCH: "production",
  };
  for (const [key, value] of Object.entries(DEV_TARGETS)) {
    assert.throws(() => assertDevTargets({ ...DEV_TARGETS, [key]: undefined }), new RegExp(key));
    assert.notEqual(productionValues[key], value);
    assert.throws(() => assertDevTargets({ ...DEV_TARGETS, [key]: productionValues[key] }), new RegExp(key));
  }
  assert.equal(assertDevConfigs(), true);
});

test("dev dispatch repository admits only the approved repository without admitting production targets", () => {
  const workspace = mkdtempSync(join(tmpdir(), "dev-repository-test-"));
  const root = pathToFileURL(`${workspace}/`);
  try {
    for (const path of ["cms-api/wrangler.dev.jsonc", "preview-renderer/wrangler.dev.jsonc",
      "workers/wrangler.preview.dev.jsonc", "workers/wrangler.staff-preview.dev.jsonc", "firebase.dev.json", "functions/.env.njpbs-site-dev"]) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), readConfigSource(path));
    }
    const envPath = join(workspace, "functions/.env.njpbs-site-dev");
    const original = readFileSync(envPath, "utf8");
    for (const repository of ["CenterCoopMedia/njpbs"]) {
      const updated = original.replace("CMS_PUBLISH_GITHUB_REPOSITORY=CenterCoopMedia/njpbs", `CMS_PUBLISH_GITHUB_REPOSITORY=${repository}`);
      writeFileSync(envPath, updated);
      assert.equal(assertDevConfigs(root), true);
      writeFileSync(envPath, updated + "UNEXPECTED_TARGET=njpbs-site\n");
      assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
    }
    for (const repository of ["fork/njpbs-site", "CenterCoopMedia/other", "", "https://github.com/CenterCoopMedia/njpbs"]) {
      writeFileSync(envPath, original.replace("CMS_PUBLISH_GITHUB_REPOSITORY=CenterCoopMedia/njpbs", `CMS_PUBLISH_GITHUB_REPOSITORY=${repository}`));
      assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
    }
    // Before the deploy step appends the identity, the rendered file holds none of it.
    const identityLine = /^CMS_PUBLISH_GITHUB_(REPOSITORY|APP_ID|INSTALLATION_ID)=.*\n/gm;
    const rendered = original.replace(identityLine, "");
    writeFileSync(envPath, rendered);
    assert.equal(assertDevConfigs(root), true);
    writeFileSync(envPath, rendered + `CMS_PUBLISH_GITHUB_REPOSITORY=${repositoryFixture.CANONICAL_GITHUB_REPOSITORY}\n`);
    assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
    writeFileSync(envPath, original.replace(/^CMS_PUBLISH_GITHUB_APP_ID=.*$/m, "CMS_PUBLISH_GITHUB_APP_ID=1000009"));
    assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
    for (const id of ["", "0", "12a", "${{ vars.CMS_PUBLISH_GITHUB_APP_ID }}"]) {
      writeFileSync(envPath, rendered);
      assert.throws(() => assertDevConfigs(root, { ...process.env, CMS_PUBLISH_GITHUB_APP_ID: id }), /Dev publication identity refused/);
    }
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test("dev writeback readiness requires the proved enabled value", () => {
  const workspace = mkdtempSync(join(tmpdir(), "dev-writeback-test-"));
  const root = pathToFileURL(`${workspace}/`);
  try {
    for (const path of ["cms-api/wrangler.dev.jsonc", "preview-renderer/wrangler.dev.jsonc",
      "workers/wrangler.preview.dev.jsonc", "workers/wrangler.staff-preview.dev.jsonc", "firebase.dev.json", "functions/.env.njpbs-site-dev"]) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), readConfigSource(path));
    }
    const envPath = join(workspace, "functions/.env.njpbs-site-dev");
    const env = readFileSync(envPath, "utf8");
    assert.match(env, /^CMS_WRITEBACK_CONFIGURED=true$/m);
    assert.equal(assertDevConfigs(root), true);
    for (const replacement of ["CMS_WRITEBACK_CONFIGURED=false", "CMS_WRITEBACK_CONFIGURED=", ""]) {
      writeFileSync(envPath, env.replace("CMS_WRITEBACK_CONFIGURED=true", replacement));
      assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
    }
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test("saved preview output agrees with the dev publication target tuple", () => {
  const selected = previewOutputTarget(DEV_TARGETS.CMS_DEPLOYMENT_ENVIRONMENT, DEV_TARGETS.FIREBASE_PROJECT_ID);
  assert.equal(selected.bucket, DEV_TARGETS.CMS_PREVIEW_BUCKET);
  assert.equal(selected.origin, DEV_TARGETS.CMS_PREVIEW_ORIGIN);
  assert.throws(() => previewOutputTarget("development", "njpbs-site"), /target differs/);
  assert.throws(() => previewOutputTarget("production", "njpbs-site-dev"), /target differs/);
});

test("dev preview readiness stays off in the tracked config with a dev-only service binding", () => {
  const workspace = mkdtempSync(join(tmpdir(), "dev-preview-readiness-"));
  const root = pathToFileURL(`${workspace}/`);
  try {
    for (const path of ["cms-api/wrangler.dev.jsonc", "preview-renderer/wrangler.dev.jsonc",
      "workers/wrangler.preview.dev.jsonc", "workers/wrangler.staff-preview.dev.jsonc", "firebase.dev.json", "functions/.env.njpbs-site-dev"]) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), readConfigSource(path));
    }
    assert.equal(assertDevConfigs(root), true);
    const envPath = join(workspace, "functions/.env.njpbs-site-dev");
    const original = readFileSync(envPath, "utf8");
    for (const changed of [original.replace("CMS_PREVIEW_SERIALIZER_READY=false", "CMS_PREVIEW_SERIALIZER_READY=true"),
      original.replace("CMS_PREVIEW_RENDERER_SHA=", `CMS_PREVIEW_RENDERER_SHA=${"a".repeat(40)}`)]) {
      writeFileSync(envPath, changed);
      assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
    }
    writeFileSync(envPath, original);
    const apiPath = join(workspace, "cms-api/wrangler.dev.jsonc");
    const api = readFileSync(apiPath, "utf8");
    writeFileSync(apiPath, api.replace('"service": "template-dev-cms-preview-renderer"', '"service": "njpbs-cms-preview-renderer"'));
    assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test("both dev intake bindings refuse missing, blank, and sending modes", () => {
  const workspace = mkdtempSync(join(tmpdir(), "dev-report-intake-"));
  const root = pathToFileURL(`${workspace}/`);
  try {
    for (const path of ["cms-api/wrangler.dev.jsonc", "preview-renderer/wrangler.dev.jsonc",
      "workers/wrangler.preview.dev.jsonc", "workers/wrangler.staff-preview.dev.jsonc", "firebase.dev.json", "functions/.env.njpbs-site-dev"]) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), readConfigSource(path));
    }
    for (const [path, binding] of [
      ["cms-api/wrangler.dev.jsonc", '"CMS_DEV_REPORT_INTAKE_MODE": "stored-only"'],
      ["functions/.env.njpbs-site-dev", "CMS_DEV_REPORT_INTAKE_MODE=stored-only"],
    ]) {
      const original = readFileSync(join(workspace, path), "utf8");
      assert.ok(original.includes(binding));
      for (const replacement of [binding.replace("stored-only", "send"), binding.replace("stored-only", ""), binding.replace("CMS_DEV_REPORT_INTAKE_MODE", "UNUSED_MODE")]) {
        writeFileSync(join(workspace, path), original.replace(binding, replacement));
        assert.throws(() => assertDevConfigs(root), /Dev deployment config refused/);
      }
      writeFileSync(join(workspace, path), original);
    }
    assert.equal(assertDevConfigs(root), true);
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test("dev dispatch cannot select the production publish event", () => {
  const script = 'process.stdout.write(JSON.stringify(require("./functions/publish").buildDispatchPayload({queueId:"q1",triggeredBy:"dev"})))';
  const dev = spawnSync(process.execPath, ["-e", script], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, GCLOUD_PROJECT: "njpbs-site-dev", CMS_DEPLOYMENT_ENVIRONMENT: "development", CMS_PUBLISH_TRANSPORT: "github" },
    encoding: "utf8",
  });
  assert.equal(dev.status, 0, dev.stderr);
  assert.deepEqual(JSON.parse(dev.stdout), {
    event_type: "cms_dev_publish",
    client_payload: { queueId: "q1", triggeredBy: "dev", environment: "development", projectId: "njpbs-site-dev", transport: "github" },
  });
  const production = spawnSync(process.execPath, ["-e", script], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, GCLOUD_PROJECT: "njpbs-site", CMS_DEPLOYMENT_ENVIRONMENT: "production" },
    encoding: "utf8",
  });
  assert.notEqual(production.status, 0);
  assert.match(production.stderr, /Development publication requires/);
  const wrongProject = spawnSync(process.execPath, ["-e", script], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, GCLOUD_PROJECT: "njpbs-site", CMS_DEPLOYMENT_ENVIRONMENT: "development", CMS_PUBLISH_TRANSPORT: "github" },
    encoding: "utf8",
  });
  assert.notEqual(wrongProject.status, 0);
  assert.match(wrongProject.stderr, /Development publication requires/);
});


test("dev deploy admits only the owner on main and shares the dev concurrency group", () => {
  const { parse } = require("yaml");
  const workflow = parse(readFileSync(new URL("../.github/workflows/cms-dev-deploy.yml", import.meta.url), "utf8"));
  const context = actor => ({ format: (pattern, value) => pattern.replace("{0}", value),
    vars: { CANONICAL_GITHUB_REPOSITORY: "CenterCoopMedia/njpbs", CANONICAL_GITHUB_REPOSITORY_ID: "1442374012", CMS_DEPLOY_OWNER: "fixture-owner" },
    github: { repository_id: "1442374012", ref: "refs/heads/main", actor, triggering_actor: actor,
      workflow_ref: "CenterCoopMedia/njpbs/.github/workflows/cms-dev-deploy.yml@refs/heads/main" } });
  const evaluate = (expression, ctx) => runInNewContext(expression.replace(/^\$\{\{\s*|\s*\}\}$/g, ""), ctx);
  const deploy = workflow.jobs.deploy;
  assert.equal(evaluate(deploy.if, context("fixture-owner")), true);
  assert.equal(evaluate(deploy.if, context("other-actor")), false);
  // Both dev deploy workflows share one concurrency group, so they never run at once.
  const release = parse(readFileSync(new URL("../.github/workflows/cms-deploy.yml", import.meta.url), "utf8"));
  assert.equal(workflow.concurrency.group, "cms-deploy-development");
  assert.equal(evaluate(release.concurrency.group, { inputs: { target: "development" } }), workflow.concurrency.group);
  assert.equal(evaluate(release.concurrency.group, { inputs: { target: "production" } }), "cms-deploy");
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
});

test("dev deploy requires the publication hold before it deploys the preview gateways", () => {
  const { parse } = require("yaml");
  const workflow = parse(readFileSync(new URL("../.github/workflows/cms-dev-deploy.yml", import.meta.url), "utf8"));
  const HOLD = "Require the dev publication hold before mutation";
  const GATEWAYS = "Deploy and verify isolated dev exact-preview gateways";
  const holdGuards = steps => {
    const hold = steps.findIndex(step => step.name === HOLD);
    const gateways = steps.findIndex(step => step.name === GATEWAYS);
    return hold >= 0 && gateways > hold && steps[hold].if === undefined &&
      steps[hold].run === 'test "$CMS_DEV_PUBLISH_ENABLED" = false' &&
      steps[hold].env?.CMS_DEV_PUBLISH_ENABLED === "${{ vars.CMS_DEV_PUBLISH_ENABLED }}";
  };
  const steps = workflow.jobs.deploy.steps;
  assert.equal(holdGuards(steps), true);
  // Planted faults: the hold after the gateways, a skippable hold, a weaker command, no hold.
  const hold = steps.find(step => step.name === HOLD);
  const moved = steps.filter(step => step !== hold);
  moved.splice(moved.findIndex(step => step.name === GATEWAYS) + 1, 0, hold);
  assert.equal(holdGuards(moved), false);
  assert.equal(holdGuards(steps.map(step => (step === hold ? { ...step, if: "always()" } : step))), false);
  assert.equal(holdGuards(steps.map(step => (step === hold ? { ...step, run: "true" } : step))), false);
  assert.equal(holdGuards(steps.filter(step => step !== hold)), false);
  // The command itself stops the job unless publication is held.
  const run = value => spawnSync("sh", ["-c", hold.run], { env: { CMS_DEV_PUBLISH_ENABLED: value } }).status;
  assert.equal(run("false"), 0);
  for (const value of ["true", "", "False"]) assert.notEqual(run(value), 0);
});
