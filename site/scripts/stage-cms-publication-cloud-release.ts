import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { expectedPublicBuildValues, readPreparedPublicBuildSettings } from "./prepared-public-build-settings";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { safeGrpcErrorCode } from "./cms-publication-error-identity";
import { parsePreviewStorageCredential } from "./cms-preview-storage-credential";
import { createCmsPublicationCloudStorage, type CloudPublicationIdentity } from "./cms-publication-cloud-storage";
import { assertCmsPublicationSourceCheckout, CmsPublicationRuntimeGuardError } from "./cms-publication-runtime-guard";
import { firebaseAdminRuntime } from "./firebase-admin-runtime";
import {
  CLOUD_RELEASE_ATTEMPT_LIMIT,
  cloudReleaseCollection,
  cloudReleaseHttpStatus,
  checkpointNoBuildCloudRelease,
} from "./no-build-cloud-release";
import {
  CmsPublicationProcessorError,
  buildFrozenPublication,
  freezeBackgroundPublicationInputs,
} from "./process-cms-publication";
import { installInterruptGuard } from "./release-interrupt-guard";
import { UpstreamError as ScheduleUpstreamError } from "./sync-schedule.mjs";
import {
  assertProductionFirestoreRouting,
  parseCmsPublicationFirebaseServiceAccount,
  parseCmsPublicationMediaManagerCredential,
  parseCmsPublicationPublicBuildEnvironment,
} from "./cms-publication-inputs";
import { projectPublicArtifactContent, readPublicArtifactContentFromDatabase } from "../src/lib/cms-loader";
import { writePublicArtifactBundle } from "../src/lib/public-artifact-bundle";
import { MAX_PUBLIC_ARTIFACT_CUTOFF_AGE_MILLIS } from "../src/lib/public-artifact-inventory";
import { assertPreparedPublicWorkerArtifact, preparePublicWorkerArtifact } from "../src/lib/public-worker-artifact";
import pageReaderContract from "../../functions/lib/page-reader-contract.js";
import { readRetainedVideoCatalog } from "./cloud-external-refresh";
import { publicationTarget } from "../../functions/lib/publication-target.js";
import type { PublicationTarget } from "../../functions/lib/publication-target";
import { publicWorkerCandidateRendererSeal } from "./public-post-renderer-release";

const requireModule = createRequire(import.meta.url);
const { reservePublicBuildBatch } = requireModule("../../functions/lib/public-deployment-coordinator.js");
const {
  assertPublicDeploymentLeaseBatch,
  assertPublicDeploymentPointer,
  assertPublicDeploymentReservedBatch,
  assertPublicDeploymentRetiredCloudReleaseBatch,
  assertPublicDeploymentTerminalBatchStructure,
  planPublicDeploymentLeaseAcquisition,
  timestampMillis,
} = requireModule("../../functions/lib/public-deployment.js");
const { publicWorkerCandidateRef } = requireModule("../../functions/lib/public-deployment-coordinator.js");
const { publicDeploymentCloudflareEvidenceDigest } = requireModule(
  "../../functions/lib/public-deployment-cloudflare.js",
);
const { assertManifestCompletion } = requireModule("../../functions/lib/public-deployment-outcome-store.js");
const { publicMediaManifestRef, publicMediaManifestVerificationRef } = requireModule(
  "../../functions/lib/public-media-manifest-store.js",
);
const { assertPublicWorkerCandidateMatchesBatch } = requireModule("../../functions/lib/public-worker-candidate.js");
const { cloudCmsPublicationRuntimeControl } = requireModule("../../functions/lib/cms-publication-runtime-control.js");
const { preparePublicRelease, recordPreparedPublicReleaseCheckpoint } = requireModule(
  "../../functions/lib/public-release-preparation.js",
);
const { PreparedPublicReleaseError } = requireModule("../../functions/lib/public-release-error.js");
const { PUBLIC_CONTEXT_PATH } = requireModule("../../functions/lib/public-context-revision.js");
const { createPostBackgroundStorage } = requireModule("../../functions/lib/post-background-storage.js");

const site = fileURLToPath(new URL("..", import.meta.url));
const PRODUCTION = publicationTarget("production");
const FIREBASE_CREDENTIAL_FD = 3;
const STORAGE_CREDENTIAL_FD = 4;
const MEDIA_MANAGER_CREDENTIAL_FD = 5;
const QUEUE_ID = /^[A-Za-z0-9]{20}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;

export class CmsPublicationCloudReleaseOperatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CmsPublicationCloudReleaseOperatorError";
  }
}

function operatorError(message: string): never {
  throw new CmsPublicationCloudReleaseOperatorError(message);
}

type ReleaseArguments =
  | { action: "apply" | "retire"; queueId: string; commitSha: string }
  | { action: "supersede-upload-exhausted" | "end-exhausted"; queueId: string; commitSha: string; apply: boolean }
  | { action: "prepare"; queueId: string; commitSha: string; oldCommitSha: string }
  | { action: "retry"; queueId: string; commitSha: string; oldCommitSha: string; apply: boolean };
const RELEASE_USAGE =
  "Usage: stage-cms-publication-cloud-release.sh --apply-runner|--retire <operation-id> <commit-sha> OR --prepare <operation-id> <new-commit-sha> <old-commit-sha> OR --retry <operation-id> <new-commit-sha> <old-commit-sha> [--apply] OR --supersede-upload-exhausted|--end-exhausted <operation-id> <commit-sha> [--apply]";
export function parseReleaseArguments(args: string[]): ReleaseArguments {
  if (args[0] === "--supersede-upload-exhausted" || args[0] === "--end-exhausted") {
    if (
      ![3, 4].includes(args.length) ||
      !QUEUE_ID.test(args[1] ?? "") ||
      !COMMIT_SHA.test(args[2] ?? "") ||
      (args.length === 4 && args[3] !== "--apply")
    )
      operatorError(RELEASE_USAGE);
    return {
      action: args[0] === "--end-exhausted" ? "end-exhausted" : "supersede-upload-exhausted",
      queueId: args[1],
      commitSha: args[2],
      apply: args.length === 4,
    };
  }
  if (args[0] === "--prepare") {
    if (
      args.length !== 4 ||
      !QUEUE_ID.test(args[1] ?? "") ||
      !COMMIT_SHA.test(args[2] ?? "") ||
      !COMMIT_SHA.test(args[3] ?? "") ||
      args[2] === args[3]
    )
      operatorError(RELEASE_USAGE);
    return { action: "prepare", queueId: args[1], commitSha: args[2], oldCommitSha: args[3] };
  }
  if (args[0] === "--retry") {
    if (
      ![4, 5].includes(args.length) ||
      !QUEUE_ID.test(args[1] ?? "") ||
      !COMMIT_SHA.test(args[2] ?? "") ||
      !COMMIT_SHA.test(args[3] ?? "") ||
      args[2] === args[3] ||
      (args.length === 5 && args[4] !== "--apply")
    )
      operatorError(RELEASE_USAGE);
    return { action: "retry", queueId: args[1], commitSha: args[2], oldCommitSha: args[3], apply: args.length === 5 };
  }
  if (
    args.length !== 3 ||
    !["--apply-runner", "--retire"].includes(args[0] ?? "") ||
    !QUEUE_ID.test(args[1] ?? "") ||
    !COMMIT_SHA.test(args[2] ?? "")
  ) {
    operatorError(RELEASE_USAGE);
  }
  return { action: args[0] === "--apply-runner" ? "apply" : "retire", queueId: args[1], commitSha: args[2] };
}

/** Retire only an exhausted request that has no candidate or activation owner.
 * All fences and both terminal writes share one transaction. A retained journal
 * is cleared only when its job belongs to this exact request. */
export async function supersedeUploadExhaustedCloudRelease({
  firestore,
  queueId,
  commitSha,
  apply = false,
  target = PRODUCTION,
  serverTimestamp = () => firebaseAdminRuntime.FieldValue.serverTimestamp(),
}: {
  firestore: Firestore;
  queueId: string;
  commitSha: string;
  apply?: boolean;
  target?: PublicationTarget;
  serverTimestamp?: () => unknown;
}) {
  const CLOUD_SERIALIZER_ID = target.serializerId;
  if (!QUEUE_ID.test(queueId ?? "") || !COMMIT_SHA.test(commitSha ?? "") || typeof apply !== "boolean") {
    operatorError("The cloud release supersede input is invalid");
  }
  const buildBatchId = `cms-${queueId}`;
  const batchRef = firestore.doc(`system/publicDeployment/buildBatches/${buildBatchId}`);
  const requestRef = firestore.doc(`${cloudReleaseCollection(CLOUD_SERIALIZER_ID)}/${queueId}`);
  const journalRef = firestore.doc(`cmsPublicationSerializerJournals/${CLOUD_SERIALIZER_ID}`);
  return firestore.runTransaction(
    async (transaction) => {
      const [requestRow, batchRow, pointerRow, runtimeRow, candidate, queue, journalRow] = await transaction.getAll(
        requestRef,
        batchRef,
        firestore.doc("system/publicDeployment"),
        firestore.doc("system/cmsPublicationRuntime"),
        batchRef.collection("candidates").doc("worker"),
        firestore.doc(`cmsPublishQueue/${queueId}`),
        journalRef,
      );
      const request = requestRow.data(),
        batch = batchRow.data(),
        pointer = pointerRow.data(),
        runtime = runtimeRow.data();
      if (!request || !batch || !pointer || !runtime) operatorError("A required cloud release document is missing");
      if (
        request.schemaVersion !== 1 ||
        request.queueId !== queueId ||
        request.buildBatchId !== buildBatchId ||
        request.runtime?.owner !== "cloudflare" ||
        request.runtime?.release !== commitSha ||
        request.commitSha !== commitSha ||
        !/^[a-f0-9]{64}$/.test(request.inputSha256 ?? "") ||
        !/^[a-f0-9]{64}$/.test(request.artifactCheckpointDigest ?? "")
      ) {
        operatorError("The request does not belong to this cloud release");
      }
      if (
        request.status !== "failed" ||
        request.attempts !== CLOUD_RELEASE_ATTEMPT_LIMIT ||
        request.nextAttemptAt !== null
      ) {
        operatorError("The request is not in the exhausted failed state");
      }
      assertPublicDeploymentReservedBatch(batch, buildBatchId);
      if (
        batch.runtime?.owner !== "cloudflare" ||
        batch.runtime?.release !== commitSha ||
        batch.commitSha !== commitSha ||
        batch.noBuildStaticInput !== undefined
      )
        operatorError("The reservation does not belong to this cloud release");
      if (candidate.exists || queue.exists) operatorError("The release already has a candidate or queue row");
      if (
        pointer.state !== "idle" ||
        pointer.lease != null ||
        pointer.leaseToken != null ||
        pointer.activeGeneration !== batch.reservedAgainstGeneration ||
        pointer.activeCommitSha !== batch.reservedAgainstCommitSha ||
        pointer.activeDeploymentId !== batch.reservedAgainstDeploymentId
      )
        operatorError("The public pointer moved from the reservation");
      // A ready control of a source that is not active admits no publication, as a pause does.
      const closed = runtime.phase === "paused" || (runtime.phase === "ready" && pointer.activeCommitSha !== commitSha);
      if (
        !closed ||
        runtime.cloud?.phase !== runtime.phase ||
        runtime.commitSha !== commitSha ||
        runtime.cloud?.commitSha !== commitSha ||
        runtime.cloud?.serializerId !== CLOUD_SERIALIZER_ID
      ) {
        operatorError(
          "Both publication phases must be paused at this release, or ready at this release while another source is active",
        );
      }
      const journal = journalRow.data();
      const job = journal?.job;
      if (
        journal &&
        (journal.schemaVersion !== 1 ||
          journal.serializerId !== CLOUD_SERIALIZER_ID ||
          journal.runtime?.owner !== "cloudflare" ||
          (job !== null &&
            (journal.runtime?.release !== commitSha ||
              job?.queueId !== queueId ||
              job?.buildBatchId !== buildBatchId ||
              job?.commitSha !== commitSha)))
      ) {
        operatorError("The retained journal does not belong to this request");
      }
      // Keep the batch receipt compatible with the active Functions validator:
      // no public Worker candidate was staged. The request records why it ended.
      const retirementReceipt = {
        schemaVersion: 1,
        reason: "cloud_release_not_staged",
        originalOwner: "cloudflare",
        activeGeneration: pointer.activeGeneration,
        activeCommitSha: pointer.activeCommitSha,
        activeDeploymentId: pointer.activeDeploymentId,
      };
      if (apply) {
        const retiredAt = serverTimestamp();
        transaction.update(requestRef, {
          status: "superseded",
          supersededAt: retiredAt,
          supersessionReceipt: { ...retirementReceipt, reason: "cloud_release_upload_exhausted" },
        });
        transaction.update(batchRef, { status: "retired", retiredAt, retirementReceipt });
        if (job) transaction.update(journalRef, { job: null });
      }
      return {
        queueId,
        buildBatchId,
        commitSha,
        generation: batch.generation,
        activeGeneration: pointer.activeGeneration,
        requestStatus: "superseded",
        batchStatus: "retired",
        journalCleared: Boolean(job),
        written: apply,
        dryRun: !apply,
      };
    },
    apply ? {} : { readOnly: true },
  );
}

/** End an exhausted release whose recorded candidate never took a lease: the
 * ready batch ends as failed, its journal job is cleared and the active release
 * is the newest eligible one. A lease needs a ready batch in its own transaction,
 * so no attempt can take one, and send a deployment write, after this one. */
export async function endExhaustedCloudRelease({
  firestore,
  queueId,
  commitSha,
  apply = false,
  target = PRODUCTION,
  now = Date.now,
}: {
  firestore: Firestore;
  queueId: string;
  commitSha: string;
  apply?: boolean;
  target?: PublicationTarget;
  now?: () => number;
}) {
  if (!QUEUE_ID.test(queueId ?? "") || !COMMIT_SHA.test(commitSha ?? "") || typeof apply !== "boolean") {
    operatorError("The cloud release end input is invalid");
  }
  const buildBatchId = `cms-${queueId}`,
    runtime = { owner: "cloudflare", release: commitSha };
  const pointerRef = firestore.doc("system/publicDeployment"),
    batchRef = firestore.doc(`system/publicDeployment/buildBatches/${buildBatchId}`);
  const journalRef = firestore.doc(`cmsPublicationSerializerJournals/${target.serializerId}`);
  return firestore.runTransaction(
    async (transaction) => {
      const [pointerRow, batchRow, requestRow, journalRow, candidateRow, manifestRow, verificationRow] =
        await transaction.getAll(
          pointerRef,
          batchRef,
          firestore.doc(`${cloudReleaseCollection(target.serializerId)}/${queueId}`),
          journalRef,
          publicWorkerCandidateRef(firestore, buildBatchId),
          publicMediaManifestRef(firestore, buildBatchId),
          publicMediaManifestVerificationRef(firestore, buildBatchId),
        );
      const request = requestRow.data(),
        journal = journalRow.data();
      if (!pointerRow.exists || !batchRow.exists || !request)
        operatorError("A required cloud release document is missing");
      if (
        request.queueId !== queueId ||
        request.buildBatchId !== buildBatchId ||
        request.commitSha !== commitSha ||
        !isDeepStrictEqual(request.runtime, runtime)
      )
        operatorError("The request does not belong to this cloud release");
      if (
        request.status !== "failed" ||
        request.attempts !== CLOUD_RELEASE_ATTEMPT_LIMIT ||
        request.nextAttemptAt !== null
      ) {
        operatorError("The request is not in the exhausted failed state");
      }
      const pointer = assertPublicDeploymentPointer(pointerRow.data());
      if (pointer.state !== "idle") operatorError("A deployment lease is held");
      const batch = assertPublicDeploymentLeaseBatch(batchRow.data(), buildBatchId);
      if (
        batch.status !== "ready" ||
        batch.commitSha !== commitSha ||
        !isDeepStrictEqual(batch.runtime, runtime) ||
        batch.noBuildStaticInput !== undefined
      )
        operatorError("The batch is not ready for this cloud release");
      if (planPublicDeploymentLeaseAcquisition(pointer, batch).action !== "acquire")
        operatorError("A newer release is eligible");
      if (
        journal?.job &&
        (journal.serializerId !== target.serializerId ||
          journal.job.queueId !== queueId ||
          journal.job.buildBatchId !== buildBatchId ||
          journal.job.commitSha !== commitSha ||
          !isDeepStrictEqual(journal.runtime, runtime))
      ) {
        operatorError("The retained journal does not belong to this request");
      }
      const candidate = assertPublicWorkerCandidateMatchesBatch(candidateRow.data(), batch, { target });
      const manifest = assertManifestCompletion({
        batch,
        header: manifestRow.data(),
        verification: verificationRow.data(),
      });
      if (candidate.mediaManifestDigest !== manifest.mediaManifestDigest)
        operatorError("The candidate and its media manifest differ");
      const active = (
        await transaction.get(batchRef.parent.where("generation", "==", pointer.activeGeneration).limit(2))
      ).docs;
      if (
        active.length !== 1 ||
        active[0].get("status") !== "deployed" ||
        active[0].get("commitSha") !== pointer.activeCommitSha
      ) {
        operatorError("The batch of the active release was not found");
      }
      assertPublicDeploymentTerminalBatchStructure(active[0].data(), active[0].id);
      const nextPointer = assertPublicDeploymentPointer({
        ...pointer,
        newestEligibleGeneration: pointer.activeGeneration,
        newestEligibleBuildBatchId: active[0].id,
      });
      // A failed batch names the lease that ended it. This one is taken and ended in the same write.
      const ended = firebaseAdminRuntime.Timestamp.fromMillis(
        Math.max(now(), Math.ceil(timestampMillis(batch.readyAt) as number)),
      );
      const nextBatch = assertPublicDeploymentTerminalBatchStructure(
        {
          ...batch,
          status: "failed",
          leaseToken: randomUUID(),
          leaseAcquiredAt: ended,
          predecessorGeneration: pointer.activeGeneration,
          predecessorDeploymentId: pointer.activeDeploymentId,
          predecessorCommitSha: pointer.activeCommitSha,
          mediaManifestDigest: manifest.mediaManifestDigest,
          failedAt: ended,
          terminalOutcome: "cancelled",
          cloudflareEvidenceDigest: publicDeploymentCloudflareEvidenceDigest(
            { action: "terminal-failure", buildBatchId, outcome: "cancelled" },
            buildBatchId,
          ),
        },
        buildBatchId,
      );
      if (apply) {
        const timestamp = firebaseAdminRuntime.FieldValue.serverTimestamp();
        transaction.set(pointerRef, { ...nextPointer, updatedAt: timestamp });
        transaction.set(batchRef, nextBatch);
        if (journal?.job) transaction.update(journalRef, { job: null });
        const audit = {
          state: "idle",
          activeGeneration: pointer.activeGeneration,
          activeDeploymentId: pointer.activeDeploymentId,
        };
        transaction.set(firestore.collection("admin_logs").doc(), {
          actorUid: "system:public-deployment",
          actorEmail: null,
          action: "public-deployment.end-exhausted",
          target: batchRef.path,
          before: { ...audit, newestEligibleBuildBatchId: buildBatchId },
          after: { ...audit, newestEligibleBuildBatchId: active[0].id },
          source: "stage-cms-publication-cloud-release",
          timestamp,
          at: new Date(now()).toISOString(),
        });
      }
      return {
        queueId,
        buildBatchId,
        commitSha,
        generation: batch.generation,
        activeGeneration: pointer.activeGeneration,
        batchStatus: "failed",
        newestEligibleBuildBatchId: active[0].id,
        journalCleared: Boolean(journal?.job),
        written: apply,
        dryRun: !apply,
      };
    },
    apply ? {} : { readOnly: true },
  );
}

/** Recheck the complete paused release fence in one transaction. The default
 * is read-only; applying changes only the exhausted request, never its journal,
 * artifact, batch, deployment pointer or publication controls. */
export async function retryCmsPublicationCloudRelease({
  firestore,
  queueId,
  commitSha,
  oldCommitSha,
  apply = false,
  now = Date.now,
  target = PRODUCTION,
}: {
  firestore: Firestore;
  queueId: string;
  commitSha: string;
  oldCommitSha: string;
  apply?: boolean;
  now?: () => number;
  target?: PublicationTarget;
}) {
  const CLOUD_SERIALIZER_ID = target.serializerId;
  if (
    !QUEUE_ID.test(queueId ?? "") ||
    !COMMIT_SHA.test(commitSha ?? "") ||
    !COMMIT_SHA.test(oldCommitSha ?? "") ||
    commitSha === oldCommitSha ||
    typeof apply !== "boolean"
  )
    operatorError("The cloud release retry input is invalid");
  const buildBatchId = `cms-${queueId}`;
  const requestRef = firestore.doc(`${cloudReleaseCollection(CLOUD_SERIALIZER_ID)}/${queueId}`);
  return firestore.runTransaction(
    async (transaction) => {
      const [request, batch, pointer, runtime] = (
        await transaction.getAll(
          requestRef,
          firestore.doc(`system/publicDeployment/buildBatches/${buildBatchId}`),
          firestore.doc("system/publicDeployment"),
          firestore.doc("system/cmsPublicationRuntime"),
        )
      ).map((row) => row.data());
      if (!request || !batch || !pointer || !runtime) operatorError("A required cloud release document is missing");
      if (
        request.schemaVersion !== 1 ||
        request.queueId !== queueId ||
        request.buildBatchId !== buildBatchId ||
        request.runtime?.owner !== "cloudflare" ||
        request.runtime?.release !== commitSha ||
        request.commitSha !== commitSha
      ) {
        operatorError("The request does not belong to this cloud release");
      }
      if (
        request.status !== "failed" ||
        request.attempts !== CLOUD_RELEASE_ATTEMPT_LIMIT ||
        request.nextAttemptAt !== null
      ) {
        operatorError("The request is not in the exhausted failed state");
      }
      if (
        typeof request.artifactCheckpointDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(request.artifactCheckpointDigest) ||
        typeof request.inputSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(request.inputSha256)
      )
        operatorError("The request digests are invalid");
      if (
        batch.status !== "ready" ||
        batch.commitSha !== commitSha ||
        batch.runtime?.owner !== "cloudflare" ||
        batch.runtime?.release !== commitSha ||
        !Number.isSafeInteger(batch.generation) ||
        batch.generation < 1
      ) {
        operatorError("The batch is not ready for this cloud release");
      }
      if (
        pointer.state !== "idle" ||
        pointer.activeCommitSha !== oldCommitSha ||
        pointer.newestEligibleBuildBatchId !== buildBatchId ||
        pointer.newestEligibleGeneration !== batch.generation ||
        !Number.isSafeInteger(pointer.activeGeneration) ||
        pointer.activeGeneration < 0 ||
        pointer.activeGeneration !== batch.reservedAgainstGeneration ||
        batch.generation <= pointer.activeGeneration
      ) {
        operatorError("The pointer is not idle at the old release with this batch eligible");
      }
      if (runtime.cloud?.serializerId !== CLOUD_SERIALIZER_ID)
        operatorError("The runtime does not name this cloud publisher");
      if (
        runtime.phase !== "paused" ||
        runtime.cloud?.phase !== "paused" ||
        runtime.commitSha !== commitSha ||
        runtime.cloud?.commitSha !== commitSha
      ) {
        operatorError("Both publication phases must be paused at the new release");
      }
      const retryAt = now();
      if (!Number.isSafeInteger(retryAt) || retryAt < 1) operatorError("The retry time is invalid");
      const after = { status: "pending", attempts: 0, nextAttemptAt: retryAt, failureReason: null };
      if (apply) transaction.update(requestRef, after);
      return {
        queueId,
        buildBatchId,
        commitSha,
        oldCommitSha,
        generation: batch.generation,
        activeGeneration: pointer.activeGeneration,
        before: { status: "failed", attempts: CLOUD_RELEASE_ATTEMPT_LIMIT, nextAttemptAt: null },
        after,
        written: apply,
        dryRun: !apply,
      };
    },
    apply ? {} : { readOnly: true },
  );
}

/** The release runner names the target from its run record and always passes
 * it. Unset is the installed production runner. Any other value refuses before
 * credentials are read, so the build child never compiles for a mixed target. */
export function cloudReleaseTarget(environment: NodeJS.ProcessEnv): PublicationTarget {
  const target = environment.CMS_DEPLOYMENT_ENVIRONMENT;
  if (target !== undefined && target !== "production" && target !== "development") {
    operatorError("The cloud release target must be production or development");
  }
  return publicationTarget(target ?? "production");
}

/** A development seal must name development; the rest is the production contract. */
export async function assertReleaseRendererSeals(
  directory: string,
  commitSha: string,
  environment: "production" | "development" = "production",
): Promise<void> {
  const read = async (file: string) =>
    publicWorkerCandidateRendererSeal(
      JSON.parse(await readFile(path.join(directory, file), "utf8")),
      environment,
    ) as ReturnType<typeof JSON.parse>;
  const seal = await read("renderer/renderer-release.json");
  const publicSeal = await read("dist/posts/_no-build-assets/renderer-release.json");
  // The production upload accepts exactly this public seal.
  if (
    seal?.schemaVersion !== 1 ||
    seal.rendererSha !== commitSha ||
    Object.hasOwn(seal, "environment") ||
    (publicSeal?.dataHubCompositionVersion !== undefined && publicSeal?.dataHubReportingVersion !== 1) ||
    (publicSeal?.electionResultsVersion !== undefined && ![1, 2].includes(publicSeal?.electionResultsVersion)) ||
    (publicSeal?.liveBlogVersion !== undefined && publicSeal?.liveBlogVersion !== 1) ||
    (publicSeal?.pageReaderVersion !== undefined &&
      !pageReaderContract.isPageReaderVersion(publicSeal.pageReaderVersion)) ||
    !isDeepStrictEqual(publicSeal, {
      schemaVersion: 1,
      rendererSha: commitSha,
      ...(publicSeal?.dataHubReportingVersion === 1 ? { dataHubReportingVersion: 1 } : {}),
      ...(publicSeal?.dataHubCompositionVersion === 1 ? { dataHubCompositionVersion: 1 } : {}),
      ...(publicSeal?.liveBlogVersion === 1 ? { liveBlogVersion: 1 } : {}),
      ...(publicSeal?.spanishPostVersion === 1 ? { spanishPostVersion: 1 } : {}),
      ...(publicSeal?.spotlightRouteVersion === 1 ? { spotlightRouteVersion: 1 } : {}),
      ...(publicSeal?.pageReaderVersion !== undefined ? { pageReaderVersion: publicSeal.pageReaderVersion } : {}),
      ...([1, 2].includes(publicSeal?.electionResultsVersion)
        ? { electionResultsVersion: publicSeal.electionResultsVersion }
        : {}),
    })
  ) {
    operatorError("The built renderer is not a production release of this commit");
  }
}

type Storage = ReturnType<typeof createCmsPublicationCloudStorage>;
type PreparedArtifact = Awaited<ReturnType<typeof preparePublicWorkerArtifact>>;
interface StageDependencies {
  assertSourceCheckout: typeof assertCmsPublicationSourceCheckout;
  reserveBatch: (input: {
    firestore: Firestore;
    buildBatchId: string;
    commitSha: string;
    runtime: { owner: "cloudflare"; release: string };
  }) => Promise<{ batch: { generation: number; cutoffAt: { toMillis(): number } } }>;
  prepareDetached: (input: {
    firestore: Firestore;
    preparationId: string;
    commitSha: string;
    oldCommitSha: string;
    target?: PublicationTarget;
  }) => Promise<{ generation: number; cutoffAt: { toMillis(): number } }>;
  readContent: (
    firestore: Firestore,
    identity: { buildBatchId: string; commitSha: string; preparationId?: string },
    scratch: string,
  ) => Promise<Buffer>;
  freezeExternalInputs: typeof freezeBackgroundPublicationInputs;
  build: typeof buildFrozenPublication;
  prepareArtifact: typeof preparePublicWorkerArtifact;
  readPreparedArtifact: (directory: string) => Promise<PreparedArtifact>;
  checkpoint: typeof checkpointNoBuildCloudRelease;
  recordCheckpoint: typeof recordPreparedPublicReleaseCheckpoint;
}

async function frozenContent(
  firestore: Firestore,
  identity: { buildBatchId: string; commitSha: string; preparationId?: string },
  scratch: string,
): Promise<Buffer> {
  // The one historical read of this release. The scratch file stays outside
  // the checkout, which must remain clean.
  const read = await readPublicArtifactContentFromDatabase(firestore as never, identity, new Date());
  const directory = await mkdtemp(path.join(scratch, "input-"));
  try {
    const file = path.join(directory, "input.json");
    await writePublicArtifactBundle(file, { schemaVersion: 3, ...projectPublicArtifactContent(read) });
    return await readFile(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function preparedArtifact(directory: string): Promise<PreparedArtifact> {
  return assertPreparedPublicWorkerArtifact(
    JSON.parse(await readFile(path.join(directory, "prepared-worker.json"), "utf8")),
  );
}

const defaultDependencies: StageDependencies = {
  assertSourceCheckout: assertCmsPublicationSourceCheckout,
  reserveBatch: reservePublicBuildBatch,
  prepareDetached: preparePublicRelease,
  readContent: frozenContent,
  freezeExternalInputs: freezeBackgroundPublicationInputs,
  build: buildFrozenPublication,
  prepareArtifact: preparePublicWorkerArtifact,
  readPreparedArtifact: preparedArtifact,
  checkpoint: checkpointNoBuildCloudRelease,
  recordCheckpoint: recordPreparedPublicReleaseCheckpoint,
};

type StageReleaseInput = {
  firestore: Firestore;
  storage: Storage;
  queueId: string;
  commitSha: string;
  stateDirectory: string;
  distDirectory?: string;
  rendererDirectory?: string;
  buildEnvironment: Record<string, string | undefined>;
  mediaManagerCredential?: { key: string; secret: string };
  readRetainedVideoCatalog?: () => Promise<unknown>;
  now?: () => number;
  interrupted?: () => boolean;
  dependencies?: Partial<StageDependencies>;
  /** Without it the release runner uploads and activates the staged directory itself (no checkpoint, no request). */
  prepareAgainstCommitSha?: string;
  target?: PublicationTarget;
};

type PrepareStage =
  "preflight" | "input freeze" | "build" | "checkpoint upload" | "checkpoint restore" | "checkpoint record";

class PrepareStageError extends CmsPublicationCloudReleaseOperatorError {
  readonly diagnostic: string;

  constructor(
    stage: PrepareStage,
    detail: string,
    readonly refusalMessage?: string,
  ) {
    super(`${stage}: ${refusalMessage ?? detail}`);
    this.diagnostic = `${stage}: ${detail}`;
  }
}

function operatorErrorMessage(error: unknown): string | undefined {
  try {
    if (error instanceof CmsPublicationCloudReleaseOperatorError || error instanceof CmsPublicationRuntimeGuardError)
      return error.message;
    if (error instanceof PreparedPublicReleaseError) return (error as Error).message;
  } catch {
    /* Provider error objects may be malformed. */
  }
}

function prepareFailureDetail(error: unknown): string {
  const status = cloudReleaseHttpStatus(error);
  if (status !== undefined) return `Request failed (HTTP ${status})`;
  try {
    // Schedule's upstream error carries its status in an operator-owned sentence.
    if (error instanceof ScheduleUpstreamError) {
      const match = /^TVSS (?:broadcast|kids) \d{4}-\d{2}-\d{2} failed with HTTP ([1-5]\d{2})$/.exec(error.message);
      return match ? `Request failed (HTTP ${match[1]})` : "UpstreamError";
    }
    if (error && typeof error === "object") {
      const code = safeGrpcErrorCode(Object.getOwnPropertyDescriptor(error, "code")?.value);
      if (code) return code;
      const name = Object.getOwnPropertyDescriptor(error, "name")?.value;
      if (name === "AbortError" || name === "TimeoutError") return name;
    }
    if (error instanceof CmsPublicationProcessorError) return "CmsPublicationProcessorError";
    if (error instanceof PreparedPublicReleaseError) return "PreparedPublicReleaseError";
    if (error instanceof CmsPublicationCloudReleaseOperatorError || error instanceof CmsPublicationRuntimeGuardError)
      return "OperatorError";
    if (error instanceof SyntaxError) return "SyntaxError";
    if (error instanceof TypeError) return "TypeError";
  } catch {
    /* Provider error objects may be malformed. */
  }
  return "Error";
}

/** Trusted release producer. Detached preparation and runner staging build NEW
 * while OLD stays ready and publishing. Neither mode uploads a Worker version or
 * changes public traffic. */
export async function stageCmsPublicationCloudRelease(input: StageReleaseInput) {
  let stage: PrepareStage = "preflight";
  try {
    return await produceCloudRelease(input, (next) => {
      stage = next;
    });
  } catch (error) {
    if (input.prepareAgainstCommitSha === undefined) throw error;
    const refusal = operatorErrorMessage(error);
    throw new PrepareStageError(stage, prepareFailureDetail(error), refusal);
  }
}

async function produceCloudRelease(
  {
    firestore,
    storage,
    queueId,
    commitSha,
    stateDirectory,
    distDirectory = path.join(site, "dist"),
    rendererDirectory = path.join(site, ".public-post-renderer"),
    buildEnvironment,
    mediaManagerCredential,
    prepareAgainstCommitSha,
    readRetainedVideoCatalog: readCatalog,
    now = Date.now,
    interrupted = () => false,
    dependencies: overrides,
    target = PRODUCTION,
  }: StageReleaseInput,
  setStage: (stage: PrepareStage) => void,
) {
  if (
    !QUEUE_ID.test(queueId ?? "") ||
    !COMMIT_SHA.test(commitSha ?? "") ||
    !path.isAbsolute(stateDirectory) ||
    !path.relative(path.resolve(site, ".."), path.resolve(stateDirectory)).startsWith("..")
  ) {
    operatorError("The cloud release input is invalid");
  }
  if (
    prepareAgainstCommitSha !== undefined &&
    (!COMMIT_SHA.test(prepareAgainstCommitSha) || prepareAgainstCommitSha === commitSha)
  ) {
    operatorError("The detached release predecessor is invalid");
  }
  const dependencies = { ...defaultDependencies, ...overrides };
  // Shared release records treat an absent target as production.
  const scoped = target.environment === "development" ? { target } : {};
  // The build child compiles for the target, so the expected settings follow it.
  const compileTarget = target.environment === "development" ? { CMS_DEPLOYMENT_ENVIRONMENT: target.environment } : {};
  const expectedValues = prepareAgainstCommitSha
    ? expectedPublicBuildValues(commitSha, { ...buildEnvironment, ...compileTarget })
    : undefined;
  await dependencies.assertSourceCheckout(commitSha);
  const runtime = { owner: "cloudflare" as const, release: commitSha };
  const buildBatchId = `cms-${queueId}`;

  const [control, pointer] = await Promise.all([
    firestore.doc("system/cmsPublicationRuntime").get(),
    firestore.doc("system/publicDeployment").get(),
  ]);
  if (!control.exists || !pointer.exists) operatorError("The publication control state is missing");
  const cloud = cloudCmsPublicationRuntimeControl(control.data());
  // The runner stages while the active release still publishes; the settle moves the control.
  const expectedPublisher = prepareAgainstCommitSha ?? pointer.data()?.activeCommitSha;
  if (cloud.serializerId !== target.serializerId || cloud.commitSha !== expectedPublisher) {
    operatorError("The cloud publisher is not pinned to this release");
  }
  // Lease acquisition checks the held write marker before taking over a reconciling lease.
  if (pointer.data()?.state === "deploying") {
    operatorError("A public deployment is in progress");
  }
  if (pointer.data()?.activeCommitSha === commitSha) operatorError("This release is already the active public source");
  if (prepareAgainstCommitSha && pointer.data()?.activeCommitSha !== prepareAgainstCommitSha) {
    operatorError("The detached release predecessor is no longer active");
  }
  const otherMode = await firestore
    .doc(
      prepareAgainstCommitSha
        ? `system/publicDeployment/buildBatches/${buildBatchId}`
        : `system/publicReleasePreparations/entries/${queueId}`,
    )
    .get();
  if (otherMode.exists) operatorError("This operation id belongs to the other release mode; use a new operation id");
  await storage.assertReady();
  const stopIfInterrupted = () => {
    if (interrupted()) operatorError("The cloud release was interrupted; retry with the same operation id");
  };
  stopIfInterrupted();

  setStage("input freeze");
  const batch = prepareAgainstCommitSha
    ? await dependencies.prepareDetached({
        firestore,
        preparationId: queueId,
        commitSha,
        oldCommitSha: prepareAgainstCommitSha,
        ...scoped,
      })
    : (await dependencies.reserveBatch({ firestore, buildBatchId, commitSha, runtime })).batch;
  const directory = path.join(stateDirectory, "releases", queueId);
  // The runner keeps its first complete build here instead of an R2 checkpoint.
  const runnerComplete = `${directory}.complete`;
  const kept = prepareAgainstCommitSha
    ? ""
    : await readFile(runnerComplete, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
  if (!kept) {
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true, mode: 0o700 });
  }
  let input = await storage.readInput(queueId);
  if (!input) {
    // Firestore serves the historical read only near the reservation cutoff.
    // After the input is frozen, no attempt reads the database for content again.
    if (now() - batch.cutoffAt.toMillis() > MAX_PUBLIC_ARTIFACT_CUTOFF_AGE_MILLIS) {
      operatorError(
        prepareAgainstCommitSha
          ? "The preparation expired before its input was frozen; use a new operation id"
          : "The reservation expired before its input was frozen; retire it and use a new operation id",
      );
    }
    input = await storage.freezeInput(
      queueId,
      await dependencies.readContent(
        firestore,
        { buildBatchId, commitSha, ...(prepareAgainstCommitSha ? { preparationId: queueId } : {}) },
        stateDirectory,
      ),
    );
  }
  const identity: CloudPublicationIdentity = {
    queueId,
    buildBatchId,
    commitSha,
    inputSha256: createHash("sha256").update(input).digest("hex"),
  };

  // The first complete build of this input wins. A retry stages those stored
  // bytes; a second build can differ, because external feeds change.
  setStage("checkpoint restore");
  let prepared: PreparedArtifact;
  if (kept) {
    if (kept !== identity.inputSha256)
      operatorError("The kept runner build belongs to another input; use a new operation id");
    prepared = await dependencies.readPreparedArtifact(directory);
  } else if (await storage.restoreArtifact(identity, directory)) {
    prepared = await dependencies.readPreparedArtifact(directory);
  } else {
    setStage("input freeze");
    const retained = path.join(stateDirectory, "inputs", queueId);
    await rm(retained, { recursive: true, force: true });
    await mkdir(retained, { recursive: true, mode: 0o700 });
    await writeFile(path.join(retained, "input.json"), input, { mode: 0o600 });
    await dependencies.freezeExternalInputs({
      buildBatchId,
      commitSha,
      buildEnvironment,
      mediaManagerCredential,
      artifactReceiptPath: path.join(retained, "artifact-inventory.json"),
      retainedInputDirectory: retained,
      readRetainedVideoCatalog: readCatalog,
    });
    stopIfInterrupted();
    setStage("build");
    // A stale compiled graph from another source must never be staged.
    await rm(rendererDirectory, { recursive: true, force: true });
    // The build script names its offline retained-input mode "background". The
    // reservation and the identity stay those of this release.
    // Detached preparation reports a controlled error instead of child logs.
    const artifactReceipt = await dependencies.build({
      buildBatchId,
      commitSha,
      retainedInputDirectory: retained,
      artifactReceiptPath: path.join(directory, "artifact-inventory.json"),
      ...(prepareAgainstCommitSha ? { forwardBuildOutput: false } : {}),
      buildEnvironment: {
        ...buildEnvironment,
        PUBLIC_ARTIFACT_BATCH_MODE: "background",
        CMS_DEPLOYMENT_ENVIRONMENT: target.environment,
      },
    });
    // The build child has ended here, so the checkout is quiet again.
    stopIfInterrupted();
    prepared = await dependencies.prepareArtifact({
      artifactReceipt,
      distDirectory,
      outputPath: path.join(directory, "prepared-worker.json"),
    });
    if (!(await lstat(path.join(rendererDirectory, "renderer-release.json"))).isFile()) {
      operatorError("The compiled renderer is missing");
    }
    await cp(distDirectory, path.join(directory, "dist"), { recursive: true, errorOnExist: true });
    await cp(rendererDirectory, path.join(directory, "renderer"), { recursive: true, errorOnExist: true });
  }
  if (
    prepared.commitSha !== commitSha ||
    prepared.buildBatchId !== buildBatchId ||
    prepared.generation !== batch.generation
  ) {
    operatorError("The built artifact differs from its reservation");
  }
  await assertReleaseRendererSeals(directory, commitSha, target.environment);
  stopIfInterrupted();
  if (prepareAgainstCommitSha) {
    await readPreparedPublicBuildSettings(directory, commitSha, expectedValues!);
    setStage("checkpoint upload");
    const { artifactCheckpointDigest } = await dependencies.checkpoint({
      storage,
      identity,
      directory,
      onRestore: () => setStage("checkpoint restore"),
    });
    // Check the restored checkpoint, including the first-complete-build winner.
    setStage("checkpoint restore");
    const publicBuildSettings = await readPreparedPublicBuildSettings(directory, commitSha, expectedValues!);
    setStage("checkpoint record");
    await dependencies.recordCheckpoint({
      firestore,
      preparationId: queueId,
      commitSha,
      inputSha256: identity.inputSha256,
      artifactCheckpointDigest,
      preparedArtifact: prepared,
      publicBuildSettings,
      ...scoped,
    });
    return {
      queueId,
      buildBatchId,
      commitSha,
      generation: batch.generation,
      artifactDigest: prepared.artifactDigest,
      artifactCheckpointDigest,
      status: "prepared" as const,
    };
  }
  // A publication that went live or became eligible meanwhile supersedes this reservation.
  // One that does so after this read fails the runner's upload or lease, and the
  // runner starts a new operation from there (jawn-ops release runner).
  const current = (await firestore.doc("system/publicDeployment").get()).data();
  if (!current || current.activeGeneration >= batch.generation || current.newestEligibleGeneration > batch.generation) {
    operatorError("A newer publication superseded this reservation during staging; use a new operation id");
  }
  if (!kept) {
    // Written once and whole, so an interrupted retry never truncates it.
    await writeFile(`${runnerComplete}.partial`, identity.inputSha256, { mode: 0o600 });
    await rename(`${runnerComplete}.partial`, runnerComplete);
  }
  return {
    queueId,
    buildBatchId,
    commitSha,
    generation: batch.generation,
    artifactDigest: prepared.artifactDigest,
    directory,
    status: "staged-for-runner" as const,
  };
}

/** Retires a reservation of this producer that will never be staged. A staged
 * request, a candidate or a queue row belongs to another owner and refuses. */
export async function retireCmsPublicationCloudReleaseReservation({
  firestore,
  queueId,
  commitSha,
  target = PRODUCTION,
  serverTimestamp = () => firebaseAdminRuntime.FieldValue.serverTimestamp(),
}: {
  firestore: Firestore;
  queueId: string;
  commitSha: string;
  target?: PublicationTarget;
  serverTimestamp?: () => unknown;
}) {
  const CLOUD_SERIALIZER_ID = target.serializerId;
  if (!QUEUE_ID.test(queueId ?? "") || !COMMIT_SHA.test(commitSha ?? ""))
    operatorError("The cloud release input is invalid");
  const buildBatchId = `cms-${queueId}`;
  const batchRef = firestore.doc(`system/publicDeployment/buildBatches/${buildBatchId}`);
  return firestore.runTransaction(async (transaction) => {
    const [batch, pointer, request, candidate, queue] = await Promise.all([
      transaction.get(batchRef),
      transaction.get(firestore.doc("system/publicDeployment")),
      transaction.get(firestore.doc(`${cloudReleaseCollection(CLOUD_SERIALIZER_ID)}/${queueId}`)),
      transaction.get(batchRef.collection("candidates").doc("worker")),
      transaction.get(firestore.doc(`cmsPublishQueue/${queueId}`)),
    ]);
    const stored = batch.data();
    const active = pointer.data();
    if (!stored || !active) operatorError("The cloud release reservation does not exist");
    if (stored.runtime?.owner !== "cloudflare" || stored.commitSha !== commitSha) {
      operatorError("This reservation does not belong to the cloud release");
    }
    const result = { queueId, buildBatchId, commitSha, generation: stored.generation, status: "retired" as const };
    if (stored.status === "retired") {
      assertPublicDeploymentRetiredCloudReleaseBatch(stored, buildBatchId);
      return result;
    }
    assertPublicDeploymentReservedBatch(stored, buildBatchId);
    if (request.exists || candidate.exists || queue.exists) {
      operatorError("This reservation has a release request, a candidate or a queue row; it cannot be retired");
    }
    if (active.state !== "idle") operatorError("A public deployment is in progress");
    transaction.set(batchRef, {
      ...stored,
      status: "retired",
      retiredAt: serverTimestamp(),
      retirementReceipt: {
        schemaVersion: 1,
        reason: "cloud_release_not_staged",
        originalOwner: "cloudflare",
        activeGeneration: active.activeGeneration,
        activeCommitSha: active.activeCommitSha,
        activeDeploymentId: active.activeDeploymentId,
      },
    });
    return result;
  });
}

function controlledErrorMessage(error: unknown): string {
  return (
    operatorErrorMessage(error) ??
    "The cloud release command did not complete; read the reservation and release request before a retry"
  );
}

export async function main(args = process.argv.slice(2), environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  let app: App | undefined;
  let storage: Storage | undefined;
  try {
    assertProductionFirestoreRouting(environment);
    const target = cloudReleaseTarget(environment);
    const parsed = parseReleaseArguments(args);
    const { action, queueId, commitSha } = parsed;
    if (parsed.action === "prepare") expectedPublicBuildValues(commitSha, environment);
    // The account must belong to the target project, so a mixed credential refuses.
    const serviceAccount = parseCmsPublicationFirebaseServiceAccount(
      readFileSync(FIREBASE_CREDENTIAL_FD, "utf8"),
      target.projectId,
    );
    const initialize = () =>
      firebaseAdminRuntime.getFirestore(
        (app = firebaseAdminRuntime.initializeApp(
          { credential: firebaseAdminRuntime.cert(serviceAccount), projectId: target.projectId },
          "cms-publication-cloud-release-operator",
        )),
      );
    if (parsed.action === "supersede-upload-exhausted" || parsed.action === "end-exhausted") {
      const end = parsed.action === "end-exhausted" ? endExhaustedCloudRelease : supersedeUploadExhaustedCloudRelease;
      const result = await end({ firestore: initialize(), queueId, commitSha, apply: parsed.apply, target });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    if (parsed.action === "retry") {
      const result = await retryCmsPublicationCloudRelease({
        firestore: initialize(),
        queueId,
        commitSha,
        oldCommitSha: parsed.oldCommitSha,
        apply: parsed.apply,
        target,
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    if (action === "retire") {
      const retired = await retireCmsPublicationCloudReleaseReservation({
        firestore: initialize(),
        queueId,
        commitSha,
        target,
      });
      process.stdout.write(`${JSON.stringify(retired)}\n`);
      return;
    }
    const stateDirectory = environment.CMS_PUBLICATION_RELEASE_STATE_DIRECTORY ?? "";
    if (!path.isAbsolute(stateDirectory)) operatorError("The cloud release state directory is required");
    const buildEnvironment = parseCmsPublicationPublicBuildEnvironment(environment, target.environment);
    const storageCredential = parsePreviewStorageCredential(readFileSync(STORAGE_CREDENTIAL_FD, "utf8"));
    const mediaManagerCredential = parseCmsPublicationMediaManagerCredential(
      readFileSync(MEDIA_MANAGER_CREDENTIAL_FD, "utf8"),
    );
    storage = createCmsPublicationCloudStorage({ ...storageCredential, includeRenderer: true, target });
    const firestore = initialize();
    const result = await stageCmsPublicationCloudRelease({
      firestore,
      storage,
      queueId,
      commitSha,
      stateDirectory,
      mediaManagerCredential,
      buildEnvironment,
      target,
      readRetainedVideoCatalog: async () => {
        const input = (await firestore.doc(PUBLIC_CONTEXT_PATH).get()).data()?.externalInputs;
        return readRetainedVideoCatalog(input, createPostBackgroundStorage(target.backgroundBucket, app));
      },
      ...(parsed.action === "prepare" ? { prepareAgainstCommitSha: parsed.oldCommitSha } : {}),
      interrupted: installInterruptGuard(),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    if (error instanceof PrepareStageError) {
      process.stderr.write(`Cloud release refused: ${error.diagnostic}\n`);
      // The release driver matches existing operator refusals by their full text.
      if (error.refusalMessage !== undefined) process.stderr.write(`Cloud release refused: ${error.refusalMessage}\n`);
    } else {
      process.stderr.write(`Cloud release refused: ${controlledErrorMessage(error)}\n`);
    }
    process.exitCode = 1;
  } finally {
    storage?.close();
    if (app)
      await firebaseAdminRuntime.deleteApp(app).catch(() => {
        process.exitCode = 1;
      });
  }
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  void main();
}
