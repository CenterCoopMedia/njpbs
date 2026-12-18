import { parse } from "yaml";
// @vitest-environment node
import { readFileSync } from "node:fs";
import { readCmsDeployWorkflow } from "../../tests/helpers/cms-deploy-workflow.mjs";
import { describe, expect, it } from "vitest";
import { classifyChangedPaths, classifyPath } from "../../.github/scripts/ci-classifier.mjs";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8").replace(/\r\n/g, "\n");

// Workflows are parsed, and steps are found by what they run, use or check
// out. Step names, key order and YAML layout can change without an edit here.
type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
};
type Job = { needs?: string | string[]; if?: string; environment?: string; uses?: string; steps?: Step[] };
type Workflow = { on?: Record<string, unknown>; jobs: Record<string, Job> };
type Match = { label: string; test: (step: Step) => boolean };

const workflow = (source: string) => parse(source) as Workflow;
const readWorkflow = (file: string) => workflow(read(`../../.github/workflows/${file}`));

function jobOf(source: Workflow, name: string): Job {
  const job = source.jobs[name];
  expect(job, `${name} job missing`).toBeDefined();
  return job;
}
const stepsOf = (source: Workflow, name: string) => jobOf(source, name).steps ?? [];
const allSteps = (source: Workflow) => Object.values(source.jobs).flatMap((job) => job.steps ?? []);
const commands = (step: Step) => (step.run ?? "").split("\n").map((line) => line.trim());

const runs = (text: string | RegExp): Match => ({
  label: `run ${text}`,
  test: (step) => (typeof text === "string" ? (step.run ?? "").includes(text) : text.test(step.run ?? "")),
});
const pinnedAction = (action: string): Match => ({
  label: `${action} pinned to a commit`,
  test: (step) => new RegExp(`^${action.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}@[a-f0-9]{40}$`).test(step.uses ?? ""),
});
const setupNode: Match = {
  label: "actions/setup-node",
  test: (step) => step.uses?.startsWith("actions/setup-node@") ?? false,
};
const checkoutTo = (path: string): Match => ({
  label: `checkout to ${path}`,
  test: (step) => (step.uses?.startsWith("actions/checkout@") ?? false) && step.with?.path === path,
});
// The scan of the checked-out workspace, as opposed to a scan of a nested gate checkout.
const workspaceScan: Match = {
  label: "workspace metered-API source scan",
  test: (step) => runs("metered-api-scan.mjs").test(step) && step["working-directory"] === undefined,
};
const nestedScan = (directory: string): Match => ({
  label: `metered-API source scan in ${directory}`,
  test: (step) =>
    step["working-directory"] === `\${{ runner.temp }}/${directory}` &&
    commands(step).includes("node .github/scripts/metered-api-scan.mjs"),
});

function stepIndex(steps: Step[], match: Match): number {
  const index = steps.findIndex(match.test);
  expect(index, `${match.label} missing`).toBeGreaterThanOrEqual(0);
  return index;
}

function expectOrdered(steps: Step[], first: Match, second: Match): void {
  expect(stepIndex(steps, first), `${first.label} must come before ${second.label}`).toBeLessThan(
    stepIndex(steps, second),
  );
}

// Every npm install keeps lifecycle scripts off, so no dependency hook runs
// before or after the source scan.
function expectInstallHooksDisabled(steps: Step[]): void {
  for (const command of steps.flatMap(commands).flatMap((line) => line.split(/&&|\|\||;/))) {
    const words = command.trim().split(/\s+/);
    if (words[0] !== "npm" || ["run", "exec", "x"].includes(words[1])) continue;
    if (words.some((word) => ["ci", "install", "i"].includes(word))) expect(command).toContain("--ignore-scripts");
    expect(words).not.toContain("rebuild");
  }
}

describe("Workers Builds public endpoint contract", () => {
  const wrangler = read("../../workers/wrangler.jsonc");

  it("keeps the production workers.dev endpoint disabled", () => {
    expect(/^\s*"workers_dev":\s*(true|false),?$/m.exec(wrangler)?.[1]).toBe("false");
  });

  it("keeps version and branch preview URLs disabled", () => {
    expect(/^\s*"preview_urls":\s*(true|false),?$/m.exec(wrangler)?.[1]).toBe("false");
  });
});

describe("PUBLIC_ONLY artifact assertion wiring", () => {
  const ci = readWorkflow("ci.yml");
  const packageJson = read("../package.json");

  it("runs guardrails with PUBLIC_ONLY set after the public-only build", () => {
    expect(
      allSteps(ci).some(
        (step) =>
          step.env?.PUBLIC_ONLY === "1" && commands(step).some((command) => command.startsWith("npm run guardrails")),
      ),
    ).toBe(true);
  });

  it("keeps the local public verifier running guardrails in PUBLIC_ONLY mode", () => {
    // The metered-API source scan runs before the build (it reads source, not dist),
    // then the PUBLIC_ONLY build and PUBLIC_ONLY guardrails run as before.
    expect(packageJson).toContain(
      '"verify:public": "npm run guardrails:source && PUBLIC_ONLY=1 astro build && PUBLIC_ONLY=1 npm run guardrails"',
    );
  });
});

describe("metered-API source scan runs before any scanned code executes", () => {
  // The scan's guarantee is only as strong as the earliest step that loads a
  // scanned file (issue #607): check, lint, test, the docs pointer guardrail,
  // and the sync scripts all evaluate files in scan scope, so "before the
  // build" was not early enough. Every workflow that installs site deps and
  // then executes scanned code must install with lifecycle scripts disabled and
  // run a dependency-free scanner directly. Lifecycle hooks stay disabled for
  // the whole job because dependency manifests are outside the first-party scan.
  // Lock that guarantee here per workflow: a future reorder or rebuild that
  // defeats it would otherwise stay green in every other test.
  const ci = readWorkflow("ci.yml");
  const devPublish = readWorkflow("cms-dev-publish.yml");
  const adminCi = readWorkflow("admin-ci.yml");
  const firebaseCi = readWorkflow("firebase-ci.yml");
  const cmsStaging = workflow(readCmsDeployWorkflow());
  const packageJsonSource = read("../package.json");
  const rootPackageJsonSource = read("../../package.json");
  const bootstrap = read("../../.github/scripts/metered-api-scan.mjs");
  const packageJson = JSON.parse(packageJsonSource) as {
    scripts?: Record<string, string>;
  };
  const rootPackageJson = JSON.parse(rootPackageJsonSource) as {
    scripts?: Record<string, string>;
  };
  const wrangler = read("../../workers/wrangler.jsonc");

  // These deploy and probe workflows install dependencies before the scan, but
  // keep lifecycle hooks disabled. Required CI instead scans once in its policy
  // job before either reusable package workflow can start.
  const protectedWorkflows = [
    ["preview.yml", "build"],
    ["probe-media-manager.yml", "probe"],
  ] as const;

  it.each(protectedWorkflows)("disables lifecycle scripts before the source scan in %s", (file, jobName) => {
    const steps = stepsOf(readWorkflow(file), jobName);
    const scan = stepIndex(steps, workspaceScan);
    expect(steps.slice(0, scan).some((step) => commands(step).includes("npm ci --ignore-scripts"))).toBe(true);
    expectInstallHooksDisabled(steps);
  });

  it("scans the code health candidate before installing or running the report", () => {
    const steps = stepsOf(readWorkflow("code-health.yml"), "code-health");
    const scan = runs("node candidate/.github/scripts/metered-api-scan.mjs");
    expectOrdered(steps, scan, runs(/^\s*npm --prefix \S+ ci\b/m));
    expectOrdered(steps, scan, runs("node --test candidate/.github/scripts/report-code-health.test.mjs"));
    expectOrdered(steps, scan, runs("node candidate/.github/scripts/report-code-health.mjs"));
  });

  it("scans each dev publication job before executing repository code", () => {
    for (const name of ["prepare", "build", "finalize"]) {
      const steps = stepsOf(devPublish, name);
      const beforeScan = steps.slice(0, stepIndex(steps, runs("node .github/scripts/metered-api-scan.mjs")));
      for (const step of beforeScan) {
        expect(step.run ?? "", name).not.toContain("site/scripts/");
        expect(step.run ?? "", name).not.toContain("node <<");
      }
      expectInstallHooksDisabled(steps);
    }
  });

  it("runs source-policy guards before either package consumer", () => {
    const policy = stepsOf(ci, "policy");
    const identityGuard = runs("node .github/scripts/identity-boundary-guard.mjs");
    expectOrdered(policy, workspaceScan, identityGuard);
    expectOrdered(policy, identityGuard, setupNode);
    for (const jobName of ["admin", "firebase"]) {
      const consumer = jobOf(ci, jobName);
      expect(consumer.needs).toEqual(["policy"]);
      expect(consumer.if).toContain("needs.policy.result == 'success'");
    }
    for (const reusable of [adminCi, firebaseCi]) {
      expect(Object.keys(reusable.on ?? {})).toContain("workflow_call");
      expect(Object.keys(reusable.on ?? {})).not.toContain("pull_request");
      expect(allSteps(reusable).some(identityGuard.test)).toBe(false);
    }
  });

  it.each([
    ["admin-ci.yml", adminCi],
    ["firebase-ci.yml", firebaseCi],
  ])("keeps install hooks disabled in %s", (_name, reusable) => {
    expectInstallHooksDisabled(allSteps(reusable));
  });

  it("runs the root public Worker suite in Firebase CI", () => {
    expect(rootPackageJson.scripts?.["test:public-worker"]).toBe(
      "vitest run --config workers/vitest.public-worker.config.mts && vitest run tests/public-background-runtime.test.ts --maxWorkers=1 --no-file-parallelism",
    );
    for (const path of [
      "workers/src/public-worker.ts",
      "workers/src/public-worker-configuration.d.ts",
      "site/public/_headers",
      "workers/vitest.public-worker.config.mts",
      "workers/wrangler.jsonc",
    ]) {
      expect(classifyPath(path)?.firebase, path).toBe(true);
    }
    expect(stepsOf(firebaseCi, "firebase").flatMap(commands)).toContain("npm run test:public-worker");
  });

  it("runs the private preview Worker checks in Firebase CI", () => {
    expect(rootPackageJson.scripts?.["test:preview-worker"]).toBe(
      "vitest run --config workers/vitest.preview-worker.config.mts",
    );
    for (const path of [
      "workers/src/preview-worker.ts",
      "workers/src/preview-worker-configuration.d.ts",
      "tests/preview-worker.test.ts",
      "workers/tsconfig.preview-worker.json",
      "workers/vitest.preview-worker.config.mts",
      "workers/wrangler.preview.jsonc",
    ]) {
      expect(classifyPath(path)?.firebase, path).toBe(true);
    }
    const firebaseCommands = stepsOf(firebaseCi, "firebase").flatMap(commands);
    expect(firebaseCommands).toContain("npm run check:preview-worker");
    expect(firebaseCommands).toContain("npm run test:preview-worker");
    expect(firebaseCommands).toContain(
      "npx --no-install wrangler deploy --config workers/wrangler.preview.jsonc --dry-run",
    );
  });

  it("retains the approved HTTPS apex route and protects owned paths before Assets", () => {
    const routePatterns = Array.from(wrangler.matchAll(/"pattern":\s*"([^"]+)"/g), (match) => match[1]);

    expect(routePatterns).toEqual(["https://njpbs.org/*"]);
    expect(wrangler).toContain('"run_worker_first": true');
    expect(wrangler).toContain("Verify the current HTTPS route before changing public traffic.");
  });

  it("scans every selected staging tree with the current trusted scanner", () => {
    const stagingJobs: [string, string, Match][] = [
      ["verify", ".release-gate", runs(/^npm ci --ignore-scripts/m)],
      ["admin-build", ".admin-status-gate", runs(/^npm ci --ignore-scripts/m)],
      ["firebase-preflight", ".cms-smoke-gate", pinnedAction("google-github-actions/auth")],
      ["cms-api", ".release-gate", runs(/^npm ci --ignore-scripts/m)],
      ["firebase", ".release-gate", runs(/^npm ci --ignore-scripts/m)],
      ["preview-renderer", ".release-gate", runs("npm ci --ignore-scripts --no-audit --no-fund")],
      ["live-smoke", ".cms-smoke-gate", runs("node scripts/component-runner.mjs functions smoke")],
      ["admin-deploy", ".metered-api-gate", pinnedAction("cloudflare/wrangler-action")],
    ];

    for (const [name, gateDirectory, execution] of stagingJobs) {
      const steps = stepsOf(cmsStaging, name);
      const trustedCommand = `node "$RUNNER_TEMP/${gateDirectory.slice(1)}"/.github/scripts/metered-api-scan.mjs --target-root "$GITHUB_WORKSPACE"`;
      const gateCheckout = steps[stepIndex(steps, checkoutTo(gateDirectory))];
      expect(gateCheckout.with?.ref, name).toBe("${{ github.sha }}");
      expectOrdered(steps, checkoutTo(gateDirectory), workspaceScan);
      expectOrdered(steps, workspaceScan, execution);
      expect(commands(steps[stepIndex(steps, workspaceScan)]), name).toContain(trustedCommand);
    }
  });

  it("checks the CMS deploy's owner and commit, then scans, before code or secrets can run", () => {
    const job = jobOf(readWorkflow("cms-deploy.yml"), "deploy");
    const steps = job.steps ?? [];
    for (const check of [
      "github.repository_id == vars.CANONICAL_GITHUB_REPOSITORY_ID",
      "github.triggering_actor == vars.CMS_DEPLOY_OWNER",
      "github.ref == 'refs/heads/main'",
    ])
      expect(job.if).toContain(check);
    expect(job.environment).toBe("${{ inputs.target == 'development' && 'development' || 'production' }}");
    const requireFullSha = runs('[[ "$DEPLOY_SHA" =~ ^[a-f0-9]{40}$ ]]');
    const requireMain = runs('git merge-base --is-ancestor "$DEPLOY_SHA" "$GITHUB_SHA"');
    const requireMainCi = runs("node .github/scripts/require-main-ci.mjs");
    const checkoutDeploySha = runs('git checkout --quiet --detach "$DEPLOY_SHA"');
    expectOrdered(steps, requireFullSha, {
      label: "checkout",
      test: (step) => step.uses?.startsWith("actions/checkout@") ?? false,
    });
    expectOrdered(steps, requireMain, requireMainCi);
    expect(steps[stepIndex(steps, requireMainCi)].env?.CANONICAL_GITHUB_REPOSITORY_ID).toBe(
      "${{ vars.CANONICAL_GITHUB_REPOSITORY_ID }}",
    );
    // The CI check runs main's copy, before the selected commit is checked out.
    expectOrdered(steps, requireMainCi, checkoutDeploySha);
    expectOrdered(steps, checkoutDeploySha, workspaceScan);
    expectOrdered(steps, workspaceScan, runs('node scripts/deploy-cms.mjs "$TARGET"'));
    // The scan step's own inputs are available before its command runs.
    const throughScan = { ...job, steps: steps.slice(0, stepIndex(steps, workspaceScan) + 1) };
    expect(JSON.stringify(throughScan)).not.toContain("secrets.");
  });

  it("checks the selected CMS rollback floor before code or secrets can run", () => {
    const steps = stepsOf(cmsStaging, "admin-build");
    const compatibilityFloor = runs(
      'node "$RUNNER_TEMP/admin-status-gate"/.github/scripts/cms-deploy-compatibility.mjs --target-root "$GITHUB_WORKSPACE"',
    );
    const adminEnvPreflight: Match = {
      label: "Admin environment preflight",
      test: (step) => step.env?.VITE_FIREBASE_API_KEY !== undefined,
    };
    expect(steps[stepIndex(steps, checkoutTo(".admin-status-gate"))].with?.ref).toBe("${{ github.sha }}");
    expectOrdered(steps, checkoutTo(".admin-status-gate"), compatibilityFloor);
    expectOrdered(steps, runs("require-release-source.mjs"), compatibilityFloor);
    expectOrdered(steps, workspaceScan, compatibilityFloor);
    expectOrdered(steps, nestedScan("admin-status-gate"), compatibilityFloor);
    expectOrdered(steps, compatibilityFloor, setupNode);
    expectOrdered(steps, compatibilityFloor, adminEnvPreflight);
  });

  it.each([
    ["cms-api", ".release-gate"],
    ["firebase", ".release-gate"],
    ["preview-renderer", ".release-gate"],
    ["admin-deploy", ".metered-api-gate"],
  ])("keeps trusted scripts separate from release operators in the gate checkout for %s", (name, directory) => {
    const steps = stepsOf(cmsStaging, name);
    const checkout = steps[stepIndex(steps, checkoutTo(directory))];
    expect(checkout.with?.ref).toBe("${{ github.sha }}");
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    const paths = String(checkout.with?.["sparse-checkout"]).trim().split("\n");
    const releaseGate = [".github/scripts", "scripts/render-development-config.mjs", "config/development-inputs.json"];
    // The Firebase job also runs the rules and cleanup policy readback from the trusted commit.
    const firebaseReadback = [
      "scripts/read-back-firebase-writes.mjs",
      "scripts/lib/cms-firebase-deploy.mjs",
      "scripts/lib/firebase-provider-limit.mjs",
      "scripts/lib/network-fault.mjs",
      "scripts/lib/provider-call.mjs",
    ];
    expect(paths).toEqual(
      directory === ".metered-api-gate"
        ? [".github/scripts"]
        : name === "firebase"
          ? [...releaseGate, ...firebaseReadback]
          : releaseGate,
    );
  });

  it.each(["verify", "admin-build", "firebase-preflight", "cms-api", "firebase"])(
    "validates the selected staging ref before its scanner runs in %s",
    (name) => {
      expectOrdered(stepsOf(cmsStaging, name), runs("require-release-source.mjs"), workspaceScan);
    },
  );

  it.each([
    [
      "admin-build",
      ".admin-status-gate",
      'node "$RUNNER_TEMP/admin-status-gate"/.github/scripts/cms-deploy-compatibility.mjs',
    ],
    ["verify", ".release-gate", "node scripts/component-runner.mjs functions manifest"],
    ["firebase-preflight", ".cms-smoke-gate", "node scripts/component-runner.mjs functions verify-config"],
    ["live-smoke", ".cms-smoke-gate", "node scripts/component-runner.mjs functions smoke"],
  ])("scans the nested current gate checkout before it runs in %s", (jobName, gateDirectory, execution) => {
    const steps = stepsOf(cmsStaging, jobName);
    expectOrdered(steps, checkoutTo(gateDirectory), nestedScan(gateDirectory.slice(1)));
    expectOrdered(steps, nestedScan(gateDirectory.slice(1)), runs(execution));
  });

  it("keeps only isolated Admin changes out of the Astro consumer gate", () => {
    expect(classifyPath("admin/src/App.tsx")).toEqual({ docs: false, site: false, admin: true, firebase: false });
    expect(classifyPath("functions/lib/publish.js")).toEqual({ docs: false, site: true, admin: false, firebase: true });
    expect(classifyPath("functions/package.json")).toEqual({ docs: false, site: true, admin: false, firebase: true });
    expect(classifyPath("functions/README.md")).toEqual({ docs: true, site: false, admin: false, firebase: false });
    expect(classifyPath("admin/package.json")).toEqual({ docs: false, site: false, admin: true, firebase: false });
    expect(classifyPath("admin/README.md")).toEqual({ docs: true, site: false, admin: false, firebase: false });
    expect(classifyPath("packages/content-core/content-model.ts")).toEqual({
      docs: false,
      site: true,
      admin: true,
      firebase: true,
    });
    expect(classifyPath("site/src/pages/index.astro")).toEqual({
      docs: false,
      site: true,
      admin: false,
      firebase: false,
    });
    expect(classifyPath(".github/workflows/admin-ci.yml")).toEqual({
      docs: false,
      site: false,
      admin: true,
      firebase: false,
    });
    expect(classifyPath("admin/content/.markdownlint-cli2.cjs")).toEqual({
      docs: true,
      site: false,
      admin: true,
      firebase: false,
    });
    expect(classifyChangedPaths(["LICENSE"])).toMatchObject({
      gates: { docs: true, site: true, admin: true, firebase: true },
      classification: "fallback",
    });
  });

  it("keeps isolated Admin scans in the required CI job", () => {
    const policy = jobOf(ci, "policy");
    stepIndex(policy.steps ?? [], workspaceScan);
    expect(JSON.stringify(policy)).toContain("steps.changes.outputs");
    expect(JSON.stringify(policy)).not.toContain("needs.classify.outputs");
  });

  it.each(protectedWorkflows)("runs the dependency-free bootstrap without re-enabling hooks in %s", (file, jobName) => {
    const steps = stepsOf(readWorkflow(file), jobName);
    expect(commands(steps[stepIndex(steps, workspaceScan)])).toContain("node ../.github/scripts/metered-api-scan.mjs");
    expectInstallHooksDisabled(steps);
  });

  it("keeps docs-only PRs in the source scan", () => {
    // The docs pointer guardrail runs under vitest on docs-only PRs, which
    // evaluates scanned config files, so the scan cannot hide behind the
    // site-only gate.
    expect(classifyPath("docs/overview.md")).toEqual({
      docs: true,
      site: false,
      admin: false,
      firebase: false,
    });
    stepIndex(stepsOf(ci, "policy"), workspaceScan);
  });

  it("classifies scanner, manifest, source, and nested lint-config changes", () => {
    expect(classifyPath("nested/.markdownlint-cli2.cjs")?.docs).toBe(true);
    expect(classifyPath("package.json")).toEqual({ docs: true, site: true, admin: true, firebase: true });
    expect(classifyPath(".github/scripts/metered-api-scan.mjs")).toEqual({
      docs: false,
      site: true,
      admin: false,
      firebase: false,
    });
    for (const path of [".github/cms-deploy-compatibility.json", ".github/scripts/cms-deploy-compatibility.mjs"]) {
      expect(classifyPath(path)).toEqual({ docs: false, site: true, admin: true, firebase: true });
    }
  });

  // A job that waits for a successful policy job runs after its source scan.
  function expectAfterPolicyScan(match: Match): void {
    stepIndex(stepsOf(ci, "policy"), workspaceScan);
    const [jobName] = Object.entries(ci.jobs).find(([, job]) => (job.steps ?? []).some(match.test)) ?? [];
    expect(jobName, `${match.label} missing`).toBeDefined();
    if (jobName === "policy") return expectOrdered(stepsOf(ci, "policy"), workspaceScan, match);
    const job = jobOf(ci, jobName!);
    expect([job.needs].flat()).toContain("policy");
    expect(job.if).toContain("needs.policy.result == 'success'");
  }

  it("runs the source scan before Markdown lint can load a local custom rule", () => {
    expectAfterPolicyScan(runs(/^npx --yes markdownlint-cli2@/m));
  });

  it("runs the offline link check before dependency READMEs enter its glob", () => {
    const linkCheck = runs(/lychee" --offline/);
    const [jobName] = Object.entries(ci.jobs).find(([, job]) => (job.steps ?? []).some(linkCheck.test)) ?? [];
    expect(jobName, `${linkCheck.label} missing`).toBeDefined();
    expectOrdered(stepsOf(ci, jobName!), linkCheck, runs(/^npm ci\b/m));
  });

  it("runs the source scan before the CI QA harness unit tests", () => {
    expectAfterPolicyScan(runs("python3 -m unittest discover -s qa -p 'test_*.py'"));
  });

  it("keeps the local scan shortcut dependency-free", () => {
    // Workflows invoke Node directly so npm cannot run a PR-added pre-script
    // before the scan. This package shortcut is for local checks after install.
    expect(packageJson.scripts?.["guardrails:source"]).toBe("node ../.github/scripts/metered-api-scan.mjs");
  });

  it("keeps the trusted bootstrap outside scan scope and built-in-only", () => {
    const imports = [...bootstrap.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1]);
    expect(imports).toEqual(["node:fs", "node:path", "node:url"]);
    expect(bootstrap).not.toContain("site/src/lib/metered-api-guardrail");
    expect(bootstrap).not.toMatch(/\bfetch\s*\(/);
    expect(bootstrap).not.toMatch(/\bimport\s*\(/);
    expect(bootstrap).not.toMatch(/\b(?:eval|Function)\s*\(/);
  });

  it("runs the source scan before the build in the local deploy verifier", () => {
    // The normal build uses the programmatic Astro path and creates Pagefind
    // after the meaning-search hook. Keep that shared path and both output gates.
    expect(packageJson.scripts?.["verify:deploy"]).toBe(
      "npm run guardrails:source && npm run build && npm run assert:public-contract && npm run guardrails",
    );
  });

  it("scans source before the build in the Workers Builds dashboard command", () => {
    const command = wrangler
      .split("// The dashboard build command must be:\n", 2)[1]
      ?.split("\n  //\n", 1)[0]
      .replace(/^\s*\/\/\s?/gm, "")
      .replace(/\s+/g, " ")
      .trim();

    expect(command).toBe(
      "cd site && npm ci --ignore-scripts && node ../.github/scripts/metered-api-scan.mjs && npm run build:workers",
    );
    expect(packageJson.scripts?.["build:workers"]).toBe(
      "npm run guardrails:source && npm run build:public-post-renderer -- --compile-only && npm run sync:launch-content && npm run sync:spotlight-news && npm run build && npm run build:public-post-renderer -- --copy-assets && npm run assert:public-contract && npm run guardrails",
    );
  });
});
