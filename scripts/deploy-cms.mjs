#!/usr/bin/env node
// Deploys the CMS of the checked-out commit: node scripts/deploy-cms.mjs <development|production> [step ...]
// Every step runs, also after a failed one. The run ends with the list of failed steps.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chownSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  changedRules,
  cleanupPolicySet,
  CLEANUP_POLICY_DAYS,
  deployFirebase,
  rulesTargets,
} from "./lib/cms-firebase-deploy.mjs";
import { after, blockedBy, missingInRun } from "./lib/cms-deploy-order.mjs";
import { functionsPaths, rendererPaths } from "./lib/cms-release-paths.mjs";
import { faultText, networkRetriesExhausted, repeatNetworkFault } from "./lib/network-fault.mjs";
import { failureKind, httpFault, providerWrite, readBackWrite } from "./lib/provider-call.mjs";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
process.chdir(root);
const require = createRequire(import.meta.url);
const [environment, ...only] = process.argv.slice(2);
if (!["development", "production"].includes(environment))
  throw new Error("Usage: deploy-cms.mjs <development|production> [step ...]");
const dev = environment === "development";

// Variables arrive as one JSON object (toJSON(vars)); a name set in the environment wins.
const variables = JSON.parse(process.env.CMS_DEPLOYMENT_VARIABLES_JSON || "{}");
const { refusePrivateVariables, requirePrivateInputs } = await import("./lib/functions-configuration.mjs");
refusePrivateVariables(variables);
// config-input: CMS_DEPLOYMENT_VARIABLES_JSON
for (const [name, value] of Object.entries(variables)) process.env[name] ??= value;
const env = process.env;
env.CMS_TARGET = environment;
if (dev) {
  env.CMS_DEPLOYMENT_ENVIRONMENT = "development";
  env.CMS_PUBLISH_TRANSPORT = "github";
} else env.CMS_PUBLISH_TRANSPORT = "serializer";
env.GITHUB_REPOSITORY ||= env.CANONICAL_GITHUB_REPOSITORY;
env.VITE_CANONICAL_GITHUB_REPOSITORY ||= env.CANONICAL_GITHUB_REPOSITORY;
env.WRANGLER_SEND_METRICS = "false";

const { assertDevelopmentPagesConfig, assertDevelopmentWorkerConfig, cmsTarget } = await import("./lib/cms-target.mjs");
if (dev) (await import("./lib/cms-development-settings.mjs")).assertDevelopmentSettings(env, variables);
const target = cmsTarget();
const project = target.projectId;
env.GCLOUD_PROJECT = project;
env.GOOGLE_CLOUD_PROJECT = project;

// Credential files live only while this process runs.
const temp = mkdtempSync(join(tmpdir(), "deploy-cms-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
const privateFile = (name, text) => {
  const path = join(temp, name);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
};
const account = env.FIREBASE_SERVICE_ACCOUNT ?? "";
// One guard: development credentials must be development's (repository secrets hold production values).
if (account && JSON.parse(account).project_id !== project)
  throw new Error(`FIREBASE_SERVICE_ACCOUNT is not a ${project} account`);
if (account) env.GOOGLE_APPLICATION_CREDENTIALS = privateFile("google.json", account);

// Provider output streams through; its tail becomes the failure text. Each step has its own, because a step can start
// while an earlier one runs. Such a step holds its output back until its turn.
const running = new AsyncLocalStorage();
function run(command, args, { env: extra = {}, input, capture = false, cwd = root, uid } = {}) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, {
      cwd,
      ...(uid ? { uid, gid: uid } : {}),
      env: { ...env, ...extra },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let out = "";
    const step = running.getStore();
    const keep = (stream) => (chunk) => {
      if (step?.held) step.held.push(chunk);
      else stream.write(chunk);
      if (!step) return;
      step.tail = (step.tail + chunk).slice(-6000);
      step.log += chunk;
    };
    child.stdout.on(
      "data",
      capture
        ? (chunk) => {
            out += chunk;
          }
        : keep(process.stdout),
    );
    child.stderr.on("data", keep(process.stderr));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? done(out.trim()) : reject(new Error(`${command} ${args.slice(0, 3).join(" ")} exited ${code}`)),
    );
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      Promise.resolve(input).then((text) => child.stdin.end(text)); // a step that started early waits for this text
    }
  });
}
const node = (args, options) => run(process.execPath, args, options);
const npx = (args, options) => run("npx", ["--no-install", ...args], options);
const sha = await run("git", ["rev-parse", "HEAD"], { capture: true });
// The renderer and its pin carry the commit that last changed them, so an unchanged renderer is not deployed again.
// Each Function carries this commit (sha), and functions-deploy-selection.mjs compares the live one with the source.
const lastChange = (paths) => run("git", ["log", "-1", "--format=%H", "--", ...paths], { capture: true });
const functionsSha = await lastChange(functionsPaths);
const rendererSha = await lastChange(rendererPaths);
const secret = async (name) => {
  const value = await npx(["firebase", "--non-interactive", "functions:secrets:access", name, "--project", project], {
    capture: true,
  });
  if (!value) throw new Error(`Secret ${name} is empty`);
  return value;
};

// Functions read this secret from Secret Manager and the CMS API gets it here; different values refuse every request.
async function requireOneEdgeSecret() {
  if ((await secret("CMS_EDGE_ORIGIN_SECRET")) !== env.CMS_EDGE_ORIGIN_SECRET?.trim()) {
    throw new Error("CMS_EDGE_ORIGIN_SECRET differs from the Secret Manager value that Functions read");
  }
}

// Functions and the Admin offer every block and record type of this commit; the live site must render them.
async function requireSiteTypes() {
  const { requireSiteContentTypes } = await import("../.github/scripts/cms-deploy-compatibility.mjs");
  try {
    console.log(
      `The site at ${await requireSiteContentTypes(root, `${target.publicOrigin}/_publication.json`)} renders every type`,
    );
  } catch (error) {
    throw new Error(`${error.message} A new type takes two releases: first the site half alone, then the CMS.`);
  }
}

async function functionSource() {
  const { loadFunctionSource } = await import("./lib/functions-deploy-inventory.mjs");
  return loadFunctionSource(project);
}

// The live Functions of this codebase against this commit, after functions-build wrote the runtime variables.
async function selectFunctions(client, codebase, exported) {
  const { gitSelectionSource, selectFunctionDeploy } = await import("./lib/functions-deploy-selection.mjs");
  const { boundSecretVersionChanges } = await import("./lib/cms-release-plan.mjs");
  const { RUNTIME_PARAMETERS, servingRuntimeParameters } = await import("./lib/functions-configuration.mjs");
  const { loadUserEnvs } = require("firebase-tools/lib/functions/env");
  const call = async (url) => (await client.request({ url })).data;
  const live = [];
  for (let page = ""; page !== undefined;) {
    const list = await call(
      `https://cloudfunctions.googleapis.com/v2/projects/${project}/locations/us-central1/functions?pageSize=200${page && `&pageToken=${page}`}`,
    );
    if ((list.unreachable ?? []).length) throw new Error(`Functions list: unreachable ${list.unreachable.join(", ")}`);
    live.push(
      ...(list.functions ?? []).filter((fn) => (fn.labels?.["firebase-functions-codebase"] ?? "default") === codebase),
    );
    page = list.nextPageToken || undefined;
  }
  const active = live.filter((fn) => fn.state === "ACTIVE" && exported.includes(fn.name.split("/").at(-1)));
  requirePrivateInputs(
    active.map((fn) => fn.serviceConfig?.environmentVariables),
    env,
  );
  const secretChanges = active.length
    ? await boundSecretVersionChanges(
        active,
        (projectId, secret) =>
          call(`https://secretmanager.googleapis.com/v1/projects/${projectId}/secrets/${secret}/versions/latest`),
        new Map(),
        project,
      )
    : {};
  return selectFunctionDeploy({
    head: sha,
    names: exported,
    live,
    secretChanges,
    managed: Object.keys(RUNTIME_PARAMETERS),
    // Firebase serves list parameters as JSON.
    expected: servingRuntimeParameters(
      loadUserEnvs({ functionsSource: join(root, "functions"), projectDir: root, projectId: project }),
    ),
    ...gitSelectionSource({ cwd: root, env }),
  });
}

// Cloud Build minutes of the Functions builds since `since`, or null when the deploy account cannot list builds.
async function cloudBuildMinutes(client, since) {
  try {
    let ms = 0;
    for (let page = ""; page !== undefined;) {
      const filter = encodeURIComponent(`create_time>="${since}"`);
      const list = (
        await client.request({
          url: `https://cloudbuild.googleapis.com/v1/projects/${project}/locations/us-central1/builds?pageSize=200&filter=${filter}${page && `&pageToken=${page}`}`,
        })
      ).data;
      for (const build of list.builds ?? [])
        if (build.startTime && build.finishTime) ms += Date.parse(build.finishTime) - Date.parse(build.startTime);
      page = list.nextPageToken || undefined;
    }
    return Math.round(ms / 6_000) / 10;
  } catch (error) {
    console.log(`Cloud Build minutes not read: ${String(error.message).slice(0, 200)}`);
    return null;
  }
}

const rulesChanged = (client, parts, options) =>
  changedRules({ client, project, config: target.firebaseConfig, parts: parts ?? rulesTargets(dev), ...options });

const r2 = async () => ({
  CMS_MEDIA_R2_ACCESS_KEY_ID: await secret("CMS_MEDIA_R2_ACCESS_KEY_ID"),
  CMS_MEDIA_R2_SECRET_ACCESS_KEY: await secret("CMS_MEDIA_R2_SECRET_ACCESS_KEY"),
  CMS_MEDIA_R2_ENDPOINT: `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  CMS_MEDIA_R2_BUCKET: dev ? env.CMS_DEV_MEDIA_BUCKET : env.CMS_MEDIA_R2_BUCKET,
  CMS_MEDIA_PUBLIC_ORIGIN: target.mediaOrigin,
});

const mediaDiscoveryOwner = `deploy-cms-${randomUUID()}`;
// The Functions deploy of this run across repeats of the firebase step: its first start and every attempt's selection.
let functionsDeploy = null;
const steps = {
  async install() {
    await run("npm", ["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"]);
    await run("npm", ["--prefix", "site", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"]);
  },
  async render() {
    if (dev) await run("git", ["checkout", "--", `functions/.env.${project}`]); // configure writes it again
    await node(["scripts/render-development-config.mjs", dev ? "--development" : "--production", "--root", root]);
  },
  async "functions-build"() {
    await run("npm", ["run", "functions:build"]);
    await node(["scripts/prepare-cloud-publication-wake.mjs", environment, "true"]);
    const { deploymentInputFingerprint } = await import("./render-development-config.mjs");
    await node(["scripts/component-runner.mjs", "functions", "configure"], {
      env: {
        CMS_FUNCTIONS_RENDER_INPUTS: deploymentInputFingerprint(["functions"], env),
        CMS_ADMIN_BUILD_REVISION: sha,
        CMS_PREVIEW_RENDERER_SHA: functionsSha,
        VITE_LIVE_PRODUCTION_ENABLED: dev ? "false" : env.LIVE_PRODUCTION_ENABLED || "false",
      },
    });
  },
  // A create names a category, desk or page image that must already be live; a commit can add one.
  // The smoke needs its fixture in draft.
  async seed() {
    await node(["scripts/backfill-page-seed-media.mjs"]);
    await node(["scripts/seed-media-categories.mjs", "--if-needed"]);
    await node(["scripts/seed-content-sections.mjs", "--if-needed"]);
    await node(["scripts/seed-preview-smoke-fixture.mjs"]);
  },
  async firebase() {
    await requireSiteTypes();
    await requireOneEdgeSecret();
    const setCleanupPolicy = [
      "firebase",
      "functions:artifacts:setpolicy",
      "--project",
      project,
      "--location",
      "us-central1",
      "--days",
      String(CLEANUP_POLICY_DAYS),
      "--force",
    ];
    await npx(setCleanupPolicy);
    // Firebase's own skip covers the whole codebase: any changed file redeploys every Function. The selection
    // deploys only the Functions whose code or runtime inputs differ from their live deploy (functions-deploy-selection.mjs).
    const codebase = JSON.parse(readFileSync(target.firebaseConfig, "utf8")).functions.codebase;
    const exported = Object.keys(await functionSource());
    const { GoogleAuth } = require("google-auth-library");
    const client = await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] }).getClient();
    const { describeSelection, mergeSelections, selectionRecord } =
      await import("./lib/functions-deploy-selection.mjs");
    const selection = await selectFunctions(client, codebase, exported).catch((error) => {
      // A wrong configuration stops here; only a failed read deploys every Function.
      if (error.name === "FunctionsConfigurationError") throw error;
      if (!dev) requirePrivateInputs(null, env);
      console.log(`The Functions selection was not read, so every Function deploys: ${error.message.slice(0, 300)}`);
      return {
        all: "selection_unavailable",
        targets: [...exported].sort(),
        reasons: Object.fromEntries(exported.map((name) => [name, ["selection_unavailable"]])),
      };
    });
    functionsDeploy = {
      since: functionsDeploy?.since ?? new Date().toISOString(),
      selection: mergeSelections(functionsDeploy?.selection, selection),
    };
    const line = describeSelection(selection, exported.length);
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
    const rules = await rulesChanged(client, undefined, { unreadIsChanged: true });
    console.log(`Rules to deploy: ${rules.join(", ") || "none (each equals the live release)"}`);
    await deployFirebase({
      project,
      config: target.firebaseConfig,
      dev,
      codebase,
      exported,
      selected: selection.all ? null : selection.targets,
      rules,
      changed: (parts) => rulesChanged(client, parts),
      // A forced deploy by name may delete a live endpoint of a named Function that the source does not deploy.
      checkForced: async (names) => {
        const {
          assertNoFunctionDeletions,
          functionDeployManifest,
          readFunctionsDeployInventory,
          requestDeploymentInventory,
        } = await import("./lib/functions-deploy-inventory.mjs");
        assertNoFunctionDeletions(
          functionDeployManifest(exported, await functionSource()),
          await readFunctionsDeployInventory(project, (url, pageToken) =>
            requestDeploymentInventory(client, url, pageToken),
          ),
          { projectId: project, codebase, only: names },
        );
      },
      wait: (ms) => new Promise((done) => setTimeout(done, ms)),
      deploy: async (args) => {
        const step = running.getStore();
        step.log = "";
        try {
          await npx(args);
          return { ok: true };
        } catch (error) {
          return { ok: false, log: step.log, error };
        }
      },
    });
    // The first Functions deploy of a target creates the artifact repository, so the policy is read back after it.
    // A setpolicy above that found no repository set nothing, and runs again. On a brand-new target the Firebase CLI
    // itself stops after that first Functions deploy for the missing policy, as on main before this readback; the
    // production and development targets have the repository (review rejection approved by the coordinator, Dec. 4, 2026).
    const policySet = () => cleanupPolicySet(client, project);
    if (!(await policySet().catch(() => undefined))) await npx(setCleanupPolicy);
    await readBackWrite("Functions artifact cleanup policy", policySet);
    // Every export: a repeat after a lost connection finds nothing left to deploy and still repairs the policy.
    const { pinOnDeployBaseImage } = await import("./lib/functions-base-image.mjs");
    await pinOnDeployBaseImage({
      names: exported,
      parent: `projects/${project}/locations/us-central1`,
      request: (options) => client.request(options),
    });
    console.log(
      selectionRecord(
        functionsDeploy.selection,
        exported.length,
        await cloudBuildMinutes(client, functionsDeploy.since),
      ),
    );
  },
  // Firebase does not grant a new event trigger's identity the right to call it; its events would be dropped.
  async "event-grants"() {
    const { GoogleAuth } = require("google-auth-library");
    const client = await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] }).getClient();
    const call = async (url, method = "GET", data) => (await client.request({ url, method, data })).data;
    const projectPolicy = await call(
      `https://cloudresourcemanager.googleapis.com/v1/projects/${project}:getIamPolicy`,
      "POST",
      {},
    );
    const has = (policy, member) =>
      (policy.bindings ?? []).some(
        (b) => b.role === "roles/run.invoker" && !b.condition && b.members?.includes(member),
      );
    const source = await functionSource();
    for (let page = ""; page !== undefined;) {
      const list = await call(
        `https://cloudfunctions.googleapis.com/v2/projects/${project}/locations/us-central1/functions?pageSize=200${page && `&pageToken=${page}`}`,
      );
      for (const fn of list.functions ?? []) {
        const account = fn.eventTrigger?.serviceAccountEmail,
          service = fn.serviceConfig?.service;
        if (!account || !service || !Object.hasOwn(source, fn.name.split("/").at(-1))) continue;
        const member = `serviceAccount:${account}`,
          url = `https://run.googleapis.com/v2/${service}`;
        if (has(projectPolicy, member)) continue;
        const policy = await call(`${url}:getIamPolicy`);
        if (has(policy, member)) continue;
        await providerWrite(
          `run.invoker on ${service.split("/").at(-1)}`,
          () =>
            call(`${url}:setIamPolicy`, "POST", {
              policy: {
                ...policy,
                bindings: [...(policy.bindings ?? []), { role: "roles/run.invoker", members: [member] }],
              },
            }),
          async () => has(await call(`${url}:getIamPolicy`), member) || undefined,
        );
        console.log(`Granted run.invoker on ${service.split("/").at(-1)} and read it back`);
      }
      page = list.nextPageToken || undefined;
    }
  },
  // Media discovery reads stay 503 until its checkpoint is ready. The Firebase step deployed the indexes and every
  // writer; a ready checkpoint is one read, and an absent or interrupted one is built and its indexes probed.
  // A repeat after a dropped connection keeps this run's lease owner. A just-deployed index answers "currently building"
  // until Firestore finishes it, so the repair runs again each minute until the index is ready.
  async "media-discovery"() {
    if (!account) throw new Error("The media discovery repair reads FIREBASE_SERVICE_ACCOUNT");
    const args = [
      "scripts/backfill-media-discovery.mjs",
      "--apply",
      "--project",
      project,
      "--source-sha",
      functionsSha,
      "--owner",
      mediaDiscoveryOwner,
    ];
    // Firestore reports when the index is available. The release operator can
    // stop the run if Firestore reports no progress (#1211).
    const step = running.getStore();
    const indexBuilding = () => /index is currently building/i.test(step.log);
    for (;;) {
      try {
        return await repeatNetworkFault(
          "Media discovery",
          () => {
            step.tail = step.log = "";
            return node(args, { input: account });
          },
          { text: (error) => (indexBuilding() ? "" : `${step.tail}\n${faultText(error)}`) },
        );
      } catch (error) {
        if (!indexBuilding()) throw error;
        console.log("A media discovery index is still building; repeat in 60 s");
        await new Promise((done) => setTimeout(done, 60_000));
      }
    }
  },
  async "cms-api"() {
    await requireOneEdgeSecret();
    let config = [];
    if (dev) {
      const rendered = JSON.parse(readFileSync("cms-api/wrangler.dev.jsonc", "utf8"));
      // A config whose names were not rendered must not create a stray Worker.
      assertDevelopmentWorkerConfig(rendered, {
        name: target.cmsApiWorker,
        hostnames: [new URL(target.apiOrigin).hostname],
      });
      // The hostname is attached already, and the dev token cannot edit routes.
      config = [
        "--config",
        privateFile(
          "cms-api-wrangler.json",
          JSON.stringify({
            ...rendered,
            $schema: undefined,
            routes: undefined,
            main: join(root, "cms-api", rendered.main),
          }),
        ),
      ];
    }
    const secrets = privateFile(
      "cms-api.json",
      JSON.stringify({
        CMS_EDGE_ORIGIN_SECRET: env.CMS_EDGE_ORIGIN_SECRET,
        FIREBASE_WEB_API_KEY: env.VITE_FIREBASE_API_KEY?.trim(),
      }),
    );
    // The drift check reads this variable to compare the live CMS API with the source.
    await npx(
      [
        "wrangler",
        "deploy",
        ...(dev ? config : ["--cwd", "cms-api"]),
        "--secrets-file",
        secrets,
        "--var",
        `CMS_API_SOURCE_SHA:${sha}`,
      ],
      { env: { CLOUDFLARE_API_TOKEN: (dev && env.CLOUDFLARE_DEV_WORKER_TOKEN) || env.CLOUDFLARE_API_TOKEN } },
    );
    const { readBackWorkerVersion, wranglerVersion } = await import("./lib/cloudflare-worker-readback.mjs");
    const token = (dev && env.CLOUDFLARE_DEV_WORKER_TOKEN) || env.CLOUDFLARE_API_TOKEN;
    await readBackWorkerVersion({
      script: target.cmsApiWorker,
      version: wranglerVersion(running.getStore().log),
      // A refused read keeps its HTTP status, so a provider fault is retried as one and recognized by the step's repeat.
      readDeployment: async () => {
        const response = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${target.cmsApiWorker}/deployments`,
          { headers: { authorization: `Bearer ${token}` } },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw httpFault(response);
        }
        return response.json();
      },
    });
    console.log(`Read back the live ${target.cmsApiWorker} version`);
  },
  // A development deploy records the renderer's component receipt around the renderer. A receipt for another
  // commit cannot vouch for the live rollout: the renderer then deploys again under a new receipt.
  // The image build changes nothing live. The script then reads `turn` and deploys only on "deploy".
  async renderer(turn = "deploy") {
    const rendererEnv = {
      CLOUDFLARE_API_TOKEN: dev ? env.CLOUDFLARE_DEV_PREVIEW_RENDERER_TOKEN : env.CLOUDFLARE_API_TOKEN,
      CMS_PREVIEW_FIREBASE_ACCOUNT: dev ? env.CMS_DEV_PREVIEW_FIREBASE_ACCOUNT : account,
      CMS_PREVIEW_R2_CREDENTIAL: dev ? env.CMS_DEV_PREVIEW_R2_CREDENTIAL : env.CMS_PREVIEW_R2_CREDENTIAL,
    };
    const receipt = (operation, args = [], options = {}) =>
      node(["scripts/component-runner.mjs", "renderer", operation, ...args], { env: rendererEnv, ...options });
    const attempt = ["--run-id", env.GITHUB_RUN_ID || "0", "--run-attempt", String(env.GITHUB_RUN_ATTEMPT || 1)];
    let always = only.includes("renderer");
    if (dev) {
      const { receiptCoversCommit } = await import("./lib/cms-component-receipt.mjs");
      const stored = JSON.parse((await receipt("read", [], { capture: true })) || "null");
      always ||= !receiptCoversCommit(stored, rendererSha);
      await receipt("start", [
        "--source-sha",
        rendererSha,
        "--trusted-workflow-sha",
        env.GITHUB_SHA || sha,
        ...attempt,
      ]);
    }
    await node(
      [
        "--import",
        "./site/node_modules/tsx/dist/loader.mjs",
        "scripts/deploy-cms-renderer.mjs",
        rendererSha,
        ...(always ? ["--always"] : []),
      ],
      { env: rendererEnv, input: turn },
    );
    if (dev) await receipt("complete", ["--source-sha", rendererSha, ...attempt, "--live"]);
  },
  async studio() {
    const bucket = dev ? env.CMS_DEV_STUDIO_BUCKET : env.CMS_MEDIA_MASTER_R2_BUCKET;
    if (!bucket && !dev) throw new Error("CMS_MEDIA_MASTER_R2_BUCKET is not set");
    if (!bucket) return console.log("No studio bucket for this target");
    const source = join(temp, "studio-source"),
      output = join(temp, "studio-connector");
    await run("git", ["worktree", "add", "--detach", source, sha]); // packages the committed source, not the rendered one
    try {
      await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefix", join(source, "agents/vmix")]);
      await node([join(source, "agents/vmix/build-windows.mjs"), "--source-sha", sha, "--output", output], {
        env: {
          DEPLOY_SHA: sha,
          CMS_STUDIO_API_ORIGIN: dev ? target.apiOrigin : env.CMS_STUDIO_API_ORIGIN,
        },
      });
      await node(["scripts/upload-studio-connector.mjs", join(output, "manifest.json")], {
        env: { ...(await r2()), DEPLOY_SHA: sha, CMS_MEDIA_MASTER_R2_BUCKET: bucket },
      });
    } finally {
      await run("git", ["worktree", "remove", "--force", source]);
    }
  },
  async "admin-build"() {
    // A build from placeholder names is a blank page for staff.
    if (dev && !existsSync(".rendered-deployment-inputs.json")) throw new Error("The configuration is not rendered");
    const repository = env.CANONICAL_GITHUB_REPOSITORY;
    const token = env.GITHUB_TOKEN;
    const reply = await fetch(
      `https://api.github.com/repos/${repository}/milestones?state=all&sort=due_on&direction=asc&per_page=100`,
      { headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) } },
    );
    if (!reply.ok) throw new Error(`GitHub milestones HTTP ${reply.status}: ${(await reply.text()).slice(0, 300)}`);
    const milestones = privateFile("milestones.json", await reply.text());
    const manifest = await node(
      [
        "scripts/admin-status-manifest.mjs",
        "--environment",
        dev ? "Development" : "Production",
        "--milestones",
        milestones,
        "--repository",
        repository,
        "--revision",
        sha,
        ...(env.NJPBS_RELEASE_VERSION ? ["--version", env.NJPBS_RELEASE_VERSION] : []),
      ],
      { capture: true },
    );
    // Development has no copy of the staff-only corpus; its build warns and omits those pages.
    if (!dev) await node(["scripts/fetch-private-resources.mjs"]);
    await run("npm", ["run", "admin:build"], {
      env: {
        // Node sizes its heap from a development worker's 3 GB limit, about 1.5 GB, and this build
        // needs more. Set it here only: the signed-in smoke refuses NODE_OPTIONS.
        ...(dev ? { NODE_OPTIONS: "--max-old-space-size=2560" } : {}),
        ADMIN_STATUS_MANIFEST_BASE64: manifest,
        BOARDWALK_PRIVATE_RESOURCES: dev ? "optional" : "",
        CMS_STUDIO_API_ORIGIN: dev ? target.apiOrigin : (env.CMS_STUDIO_API_ORIGIN ?? ""),
        VITE_USE_EMULATORS: "false",
        VITE_FUNCTIONS_BASE_URL: target.apiOrigin,
        VITE_CMS_PREVIEW_ENABLED: "true",
        VITE_CMS_STUDIO_CONFIGURATION: dev ? "" : (env.VITE_CMS_STUDIO_CONFIGURATION ?? ""),
        VITE_LIVE_PRODUCTION_ENABLED: dev ? "false" : (env.LIVE_PRODUCTION_ENABLED ?? "false"),
        VITE_AUTHOR_PAGES_LIVE: env.AUTHOR_PAGES_LIVE ?? "false",
        VITE_VIDEO_REPLACEMENT_ENABLED: env.VITE_VIDEO_REPLACEMENT_ENABLED ?? "false",
        VITE_CMS_DEPLOYMENT_ENVIRONMENT: dev ? "development" : "",
        VITE_FIREBASE_EXPECTED_DEV_APP_ID: dev ? env.CMS_DEV_FIREBASE_WEB_APP_ID : "",
        VITE_PUBLIC_SITE_ORIGIN: dev ? target.publicOrigin : "",
        VITE_FIREBASE_PROJECT_ID: project,
        VITE_FIREBASE_AUTH_DOMAIN: `${project}.firebaseapp.com`,
      },
    });
  },
  async "admin-deploy"() {
    await requireSiteTypes();
    // Open tabs still ask for the files of the build that this deploy replaces.
    const { keepEarlierAdminFiles } = await import("./lib/admin-earlier-files.mjs");
    const { developmentInstallAccess } = await import("./lib/development-install-credentials.mjs");
    try {
      await keepEarlierAdminFiles({
        dist: join(root, "admin/dist"),
        origin: target.adminOrigin,
        headers: dev
          ? developmentInstallAccess(JSON.stringify(JSON.parse(env.CMS_PREVIEW_SMOKE_CREDENTIAL).adminAccess))
          : {},
      });
    } catch (error) {
      console.log(
        `Warning: earlier Admin files were not kept (${failureKind(error)}); open tabs use their own recovery.`,
      );
    }
    const config = join(root, "admin/wrangler.jsonc");
    try {
      // Pages reads this tracked file from its directory; it names production's bindings.
      if (dev) {
        copyFileSync(join(root, "admin/wrangler.dev.jsonc"), config);
        assertDevelopmentPagesConfig(JSON.parse(readFileSync(config, "utf8")), target);
      }
      await npx(
        [
          "wrangler",
          "pages",
          "deploy",
          "dist",
          "--project-name",
          target.adminPages,
          "--branch",
          "main",
          "--commit-hash",
          sha,
          "--commit-dirty=true",
        ],
        {
          cwd: join(root, "admin"),
          env: { CLOUDFLARE_API_TOKEN: (dev && env.CLOUDFLARE_DEV_PAGES_TOKEN) || env.CLOUDFLARE_API_TOKEN },
        },
      );
    } finally {
      if (dev) await run("git", ["checkout", "--", "admin/wrangler.jsonc"]);
    }
  },
  // Production reads the live Admin revision through the public shell; development reads its Pages deployment.
  async "admin-shell"() {
    if (dev) console.log("The dev Admin stays behind Access");
    else
      await node(["scripts/configure-admin-public-shell.mjs"], {
        env: { CLOUDFLARE_API_TOKEN: env.CMS_ADMIN_ACCESS_API_TOKEN },
      });
    await node(["scripts/confirm-admin-revision.mjs"], {
      env: {
        DEPLOY_SHA: sha,
        CMS_TARGET: environment,
        CMS_TARGET_ADMIN_PAGES: target.adminPages,
        CLOUDFLARE_API_TOKEN: (dev && env.CLOUDFLARE_DEV_PAGES_TOKEN) || env.CLOUDFLARE_API_TOKEN,
      },
    });
  },
  // A Function that left the source stays live after the deploy, and the drift check after the release fails on it.
  // This runs after the new CMS API and Admin are live, so no caller of this commit's predecessor loses a handler.
  // functions-retirement.mjs plans and deletes the Functions that this deploy made at a commit that exported them
  // and that this commit no longer exports; it leaves every Function it cannot prove it owns.
  async "functions-retirement"() {
    const { GoogleAuth } = require("google-auth-library");
    const { registryExports } = await import("./lib/release-drift.mjs");
    const { applyFunctionRetirements, planFunctionRetirements, stampedPriorNames } =
      await import("./lib/functions-retirement.mjs");
    const { retirementProvider } = await import("./retire-cms-functions.mjs");
    const client = await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] }).getClient();
    const scope = {
      projectId: project,
      region: "us-central1",
      codebase: JSON.parse(readFileSync(target.firebaseConfig, "utf8")).functions.codebase,
    };
    const provider = retirementProvider(scope, async () => ({ access_token: (await client.getAccessToken()).token }));
    const exportsAt = (commit) =>
      run("git", ["show", `${commit}:config/release-surfaces.json`], { capture: true }).then(
        (text) => registryExports(JSON.parse(text)),
        () => null,
      );
    const functions = await provider.listFunctions();
    // The attempt that made the plan: this workflow run, or this commit and run 0 outside GitHub.
    const context = {
      scope,
      targetNames: Object.keys(await functionSource()),
      sourceSha: sha,
      trustedWorkflowSha: env.GITHUB_SHA || sha,
      runId: env.GITHUB_RUN_ID || "0",
      runAttempt: env.GITHUB_RUN_ATTEMPT || 1,
    };
    const plan = planFunctionRetirements({
      ...context,
      priorNames: await stampedPriorNames(functions, exportsAt, scope),
      functions,
      jobs: await provider.listSchedules(),
    });
    const names = plan.entries.map((entry) => entry.name);
    console.log(`Retiring Functions: ${names.join(", ") || "none"}`);
    // The plan is this run's only record; no receipt can change under it.
    await applyFunctionRetirements(plan, context, { ...provider, assertAttempt: async () => {} });
    const line = `Removed Functions: ${names.join(", ") || "none"}`;
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  },
  async smoke() {
    const faults = [];
    for (const args of [
      ["scripts/smoke-cms-functions.mjs", "--live-only", "--index", "functions/index.js"],
      ["scripts/smoke-signed-in-preview.mjs", environment, "--wait"],
    ]) {
      // Chrome refuses its sandbox as root, so a root shell runs the smoke as nobody.
      const home = mkdtempSync(join(tmpdir(), "smoke-home-")),
        nobody = process.getuid() === 0 ? 65534 : undefined;
      if (nobody) chownSync(home, nobody, nobody);
      try {
        await node(args, {
          uid: nobody,
          env: { VITE_FUNCTIONS_BASE_URL: target.apiOrigin, ...(nobody ? { HOME: home } : {}) },
        });
      } catch (error) {
        faults.push(error.message);
      }
    }
    if (faults.length) throw new Error(faults.join("; "));
  },
  // Prints only; never stops a deploy. A missing line here is a Function that gets no events,
  // a secret its Function cannot read, or staff requests that answer 401.
  async notes() {
    const { GoogleAuth } = require("google-auth-library");
    const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
    const call = async (url, method = "GET", data) =>
      (await (await auth.getClient()).request({ url, method, data })).data;
    const note = (name, work) =>
      work().then(
        (text) => console.log(`${name}: ${text}`),
        (error) => console.log(`${name}: not read, ${error.message.slice(0, 300)}`),
      );
    await note("Event receivers and secret accessors", async () => {
      const bound = (policy, role, account) =>
        (policy.bindings ?? []).some(
          (b) => b.role === role && !b.condition && b.members?.includes(`serviceAccount:${account}`),
        );
      const policy = await call(
        `https://cloudresourcemanager.googleapis.com/v1/projects/${project}:getIamPolicy`,
        "POST",
        {},
      );
      const receivers = new Set(),
        secrets = new Map(),
        missing = [];
      for (let page = ""; page !== undefined;) {
        const list = await call(
          `https://cloudfunctions.googleapis.com/v2/projects/${project}/locations/us-central1/functions?pageSize=200${page && `&pageToken=${page}`}`,
        );
        for (const { eventTrigger, serviceConfig } of list.functions ?? []) {
          if (eventTrigger?.serviceAccountEmail) receivers.add(eventTrigger.serviceAccountEmail);
          for (const { secret } of serviceConfig?.secretEnvironmentVariables ?? []) {
            if (!secrets.has(secret)) secrets.set(secret, new Set());
            secrets.get(secret).add(serviceConfig.serviceAccountEmail);
          }
        }
        page = list.nextPageToken || undefined;
      }
      for (const account of receivers)
        if (!bound(policy, "roles/eventarc.eventReceiver", account)) missing.push(`eventReceiver for ${account}`);
      for (const [secret, accounts] of secrets) {
        const own = await call(
          `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${secret}:getIamPolicy`,
        );
        for (const account of accounts) {
          if (![own, policy].some((p) => bound(p, "roles/secretmanager.secretAccessor", account)))
            missing.push(`secretAccessor on ${secret} for ${account}`);
        }
      }
      return missing.length
        ? `MISSING ${missing.join("; ")}`
        : `${receivers.size} receivers and ${secrets.size} secrets bound`;
    });
    await note("App Check key", async () => {
      const id = env.VITE_FIREBASE_APP_ID ?? "",
        number = /^1:(\d+):web:/.exec(id)?.[1];
      if (!number || !env.VITE_FIREBASE_APPCHECK_SITE_KEY) return "MISSING: the build has no app id or no site key";
      const { siteKey } = await call(
        `https://firebaseappcheck.googleapis.com/v1/projects/${number}/apps/${id}/recaptchaEnterpriseConfig`,
      );
      return siteKey === env.VITE_FIREBASE_APPCHECK_SITE_KEY
        ? "registered key matches the build"
        : "DIFFERS from the registered key";
    });
  },
};

const unknown = only.filter((name) => !Object.hasOwn(steps, name));
if (unknown.length) throw new Error(`Unknown step ${unknown.join(", ")}; steps: ${Object.keys(steps).join(", ")}`);
console.log(`Deploy the ${environment} CMS at ${sha}`);
const report = [];
const names = Object.keys(steps).filter((step) => !only.length || only.includes(step));
// Work that changes nothing live starts while an earlier step waits for its provider.
const early = {};
function startEarly(name, during, work) {
  const failed = report.filter((row) => row.error).map((row) => row.name);
  if (!names.includes(name) || !names.includes(during) || blockedBy(name, failed, dev).length) return;
  const step = { tail: "", log: "", held: [] };
  early[name] = { step, done: running.run(step, work) };
  early[name].done.catch(() => {}); // reported at the step's turn
}
let rendererTurn;
for (const name of names) {
  if (name === "firebase")
    startEarly("renderer", name, () => steps.renderer(new Promise((turn) => (rendererTurn = turn))));
  // The Admin build needs 2.4 GB, and a development worker has 3 GB for the whole deploy.
  if (name === "renderer" && !dev) startEarly("admin-build", name, steps["admin-build"]);
  const started = Date.now();
  let first = early[name];
  const step = first?.step ?? { tail: "", log: "" };
  console.log(`\n>>> START ${name}`);
  for (const chunk of step.held ?? []) process.stdout.write(chunk);
  step.held = null;
  let error;
  const blocked = blockedBy(
    name,
    report.filter((row) => row.error).map((row) => row.name),
    dev,
  );
  if (name === "renderer") rendererTurn?.(blocked.length ? "" : "deploy");
  try {
    if (blocked.length) throw new Error(`Not run: ${blocked.join(", ")} failed`);
    const missing = missingInRun(
      name,
      report.filter((row) => !row.error).map((row) => row.name),
    );
    if (missing.length) throw new Error(`Not run: ${missing.join(", ")} did not succeed in this run`);
    // Each step ends in the same state when it runs again, so a lost connection repeats it. The smoke reports what it meets.
    if (name === "smoke") await running.run(step, steps[name]);
    else
      await repeatNetworkFault(
        name,
        () => {
          const begun = first?.done;
          first = undefined;
          if (begun) return begun;
          step.tail = step.log = "";
          return running.run(step, () => steps[name]());
        },
        { text: (error) => `${step.tail}\n${faultText(error)}` },
      );
  } catch (caught) {
    await first?.done.catch(() => {}); // a blocked step that started early ends before the next one
    error = `${caught.message}\n${step.tail.trim().split("\n").slice(-12).join("\n")}`.trim();
    if (networkRetriesExhausted(caught, step.tail)) {
      error += `\nRerun the full deploy when the provider recovers: node scripts/deploy-cms.mjs ${environment}`;
    }
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  report.push({ name, seconds, error });
  console.log(`<<< ${error ? "FAILED" : "DONE"} ${name} ${seconds} s${error ? `\n${error}` : ""}`);
}
const failed = report.filter((row) => row.error);
console.log(
  `\n=== ${failed.length} of ${report.length} steps failed, ${report.reduce((sum, row) => sum + row.seconds, 0)} s`,
);
for (const { name, seconds, error } of report) console.log(`${error ? "FAILED" : "ok    "} ${name} ${seconds} s`);
for (const { name, error } of failed) {
  const causes = (after[name] ?? []).filter((step) => failed.some((row) => row.name === step));
  console.log(`\n--- ${name}${causes.length ? ` (likely follows from ${causes.join(", ")})` : ""}\n${error}`);
}
process.exit(failed.length ? 1 : 0);
