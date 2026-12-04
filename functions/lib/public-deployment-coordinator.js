"use strict";
const { operatorRefusal } = require("./operator-refusal");

const { assertNoBuildCandidateInTransaction } = require("./no-build-post-publication");
const { assertNoBuildPageCandidateInTransaction } = require("./no-build-page-candidate");

const { runtimeFields, assertPublicationOwner, assertRuntimeSource } = require("./publication-runtime-owner");
const { cmsPublicationRuntimeRef, projectCmsPublicationRuntimeControl } = require("./cms-publication-runtime-control");
const { settledPublicDeploymentPointer } = require("./public-deployment-pointer");
const { randomUUID } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const {
  PUBLIC_DEPLOYMENT_SCHEMA_VERSION,
  PublicDeploymentStateError,
  assertPublicDeploymentLeaseBatch,
  assertPublicDeploymentPointer,
  initialPublicDeploymentPointer,
  isCommitSha,
  isPublicDeploymentIdentifier,
  planPublicDeploymentLeaseAcquisition,
  projectPublicBuildSupersession,
  projectPublicBuildReservation,
  projectPublicDeploymentLease,
  RECONCILING_LEASE,
} = require("./public-deployment");
const {
  assertPublicWorkerCandidateMatchesBatch,
  assertPublicWorkerCandidateDatabase,
} = require("./public-worker-candidate");

function publicDeploymentRef(firestore) {
  return firestore.collection("system").doc("publicDeployment");
}

function publicBuildBatchRef(firestore, buildBatchId) {
  return publicDeploymentRef(firestore)
    .collection("buildBatches")
    .doc(buildBatchId);
}

function publicWorkerCandidateRef(firestore, buildBatchId) {
  return publicBuildBatchRef(firestore, buildBatchId)
    .collection("candidates")
    .doc("worker");
}

function exactRetry(batch, { buildBatchId, commitSha }) {
  const reservation = projectPublicBuildReservation(batch, buildBatchId);
  if (reservation.commitSha !== commitSha) {
    throw operatorRefusal(new PublicDeploymentStateError(
      "This public build batch belongs to a different commit",
    ));
  }
  return reservation;
}

function exactLeaseBatch(batch, { buildBatchId, commitSha }) {
  const validated = assertPublicDeploymentLeaseBatch(batch, buildBatchId);
  if (validated.commitSha !== commitSha) {
    throw operatorRefusal(new PublicDeploymentStateError(
      "This public build batch belongs to a different commit",
    ));
  }
  return validated;
}

async function reservePublicBuildBatch({ firestore, buildBatchId, commitSha, staticPostQueueId, runtime, target }) {
  if (!firestore || typeof firestore.runTransaction !== "function") {
    throw operatorRefusal(new PublicDeploymentStateError("firestore is required"));
  }
  if (!isPublicDeploymentIdentifier(buildBatchId)) {
    throw operatorRefusal(new PublicDeploymentStateError("buildBatchId is invalid"));
  }
  if (!isCommitSha(commitSha)) {
    throw operatorRefusal(new PublicDeploymentStateError("commitSha is invalid"));
  }

  const executor = runtime ?? { owner: "node-compute", release: commitSha };
  assertPublicWorkerCandidateDatabase(firestore, target);
  assertRuntimeSource(executor, commitSha);
  const pointerRef = publicDeploymentRef(firestore);
  const batchRef = publicBuildBatchRef(firestore, buildBatchId);
  const releaseId = /^cms-([A-Za-z0-9]{20})$/.exec(buildBatchId)?.[1];
  const preparationRef = releaseId ? firestore.doc(`system/publicReleasePreparations/entries/${releaseId}`) : null;
  const idempotent = await firestore.runTransaction(async (transaction) => {
    const [pointerSnapshot, batchSnapshot, preparationSnapshot] = await Promise.all([
      transaction.get(pointerRef),
      transaction.get(batchRef),
      preparationRef ? transaction.get(preparationRef) : null,
    ]);
    await require("./public-release-writer-fence").assertNoReleaseWriterInTransaction({ firestore, transaction });
    // A detached input has an earlier cutoff. Ordinary reservation must never
    // reuse its operation id; a separate promotion owns that exact identity.
    if (preparationSnapshot?.exists) {
      throw operatorRefusal(new PublicDeploymentStateError("This operation id belongs to a detached release preparation"));
    }
    const pointer = pointerSnapshot.exists
      ? assertPublicDeploymentPointer(pointerSnapshot.data())
      : initialPublicDeploymentPointer();

    if (batchSnapshot.exists) {
      assertPublicationOwner(batchSnapshot.data(), executor);
      const reservation = exactRetry(batchSnapshot.data(), {
        buildBatchId,
        commitSha,
      });
      if (pointer.lastReservedGeneration < reservation.generation) {
        throw operatorRefusal(new PublicDeploymentStateError(
          "The public deployment generation counter regressed",
        ));
      }
      return true;
    }

    const staticInput = await require("./no-build-post-static-return").staticInputForQueueInTransaction({
        firestore, transaction, queueId: staticPostQueueId,
      });
    // Static input binds only to the exact queue's own build batch.
    if (staticInput && staticPostQueueId !== undefined && buildBatchId !== `cms-${staticPostQueueId}`) {
      throw operatorRefusal(new PublicDeploymentStateError("The static Post reservation queue is invalid"));
    }
    const generation = pointer.lastReservedGeneration + 1;
    if (!Number.isSafeInteger(generation)) {
      throw operatorRefusal(new PublicDeploymentStateError(
        "No public deployment generation is available",
      ));
    }
    const timestamp = FieldValue.serverTimestamp();
    const batch = {
      ...runtimeFields(runtime),
      schemaVersion: PUBLIC_DEPLOYMENT_SCHEMA_VERSION,
      buildBatchId,
      generation,
      status: "reserved",
      commitSha,
      // Lease acquisition must capture the then-active predecessor for its CAS.
      reservedAgainstGeneration: pointer.activeGeneration,
      reservedAgainstDeploymentId: pointer.activeDeploymentId,
      reservedAgainstCommitSha: pointer.activeCommitSha,
      cutoffAt: timestamp,
      reservedAt: timestamp,
      ...(staticInput ? { noBuildStaticInput: staticInput } : {}),
    };
    const coordinator = {
      ...pointer,
      lastReservedGeneration: generation,
      updatedAt: timestamp,
    };
    transaction.set(pointerRef, coordinator);
    transaction.set(batchRef, batch);
    return false;
  });

  const batchSnapshot = await batchRef.get();
  if (!batchSnapshot.exists) {
    throw operatorRefusal(new PublicDeploymentStateError(
      "The public deployment reservation was not persisted",
    ));
  }
  const batch = exactRetry(batchSnapshot.data(), {
    buildBatchId,
    commitSha,
  });
  return { idempotent, batch };
}

// The publisher's journal job, when this batch carries the runner's switch intent.
async function switchJournalJob(firestore, transaction, buildBatchId) {
  const intent = await transaction.get(publicDeploymentRef(firestore).collection("publisherSwitches").doc(buildBatchId));
  if (!intent.exists) return null;
  const control = projectCmsPublicationRuntimeControl(await transaction.get(cmsPublicationRuntimeRef(firestore)));
  if (!control) return null;
  const journalRef = firestore.doc(`cmsPublicationSerializerJournals/${(control.cloud ?? control).serializerId}`);
  const job = (await transaction.get(journalRef)).data()?.job;
  return job ? { queueId: job.queueId ?? null, commitSha: job.commitSha ?? null, createdAt: job.createdAt ?? null,
    held: { journalRef, buildBatchId: job.buildBatchId ?? null } } : null;
}

// Ends the held reconciling lease's batch, switch intent, journal job and
// request in the transaction that leases the next release (#1072).
function supersedeReconcilingLease({ firestore, transaction, reconciling, heldJob, batch, timestamp }) {
  transaction.set(reconciling.ref, {
    ...reconciling.batch,
    status: "superseded",
    supersededReason: RECONCILING_LEASE,
    supersededAt: timestamp,
    supersededByGeneration: batch.generation,
    supersededByBuildBatchId: batch.buildBatchId,
  });
  transaction.delete(publicDeploymentRef(firestore).collection("publisherSwitches").doc(reconciling.batch.buildBatchId));
  if (!heldJob) return;
  transaction.update(heldJob.journalRef, { job: null });
  if (heldJob.request.exists) {
    transaction.update(heldJob.requestRef, { status: "superseded", nextAttemptAt: null, failureReason: null });
  }
}

async function acquirePublicDeploymentLease({
  firestore,
  buildBatchId,
  commitSha,
  runtime,
  target,
}) {
  if (!firestore || typeof firestore.runTransaction !== "function") {
    throw operatorRefusal(new PublicDeploymentStateError("firestore is required"));
  }
  if (!isPublicDeploymentIdentifier(buildBatchId)) {
    throw operatorRefusal(new PublicDeploymentStateError("buildBatchId is invalid"));
  }
  if (!isCommitSha(commitSha)) {
    throw operatorRefusal(new PublicDeploymentStateError("commitSha is invalid"));
  }

  const executor = runtime ?? { owner: "node-compute", release: commitSha };
  assertPublicWorkerCandidateDatabase(firestore, target);
  assertRuntimeSource(executor, commitSha);
  const pointerRef = publicDeploymentRef(firestore);
  const batchRef = publicBuildBatchRef(firestore, buildBatchId);
  const candidateRef = publicWorkerCandidateRef(firestore, buildBatchId);
  const serverOwnedLeaseToken = randomUUID();
  const transactionResult = await firestore.runTransaction(
    async (transaction) => {
      const [pointerSnapshot, batchSnapshot, candidateSnapshot] = await Promise.all([
        transaction.get(pointerRef),
        transaction.get(batchRef),
        transaction.get(candidateRef),
      ]);
      await require("./public-release-writer-fence").assertNoReleaseWriterInTransaction({ firestore, transaction });
      if (
        !pointerSnapshot.exists ||
        !batchSnapshot.exists
      ) {
        throw operatorRefusal(new PublicDeploymentStateError(
          "The public deployment reservation does not exist",
        ));
      }

      const pointer = assertPublicDeploymentPointer(pointerSnapshot.data());
      const batch = exactLeaseBatch(batchSnapshot.data(), {
        buildBatchId,
        commitSha,
      });
      if (!candidateSnapshot.exists) {
        throw operatorRefusal(new PublicDeploymentStateError(
          "The prepared public Worker candidate does not exist",
        ));
      }
      assertPublicationOwner(batch, executor);
      const candidate = assertPublicWorkerCandidateMatchesBatch(
        candidateSnapshot.data(),
        batch,
        { target },
      );
      const reconcilingWrite = pointer.state === "reconciling"
        ? (await transaction.get(publicDeploymentWriteRef(firestore, pointer.candidateBuildBatchId))).data()
        : undefined;
      const plan = planPublicDeploymentLeaseAcquisition(pointer, batch, reconcilingWrite);

      if (plan.action === "busy") {
        return { action: plan.action, idempotent: false, candidate,
          reconcilingWrite: plan.reconcilingWrite, reconcilingBuildBatchId: plan.reconcilingBuildBatchId };
      }
      if (plan.action === "retry") {
        return { action: plan.action, idempotent: true, candidate };
      }
      if (plan.action === "supersede" && batch.status === "superseded") {
        return { action: plan.action, idempotent: true, candidate };
      }

      // The runner's lease waits while the publisher's journal holds a release
      // job: the publisher after the switch refuses a job of another source.
      // Once a lease is held no publisher claims a new job (#1047). An
      // exhausted job never clears: the runner's run-start check stops on it
      // before anything is reserved, and its ten-minute bound names the job.
      // The publisher's job for the reconciling lease itself never clears on
      // its own: the publisher waits for idle. The take-over ends it with the lease.
      let heldJob = null;
      if (plan.action === "acquire" || plan.action === "supersede_reconciling") {
        const found = await switchJournalJob(firestore, transaction, buildBatchId);
        if (found) {
          const { held, ...journal } = found;
          if (plan.action !== "supersede_reconciling" || held.buildBatchId !== plan.reconcilingBuildBatchId) {
            return { action: "busy", idempotent: false, candidate, journal };
          }
          const requestRef = held.journalRef.collection("releases").doc(journal.queueId);
          heldJob = { journalRef: held.journalRef, requestRef, request: await transaction.get(requestRef) };
        }
      }
      // The held lease is reconciling with its deployment write proven unsent
      // (#1072). Its batch is superseded with its lease receipt kept, and this
      // lease starts from the pointer's settled active release.
      let reconciling = null;
      if (plan.action === "supersede_reconciling") {
        const heldRef = publicBuildBatchRef(firestore, plan.reconcilingBuildBatchId);
        const held = await transaction.get(heldRef);
        // The held batch must match the pointer's reconciling lease exactly.
        if (!held.exists || planPublicDeploymentLeaseAcquisition(pointer, held.data()).action !== "retry") {
          throw operatorRefusal(new PublicDeploymentStateError("The public deployment lease receipt is invalid"));
        }
        reconciling = { ref: heldRef, batch: held.data() };
      }

      const timestamp = FieldValue.serverTimestamp();
      if (plan.action === "supersede") {
        transaction.set(batchRef, {
          ...batch,
          status: "superseded",
          supersededReason: "newer_eligible_generation",
          supersededAt: timestamp,
          supersededByGeneration: plan.supersededByGeneration,
          supersededByBuildBatchId: plan.supersededByBuildBatchId,
        });
        return { action: plan.action, idempotent: false, candidate };
      }

      await assertNoBuildCandidateInTransaction({ firestore, transaction, candidate });
      await assertNoBuildPageCandidateInTransaction({ firestore, transaction, candidate });
      const predecessor = {
        predecessorGeneration: pointer.activeGeneration,
        predecessorDeploymentId: pointer.activeDeploymentId,
        predecessorCommitSha: pointer.activeCommitSha,
      };
      if (reconciling) supersedeReconcilingLease({ firestore, transaction, reconciling, heldJob, batch, timestamp });
      transaction.set(pointerRef, {
        ...settledPublicDeploymentPointer(pointer),
        state: "deploying",
        ...runtimeFields(batch.runtime),
        leaseToken: serverOwnedLeaseToken,
        leaseAcquiredAt: timestamp,
        candidateGeneration: batch.generation,
        candidateBuildBatchId: batch.buildBatchId,
        candidateCommitSha: batch.commitSha,
        ...predecessor,
        updatedAt: timestamp,
      });
      transaction.set(batchRef, {
        ...batch,
        status: "deploying",
        leaseToken: serverOwnedLeaseToken,
        leaseAcquiredAt: timestamp,
        ...predecessor,
      });
      // The lease and its unsent write record commit together, so a retry
      // after any stop can tell "never sent" from "unknown" (#1055).
      transaction.set(publicDeploymentWriteRef(firestore, buildBatchId),
        { schemaVersion: 1, leaseToken: serverOwnedLeaseToken, sent: false });
      return {
        action: "acquire",
        idempotent: false,
        candidate,
        ...(reconciling ? { supersededReconciling: {
          buildBatchId: reconciling.batch.buildBatchId,
          generation: reconciling.batch.generation,
          commitSha: reconciling.batch.commitSha,
          reconcilingAt: reconciling.batch.reconcilingAt.toDate().toISOString(),
        } } : {}),
      };
    },
  );

  if (transactionResult.action === "busy") {
    return { outcome: "busy", idempotent: false,
      ...(transactionResult.journal ? { journal: transactionResult.journal } : {}),
      ...(transactionResult.reconcilingWrite ? {
        reconcilingWrite: transactionResult.reconcilingWrite,
        reconcilingBuildBatchId: transactionResult.reconcilingBuildBatchId,
      } : {}) };
  }

  const batchSnapshot = await batchRef.get();
  if (!batchSnapshot.exists) {
    throw operatorRefusal(new PublicDeploymentStateError(
      "The public deployment lease result was not persisted",
    ));
  }
  const batch = exactLeaseBatch(batchSnapshot.data(), {
    buildBatchId,
    commitSha,
  });
  if (transactionResult.action === "supersede") {
    return {
      outcome: "superseded",
      idempotent: transactionResult.idempotent,
      supersession: projectPublicBuildSupersession(batch, buildBatchId),
    };
  }
  return {
    outcome: "acquired",
    idempotent: transactionResult.idempotent,
    lease: projectPublicDeploymentLease(batch, buildBatchId),
    candidate: transactionResult.candidate,
    ...(transactionResult.supersededReconciling ? { supersededReconciling: transactionResult.supersededReconciling } : {}),
  };
}

function publicDeploymentWriteRef(firestore, buildBatchId) {
  return publicDeploymentRef(firestore).collection("deploymentWrites").doc(buildBatchId);
}

// The provider takes no expected version, so a lease sends one deployment
// write, recorded in two steps: {sent: false} in the transaction that takes
// the lease, {sent: true} committed before the write is sent. Only a held
// lease whose record says sent: false is proven unwritten, so its next attempt
// may send it. No record (a lease of older code) or a record of another lease
// proves nothing and is only read: a lost write can still land, also after a
// later release.
async function heldDeploymentWrite(firestore, lease, transaction) {
  if (!firestore || typeof firestore.runTransaction !== "function" || !isPublicDeploymentIdentifier(lease?.buildBatchId) ||
      typeof lease.leaseToken !== "string" || !lease.leaseToken) {
    throw operatorRefusal(new PublicDeploymentStateError("The deployment write record is invalid"));
  }
  const markerRef = publicDeploymentWriteRef(firestore, lease.buildBatchId);
  const [pointerSnapshot, markerSnapshot] = await transaction.getAll(publicDeploymentRef(firestore), markerRef);
  const pointer = pointerSnapshot.data();
  const held = ["deploying", "reconciling"].includes(pointer?.state) && pointer.candidateBuildBatchId === lease.buildBatchId &&
    pointer.leaseToken === lease.leaseToken;
  const marker = markerSnapshot.data();
  return { held, markerRef, marker: marker?.leaseToken === lease.leaseToken ? marker : undefined };
}

async function claimPublicDeploymentWrite({ firestore, lease }) {
  return firestore.runTransaction(async (transaction) => {
    const { held, markerRef, marker } = await heldDeploymentWrite(firestore, lease, transaction);
    if (!held) return "not-held";
    if (marker?.sent !== false) return marker ? "sent" : "unrecorded";
    transaction.update(markerRef, { sent: true });
    return "claimed";
  });
}

/** "unsent", "sent", or "absent" (no record of this lease). */
async function readPublicDeploymentWrite({ firestore, lease }) {
  const marker = (await publicDeploymentWriteRef(firestore, lease.buildBatchId).get()).data();
  if (marker?.leaseToken !== lease.leaseToken) return "absent";
  return marker.sent === false ? "unsent" : "sent";
}

module.exports = {
  acquirePublicDeploymentLease,
  claimPublicDeploymentWrite,
  readPublicDeploymentWrite,
  publicBuildBatchRef,
  publicDeploymentRef,
  publicWorkerCandidateRef,
  reservePublicBuildBatch,
};
