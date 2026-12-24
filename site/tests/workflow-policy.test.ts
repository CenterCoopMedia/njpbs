// @vitest-environment node
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const astroConfig = read("../astro.config.mjs");
const previewWorkflow = read("../../.github/workflows/preview.yml");
const ciWorkflow = read("../../.github/workflows/ci.yml");
const sitePackage = read("../package.json");
const functionManifest = read("../../functions/index.js");
const deploymentBootstrap = read("../../functions/lib/public-deployment-bootstrap.js");
const deploymentBootstrapOperator = read("../../scripts/bootstrap-public-deployment.cjs");
const deploymentCoordinator = read("../../functions/lib/public-deployment-coordinator.js");
const deploymentCloudflareEvidence = read("../../functions/lib/public-deployment-cloudflare.js");
const workerActivationEvidence = read("../../functions/lib/public-worker-activation.js");
const workerActivationOperator = read("../scripts/activate-public-worker-candidate.ts");
const publicMediaLifecycleActivation = read("../../functions/lib/public-media-lifecycle-activation.js");
const publicMediaLifecycleActivationOperator = read("../scripts/activate-public-media-lifecycle.ts");
const workerDeploymentReconciler = read("../scripts/reconcile-public-worker-deployment.ts");
const workerDeploymentReconciliationOwner = read("../scripts/public-worker-deployment-reconciliation-owner.ts");
const publicWorker = read("../../workers/src/public-worker.ts");
const deploymentOutcomeStore = read("../../functions/lib/public-deployment-outcome-store.js");
const cmsPublicDeploymentWriteback = read("../../functions/lib/cms-public-deployment-writeback.js");
const cmsPreviewSerializer = read("../../functions/lib/cms-preview-serializer.js");
const firestoreIndexes = read("../../firestore.indexes.json");

function workflowJob(source: string, name: string): string {
  const normalized = source.replace(/\r\n/g, "\n");
  const jobsStart = normalized.indexOf("\njobs:\n");
  if (jobsStart === -1) return "";
  const jobsSection = normalized.slice(jobsStart + "\njobs:\n".length);
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = new RegExp(`^  (["']?)${escapedName}\\1\\s*:`, "m").exec(jobsSection);
  if (!header || header.index === undefined) return "";
  const start = header.index;
  const nextLine = jobsSection.indexOf("\n", start);
  const afterStart = nextLine === -1 ? jobsSection.length : nextLine + 1;
  const nextJobOffset = jobsSection.slice(afterStart).search(/^  (["']?)[\w-]+\1\s*:/m);
  return nextJobOffset === -1 ? jobsSection.slice(start) : jobsSection.slice(start, afterStart + nextJobOffset);
}

function workflowPushPaths(source: string): string[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const pathsStart = lines.indexOf("    paths:");
  if (pathsStart === -1) return [];

  const paths: string[] = [];
  for (const line of lines.slice(pathsStart + 1)) {
    if (!line.startsWith("      ")) break;
    const match = /^\s{6}-\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    paths.push(match[1].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, "$1$2"));
  }
  return paths;
}

function workflowJobNames(source: string): string[] {
  const normalized = source.replace(/\r\n/g, "\n");
  const jobsStart = normalized.indexOf("\njobs:\n");
  expect(jobsStart, "jobs block missing").toBeGreaterThanOrEqual(0);
  return Array.from(
    normalized.slice(jobsStart + "\njobs:\n".length).matchAll(/^  (["']?)([\w-]+)\1\s*:/gm),
    (match) => match[2],
  );
}

function expectOrdered(workflow: string, first: string | RegExp, second: string): void {
  const firstIndex = typeof first === "string" ? workflow.indexOf(first) : workflow.search(first);
  const secondIndex = workflow.indexOf(second);
  expect(firstIndex, `${first} missing`).toBeGreaterThanOrEqual(0);
  expect(secondIndex, `${second} missing`).toBeGreaterThanOrEqual(0);
  expect(firstIndex, `${first} must come before ${second}`).toBeLessThan(secondIndex);
}

describe("production deploy authority", () => {
  it("allows only the configured owner to start or re-run a full-stack CMS deployment", () => {
    const cmsDeployWorkflow = read("../../.github/workflows/cms-deploy.yml");
    expect(cmsDeployWorkflow).toContain("workflow_dispatch:");
    expect(cmsDeployWorkflow).not.toContain("repository_dispatch:");
    const jobNames = workflowJobNames(cmsDeployWorkflow);
    expect(jobNames).not.toHaveLength(0);
    for (const jobName of jobNames) {
      expect(workflowJob(cmsDeployWorkflow, jobName)).toContain(
        "(vars.CMS_DEPLOY_OWNER != '' && github.triggering_actor == vars.CMS_DEPLOY_OWNER) && github.ref == 'refs/heads/main'",
      );
    }
  });

  it("discovers alternative top-level job spellings instead of skipping them", () => {
    const synthetic = [
      "name: synthetic",
      "jobs:",
      "  commented: # still a job",
      "    if: github.triggering_actor == 'fixture-owner'",
      "  inline: {}",
      '  "quoted":',
      "    if: github.triggering_actor == 'fixture-owner'",
      "  spaced :",
      "    if: github.triggering_actor == 'fixture-owner'",
      "",
    ].join("\n");
    expect(workflowJobNames(synthetic)).toEqual(["commented", "inline", "quoted", "spaced"]);
    expect(workflowJob(synthetic, "quoted")).toContain("triggering_actor");
    expect(workflowJob(synthetic, "spaced")).toContain("triggering_actor");
  });
});

describe("internal route gate", () => {
  it("injects the route only when the internal surface gate is open", () => {
    expect(astroConfig).toContain("internalSurfaceRoutesEnabled(process.env)");
  });
});

describe("public deployment reservation", () => {
  it("records the inert one-time bootstrap without claiming live settlement", () => {
    expect(functionManifest).not.toContain("public-deployment-bootstrap");
    expect(deploymentBootstrap).not.toMatch(/fetch\s*\(|process\.env|defineSecret/);
    expect(deploymentBootstrapOperator).toContain("readFileSync(3");
    expect(deploymentBootstrapOperator).toContain("readFileSync(4");
    const environmentReads = [...deploymentBootstrapOperator.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map(
      (match) => match[1],
    );
    expect([...new Set(environmentReads)].sort()).toEqual(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_PUBLIC_WORKER_TAG"]);
    expect(deploymentBootstrapOperator).not.toMatch(/process\.env\s*\[/);
  });

  it("records the inert exclusive lease and newest-eligible contract", () => {
    expect(functionManifest).not.toContain("exports.acquirePublicDeploymentLease");
    expect(deploymentCoordinator).not.toContain("leaseExpiresAt");
    expect(deploymentCoordinator).not.toMatch(/cloudflare|fetch\s*\(/i);
  });

  it("records the Cloudflare deployment evidence contract", () => {
    expect(functionManifest).not.toContain("public-deployment-cloudflare");
    expect(deploymentCloudflareEvidence).not.toMatch(
      /fetch\s*\(|process\.env|defineSecret|firebase-admin|runTransaction/,
    );
  });

  it("records the serialized direct-deployment activation operator", () => {
    expect(workerActivationEvidence).not.toMatch(/fetch\s*\(|process\.env|defineSecret|firebase-admin|runTransaction/);
    expect(publicWorker).toContain('const PUBLICATION_PROBE_PATH = "/_publication.json"');
    expect(functionManifest).not.toContain("public-worker-activation");
    expect(sitePackage).toContain("activate:public-worker-candidate");
    expect(existsSync(new URL("../scripts/activate-public-worker-candidate.ts", import.meta.url))).toBe(true);
    expect(workerActivationOperator).toContain(
      'const UPLOAD_ONLY_DEPLOY_COMMAND = "npx wrangler versions upload --config workers/wrangler.jsonc"',
    );
    expect(workerActivationOperator).toContain("assertProductionFirestoreRouting(process.env)");
    expect(workerActivationOperator).toContain("readFileSync(3");
    expect(workerActivationOperator).toContain("readFileSync(4");
    expect(workerActivationOperator).not.toContain("process.env.CLOUDFLARE");
    expect(workerActivationOperator).not.toContain("process.env.GOOGLE");
  });

  it("records the guarded public media lifecycle activation", () => {
    expect(sitePackage).toContain("activate:public-media-lifecycle");
    expect(publicMediaLifecycleActivation).toContain("mediaLifecycleReady: true");
    expect(publicMediaLifecycleActivationOperator).toContain("assertFullApexWorkerRoute(routesResponse)");
    expect(functionManifest).not.toContain("public-media-lifecycle-activation");
  });

  it("records the Firestore outcome settlement boundary", () => {
    expect(functionManifest).not.toContain("public-deployment-outcome-store");
    expect(deploymentOutcomeStore).not.toMatch(/fetch\s*\(|process\.env|defineSecret|onCall|onRequest/);
  });

  it("records exact Cloudflare queue writeback", () => {
    expect(functionManifest).not.toContain("cms-public-deployment-writeback");
    expect(cmsPublicDeploymentWriteback).not.toMatch(/fetch\s*\(|process\.env|defineSecret|onCall|onRequest/);
  });

  it("records retained serializer claims", () => {
    expect(firestoreIndexes).toContain('"fieldPath": "serializerClaim.serializerId"');
    expect(firestoreIndexes).toContain('"fieldPath": "transport"');
  });

  it("records the durable preview serializer claim and listener", () => {
    expect(functionManifest).not.toContain("cms-preview-serializer");
    expect(cmsPreviewSerializer).not.toMatch(/fetch\s*\(|process\.env|defineSecret|onCall|onRequest/);
  });

  it("records the direct-deployment reconciliation core", () => {
    expect(workerDeploymentReconciler).toContain("reconcilePublicWorkerDeployment");
    expect(workerDeploymentReconciler).not.toMatch(/process\.argv|function main|defineSecret|onSchedule|setInterval/);
  });

  it("records the event-driven reconciliation owner", () => {
    expect(workerDeploymentReconciliationOwner).toContain("PUBLIC_DEPLOYMENT_RECONCILIATION_RETRY_DELAYS_MS");
    expect(workerDeploymentReconciliationOwner).toContain("waitForIdleAfter");
    expect(workerDeploymentReconciliationOwner).not.toMatch(
      /process\.argv|function main|defineSecret|onSchedule|setInterval/,
    );
  });
});

describe("workflow gate", () => {
  it("gates the four diff-selected consumers with fail-closed exact-diff classification", () => {
    expect(ciWorkflow).toMatch(
      /name:\s*Set fail-closed defaults[\s\S]*?docs=true\\nsite=true\\nadmin=true\\nfirebase=true/,
    );
    expect(ciWorkflow).toContain("fetch-depth: 0");
    const { jobs } = parse(ciWorkflow);
    const classifier = jobs.policy.steps.find((step: { id?: string }) => step.id === "changes");
    const baseExpression = classifier.env.BASE_SHA.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    for (const [eventName, event, expectedBase] of [
      ["pull_request", { pull_request: { base: { sha: "pr-base" } } }, "pr-base"],
      ["merge_group", { merge_group: { base_sha: "queue-base", head_sha: "queue-head" } }, "queue-base"],
      ["push", { before: "push-base" }, "push-base"],
    ] as const) {
      expect(
        runInNewContext(baseExpression, {
          github: { event_name: eventName, event, sha: "event-head" },
        }),
        `${eventName} must classify from its exact event base`,
      ).toBe(expectedBase);
    }
    expect(ciWorkflow).toContain(
      "TRUSTED_SHA: ${{ (github.event_name == 'merge_group' && github.event.merge_group.base_sha) || github.event.pull_request.base.sha || (github.event_name == 'push' && github.sha) || format('origin/{0}', github.event.repository.default_branch) }}",
    );
    expect(ciWorkflow).toContain("HEAD_REF: ${{ github.sha }}");
    expect(ciWorkflow).toContain('git show "$TRUSTED_SHA:.github/scripts/ci-classifier.mjs"');
    expect(ciWorkflow).toContain('node "$RUNNER_TEMP/ci-classifier.mjs" classify');
    const consumers = ["docs", "site", "admin", "firebase"];
    for (const name of consumers) {
      expect(jobs[name].needs).toEqual(["policy"]);
      expect(jobs[name].if).toContain(
        `needs.policy.outputs.classifier_result != 'success' || needs.policy.outputs.${name} != 'false'`,
      );
    }
    expect(jobs.ci.needs).toEqual(["policy", ...consumers, "code-health"]);
    expect(jobs.ci.name).toBe("ci");
  });

  it("keeps the docs pointer guardrail wired and ordered", () => {
    expectOrdered(ciWorkflow, "name: Install docs gate dependencies", "name: Docs pointer and vault guardrails");
    expect(ciWorkflow).toContain("run: npm run guardrails:docs");
    expect(ciWorkflow).toContain(
      "needs.policy.outputs.classifier_result != 'success' || needs.policy.outputs.docs != 'false'",
    );
  });

  it("every workflow that builds the site watches the shared content core", () => {
    const siteBuilders: [string, string][] = [["preview.yml", previewWorkflow]];
    for (const [name, workflow] of siteBuilders) {
      expect(workflow, `${name} builds the site, so it must rebuild on a packages/ change`).toContain(
        '- "packages/**"',
      );
    }
  });

  it("opts PR preview artifacts into internal surfaces from ci", () => {
    expect(ciWorkflow).toMatch(/name:\s*Build PR preview artifact[\s\S]*?env:\s*[\s\S]*?INTERNAL_SURFACES:\s*"1"/);
    expect(ciWorkflow).toContain("name: site-preview-${{ github.sha }}");
    expect(ciWorkflow).toContain("retention-days: 7");
    expect(ciWorkflow).toContain("if-no-files-found: error");
    expect(previewWorkflow).not.toMatch(/^\s*pull_request:/m);
  });

  it("keeps shared Admin preview inputs in the preview artifact workflow", () => {
    expect(workflowPushPaths(previewWorkflow)).toEqual(
      expect.arrayContaining([
        "admin/dev-preview/**",
        "admin/src/routes/PoliticsResourceRoute.*",
        "admin/src/routes/ElectionsPanel.*",
        "admin/src/routes/ShellContext.tsx",
        "admin/src/lib/politics-resource.ts",
        "admin/src/lib/election-directory.ts",
        "admin/src/lib/guide-preview-source.ts",
        "admin/src/styles.css",
        "admin/src/design-system/**",
      ]),
    );
  });

  it("keeps the full CI build on the public artifact contract", () => {
    expect(ciWorkflow).toMatch(
      // The launch switch for /share/ is the only setting the full build may add.
      /name:\s*Full build\s+working-directory:\s*site\s+(?:env:\s+PUBLIC_SHARE_PAGE:[^\n]*\s+)?run:\s*npm run build/,
    );
  });
});

describe("CMS deploy surface", () => {
  it("writes explicit account-email values without admission lists", () => {
    const table = JSON.parse(read("../../config/functions-configuration.json"));
    for (const key of ["CMS_STAFF_EMAIL_FROM", "CMS_STAFF_EMAIL_REPLY_TO"]) {
      expect(table.parameters[key].input).toBe(key);
      expect(table.inputs[key].variable).toBe(key);
    }
    expect(table.parameters).not.toHaveProperty("BOOTSTRAP_SUPER_ADMINS");
    expect(table.inputs.CMS_STAFF_EMAIL_ADMIN_ORIGIN.default).toBe("https://admin.njpbs.org");
    const cmsDeployWorkflow = read("../../.github/workflows/cms-deploy.yml");
    expect(cmsDeployWorkflow).toContain("CMS_DEPLOYMENT_VARIABLES_JSON: ${{ toJSON(vars) }}");
    expect(cmsDeployWorkflow).not.toContain("STAFF_EMAIL_DOMAINS");
    expect(cmsDeployWorkflow).not.toContain("STAFF_EMAIL_ALLOWLIST");
    expect(cmsDeployWorkflow).not.toContain('if [ -n "${BOOTSTRAP_SUPER_ADMINS:-}" ]');
  });
});
