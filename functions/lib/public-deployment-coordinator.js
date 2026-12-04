"use strict";
const { operatorRefusal } = require("./operator-refusal");

const { assertNoBuildCandidateInTransaction } = require("./no-build-post-publication");
const { assertNoBuildPageCandidateInTransaction } = require("./no-build-page-candidate");

const { runtimeFields, assertPublicationOwner, assertRuntimeSource } = require("./publication-runtime-owner");
const { cmsPublicationRuntimeRef, projectCmsPublicationRuntimeControl } = require("./cms-publication-runtime-control");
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
  const job = (await transaction.get(firestore.doc(`cmsPublicationSerializerJournals/${(control.cloud ?? control).serializerId}`))).data()?.job;
  return job ? { queueId: job.queueId ?? null, commitSha: job.commitSha ?? null, createdAt: job.createdAt ?? null } : null;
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
      const plan = planPublicDeploymentLeaseAcquisition(pointer, batch);

      if (plan.action === "busy") {
        return { action: plan.action, idempotent: false, candidate };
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
      if (plan.action === "acquire") {
        const journal = await switchJournalJob(firestore, transaction, buildBatchId);
        if (journal) return { action: "busy", idempotent: false, candidate, journal };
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
      transaction.set(pointerRef, {
        ...pointer,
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
      return { action: plan.action, idempotent: false, candidate };
    },
  );

  if (transactionResult.action === "busy") {
    return { outcome: "busy", idempotent: false, ...(transactionResult.journal ? { journal: transactionResult.journal } : {}) };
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
  };
}

function publicDeploymentWriteRef(firestore, buildBatchId) {
  return publicDeploymentRef(firestore).collection("deploymentWrites").doc(buildBatchId);
}

// The provider takes no expected version, so a lease sends one deployment
// write, recorded in two steps: {sent: false} right after the lease is
// taken, {sent: true} committed before the write is sent. Only a held lease
// whose record says sent: false is proven unwritten, so its next attempt may
// send it. No record (a lease of older code or of another writer) or a record
// of another lease proves nothing and is only read: a lost write can still
// land, also after a later release.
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

async function recordPublicDeploymentLease({ firestore, lease }) {
  return firestore.runTransaction(async (transaction) => {
    const { held, markerRef, marker } = await heldDeploymentWrite(firestore, lease, transaction);
    if (!held) return "not-held";
    if (!marker) transaction.set(markerRef, { schemaVersion: 1, leaseToken: lease.leaseToken, sent: false });
    return "recorded";
  });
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

// A write the provider refused every time took no effect. When the deadline
// ends its retries, its record goes back to unsent, so the next attempt of
// the same lease sends it (#1030).
async function releasePublicDeploymentWrite({ firestore, lease }) {
  return firestore.runTransaction(async (transaction) => {
    const { held, markerRef, marker } = await heldDeploymentWrite(firestore, lease, transaction);
    if (!held || marker?.sent !== true) return "not-held";
    transaction.update(markerRef, { sent: false });
    return "released";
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
  recordPublicDeploymentLease,
  releasePublicDeploymentWrite,
  publicBuildBatchRef,
  publicDeploymentRef,
  publicWorkerCandidateRef,
  reservePublicBuildBatch,
};
