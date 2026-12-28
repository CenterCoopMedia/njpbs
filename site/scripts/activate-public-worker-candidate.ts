import { CloudflareConfigurationError, cloudflareAccount } from "./cloudflare-account.mjs";
import { verifyDevPublicWorkerPrivate } from "../../scripts/lib/dev-private-worker.mjs";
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
import { settleRefusedDeployment } from "./deployment-lease-hold.ts";
import { checkReleasePosts, readReleasePostRecord, writeReleasePostRecord } from "./release-post-check";
import { parseCmsPublicationFirebaseServiceAccount } from "./cms-publication-credentials";
export { PUBLIC_WORKER_NAME, workerApiPath } from "./public-worker-cloudflare.ts";

const requireModule = createRequire(import.meta.url);
const { assertPublicationTarget, publicationTarget } = requireModule(
  "../../functions/lib/publication-target.js",
) as typeof import("../../functions/lib/publication-target");
const { projectPublicDeploymentRestoreReceipt } = requireModule("../../functions/lib/public-deployment.js") as {
  projectPublicDeploymentRestoreReceipt(value: unknown): Record<string, unknown>;
};
const bootstrapOperatorModule = requireModule("../../scripts/bootstrap-public-deployment.cjs") as {
  parseCloudflareToken(value: string): string;
};
const { verifyNoBuildPostPublicRoute } = requireModule("../../functions/lib/no-build-post-recovery.js") as {
  verifyNoBuildPostPublicRoute(input: {
    firestore: Firestore;
    candidate: PublicWorkerCandidate;
    target?: PublicationTarget;
    headers?: Record<string, string>;
    knownFailures?: ReadonlyMap<string, string>;
  }): Promise<FailedPost[]>;
};
/** A Post that the public site does not show on the new release. */
export type FailedPost = { postId: string; slug: string; reason: string; withdrawnServed?: true };
type PublicationRuntime = { owner: "node-compute" | "cloudflare"; release: string };
const coordinatorModule = requireModule("../../functions/lib/public-deployment-coordinator.js") as {
  acquirePublicDeploymentLease(input: {
    firestore: Firestore;
    buildBatchId: string;
    commitSha: string;
    runtime?: PublicationRuntime;
    target?: PublicationTarget;
  }): Promise<LeaseAcquisition>;
  claimPublicDeploymentWrite(input: {
    firestore: Firestore;
    lease: PublicDeploymentLease;
  }): Promise<"claimed" | "sent" | "unrecorded" | "not-held">;
  readPublicDeploymentWrite(input: {
    firestore: Firestore;
    lease: PublicDeploymentLease;
  }): Promise<"unsent" | "sent" | "absent">;
};
const activationEvidenceModule = requireModule("../../functions/lib/public-worker-activation.js") as {
  planPublicWorkerActivationEvidence(input: {
    lease: PublicDeploymentLease;
    candidate: PublicWorkerCandidate;
    deploymentStatus: unknown;
    deploymentSource?: "api" | "wrangler";
    target?: PublicationTarget;
  }): ActivationEvidence;
};
const {
  publicDeploymentCloudflareEvidenceDigest,
  checkPublicDeploymentRefusal,
  publicDeploymentRefusalEvidence,
  PublicDeploymentRefusal,
} = requireModule("../../functions/lib/public-deployment-cloudflare.js") as {
  publicDeploymentCloudflareEvidenceDigest(evidence: ActivationEvidence, buildBatchId: string): string;
  checkPublicDeploymentRefusal(input: { url: string; method: string; status: number; body: unknown }): void;
  publicDeploymentRefusalEvidence(buildBatchId: string): ActivationEvidence;
  PublicDeploymentRefusal: new (message: string) => Error;
};
const outcomeStoreModule = requireModule("../../functions/lib/public-deployment-outcome-store.js") as {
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
const { acquirePublicDeploymentLease, claimPublicDeploymentWrite, readPublicDeploymentWrite } = coordinatorModule;
const { planPublicWorkerActivationEvidence } = activationEvidenceModule;
const { settlePublicDeploymentOutcome, PublicDeploymentTerminalEvidenceError, recordPublisherSwitchIntent } =
  outcomeStoreModule;

const UPLOAD_ONLY_DEPLOY_COMMAND = "npx wrangler versions upload --config workers/wrangler.jsonc";
export const PUBLICATION_PROBE_ORIGIN = "https://njpbs.org";
// The probe must attest the real public root served by the exact active Worker.
export const PUBLICATION_PROBE_PATH = "/_publication.json";
export const PUBLICATION_ORIGIN_HEADER = "x-njpbs-publication-origin";
export const PUBLICATION_ORIGIN_VALUE = PUBLIC_WORKER_NAME;
const CLOUDFLARE_TOKEN = /^[A-Za-z0-9_-]{20,80}$/;
const CLOUDFLARE_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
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
      supersededReconciling?: { buildBatchId: string; generation: number; commitSha: string; reconcilingAt: string };
    }
  | {
      outcome: "busy" | "superseded";
      idempotent: boolean;
      [field: string]: unknown;
    };

type ActivationEvidence =
  | { action: "reconcile" }
  | { action: "terminal-failure"; buildBatchId: string; outcome: "fail"; deploymentRefused: true }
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
  reconcilingWrite?: "sent" | "unknown";
  failedPosts?: FailedPost[];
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
  return (
    Array.isArray(value) && value.length === expected.length && value.every((entry, index) => entry === expected[index])
  );
}

/** Production keeps its fixed Worker; a development target names only its own. */
export function publicWorkerTarget(target?: PublicationTarget): PublicationTarget {
  return target === undefined ? publicationTarget("production") : assertPublicationTarget(target);
}

export function assertPublicWorkerIdentity(response: unknown, target?: PublicationTarget): string {
  const { workerName } = publicWorkerTarget(target);
  const workerTag = publicWorkerTag();
  if (!plainObject(response) || response.success !== true || !Array.isArray(response.result)) {
    operatorError("The Cloudflare Worker list response is invalid");
  }
  const matches = response.result.filter(
    (worker) => plainObject(worker) && worker.id === workerName && worker.tag === workerTag,
  );
  if (matches.length !== 1) {
    operatorError("The Cloudflare Worker identity is invalid");
  }
  return workerTag;
}

export function assertUploadOnlyProductionTrigger(response: unknown, expectedWorkerTag: string): string {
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
export function assertPublicWorkerTriggers(
  response: unknown,
  expectedWorkerTag: string,
  target?: PublicationTarget,
): void {
  if (publicWorkerTarget(target).environment === "production") {
    assertUploadOnlyProductionTrigger(response, expectedWorkerTag);
    return;
  }
  if (
    expectedWorkerTag !== publicWorkerTag() ||
    !plainObject(response) ||
    response.success !== true ||
    !Array.isArray(response.result) ||
    response.result.length !== 0
  ) {
    operatorError("The Cloudflare development Worker has a build trigger");
  }
}

/** Development reads its Access-protected origin; production never sends Access credentials. */
export function publicationReadAccess(
  target: PublicationTarget,
  access?: PublicationAccess,
): PublicationAccess | undefined {
  if (publicWorkerTarget(target).environment === "production") {
    if (access !== undefined) operatorError("Production publication reads refuse Access credentials");
    return undefined;
  }
  if (!access?.clientId?.trim() || !access.clientSecret?.trim())
    operatorError("Development publication reads require Access credentials");
  return access;
}

export function publicationReadHeaders(access?: PublicationAccess): Record<string, string> {
  return access ? { "cf-access-client-id": access.clientId, "cf-access-client-secret": access.clientSecret } : {};
}

/** A dev route or custom domain would serve a new version outside the staff gateway. */
export async function assertDevelopmentWorkerPrivate(
  target: PublicationTarget,
  requestJson: RequestJson,
  token: string,
): Promise<void> {
  if (publicWorkerTarget(target).environment !== "development") return;
  await verifyDevPublicWorkerPrivate(
    async (pathname: string) => {
      const response = await requestJson({ url: cloudflareApiUrl(pathname), method: "GET", token });
      if (!plainObject(response) || response.success !== true) operatorError("The Cloudflare API response is invalid");
      return response.result;
    },
    undefined,
    cloudflareAccount(),
  );
}

export function assertProductionWorkerSubdomainDisabled(response: unknown): void {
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

function candidateMatchesPrepared(candidate: PublicWorkerCandidate, prepared: PreparedPublicWorkerArtifact): boolean {
  return (
    candidate.buildBatchId === prepared.buildBatchId &&
    candidate.generation === prepared.generation &&
    candidate.commitSha === prepared.commitSha &&
    candidate.artifactDigest === prepared.artifactDigest &&
    candidate.artifactReceiptDigest === prepared.artifactReceiptDigest &&
    candidate.publicationReceiptDigest === prepared.publicationReceiptDigest &&
    candidate.mediaManifestDigest === prepared.mediaManifestDigest &&
    candidate.artifactFileCount === prepared.artifactFileCount &&
    candidate.artifactBytes === prepared.artifactBytes
  );
}

/** The request got no answer: whether it took effect is unknown. */
export class UnansweredRequestError extends Error {}
/** The provider refused the request at its rate limit: it took no effect. */
export class RefusedRequestError extends UnansweredRequestError {}

// A pause before a lost or refused request is asked again, so a rate-limited
// API is not asked in a tight loop. It decides nothing.
const ASK_AGAIN_MS = 1_000;

// Only a lost or late answer is asked again. Every other fetch error (a refused
// redirect, an invalid header) repeats forever, and its message can carry a
// header value, so only the error name and provider code are kept.
function unansweredReason(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const cause = error.cause instanceof Error ? (error.cause as Error & { code?: unknown }) : undefined;
  if (error.name === "TimeoutError" || error.name === "AbortError") return error.name;
  if (
    error.name !== "TypeError" ||
    !["fetch failed", "terminated"].includes(error.message) ||
    cause?.message === "unexpected redirect"
  )
    return null;
  return `${error.message} (${typeof cause?.code === "string" ? cause.code : (cause?.name ?? "no code")})`;
}

async function answered<T>(label: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (
      error instanceof PublicWorkerActivationOperatorError ||
      error instanceof UnansweredRequestError ||
      error instanceof PublicDeploymentRefusal
    )
      throw error;
    const reason = unansweredReason(error);
    if (reason) throw new UnansweredRequestError(`${label} did not complete: ${reason}`);
    operatorError(`${label} did not complete`);
  }
}

// A read ends on its answer; no clock ends it (#1030). A request lost during a
// version switch is asked again after firstAttemptMs (#670); later attempts wait
// as long as Node's fetch keeps a silent socket open (undici's 300 s header and
// body timeouts) and are then asked again. Each unanswered attempt
// is named in the log, so a stalled run shows what it waits for. The lease
// keeps its state (#1072 owns its next step).
async function readUntilAnswered<T>(firstAttemptMs: number, read: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read(attempt === 0 ? AbortSignal.timeout(firstAttemptMs) : undefined);
    } catch (error) {
      if (!(error instanceof UnansweredRequestError)) throw error;
      reportActivationFault(`asking again after attempt ${attempt + 1}`, error);
      await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    }
  }
}

/** A read is asked again until Cloudflare answers. A write is sent once and
 * waits for its answer; its caller reads the resulting state. */
export async function requestCloudflareJson(request: CloudflareRequest): Promise<unknown> {
  const attempt = (signal?: AbortSignal) => sendCloudflareRequest(request, signal);
  return request.method === "GET" ? readUntilAnswered(15_000, attempt) : attempt();
}

async function sendCloudflareRequest(request: CloudflareRequest, signal?: AbortSignal): Promise<unknown> {
  const label = `The Cloudflare API request ${request.method} ${new URL(request.url).pathname.replace(/^.*\/accounts\/[^/]+/, "")}`;
  const text = await answered(label, async () => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${request.token}`,
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      redirect: "error",
      signal,
    });
    if (response.status === 429 || response.status >= 500) {
      const Unanswered = response.status === 429 ? RefusedRequestError : UnansweredRequestError;
      throw new Unanswered(`${label} did not complete: HTTP ${response.status}`);
    }
    if (!response.ok) {
      if (request.method === "POST" && [400, 401, 403].includes(response.status)) {
        const body: unknown = await response.json().catch(() => null);
        checkPublicDeploymentRefusal({ url: request.url, method: request.method, status: response.status, body });
      }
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

export async function requestPublicPublicationReceipt(url: string, access?: PublicationAccess): Promise<string> {
  const label = "The public publication receipt request";
  const body = await readUntilAnswered(10_000, (signal) =>
    answered(label, async () => {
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
        response.headers.get(PUBLICATION_ORIGIN_HEADER) !== publicationOriginValue(url) ||
        !response.headers.get("content-type")?.toLowerCase().startsWith("application/json")
      ) {
        operatorError(`The public publication receipt response is invalid (HTTP ${response.status})`);
      }
      return response.text();
    }),
  );
  if (Buffer.byteLength(body, "utf8") > MAX_PUBLICATION_RECEIPT_BYTES) {
    operatorError("The public publication receipt response is invalid");
  }
  return body;
}

/** Right after the switch an edge can still run the replaced Worker, and the CMS refuses the receipt probe of that
 * Worker. This waits while the static receipt of the answering Worker names the replaced release. Every other
 * answer, also an error, ends the wait, and the probe judges it. The receipt names a generation, so this also holds
 * for a release that builds the live commit again, which the renderer check of the Post readback cannot see. */
export async function waitForReplacedWorker(
  lease: { predecessorGeneration: number },
  origin: string,
  readReceipt: (url: string) => Promise<string>,
): Promise<void> {
  const url = `${origin}${PUBLICATION_PROBE_PATH}?cms-context=code`;
  const replacedAnswers = async () => {
    try {
      return JSON.parse(await readReceipt(url)).generation === lease.predecessorGeneration;
    } catch {
      return false;
    }
  };
  const report = (state: string) =>
    console.error(
      JSON.stringify({
        event: "public_worker_switch_wait",
        state,
        replacedGeneration: lease.predecessorGeneration,
        waitedMs: Date.now() - started,
      }),
    );
  const started = Date.now();
  if (!(await replacedAnswers())) return;
  report("started");
  do await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
  while (await replacedAnswers());
  report("ended");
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
    const settle = () => settleOutcomeFn({ firestore, lease, evidence });
    if (evidence.action !== "terminal-failure") return await settle();
    return await settleRefusedDeployment(settle, {
      onFault: (error) => reportActivationFault("settle the refusal", error),
      isFinal: (error) => error instanceof PublicDeploymentTerminalEvidenceError,
    });
  } catch (error) {
    reportActivationFault("settle", error);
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
      if (
        fallback.outcome === "deployed" &&
        fallback.receipt?.cloudflareEvidenceDigest !==
          publicDeploymentCloudflareEvidenceDigest(evidence, lease.buildBatchId)
      ) {
        throw new PublicDeploymentTerminalEvidenceError("The public deployment terminal receipt is invalid");
      }
      return fallback;
    } catch {
      operatorError("The active public deployment outcome is ambiguous; reconciliation is required");
    }
  }
}

/** A lease that superseded a reconciling lease names it in the result (#1072). */
export async function runPublicWorkerActivationOperator(
  input: Parameters<typeof activateOnce>[0],
): Promise<ActivationResult> {
  const acquire = input.acquireLeaseFn ?? acquirePublicDeploymentLease;
  let supersededReconciling: unknown;
  const acquireLeaseFn: AcquireLease = async (request) => {
    const acquisition = await acquire(request);
    if (acquisition.outcome === "acquired" && acquisition.supersededReconciling !== undefined) {
      supersededReconciling = acquisition.supersededReconciling;
      console.error(
        JSON.stringify({
          event: "public_deployment_reconciling_superseded",
          supersededBy: request.buildBatchId,
          ...(acquisition.supersededReconciling as object),
        }),
      );
    }
    return acquisition;
  };
  const result = await activateOnce({ ...input, acquireLeaseFn });
  return supersededReconciling === undefined ? result : { ...result, supersededReconciling };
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
  claimWriteFn = claimPublicDeploymentWrite,
  writeRecordedFn = readPublicDeploymentWrite,
  target,
  publicationAccess,
  switchPublisher = false,
  knownFailures,
}: {
  firestore: Firestore;
  cloudflareApiToken: string;
  preparedArtifact: unknown;
  runtime?: PublicationRuntime;
  target?: PublicationTarget;
  publicationAccess?: PublicationAccess;
  /** The release runner: whoever settles this lease moves the publisher control to NEW with the pointer. */
  switchPublisher?: boolean;
  /** Posts that the check before the lease named: the release before this one does not show them either. */
  knownFailures?: ReadonlyMap<string, string>;
  requestJson?: RequestJson;
  requestPublication?: RequestPublication;
  acquireLeaseFn?: AcquireLease;
  settleOutcomeFn?: SettleOutcome;
  claimWriteFn?: typeof claimPublicDeploymentWrite;
  writeRecordedFn?: typeof readPublicDeploymentWrite;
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

  const settleOwned: SettleOutcome = (input) => settleOutcomeFn({ ...input, ...owned });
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
    await recordPublisherSwitchIntent({
      firestore,
      buildBatchId: prepared.buildBatchId,
      commitSha: prepared.commitSha,
    });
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
      const held = await acquireLeaseFn({
        firestore,
        buildBatchId: prepared.buildBatchId,
        commitSha: prepared.commitSha,
        ...owned,
      });
      return held.outcome === "acquired" && isDeepStrictEqual(held.lease, lease);
    } catch (error) {
      reportActivationFault("lease before the deployment write", error);
      return false;
    }
  };

  // Cloudflare takes no expected version with a deployment, so a lease sends
  // one write, recorded {sent: false} in the transaction that takes the lease
  // and {sent: true} before the write is sent. A held lease still unsent was
  // never written: this attempt sends it. A sent one, one with no record (older
  // code) or another lease's is only read: its write can still land, also after
  // a later release (#1020, #1055).
  const recorded = acquisition.idempotent ? await writeRecordedFn({ firestore, lease }) : "unsent";
  let claimed = false;
  const claimWrite = async (): Promise<boolean> => {
    if (!(await leaseStillHeld())) return false;
    if (claimed) return true;
    try {
      claimed = (await claimWriteFn({ firestore, lease })) === "claimed";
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
        url: workerApiPath(`/workers/scripts/${selected.workerName}/subdomain`),
        method: "POST",
        token: cloudflareApiToken,
        body: { enabled: false, previews_enabled: false },
      });
      assertProductionWorkerSubdomainDisabled(subdomainResponse);
      // The write's answer is not the setting: read the subdomain back before the deployment write.
      // Development reads it in its private check below.
      if (publicWorkerTarget(selected).environment !== "development") {
        assertProductionWorkerSubdomainDisabled(
          await requestJson({
            url: workerApiPath(`/workers/scripts/${selected.workerName}/subdomain`),
            method: "GET",
            token: cloudflareApiToken,
          }),
        );
      }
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
    for (let refused = true; refused;) {
      refused = false;
      if (!(await claimWrite())) {
        reportActivationFault(
          "deployment write",
          new Error("The lease is no longer held or its write is recorded; nothing was written"),
        );
        return settleWithFallback({
          firestore,
          lease,
          evidence: { action: "reconcile" },
          settleOutcomeFn: settleOwned,
        });
      }
      try {
        const writeResponse = await requestJson({
          url: deploymentsUrl,
          method: "POST",
          token: cloudflareApiToken,
          body: {
            strategy: "percentage",
            versions: [
              {
                version_id: candidate.workerVersionId,
                percentage: 100,
              },
            ],
          },
        });
        if (!responseSucceeded(writeResponse)) {
          operatorError("The Cloudflare deployment response is invalid");
        }
      } catch (error) {
        // The response is ambiguous. The authoritative active-deployment read
        // below decides whether the exact version is live or must reconcile.
        // Only a refused write is sent again: a lost one can still take effect,
        // also after a later release. A refused write is asked again with no
        // deadline, the one such loop on this path (coordinator, Dec. 3, 2026):
        // it took no effect, and ending it would leave the write record sent
        // with nothing sent. A failed lease read after a refusal leaves that
        // same record.
        reportActivationFault("deployment write", error);
        if (error instanceof PublicDeploymentRefusal) {
          const evidence = publicDeploymentRefusalEvidence(lease.buildBatchId);
          return settleWithFallback({ firestore, lease, evidence, settleOutcomeFn: settleOwned });
        }
        refused = error instanceof RefusedRequestError;
        if (refused) await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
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

  let failedPosts: FailedPost[] = [];
  if (evidence.action === "activate") {
    const probe = new URL(PUBLICATION_PROBE_PATH, selected.origin);
    probe.searchParams.set("candidate", prepared.buildBatchId);
    probe.searchParams.set("version", candidate.workerVersionId);
    try {
      const readReceipt = (url: string) => (access ? requestPublication(url, access) : requestPublication(url));
      await waitForReplacedWorker(lease, selected.origin, readReceipt);
      const body = await readReceipt(probe.toString());
      if (!publicPublicationReceiptMatchesPreparedArtifact(body, prepared)) {
        reportActivationFault("public receipt", new Error("The public publication receipt names another artifact"));
        evidence = { action: "reconcile" };
      } else {
        failedPosts = await verifyNoBuildPostPublicRoute({
          firestore,
          candidate,
          knownFailures,
          ...(target ? { target: selected, headers: publicationReadHeaders(access) } : {}),
        });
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

  const settled = await settleWithFallback({
    firestore,
    lease,
    evidence,
    settleOutcomeFn: settleOwned,
  });
  return failedPosts.length ? { ...settled, failedPosts } : settled;
}

const NAMED_POSTS = 5;
/** The first Posts by name. The JSON line of each command has all of them. */
export const postLines = (posts: { postId: string; path?: string; slug?: string; reason: string }[]): string =>
  [
    ...posts
      .slice(0, NAMED_POSTS)
      .map(({ postId, path: address, slug, reason }) => `- ${address ?? slug} (${postId}): ${reason}`),
    ...(posts.length > NAMED_POSTS ? [`- and ${posts.length - NAMED_POSTS} more`] : []),
  ].join("\n");

/**
 * Renders the chosen Posts with this release before it takes the lease, so a refusal leaves
 * nothing held and the live release stays. Gives the Posts that readers do not see now either.
 */
export async function checkPostsBeforeLease({
  firestore,
  prepared,
  preparedArtifactPath,
  target,
  publicationAccess,
  check = checkReleasePosts,
}: {
  firestore: Firestore;
  prepared: PreparedPublicWorkerArtifact;
  preparedArtifactPath: string;
  target: PublicationTarget;
  publicationAccess?: PublicationAccess;
  check?: typeof checkReleasePosts;
}): Promise<ReadonlyMap<string, string>> {
  const pointer = (await firestore.doc("system/publicDeployment").get()).data();
  // This release has the lease or the traffic already: a refusal now would only hold its record open.
  const taken =
    pointer?.candidateBuildBatchId === prepared.buildBatchId || pointer?.activeGeneration === prepared.generation;
  if (taken || !pointer?.activeCommitSha)
    return new Map((await readReleasePostRecord(preparedArtifactPath, prepared.commitSha))?.alreadyBroken);
  const checkedAt = new Date().toISOString();
  const { posts, broken, alreadyBroken, summary } = await check({
    firestore,
    target,
    headers: publicationReadHeaders(publicationAccess),
    commitSha: prepared.commitSha,
    activeCommitSha: pointer.activeCommitSha,
    rendererDirectory: path.join(path.dirname(preparedArtifactPath), "renderer"),
  });
  console.error(JSON.stringify({ event: "release_posts_rendered", ...summary, broken, alreadyBroken }));
  if (broken.length)
    operatorError(
      `Readers see ${broken.length} Post(s) now that this release cannot show. The live release stays, and nothing is leased.\n${postLines(broken)}\n` +
        "Correct the Post in Boardwalk and run the command again, or release a corrected source.",
    );
  if (alreadyBroken.length)
    process.stderr.write(
      `This release cannot show ${alreadyBroken.length} Post(s). The live release does not show them either, so the release goes on.\n${postLines(alreadyBroken)}\n`,
    );
  const known = alreadyBroken.map(({ postId, operationId }): [string, string] => [postId, operationId]);
  await writeReleasePostRecord(preparedArtifactPath, {
    schemaVersion: 1,
    commitSha: prepared.commitSha,
    checkedAt,
    posts,
    alreadyBroken: known,
  });
  return new Map(known);
}

/** The operator settles a fault as "reconcile"; this names it in the log. */
export function reportActivationFault(step: string, error: unknown): void {
  console.error(
    JSON.stringify({
      event: "public_activation_fault",
      step,
      message: error instanceof Error ? error.message : "unknown",
    }),
  );
}

export function projectActivationOperatorResult(value: unknown): Record<string, unknown> {
  if (
    !plainObject(value) ||
    !["deployed", "reconciling", "busy", "superseded", "failed"].includes(String(value.outcome)) ||
    typeof value.idempotent !== "boolean"
  ) {
    operatorError("The public Worker activation result is invalid");
  }
  const projected: Record<string, unknown> = {
    outcome: value.outcome,
    idempotent: value.idempotent,
  };
  if (plainObject(value.receipt)) {
    for (const field of ["buildBatchId", "generation", "commitSha", "deploymentId", "versionId"]) {
      if (value.receipt[field] !== undefined) {
        projected[field] = value.receipt[field];
      }
    }
    if (value.receipt.restoredPredecessor !== undefined) {
      projected.restoredPredecessor = projectPublicDeploymentRestoreReceipt(value.receipt.restoredPredecessor);
    }
  }
  const superseded = value.supersededReconciling;
  if (plainObject(superseded)) {
    projected.supersededReconciling = {
      buildBatchId: superseded.buildBatchId,
      generation: superseded.generation,
      commitSha: superseded.commitSha,
      reconcilingAt: superseded.reconcilingAt,
    };
  }
  return projected;
}

export function parseApplyArguments(
  args: string[],
): { preparedArtifactPath: string; cloudflare: boolean } | { buildBatchId: string; predecessorBuildBatchId: string } {
  if (
    args.length === 3 &&
    args[0] === "--restore-predecessor" &&
    /^[A-Za-z0-9._:-]{1,128}$/.test(args[1]) &&
    /^[A-Za-z0-9._:-]{1,128}$/.test(args[2]) &&
    ![args[1], args[2]].some((value) => value === "." || value === ".." || /^__.*__$/.test(value))
  ) {
    return { buildBatchId: args[1], predecessorBuildBatchId: args[2] };
  }
  if (
    ![2, 3].includes(args.length) ||
    args[0] !== "--apply" ||
    !path.isAbsolute(args[1]) ||
    (args.length === 3 && args[2] !== "--cloudflare")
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

export function assertProductionFirestoreRouting(environment: NodeJS.ProcessEnv): void {
  if (Object.hasOwn(environment, "FIRESTORE_EMULATOR_HOST")) {
    operatorError("The Firestore emulator route is not allowed");
  }
}

export const RUNNER_RECONCILE_INTERVAL_MS = 30_000;
export const RUNNER_RECONCILE_BOUND_MS = 10 * 60_000;

/** The release runner owns its lease until it settles: no publisher can
 * reconcile it before the control names NEW (#1013). Each activation
 * retries this batch's own held lease and never writes the deployment
 * twice. A busy lease belongs to another batch; the runner never settles it.
 * The bound is checked only between attempts; it never ends a read. The run
 * ends with its last lease state, or the last attempt's error when that
 * attempt failed, and the rerun command. */
export async function runRunnerActivation({
  activate,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  intervalMs = RUNNER_RECONCILE_INTERVAL_MS,
  boundMs = RUNNER_RECONCILE_BOUND_MS,
}: {
  activate: () => Promise<ActivationResult>;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  intervalMs?: number;
  boundMs?: number;
}): Promise<ActivationResult> {
  const deadline = now() + boundMs;
  // A later attempt finds its own lease; the attempt that took over names what it superseded.
  let supersededReconciling: unknown;
  const attempt = async () => {
    const answer = await activate();
    supersededReconciling ??= answer.supersededReconciling;
    return answer;
  };
  let result = await attempt();
  let failed: unknown;
  while (result.outcome === "reconciling" && now() + intervalMs <= deadline) {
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
  return supersededReconciling === undefined ? result : { ...result, supersededReconciling };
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
  try {
    value = JSON.parse(raw);
  } catch {
    operatorError("The development Access credential is invalid");
  }
  if (
    !plainObject(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.clientId !== "string" ||
    typeof value.clientSecret !== "string"
  )
    operatorError("The development Access credential is invalid");
  return { clientId: value.clientId, clientSecret: value.clientSecret };
}

// The printed rerun command must survive a copy into a shell.
const rerunArguments = (args: string[]): string =>
  args.map((arg) => (/^[\w./:=@-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(" ");

export function reportActivation(
  result: {
    outcome: string;
    receipt?: Record<string, unknown>;
    reconcilingWrite?: unknown;
    reconcilingBuildBatchId?: unknown;
    failedPosts?: FailedPost[];
  },
  runner: boolean,
  args: string[],
  environment: string,
): void {
  process.stdout.write(`${JSON.stringify(projectActivationOperatorResult(result))}\n`);
  if (result.outcome === "busy" && (result.reconcilingWrite === "sent" || result.reconcilingWrite === "unknown")) {
    const held = typeof result.reconcilingBuildBatchId === "string" ? result.reconcilingBuildBatchId : "unknown batch";
    process.stderr.write(
      `The public deployment lease is reconciling ${held} with a deployment write in state ${result.reconcilingWrite}. ` +
        `Recheck with node scripts/check-release-drift.mjs ${environment}\n`,
    );
  } else if (runner && (result.outcome === "reconciling" || result.outcome === "busy")) {
    process.stderr.write(
      `The public deployment lease is still ${result.outcome}. ` +
        `Run the same command again from the repository root: bash scripts/activate-public-worker-candidate.sh ${rerunArguments(args)}\n`,
    );
  }
  // The site is live on this release and its publisher must still be deployed, so these Posts do not
  // fail the command. scripts/check-release-posts.sh fails for them at the end of the release run.
  if (result.failedPosts)
    process.stderr.write(
      `The new release has the traffic. It does not show ${result.failedPosts.length} Post(s):\n${postLines(result.failedPosts)}\n`,
    );
  if (result.outcome !== "deployed" && !(result.outcome === "failed" && result.receipt?.restoredPredecessor))
    process.exitCode = 2;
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
    const publicationAccess =
      target.environment === "development" ? parsePublicationAccess(readFileSync(5, "utf8")) : undefined;
    const preparedArtifact =
      "preparedArtifactPath" in input ? await readPreparedArtifact(input.preparedArtifactPath) : undefined;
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
    const runtime =
      "preparedArtifactPath" in input && input.cloudflare
        ? { owner: "cloudflare" as const, release: assertPreparedPublicWorkerArtifact(preparedArtifact).commitSha }
        : undefined;
    const knownFailures =
      "preparedArtifactPath" in input
        ? await checkPostsBeforeLease({
            firestore,
            prepared: assertPreparedPublicWorkerArtifact(preparedArtifact),
            preparedArtifactPath: input.preparedArtifactPath,
            target,
            publicationAccess,
          })
        : undefined;
    const activate = () =>
      runPublicWorkerActivationOperator({
        firestore,
        knownFailures,
        cloudflareApiToken,
        preparedArtifact,
        ...scoped,
        ...(runtime ? { switchPublisher: true, runtime } : {}),
      });
    const result = !("preparedArtifactPath" in input)
      ? await (
          await import("./reconcile-public-worker-deployment")
        ).restorePublicWorkerPredecessor({
          firestore,
          cloudflareApiToken,
          ...input,
        })
      : runtime
        ? await runRunnerActivation({ activate })
        : await activate();
    reportActivation(result, runtime !== undefined, args, target.environment);
  } catch (error) {
    process.stderr.write(`Activation refused: ${controlledErrorMessage(error)}\n`);
    if (args.includes("--cloudflare")) {
      process.stderr.write(
        `Run the same command again from the repository root: bash scripts/activate-public-worker-candidate.sh ${rerunArguments(args)}\n`,
      );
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
