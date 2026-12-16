/**
 * Review jobs and activation for built plugin versions (docs/cms/plugins.md, "Build, fetch and pin").
 * Boardwalk issues one job per build record; only the configured review identity answers it, one time.
 */
import { PluginError } from "./plugins.ts";
// Functions compiles each contract file into its own bundle, so callers catch the class this file throws.
export { PluginError };

/** A review that has not answered in two days is stale; intake issues a new job for the version. */
export const PLUGIN_REVIEW_JOB_MS = 48 * 60 * 60 * 1000;
export const PLUGIN_REVIEW_VERDICTS = ["pass", "fail"] as const;
/**
 * Who wrote a plugin's code, chosen at install. The fleet review picks a reviewer from another provider;
 * "unknown" gets one review from each.
 */
export const PLUGIN_AUTHOR_PROVIDERS = ["claude", "openai", "unknown"] as const;
export type PluginAuthorProvider = (typeof PLUGIN_AUTHOR_PROVIDERS)[number];

export interface PluginReviewJob {
  id: string;
  plugin: string;
  baseCommit: string;
  commit: string;
  digest: string;
  /** The GitHub Actions run of the intake build, so the fleet can match a finished run to its job. */
  runId: string;
  /** The install's author choice when intake built the candidate; a later reinstall does not change it. */
  authorProvider: PluginAuthorProvider;
  createdAt: string;
  expiresAt: string;
  state: "open" | "closed";
  verdict?: (typeof PLUGIN_REVIEW_VERDICTS)[number];
}
export interface PluginReviewResult {
  jobId: string;
  plugin: string;
  baseCommit: string;
  commit: string;
  digest: string;
  verdict: (typeof PLUGIN_REVIEW_VERDICTS)[number];
  blockingFindings: number;
}
/** The parts of a version record that decide activation. */
export interface PluginVersionState {
  checksPassed: boolean;
  accessIncrease: string[];
  reviewVerdict?: (typeof PLUGIN_REVIEW_VERDICTS)[number];
}
export interface PluginInstallState {
  enabled: boolean;
  requireVersionApproval: boolean;
}
export type PluginActivation = { activate: true } | { activate: false; reason: string };

const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const JOB_ID = /^[A-Za-z0-9_-]{20,64}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RUN_ID = /^[1-9][0-9]{0,19}$/;

function fail(path: string, message: string): never {
  throw new PluginError(`${path}: ${message}`);
}

export function newPluginReviewJob(
  input: {
    id: string;
    plugin: string;
    baseCommit: string;
    commit: string;
    digest: string;
    runId: string;
    authorProvider: PluginAuthorProvider;
  },
  now: Date,
): PluginReviewJob {
  if (!JOB_ID.test(input.id)) fail("id", "Use a random job id of 20 to 64 characters.");
  if (!RUN_ID.test(input.runId)) fail("runId", "Use the GitHub Actions run ID.");
  if (!PLUGIN_AUTHOR_PROVIDERS.includes(input.authorProvider)) fail("authorProvider", "Use claude, openai or unknown.");
  if (!COMMIT.test(input.baseCommit) || !COMMIT.test(input.commit))
    fail("commit", "Use full 40-character commit SHAs.");
  if (!DIGEST.test(input.digest)) fail("digest", "Use a SHA-256 hex digest.");
  return {
    ...input,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PLUGIN_REVIEW_JOB_MS).toISOString(),
    state: "open",
  };
}

/** The review result request body. */
export function validatePluginReviewResult(value: unknown): asserts value is PluginReviewResult {
  const keys = ["jobId", "plugin", "baseCommit", "commit", "digest", "verdict", "blockingFindings"];
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("result", "Use an object.");
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) fail(`result.${unknown}`, "Unknown field.");
  const result = value as Record<string, unknown>;
  if (typeof result.jobId !== "string" || !JOB_ID.test(result.jobId)) fail("jobId", "Use the job id.");
  if (typeof result.plugin !== "string" || !SLUG.test(result.plugin)) fail("plugin", "Use the plugin id.");
  for (const key of ["baseCommit", "commit"])
    if (typeof result[key] !== "string" || !COMMIT.test(result[key] as string)) fail(key, "Use a full commit SHA.");
  if (typeof result.digest !== "string" || !DIGEST.test(result.digest))
    fail("digest", "Use the archive SHA-256 digest.");
  if (!PLUGIN_REVIEW_VERDICTS.includes(result.verdict as never)) fail("verdict", "Use pass or fail.");
  if (!Number.isSafeInteger(result.blockingFindings) || (result.blockingFindings as number) < 0)
    fail("blockingFindings", "Use a count.");
  if (result.verdict === "pass" && result.blockingFindings !== 0) fail("verdict", "A pass has no blocking finding.");
}

/** Closes an open job with the result, or refuses it. The caller writes the returned job in the same transaction it read. */
export function acceptPluginReviewResult(job: PluginReviewJob, result: PluginReviewResult, now: Date): PluginReviewJob {
  if (job.id !== result.jobId) fail("jobId", "The result names another job.");
  if (job.state !== "open") fail("jobId", "This job already has a result.");
  if (now.getTime() >= Date.parse(job.expiresAt)) fail("jobId", "This job has expired.");
  for (const key of ["plugin", "baseCommit", "commit", "digest"] as const) {
    if (job[key] !== result[key]) fail(key, "The result does not match the job.");
  }
  return { ...job, state: "closed", verdict: result.verdict };
}

/** Whether a version activates on its own, or the reason it waits. */
export function pluginActivation(version: PluginVersionState, install: PluginInstallState): PluginActivation {
  if (!install.enabled) return { activate: false, reason: "The plugin is off." };
  if (!version.checksPassed) return { activate: false, reason: "A build check failed." };
  if (version.reviewVerdict === undefined) return { activate: false, reason: "Waiting for review." };
  if (version.reviewVerdict !== "pass") return { activate: false, reason: "The code review found a blocking problem." };
  if (version.accessIncrease.length)
    return { activate: false, reason: `Waits for an admin: ${version.accessIncrease.join(", ")}.` };
  if (install.requireVersionApproval)
    return { activate: false, reason: "Waits for an admin: each version needs approval." };
  return { activate: true };
}

/**
 * Whether an admin may activate a version by hand. The admin decides the access increase and the
 * per-version switch; the plugin being on, the build checks and a passing review still apply.
 */
export function manualPluginActivation(
  version: PluginVersionState,
  install: Pick<PluginInstallState, "enabled">,
): PluginActivation {
  return pluginActivation(
    { ...version, accessIncrease: [] },
    { enabled: install.enabled, requireVersionApproval: false },
  );
}
