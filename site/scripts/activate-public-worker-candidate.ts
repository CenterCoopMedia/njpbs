import { CloudflareConfigurationError, cloudflareAccount } from "./cloudflare-account.mjs";
import { verifyDevPublicWorkerPrivate } from "../../scripts/lib/dev-private-worker.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import {
  assertPreparedPublicWorkerArtifact,
  MAX_PUBLICATION_RECEIPT_BYTES,
  publicPublicationReceiptMatchesPreparedArtifact,
  type PreparedPublicWorkerArtifact,
} from "../src/lib/public-worker-artifact.ts";
import { firebaseAdminRuntime } from "./firebase-admin-runtime.ts";
import { PUBLIC_WORKER_NAME, cloudflareApiUrl, publicWorkerTag, workerApiPath } from "./public-worker-cloudflare.ts";
import type { PublicationTarget } from "../../functions/lib/publication-target";
import { devCloudflareAccount } from "./dev-cloudflare-account.mjs";
import { parseCmsPublicationFirebaseServiceAccount } from "./cms-publication-credentials";
export { PUBLIC_WORKER_NAME, workerApiPath } from "./public-worker-cloudflare.ts";

const requireModule = createRequire(import.meta.url);
const { assertPublicationTarget, publicationTarget } = requireModule("../../functions/lib/publication-target.js") as
  typeof import("../../functions/lib/publication-target");
const { projectPublicDeploymentRestoreReceipt } = requireModule("../../functions/lib/public-deployment.js") as {
  projectPublicDeploymentRestoreReceipt(value: unknown): Record<string, unknown> };
const bootstrapOperatorModule = requireModule(
  "../../scripts/bootstrap-public-deployment.cjs",
) as {
  parseCloudflareToken(value: string): string;
};
const { verifyNoBuildPostPublicRoute } = requireModule("../../functions/lib/no-build-post-recovery.js") as {
  verifyNoBuildPostPublicRoute(input: { firestore: Firestore; candidate: PublicWorkerCandidate; target?: PublicationTarget;
    headers?: Record<string, string>; deadline?: AbortSignal }): Promise<void> };
type PublicationRuntime = { owner: "node-compute" | "cloudflare"; release: string };
const coordinatorModule = requireModule(
  "../../functions/lib/public-deployment-coordinator.js",
) as {
  acquirePublicDeploymentLease(input: {
    firestore: Firestore;
    buildBatchId: string;
    commitSha: string;
    runtime?: PublicationRuntime;
    target?: PublicationTarget;
  }): Promise<LeaseAcquisition>;
  recordPublicDeploymentLease(input: { firestore: Firestore; lease: PublicDeploymentLease }): Promise<"recorded" | "not-held">;
  claimPublicDeploymentWrite(input: { firestore: Firestore; lease: PublicDeploymentLease }): Promise<"claimed" | "sent" | "unrecorded" | "not-held">;
  releasePublicDeploymentWrite(input: { firestore: Firestore; lease: PublicDeploymentLease }): Promise<"released" | "not-held">;
  readPublicDeploymentWrite(input: { firestore: Firestore; lease: PublicDeploymentLease }): Promise<"unsent" | "sent" | "absent">;
};
const activationEvidenceModule = requireModule(
  "../../functions/lib/public-worker-activation.js",
) as {
  planPublicWorkerActivationEvidence(input: {
    lease: PublicDeploymentLease;
    candidate: PublicWorkerCandidate;
    deploymentStatus: unknown;
    deploymentSource?: "api" | "wrangler";
    target?: PublicationTarget;
  }): ActivationEvidence;
};
const { publicDeploymentCloudflareEvidenceDigest } = requireModule(
  "../../functions/lib/public-deployment-cloudflare.js",
) as {
  publicDeploymentCloudflareEvidenceDigest(evidence: ActivationEvidence, buildBatchId: string): string;
};
const outcomeStoreModule = requireModule(
  "../../functions/lib/public-deployment-outcome-store.js",
) as {
  PublicDeploymentTerminalEvidenceError: new (message: string) => Error;
  settlePublicDeploymentOutcome(input: {
    firestore: Firestore;
    lease: PublicDeploymentLease;
    evidence: ActivationEvidence;
    runtime?: PublicationRuntime;
    target?: PublicationTarget;
  }): Promise<ActivationResult>;
  recordPublisherSwitchIntent(input: { firestore: Firestore; buildBatchId: string; commitSha: string }): Promise<void>;
};

const { parseCloudflareToken } = bootstrapOperatorModule;
const { acquirePublicDeploymentLease, claimPublicDeploymentWrite, readPublicDeploymentWrite, recordPublicDeploymentLease,
  releasePublicDeploymentWrite } = coordinatorModule;
const { planPublicWorkerActivationEvidence } = activationEvidenceModule;
const { settlePublicDeploymentOutcome, PublicDeploymentTerminalEvidenceError, recordPublisherSwitchIntent } = outcomeStoreModule;

const UPLOAD_ONLY_DEPLOY_COMMAND = "npx wrangler versions upload --config workers/wrangler.jsonc";
export const PUBLICATION_PROBE_ORIGIN = "https://njpbs.org";
// The probe must attest the real public root served by the exact active Worker.
export const PUBLICATION_PROBE_PATH = "/_publication.json";
export const PUBLICATION_ORIGIN_HEADER = "x-njpbs-publication-origin";
export const PUBLICATION_ORIGIN_VALUE = PUBLIC_WORKER_NAME;
const CLOUDFLARE_TOKEN = /^[A-Za-z0-9_-]{20,80}$/;
const CLOUDFLARE_UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_CLOUDFLARE_RESPONSE_BYTES = 2 * 1024 * 1024;

interface PublicDeploymentLease {
  schemaVersion: 1;
  buildBatchId: string;
  generation: number;
  commitSha: string;
  leaseToken: string;
  leaseAcquiredAt: unknown;
  predecessorGeneration: number;
  predecessorDeploymentId: string | null;
  predecessorCommitSha: string | null;
}

interface PublicWorkerCandidate {
  buildBatchId: string;
  generation: number;
  commitSha: string;
  workerVersionId: string;
  artifactDigest: string;
  artifactReceiptDigest: string;
  publicationReceiptDigest: string;
  mediaManifestDigest: string;
  artifactFileCount: number;
  artifactBytes: number;
  [field: string]: unknown;
}

type LeaseAcquisition =
  | {
      outcome: "acquired";
      idempotent: boolean;
      lease: PublicDeploymentLease;
      candidate: PublicWorkerCandidate;
    }
  | {
      outcome: "busy" | "superseded";
      idempotent: boolean;
      [field: string]: unknown;
    };

type ActivationEvidence =
  | { action: "reconcile" }
  | {
      action: "activate";
      buildBatchId: string;
      deploymentId: string;
      versionId: string;
      commitSha: string;
    };

interface ActivationResult {
  outcome: "deployed" | "reconciling" | "busy" | "superseded" | "failed";
  idempotent: boolean;
  receipt?: Record<string, unknown>;
  [field: string]: unknown;
}

interface CloudflareRequest {
  url: string;
  method: "GET" | "POST";
  token: string;
  body?: unknown;
}

type RequestJson = (request: CloudflareRequest) => Promise<unknown>;
export type PublicationAccess = { clientId: string; clientSecret: string };
type RequestPublication = (url: string, access?: PublicationAccess) => Promise<string>;
type AcquireLease = (input: {
  runtime?: PublicationRuntime;
  target?: PublicationTarget;
  firestore: Firestore;
  buildBatchId: string;
  commitSha: string;
}) => Promise<LeaseAcquisition>;
type SettleOutcome = (input: {
  runtime?: PublicationRuntime;
  target?: PublicationTarget;
  firestore: Firestore;
  lease: PublicDeploymentLease;
  evidence: ActivationEvidence;
}) => Promise<ActivationResult>;

export class PublicWorkerActivationOperatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicWorkerActivationOperatorError";
  }
}

function operatorError(message: string): never {
  throw new PublicWorkerActivationOperatorError(message);
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function exactArray(value: unknown, expected: string[]): boolean {
  return Array.isArray(value) &&
    value.length === expected.length &&
    value.every((entry, index) => entry === expected[index]);
}

/** Production keeps its fixed Worker; a development target names only its own. */
export function publicWorkerTarget(target?: PublicationTarget): PublicationTarget {
  return target === undefined ? publicationTarget("production") : assertPublicationTarget(target);
}

export function assertPublicWorkerIdentity(response: unknown, target?: PublicationTarget): string {
  const { workerName } = publicWorkerTarget(target);
  const workerTag = publicWorkerTag();
  if (
    !plainObject(response) ||
    response.success !== true ||
    !Array.isArray(response.result)
  ) {
    operatorError("The Cloudflare Worker list response is invalid");
  }
  const matches = response.result.filter(
    (worker) =>
      plainObject(worker) &&
      worker.id === workerName &&
      worker.tag === workerTag,
  );
  if (matches.length !== 1) {
    operatorError("The Cloudflare Worker identity is invalid");
  }
  return workerTag;
}

export function assertUploadOnlyProductionTrigger(
  response: unknown,
  expectedWorkerTag: string,
): string {
  if (
    expectedWorkerTag !== publicWorkerTag() ||
    !plainObject(response) ||
    response.success !== true ||
    !Array.isArray(response.result) ||
    response.result.length !== 1
  ) {
    operatorError("The Cloudflare production trigger is not upload-only");
  }
  const trigger = response.result[0];
  if (
    !plainObject(trigger) ||
    typeof trigger.trigger_uuid !== "string" ||
    !CLOUDFLARE_UUID.test(trigger.trigger_uuid) ||
    trigger.external_script_id !== expectedWorkerTag ||
    trigger.deploy_command !== UPLOAD_ONLY_DEPLOY_COMMAND ||
    trigger.root_directory !== "/" ||
    !exactArray(trigger.branch_includes, ["production"]) ||
    !exactArray(trigger.branch_excludes, [])
  ) {
    operatorError("The Cloudflare production trigger is not upload-only");
  }
  return trigger.trigger_uuid;
}

/** The dev Worker has no Workers Builds trigger; any trigger could deploy it
 * outside the lease, so development activation refuses one. */
export function assertPublicWorkerTriggers(response: unknown, expectedWorkerTag: string, target?: PublicationTarget): void {
  if (publicWorkerTarget(target).environment === "production") {
    assertUploadOnlyProductionTrigger(response, expectedWorkerTag);
    return;
  }
  if (expectedWorkerTag !== publicWorkerTag() || !plainObject(response) || response.success !== true ||
      !Array.isArray(response.result) || response.result.length !== 0) {
    operatorError("The Cloudflare development Worker has a build trigger");
  }
}

/** Development reads its Access-protected origin; production never sends Access credentials. */
export function publicationReadAccess(target: PublicationTarget, access?: PublicationAccess): PublicationAccess | undefined {
  if (publicWorkerTarget(target).environment === "production") {
    if (access !== undefined) operatorError("Production publication reads refuse Access credentials");
    return undefined;
  }
  if (!access?.clientId?.trim() || !access.clientSecret?.trim()) operatorError("Development publication reads require Access credentials");
  return access;
}

export function publicationReadHeaders(access?: PublicationAccess): Record<string, string> {
  return access ? { "cf-access-client-id": access.clientId, "cf-access-client-secret": access.clientSecret } : {};
}

/** A dev route or custom domain would serve a new version outside the staff gateway. */
export async function assertDevelopmentWorkerPrivate(target: PublicationTarget, requestJson: RequestJson, token: string): Promise<void> {
  if (publicWorkerTarget(target).environment !== "development") return;
  await verifyDevPublicWorkerPrivate(async (pathname: string) => {
    const response = await requestJson({ url: cloudflareApiUrl(pathname), method: "GET", token });
    if (!plainObject(response) || response.success !== true) operatorError("The Cloudflare API response is invalid");
    return response.result;
  }, undefined, cloudflareAccount());
}

export function assertProductionWorkerSubdomainDisabled(
  response: unknown,
): void {
  if (
    !plainObject(response) ||
    response.success !== true ||
    !plainObject(response.result) ||
    response.result.enabled !== false ||
    response.result.previews_enabled !== false
  ) {
    operatorError("The production Worker subdomain is not disabled");
  }
}

function responseSucceeded(response: unknown): boolean {
  return plainObject(response) && response.success === true;
}

export function activeDeployment(response: unknown): unknown {
  if (
    !plainObject(response) ||
    response.success !== true ||
    !plainObject(response.result) ||
    !Array.isArray(response.result.deployments) ||
    response.result.deployments.length < 1
  ) {
    return {};
  }
  return response.result.deployments[0];
}

function candidateMatchesPrepared(
  candidate: PublicWorkerCandidate,
  prepared: PreparedPublicWorkerArtifact,
): boolean {
  return candidate.buildBatchId === prepared.buildBatchId &&
    candidate.generation === prepared.generation &&
    candidate.commitSha === prepared.commitSha &&
    candidate.artifactDigest === prepared.artifactDigest &&
    candidate.artifactReceiptDigest === prepared.artifactReceiptDigest &&
    candidate.publicationReceiptDigest === prepared.publicationReceiptDigest &&
    candidate.mediaManifestDigest === prepared.mediaManifestDigest &&
    candidate.artifactFileCount === prepared.artifactFileCount &&
    candidate.artifactBytes === prepared.artifactBytes;
}

/** The request got no answer: whether it took effect is unknown. */
export class UnansweredRequestError extends Error {}
/** The provider refused the request at its rate limit: it took no effect. */
export class RefusedRequestError extends UnansweredRequestError {}

/** No read outlives its deadline: one still unanswered then is inconclusive
 * and is never asked again. Its caller keeps the lease reconciling and names
 * the rerun command (#1030). */
export class DeadlineReachedError extends Error {}

const ASK_AGAIN_MS = 1_000;
const LONGEST_ATTEMPT_MS = 30 * 60_000;
/** A read's deadline when no run set one. */
export const READ_DEADLINE_MS = 10 * 60_000;
// The release runner sets one deadline for every read below it, including
// injected and future callers of the read helpers.
const runDeadline = new AsyncLocalStorage<number>();
export const withReadDeadline = <T>(deadline: number, work: () => Promise<T>): Promise<T> => runDeadline.run(deadline, work);
const readDeadline = (): number => runDeadline.getStore() ?? Date.now() + READ_DEADLINE_MS;
/** One operation shares one deadline: the run's, or a new one. */
export const withinRunDeadline = <T>(work: () => Promise<T>): Promise<T> => withReadDeadline(readDeadline(), work);
/** Aborts at the deadline, for reads that take a signal. */
export const readDeadlineSignal = (): AbortSignal => AbortSignal.timeout(Math.max(0, readDeadline() - Date.now()));

// Only a lost or late answer is asked again. Every other fetch error (a refused
// redirect, an invalid header) repeats forever, and its message can carry a
// header value, so only the error name and provider code are kept.
function unansweredReason(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const cause = error.cause instanceof Error ? error.cause as Error & { code?: unknown } : undefined;
  if (error.name === "TimeoutError" || error.name === "AbortError") return error.name;
  if (error.name !== "TypeError" || !["fetch failed", "terminated"].includes(error.message) ||
      cause?.message === "unexpected redirect") return null;
  return `${error.message} (${typeof cause?.code === "string" ? cause.code : cause?.name ?? "no code"})`;
}

async function answered<T>(label: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PublicWorkerActivationOperatorError || error instanceof UnansweredRequestError) throw error;
    const reason = unansweredReason(error);
    if (reason) throw new UnansweredRequestError(`${label} did not complete: ${reason}`);
    operatorError(`${label} did not complete`);
  }
}

// A read ends on its answer or its deadline. Each repeat gets twice the time,
// so a slow answer is waited for and every unanswered attempt is named in the log.
async function readUntilAnswered<T>(firstAttemptMs: number, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = readDeadline();
  for (let attempt = 0; ; attempt += 1) {
    const left = deadline - Date.now();
    if (left <= 0) throw new DeadlineReachedError(`No answer after ${attempt} attempts before the read deadline`);
    try {
      return await read(AbortSignal.timeout(Math.min(firstAttemptMs * 2 ** attempt, LONGEST_ATTEMPT_MS, left)));
    } catch (error) {
      if (!(error instanceof UnansweredRequestError)) throw error;
      reportActivationFault(`asking again after attempt ${attempt + 1}`, error);
      await new Promise(resolve => setTimeout(resolve, Math.min(ASK_AGAIN_MS, Math.max(0, deadline - Date.now()))));
    }
  }
}

/** A read is asked again until Cloudflare answers or its deadline passes. A
 * write is sent once and waits for its answer up to the deadline; its caller
 * reads the resulting state. */
export async function requestCloudflareJson(
  request: CloudflareRequest,
): Promise<unknown> {
  const attempt = (signal: AbortSignal) => sendCloudflareRequest(request, signal);
  if (request.method === "GET") return readUntilAnswered(15_000, attempt);
  const left = readDeadline() - Date.now();
  if (left <= 0) throw new DeadlineReachedError("The write was not sent: its deadline passed");
  return attempt(AbortSignal.timeout(Math.min(LONGEST_ATTEMPT_MS, left)));
}

async function sendCloudflareRequest(request: CloudflareRequest, signal: AbortSignal): Promise<unknown> {
  const label = `The Cloudflare API request ${request.method} ${new URL(request.url).pathname.replace(/^.*\/accounts\/[^/]+/, "")}`;
  const text = await answered(label, async () => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${request.token}`,
        ...(request.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      body: request.body === undefined
        ? undefined
        : JSON.stringify(request.body),
      redirect: "error",
      signal,
    });
    if (response.status === 429 || response.status >= 500) {
      const Unanswered = response.status === 429 ? RefusedRequestError : UnansweredRequestError;
      throw new Unanswered(`${label} did not complete: HTTP ${response.status}`);
    }
    if (!response.ok) {
      operatorError(`The Cloudflare API returned HTTP ${response.status}`);
    }
    return response.text();
  });
  if (Buffer.byteLength(text, "utf8") > MAX_CLOUDFLARE_RESPONSE_BYTES) {
    operatorError("The Cloudflare API response was too large");
  }
  try {
    return JSON.parse(text);
  } catch {
    operatorError("The Cloudflare API response was not JSON");
  }
}

// The receipt origin selects its Worker identity; every other origin keeps production's.
function publicationOriginValue(url: string): string {
  const development = publicationTarget("development");
  return new URL(url).origin === development.origin ? development.workerName : PUBLICATION_ORIGIN_VALUE;
}

export async function requestPublicPublicationReceipt(
  url: string,
  access?: PublicationAccess,
): Promise<string> {
  const label = "The public publication receipt request";
  const body = await readUntilAnswered(10_000, signal => answered(label, async () => {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-cache",
        ...(access ? { "CF-Access-Client-Id": access.clientId, "CF-Access-Client-Secret": access.clientSecret } : {}),
      },
      redirect: "error",
      signal,
    });
    if (
      !response.ok ||
      response.headers.get(PUBLICATION_ORIGIN_HEADER) !==
        publicationOriginValue(url) ||
      !response.headers.get("content-type")?.toLowerCase().startsWith(
        "application/json",
      )
    ) {
      operatorError(`The public publication receipt response is invalid (HTTP ${response.status})`);
    }
    return response.text();
  }));
  if (Buffer.byteLength(body, "utf8") > MAX_PUBLICATION_RECEIPT_BYTES) {
    operatorError("The public publication receipt response is invalid");
  }
  return body;
}

async function settleWithFallback({
  firestore,
  lease,
  evidence,
  settleOutcomeFn,
}: {
  firestore: Firestore;
  lease: PublicDeploymentLease;
  evidence: ActivationEvidence;
  settleOutcomeFn: SettleOutcome;
}): Promise<ActivationResult> {
  try {
    return await settleOutcomeFn({ firestore, lease, evidence });
  } catch (error) {
    if (error instanceof PublicDeploymentTerminalEvidenceError) throw error;
    if (evidence.action === "reconcile") {
      operatorError("The public deployment reconciliation was not persisted");
    }
    try {
      const fallback = await settleOutcomeFn({
        firestore,
        lease,
        evidence: { action: "reconcile" },
      });
      // A competing owner may have settled while the first request failed.
      // A terminal success must still match the caller's original evidence.
      if (fallback.outcome === "deployed" &&
        fallback.receipt?.cloudflareEvidenceDigest !== publicDeploymentCloudflareEvidenceDigest(evidence, lease.buildBatchId)) {
        throw new PublicDeploymentTerminalEvidenceError("The public deployment terminal receipt is invalid");
      }
      return fallback;
    } catch {
      operatorError(
        "The active public deployment outcome is ambiguous; reconciliation is required",
      );
    }
  }
}

/** Every read and the write in one activation share one deadline (#1030). */
export function runPublicWorkerActivationOperator(
  input: Parameters<typeof activateOnce>[0],
): Promise<ActivationResult> {
  return withinRunDeadline(() => activateOnce(input));
}

async function activateOnce({
  firestore,
  cloudflareApiToken,
  preparedArtifact,
  runtime,
  requestJson = requestCloudflareJson,
  requestPublication = requestPublicPublicationReceipt,
  acquireLeaseFn = acquirePublicDeploymentLease,
  settleOutcomeFn = settlePublicDeploymentOutcome,
  recordLeaseFn = recordPublicDeploymentLease,
  claimWriteFn = claimPublicDeploymentWrite,
  writeRecordedFn = readPublicDeploymentWrite,
  releaseWriteFn = releasePublicDeploymentWrite,
  target,
  publicationAccess,
  switchPublisher = false,
}: {
  firestore: Firestore;
  cloudflareApiToken: string;
  preparedArtifact: unknown;
  runtime?: PublicationRuntime;
  target?: PublicationTarget;
  publicationAccess?: PublicationAccess;
  /** The release runner: whoever settles this lease moves the publisher control to NEW with the pointer. */
  switchPublisher?: boolean;
  requestJson?: RequestJson;
  requestPublication?: RequestPublication;
  acquireLeaseFn?: AcquireLease;
  settleOutcomeFn?: SettleOutcome;
  recordLeaseFn?: typeof recordPublicDeploymentLease;
  claimWriteFn?: typeof claimPublicDeploymentWrite;
  writeRecordedFn?: typeof readPublicDeploymentWrite;
  releaseWriteFn?: typeof releasePublicDeploymentWrite;
}): Promise<ActivationResult> {
  if (
    !firestore ||
    !CLOUDFLARE_TOKEN.test(cloudflareApiToken) ||
    typeof requestJson !== "function" ||
    typeof requestPublication !== "function" ||
    typeof acquireLeaseFn !== "function" ||
    typeof settleOutcomeFn !== "function"
  ) {
    operatorError("The public Worker activation operator input is invalid");
  }
  publicWorkerTag();
  const selected = publicWorkerTarget(target);
  const access = target ? publicationReadAccess(selected, publicationAccess) : undefined;
  const owned = { ...(runtime ? { runtime } : {}), ...(target ? { target: selected } : {}) };
  const prepared = assertPreparedPublicWorkerArtifact(preparedArtifact);

  const settleOwned: SettleOutcome = input => settleOutcomeFn({ ...input, ...owned });
  const workerResponse = await requestJson({
    url: workerApiPath("/workers/scripts"),
    method: "GET",
    token: cloudflareApiToken,
  });
  const workerTag = assertPublicWorkerIdentity(workerResponse, selected);
  const triggerResponse = await requestJson({
    url: workerApiPath(`/builds/workers/${workerTag}/triggers`),
    method: "GET",
    token: cloudflareApiToken,
  });
  assertPublicWorkerTriggers(triggerResponse, workerTag, selected);
  await assertDevelopmentWorkerPrivate(selected, requestJson, cloudflareApiToken);

  // Before the lease: a failed write leaves nothing held. An intent for a
  // batch that is already terminal is never read.
  if (switchPublisher) {
    await recordPublisherSwitchIntent({ firestore, buildBatchId: prepared.buildBatchId, commitSha: prepared.commitSha });
  }
  const acquisition = await acquireLeaseFn({
    firestore,
    buildBatchId: prepared.buildBatchId,
    commitSha: prepared.commitSha,
    ...owned,
  });
  if (acquisition.outcome !== "acquired") return acquisition;
  const { lease, candidate } = acquisition;
  if (!candidateMatchesPrepared(candidate, prepared)) {
    return settleWithFallback({
      firestore,
      lease,
      evidence: { action: "reconcile" },
      settleOutcomeFn: settleOwned,
    });
  }

  const deploymentsUrl = workerApiPath(`/workers/scripts/${selected.workerName}/deployments`);
  const readDeployments = async (): Promise<unknown> => {
    try {
      return await requestJson({ url: deploymentsUrl, method: "GET", token: cloudflareApiToken });
    } catch (error) {
      reportActivationFault("deployment list", error);
      return {};
    }
  };
  // A reconciliation may have settled this lease while this attempt waited. A
  // write after that would put an older version back.
  const leaseStillHeld = async (): Promise<boolean> => {
    try {
      const held = await acquireLeaseFn({ firestore, buildBatchId: prepared.buildBatchId, commitSha: prepared.commitSha, ...owned });
      return held.outcome === "acquired" && isDeepStrictEqual(held.lease, lease);
    } catch (error) {
      reportActivationFault("lease before the deployment write", error);
      return false;
    }
  };

  // Cloudflare takes no expected version with a deployment, so a lease sends
  // one write, recorded {sent: false} when the lease is taken and {sent: true}
  // before the write is sent. A held lease still unsent was never written:
  // this attempt sends it. A sent one, one with no record (older code or the
  // development publication path) or another lease's is only read: its write
  // can still land, also after a later release (#1020).
  if (!acquisition.idempotent) {
    // A stop between the lease and this record leaves no record, so the lease
    // is only read, as on main (accepted residual, #1055).
    try {
      await recordLeaseFn({ firestore, lease });
    } catch (error) {
      reportActivationFault("deployment write record", error);
    }
  }
  const recorded = acquisition.idempotent ? await writeRecordedFn({ firestore, lease }) : "unsent";
  let claimed = false;
  const claimWrite = async (): Promise<boolean> => {
    if (!await leaseStillHeld()) return false;
    if (claimed) return true;
    try {
      claimed = await claimWriteFn({ firestore, lease }) === "claimed";
    } catch (error) {
      reportActivationFault("deployment write record", error);
    }
    return claimed;
  };
  let deploymentResponse: unknown;
  if (recorded !== "unsent") deploymentResponse = await readDeployments();
  else {
    try {
      const preDeployTriggerResponse = await requestJson({
        url: workerApiPath(`/builds/workers/${workerTag}/triggers`),
        method: "GET",
        token: cloudflareApiToken,
      });
      assertPublicWorkerTriggers(preDeployTriggerResponse, workerTag, selected);
      const subdomainResponse = await requestJson({
        url: workerApiPath(
          `/workers/scripts/${selected.workerName}/subdomain`,
        ),
        method: "POST",
        token: cloudflareApiToken,
        body: { enabled: false, previews_enabled: false },
      });
      assertProductionWorkerSubdomainDisabled(subdomainResponse);
      await assertDevelopmentWorkerPrivate(selected, requestJson, cloudflareApiToken);
    } catch (error) {
      reportActivationFault("before the deployment write", error);
      return settleWithFallback({
        firestore,
        lease,
        evidence: { action: "reconcile" },
        settleOutcomeFn: settleOwned,
      });
    }
    let sentOnce = false;
    for (let refused = true; refused;) {
      refused = false;
      if (!await claimWrite()) {
        reportActivationFault("deployment write", new Error("The lease is no longer held or its write is recorded; nothing was written"));
        return settleWithFallback({ firestore, lease, evidence: { action: "reconcile" }, settleOutcomeFn: settleOwned });
      }
      try {
        const writeResponse = await requestJson({
          url: deploymentsUrl,
          method: "POST",
          token: cloudflareApiToken,
          body: {
            strategy: "percentage",
            versions: [{
              version_id: candidate.workerVersionId,
              percentage: 100,
            }],
          },
        });
        if (!responseSucceeded(writeResponse)) {
          operatorError("The Cloudflare deployment response is invalid");
        }
      } catch (error) {
        // The response is ambiguous. The authoritative active-deployment read
        // below decides whether the exact version is live or must reconcile.
        // Only a refused write is sent again, until the deadline: a lost one
        // can still take effect, also after a later release. When every
        // attempt was refused or never sent, nothing can land later, so the
        // record returns to unsent for the next run (#1030).
        reportActivationFault("deployment write", error);
        const unsent = error instanceof RefusedRequestError || error instanceof DeadlineReachedError;
        sentOnce ||= !unsent;
        refused = error instanceof RefusedRequestError && Date.now() < readDeadline();
        if (refused) await new Promise(resolve => setTimeout(resolve, ASK_AGAIN_MS));
        else if (unsent && !sentOnce) {
          // A record left sent keeps the lease reconciling until a person acts,
          // so a failed release is asked again a few times.
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            try {
              await releaseWriteFn({ firestore, lease });
              break;
            } catch (released) {
              reportActivationFault(`deployment write release, attempt ${attempt} of 3`, released);
              if (attempt < 3) await new Promise(resolve => setTimeout(resolve, ASK_AGAIN_MS));
            }
          }
        }
      }
    }
    deploymentResponse = await readDeployments();
  }

  let evidence = planPublicWorkerActivationEvidence({
    lease,
    candidate,
    deploymentStatus: activeDeployment(deploymentResponse),
    deploymentSource: "api",
    ...(target ? { target: selected } : {}),
  });

  if (evidence.action === "activate") {
    const probe = new URL(PUBLICATION_PROBE_PATH, selected.origin);
    probe.searchParams.set("candidate", prepared.buildBatchId);
    probe.searchParams.set("version", candidate.workerVersionId);
    try {
      const body = await (access ? requestPublication(probe.toString(), access) : requestPublication(probe.toString()));
      if (!publicPublicationReceiptMatchesPreparedArtifact(body, prepared)) {
        reportActivationFault("public receipt", new Error("The public publication receipt names another artifact"));
        evidence = { action: "reconcile" };
      } else {
        await verifyNoBuildPostPublicRoute({ firestore, candidate, deadline: readDeadlineSignal(),
          ...(target ? { target: selected, headers: publicationReadHeaders(access) } : {}) });
      }
    } catch (error) {
      reportActivationFault("public readback", error);
      evidence = { action: "reconcile" };
    }
  }

  if (evidence.action === "activate") {
    try {
      const finalTriggerResponse = await requestJson({
        url: workerApiPath(`/builds/workers/${workerTag}/triggers`),
        method: "GET",
        token: cloudflareApiToken,
      });
      assertPublicWorkerTriggers(finalTriggerResponse, workerTag, selected);
      await assertDevelopmentWorkerPrivate(selected, requestJson, cloudflareApiToken);
    } catch (error) {
      reportActivationFault("after the readback", error);
      evidence = { action: "reconcile" };
    }
  }

  return settleWithFallback({
    firestore,
    lease,
    evidence,
    settleOutcomeFn: settleOwned,
  });
}

/** The operator settles a fault as "reconcile"; this names it in the log. */
export function reportActivationFault(step: string, error: unknown): void {
  console.error(JSON.stringify({ event: "public_activation_fault", step, message: error instanceof Error ? error.message : "unknown" }));
}

export function projectActivationOperatorResult(
  value: unknown,
): Record<string, unknown> {
  if (
    !plainObject(value) ||
    !["deployed", "reconciling", "busy", "superseded", "failed"].includes(
      String(value.outcome),
    ) ||
    typeof value.idempotent !== "boolean"
  ) {
    operatorError("The public Worker activation result is invalid");
  }
  const projected: Record<string, unknown> = {
    outcome: value.outcome,
    idempotent: value.idempotent,
  };
  if (plainObject(value.receipt)) {
    for (const field of [
      "buildBatchId",
      "generation",
      "commitSha",
      "deploymentId",
      "versionId",
    ]) {
      if (value.receipt[field] !== undefined) {
        projected[field] = value.receipt[field];
      }
    }
    if (value.receipt.restoredPredecessor !== undefined) {
      projected.restoredPredecessor = projectPublicDeploymentRestoreReceipt(value.receipt.restoredPredecessor);
    }
  }
  return projected;
}

export function parseApplyArguments(args: string[]): { preparedArtifactPath: string; cloudflare: boolean } |
  { buildBatchId: string; predecessorBuildBatchId: string } {
  if (args.length === 3 && args[0] === "--restore-predecessor" &&
      /^[A-Za-z0-9._:-]{1,128}$/.test(args[1]) && /^[A-Za-z0-9._:-]{1,128}$/.test(args[2]) &&
      ![args[1], args[2]].some(value => value === "." || value === ".." || /^__.*__$/.test(value))) {
    return { buildBatchId: args[1], predecessorBuildBatchId: args[2] };
  }
  if (
    ![2, 3].includes(args.length) ||
    args[0] !== "--apply" ||
    !path.isAbsolute(args[1]) ||
    args.length === 3 && args[2] !== "--cloudflare"
  ) {
    operatorError(
      "Usage: activate:public-worker-candidate --apply <absolute-prepared-artifact-path> [--cloudflare] or --restore-predecessor <leased-build-batch-id> <predecessor-build-batch-id>",
    );
  }
  return { preparedArtifactPath: args[1], cloudflare: args.length === 3 };
}

async function readPreparedArtifact(inputPath: string): Promise<unknown> {
  let body: string;
  try {
    body = await readFile(inputPath, "utf8");
  } catch {
    operatorError("The prepared public Worker artifact is missing");
  }
  if (Buffer.byteLength(body, "utf8") > MAX_PUBLICATION_RECEIPT_BYTES) {
    operatorError("The prepared public Worker artifact is invalid");
  }
  try {
    return JSON.parse(body);
  } catch {
    operatorError("The prepared public Worker artifact is invalid");
  }
}

function controlledErrorMessage(error: unknown): string {
  if (error instanceof PublicWorkerActivationOperatorError || error instanceof CloudflareConfigurationError) {
    return error.message;
  }
  return "The operation failed; no unverified activation was settled";
}

export function assertProductionFirestoreRouting(
  environment: NodeJS.ProcessEnv,
): void {
  if (Object.hasOwn(environment, "FIRESTORE_EMULATOR_HOST")) {
    operatorError("The Firestore emulator route is not allowed");
  }
}

export const RUNNER_RECONCILE_INTERVAL_MS = 30_000;
type JournalJob = { queueId: string | null; commitSha: string | null; createdAt: string | null };
const journalJob = (result: ActivationResult): JournalJob | null =>
  plainObject(result.journal) ? result.journal as JournalJob : null;
export const RUNNER_RECONCILE_BOUND_MS = 10 * 60_000;

/** The release runner owns its lease until it settles: no publisher can
 * reconcile it before the control names NEW (#1013). Each activation
 * retries this batch's own held lease and never writes the deployment
 * twice. A busy lease belongs to another batch; the runner never settles it.
 * The bound covers the whole run: every read in it shares one deadline, so
 * the run ends by the bound with its last lease state, or the last attempt's
 * error when that attempt failed, and the rerun command (#1030). */
export async function runRunnerActivation({ activate, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now, intervalMs = RUNNER_RECONCILE_INTERVAL_MS, boundMs = RUNNER_RECONCILE_BOUND_MS,
  log = line => process.stderr.write(`${line}\n`) }: {
  activate: () => Promise<ActivationResult>;
  sleep?: (ms: number) => Promise<unknown>; now?: () => number; intervalMs?: number; boundMs?: number;
  log?: (line: string) => void;
}): Promise<ActivationResult> {
  const deadline = now() + boundMs;
  const attempt = () => withReadDeadline(deadline, activate);
  let result = await attempt();
  let failed: unknown;
  // A lease refused while the publisher's journal holds a release job is
  // asked again; that job ends on its own (#1047).
  const waiting = () => result.outcome === "reconciling" || result.outcome === "busy" && journalJob(result) !== null;
  while (waiting() && now() + intervalMs <= deadline) {
    const job = journalJob(result);
    if (job) {
      const created = Date.parse(job.createdAt ?? "");
      log(`The lease waits: the publisher's journal holds job ${job.queueId ?? "?"} of ${job.commitSha ?? "?"}` +
        (Number.isFinite(created) ? `, ${Math.round((now() - created) / 1000)} s old` : ""));
    }
    await sleep(intervalMs);
    try {
      result = await attempt();
      failed = undefined;
    } catch (error) {
      // A failed attempt may have changed the lease; only the bound ends the wait.
      reportActivationFault("runner re-run", error);
      failed = error;
    }
  }
  if (failed !== undefined) throw failed;
  return result;
}

/** The runner names the target as for a prepared release; unset is production. */
export function activationTarget(environment: NodeJS.ProcessEnv): PublicationTarget {
  try {
    const target = publicationTarget(environment.CMS_DEPLOYMENT_ENVIRONMENT ?? "production");
    if (target.environment === "development") devCloudflareAccount(environment);
    return target;
  } catch (error) {
    operatorError(error instanceof Error ? error.message : "The activation target is invalid");
  }
}

/** Development reads its private origin with one Access service token, given as JSON on its own descriptor. */
export function parsePublicationAccess(raw: string): PublicationAccess {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { operatorError("The development Access credential is invalid"); }
  if (!plainObject(value) || Object.keys(value).length !== 2 || typeof value.clientId !== "string" ||
      typeof value.clientSecret !== "string") operatorError("The development Access credential is invalid");
  return { clientId: value.clientId, clientSecret: value.clientSecret };
}

function reportActivation(result: { outcome: string; receipt?: Record<string, unknown>; journal?: unknown }, runner: boolean, args: string[]): void {
  process.stdout.write(`${JSON.stringify(projectActivationOperatorResult(result))}\n`);
  if (runner && (result.outcome === "reconciling" || result.outcome === "busy")) {
    const job = plainObject(result.journal) ? result.journal as JournalJob : null;
    process.stderr.write((job ? `Nothing was leased: the publisher's journal still holds job ${job.queueId ?? "?"} of ${job.commitSha ?? "?"}. `
      : `The public deployment lease is still ${result.outcome}. `) +
      `Run the same command again: activate-public-worker-candidate.sh ${args.join(" ")}\n`);
  }
  if (result.outcome !== "deployed" && !(result.outcome === "failed" && result.receipt?.restoredPredecessor)) process.exitCode = 2;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  let app: App | undefined;
  try {
    assertProductionFirestoreRouting(process.env);
    const input = parseApplyArguments(args);
    const target = activationTarget(process.env);
    if (target.environment === "development" && !("preparedArtifactPath" in input)) {
      operatorError("Predecessor restore supports only production");
    }
    const cloudflareApiToken = parseCloudflareToken(readFileSync(3, "utf8"));
    // The account must belong to the target project.
    const serviceAccount = parseCmsPublicationFirebaseServiceAccount(readFileSync(4, "utf8"), target.projectId);
    const publicationAccess = target.environment === "development"
      ? parsePublicationAccess(readFileSync(5, "utf8")) : undefined;
    const preparedArtifact = "preparedArtifactPath" in input ? await readPreparedArtifact(input.preparedArtifactPath) : undefined;
    app = firebaseAdminRuntime.initializeApp(
      {
        credential: firebaseAdminRuntime.cert(serviceAccount),
        projectId: target.projectId,
      },
      "public-worker-activation-operator",
    );
    const firestore = firebaseAdminRuntime.getFirestore(app);
    // Shared release records treat an absent target as production.
    const scoped = target.environment === "development" ? { target, publicationAccess } : {};
    const runtime = "preparedArtifactPath" in input && input.cloudflare
      ? { owner: "cloudflare" as const, release: assertPreparedPublicWorkerArtifact(preparedArtifact).commitSha } : undefined;
    const activate = () => runPublicWorkerActivationOperator({ firestore, cloudflareApiToken, preparedArtifact, ...scoped,
      ...(runtime ? { switchPublisher: true, runtime } : {}) });
    const result = !("preparedArtifactPath" in input) ? await (await import("./reconcile-public-worker-deployment")).restorePublicWorkerPredecessor({
      firestore, cloudflareApiToken, ...input,
    }) : runtime ? await runRunnerActivation({ activate }) : await activate();
    reportActivation(result, runtime !== undefined, args);
  } catch (error) {
    process.stderr.write(`Activation refused: ${controlledErrorMessage(error)}\n`);
    if (args.includes("--cloudflare")) {
      process.stderr.write(`Run the same command again: activate-public-worker-candidate.sh ${args.join(" ")}\n`);
    }
    process.exitCode = 1;
  } finally {
    if (app) {
      try {
        await firebaseAdminRuntime.deleteApp(app);
      } catch {
        process.exitCode = 1;
      }
    }
  }
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  void main();
}
