import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createRequire } from "node:module";
import adminPkg from "../helpers/firebase-admin.js";
import coordinatorModule from "../../functions/lib/public-deployment-coordinator.js";
import { openCmsPublicationCloudTokenJournal, PublicDeploymentInProgressError } from "../../site/scripts/cms-publication-cloud-token-journal";
import candidateStoreModule from "../../functions/lib/public-worker-candidate-store.js";
import candidateModule from "../../functions/lib/public-worker-candidate.js";

const admin = adminPkg;
const require = createRequire(import.meta.url);
const PROJECT = "demo-njpbs";
const { acquirePublicDeploymentLease, reservePublicBuildBatch } = coordinatorModule;
const { recordPublicWorkerCandidate } = candidateStoreModule;
const { publicWorkerCandidateTag } = candidateModule;
const {
  PublicDeploymentStateError,
} = require("../../functions/lib/public-deployment.js");
const { settlePublicDeploymentOutcome } = require("../../functions/lib/public-deployment-outcome-store.js");
let db;

async function clearFirestore() {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: "DELETE" }, db,
  );
}

async function storedPointer() {
  return (await db.collection("system").doc("publicDeployment").get()).data();
}

async function storedBatch(buildBatchId) {
  return (
    await db
      .collection("system")
      .doc("publicDeployment")
      .collection("buildBatches")
      .doc(buildBatchId)
      .get()
  ).data();
}

function reserve(buildBatchId, commitSha) {
  return reservePublicBuildBatch({
    firestore: db,
    buildBatchId,
    commitSha,
  });
}

function acquire(buildBatchId, commitSha) {
  return acquirePublicDeploymentLease({
    firestore: db,
    buildBatchId,
    commitSha,
  });
}

async function markReady(buildBatchId) {
  const pointerRef = db.collection("system").doc("publicDeployment");
  const batchRef = pointerRef.collection("buildBatches").doc(buildBatchId);
  await batchRef.update({
    status: "ready",
    readyAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  const batch = (await batchRef.get()).data();
  const manifestRef = batchRef.collection("manifests").doc("publicMedia");
  await Promise.all([
    manifestRef.set({
      buildBatchId,
      generation: batch.generation,
      commitSha: batch.commitSha,
      mediaManifestDigest: "c".repeat(64),
      ownerCount: 0,
      chunkCount: 0,
    }),
    manifestRef.collection("verifications").doc("complete").set({
      buildBatchId,
      generation: batch.generation,
      mediaManifestDigest: "c".repeat(64),
      ownerCount: 0,
      chunkCount: 0,
      verifiedAt: batch.readyAt,
    }),
  ]);
  const artifactDigest = batch.generation.toString(16).padStart(64, "0");
  return recordPublicWorkerCandidate({
    firestore: db,
    candidate: {
      schemaVersion: 1,
      buildBatchId,
      generation: batch.generation,
      commitSha: batch.commitSha,
      workerName: "njpbs-production",
      workerVersionId: "11111111-1111-4111-8111-111111111111",
      workerVersionTag: publicWorkerCandidateTag({
        generation: batch.generation,
        artifactDigest,
      }),
      versionCreatedOn: "2026-08-27T20:00:00.000Z",
      artifactDigest,
      artifactReceiptDigest: "e".repeat(64),
      publicationReceiptDigest: "f".repeat(64),
      mediaManifestDigest: "c".repeat(64),
      artifactFileCount: 100,
      artifactBytes: 1_000_000,
      wranglerVersion: "4.123.0",
    },
  });
}

beforeAll(() => {
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = isolatedFirestore("public-deployment-coordinator.test.js");
});

beforeEach(clearFirestore);

afterAll(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

describe("reservePublicBuildBatch", () => {
  it("initializes one fail-closed generation", async () => {
    const result = await reserve(
      "11111111-1111-4111-8111-111111111111",
      "a".repeat(40),
    );

    expect(result.idempotent).toBe(false);
    expect(result).not.toHaveProperty("coordinator");
    const pointer = await storedPointer();
    expect(pointer).toMatchObject({
      schemaVersion: 1,
      state: "idle",
      mediaLifecycleReady: false,
      activeGeneration: 0,
      lastReservedGeneration: 1,
      newestEligibleGeneration: 0,
      newestEligibleBuildBatchId: null,
    });
    expect(result.batch).toMatchObject({
      buildBatchId: "11111111-1111-4111-8111-111111111111",
      generation: 1,
      reservedAgainstGeneration: 0,
      reservedAgainstDeploymentId: null,
      reservedAgainstCommitSha: null,
    });
    expect(result.batch.cutoffAt.toMillis()).toBeGreaterThan(0);
    expect(result.batch.reservedAt.toMillis()).toBe(
      result.batch.cutoffAt.toMillis(),
    );
    expect(pointer.updatedAt.toMillis()).toBe(
      result.batch.reservedAt.toMillis(),
    );
    expect(await storedBatch(result.batch.buildBatchId)).toEqual({
      ...result.batch,
      status: "reserved",
    });
  });

  it("cannot replace the authoritative Firestore server timestamp", async () => {
    const injectedTimestamp = vi.fn(() => ({}));
    const result = await reservePublicBuildBatch({
      firestore: db,
      buildBatchId: "build-one",
      commitSha: "a".repeat(40),
      serverTimestamp: injectedTimestamp,
    });

    expect(injectedTimestamp).not.toHaveBeenCalled();
    expect(result.batch.cutoffAt.toMillis()).toBeGreaterThan(0);
    expect(result.batch.reservedAt.toMillis()).toBe(
      result.batch.cutoffAt.toMillis(),
    );
  });

  it("reserves distinct generations in order", async () => {
    const first = await reserve("build-one", "a".repeat(40));
    const second = await reserve("build-two", "b".repeat(40));

    expect(first.batch.generation).toBe(1);
    expect(second.batch.generation).toBe(2);
    expect((await storedPointer()).lastReservedGeneration).toBe(2);
  });

  it("serializes concurrent reservations without reusing a generation", async () => {
    const results = await Promise.all([
      reserve("build-one", "a".repeat(40)),
      reserve("build-two", "b".repeat(40)),
    ]);

    expect(results.map((result) => result.batch.generation).sort()).toEqual([
      1, 2,
    ]);
    expect((await storedPointer()).lastReservedGeneration).toBe(2);
  });

  it("returns the exact reservation for an idempotent retry", async () => {
    const first = await reserve("build-one", "a".repeat(40));
    const retry = await reserve("build-one", "a".repeat(40));

    expect(retry.idempotent).toBe(true);
    expect(retry.batch).toEqual(first.batch);
    expect(retry).not.toHaveProperty("coordinator");
    expect((await storedPointer()).lastReservedGeneration).toBe(1);
  });

  it("returns the progressed batch for an exact retry", async () => {
    const first = await reserve("build-one", "a".repeat(40));
    await db
      .collection("system")
      .doc("publicDeployment")
      .collection("buildBatches")
      .doc("build-one")
      .update({ status: "deploying", leaseToken: "lease-one" });

    const retry = await reserve("build-one", "a".repeat(40));

    expect(retry.idempotent).toBe(true);
    expect(retry.batch).toEqual(first.batch);
    expect(retry.batch).not.toHaveProperty("status");
    expect(retry.batch).not.toHaveProperty("leaseToken");
    expect(retry).not.toHaveProperty("coordinator");
    expect((await storedPointer()).lastReservedGeneration).toBe(1);
  });

  it("captures the active receipt that generation eight reserved against", async () => {
    await db
      .collection("system")
      .doc("publicDeployment")
      .set({
        schemaVersion: 1,
        mediaLifecycleReady: true,
        state: "idle",
        activeGeneration: 7,
        activeDeploymentId: "deployment-7",
        activeCommitSha: "a".repeat(40),
        lastReservedGeneration: 7,
        newestEligibleGeneration: 7,
        newestEligibleBuildBatchId: "build-seven",
      });

    const result = await reserve("build-eight", "b".repeat(40));

    expect(result.batch).toMatchObject({
      generation: 8,
      reservedAgainstGeneration: 7,
      reservedAgainstDeploymentId: "deployment-7",
      reservedAgainstCommitSha: "a".repeat(40),
    });
    expect(await storedBatch("build-eight")).toEqual({
      ...result.batch,
      status: "reserved",
    });
    expect(await storedPointer()).toMatchObject({
      mediaLifecycleReady: true,
      activeGeneration: 7,
      activeDeploymentId: "deployment-7",
      activeCommitSha: "a".repeat(40),
      lastReservedGeneration: 8,
      newestEligibleGeneration: 7,
      newestEligibleBuildBatchId: "build-seven",
    });
  });

  it("rejects reuse of a build id for another commit", async () => {
    await reserve("build-one", "a".repeat(40));

    await expect(reserve("build-one", "b".repeat(40))).rejects.toThrow(
      "belongs to a different commit",
    );
    expect((await storedPointer()).lastReservedGeneration).toBe(1);
  });

  it("refuses to reserve against an unimplemented non-idle pointer", async () => {
    await db
      .collection("system")
      .doc("publicDeployment")
      .set({
        schemaVersion: 1,
        mediaLifecycleReady: false,
        state: "reconciling",
        activeGeneration: 7,
        activeDeploymentId: "deployment-7",
        activeCommitSha: "a".repeat(40),
        lastReservedGeneration: 8,
        newestEligibleGeneration: 8,
        newestEligibleBuildBatchId: "build-eight",
        leaseToken: "lease-8",
        candidateGeneration: 8,
        candidateBuildBatchId: "build-eight",
        candidateCommitSha: "b".repeat(40),
        leaseAcquiredAt: admin.firestore.Timestamp.fromDate(
          new Date("2026-08-14T12:00:00.000Z"),
        ),
        predecessorGeneration: 7,
        predecessorDeploymentId: "deployment-7",
        predecessorCommitSha: "a".repeat(40),
      });

    await expect(reserve("build-nine", "c".repeat(40))).rejects.toThrow(
      "coordinator is invalid",
    );
    expect(await storedPointer()).toMatchObject({
      state: "reconciling",
      leaseToken: "lease-8",
      candidateGeneration: 8,
      lastReservedGeneration: 8,
    });
    expect(await storedBatch("build-nine")).toBeUndefined();
  });

  it.each(["bad/id", ".", "..", "__reserved__"])(
    "rejects reserved or invalid Firestore build id %s without a write",
    async (buildBatchId) => {
      await expect(
        reserve(buildBatchId, "a".repeat(40)),
      ).rejects.toBeInstanceOf(PublicDeploymentStateError);
      expect((await db.collection("system").get()).empty).toBe(true);
    },
  );

  it.each(["a".repeat(39), "A".repeat(40)])(
    "rejects invalid commit identity %s",
    async (commitSha) => {
      await expect(reserve("build-one", commitSha)).rejects.toBeInstanceOf(
        PublicDeploymentStateError,
      );
      expect((await db.collection("system").get()).empty).toBe(true);
    },
  );

  it("rejects a malformed or regressed pointer without a write", async () => {
    await db
      .collection("system")
      .doc("publicDeployment")
      .set({
        schemaVersion: 1,
        mediaLifecycleReady: false,
        state: "idle",
        activeGeneration: 7,
        activeDeploymentId: "deployment-7",
        activeCommitSha: "a".repeat(40),
        lastReservedGeneration: 6,
        newestEligibleGeneration: 7,
        newestEligibleBuildBatchId: "build-seven",
      });

    await expect(reserve("build-eight", "b".repeat(40))).rejects.toThrow(
      "coordinator is invalid",
    );
    expect(await storedBatch("build-eight")).toBeUndefined();
  });
});

describe("acquirePublicDeploymentLease", () => {
  it("acquires one server-owned lease and captures the current active predecessor", async () => {
    await db.collection("system").doc("publicDeployment").set({
      schemaVersion: 1,
      mediaLifecycleReady: true,
      state: "idle",
      activeGeneration: 5,
      activeDeploymentId: "deployment-5",
      activeCommitSha: "a".repeat(40),
      lastReservedGeneration: 5,
      newestEligibleGeneration: 5,
      newestEligibleBuildBatchId: "build-five",
    });
    const reservation = await reserve("build-six", "b".repeat(40));
    await db.collection("system").doc("publicDeployment").update({
      activeGeneration: 4,
      activeDeploymentId: "deployment-4",
      activeCommitSha: "d".repeat(40),
    });
    await markReady("build-six");
    const injectedTimestamp = vi.fn(() => ({}));

    const result = await acquirePublicDeploymentLease({
      firestore: db,
      buildBatchId: "build-six",
      commitSha: "b".repeat(40),
      leaseToken: "caller-owned-token",
      serverTimestamp: injectedTimestamp,
    });

    expect(result.outcome).toBe("acquired");
    expect(result.idempotent).toBe(false);
    expect(result.lease.leaseToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(result.lease.leaseToken).not.toBe("caller-owned-token");
    expect(injectedTimestamp).not.toHaveBeenCalled();
    expect(result.lease).toMatchObject({
      buildBatchId: "build-six",
      generation: 6,
      predecessorGeneration: 4,
      predecessorDeploymentId: "deployment-4",
      predecessorCommitSha: "d".repeat(40),
    });
    expect(reservation.batch.reservedAgainstGeneration).toBe(5);
    expect(result.lease.leaseAcquiredAt.toMillis()).toBeGreaterThanOrEqual(
      (await storedBatch("build-six")).readyAt.toMillis(),
    );
    expect(result.lease).not.toHaveProperty("leaseExpiresAt");
    expect(await storedPointer()).toMatchObject({
      state: "deploying",
      mediaLifecycleReady: true,
      activeGeneration: 4,
      activeDeploymentId: "deployment-4",
      activeCommitSha: "d".repeat(40),
      lastReservedGeneration: 6,
      newestEligibleGeneration: 6,
      newestEligibleBuildBatchId: "build-six",
      candidateGeneration: 6,
      candidateBuildBatchId: "build-six",
      candidateCommitSha: "b".repeat(40),
      predecessorGeneration: 4,
    });
  });

  it("refuses the runner's lease while the publisher's journal holds a release job, then acquires (#1047)", async () => {
    const pointerRef = db.collection("system").doc("publicDeployment");
    await pointerRef.set({ schemaVersion: 1, mediaLifecycleReady: true, state: "idle", activeGeneration: 5,
      activeDeploymentId: "deployment-5", activeCommitSha: "a".repeat(40), lastReservedGeneration: 5,
      newestEligibleGeneration: 5, newestEligibleBuildBatchId: "build-five" });
    await reserve("build-six", "b".repeat(40));
    await markReady("build-six");
    await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: "a".repeat(40),
      serializerId: "local-serializer", cloud: { phase: "ready", commitSha: "a".repeat(40), serializerId: "cloudflare-publisher" } });
    const journal = db.doc("cmsPublicationSerializerJournals/cloudflare-publisher");
    const job = { queueId: "OLDJOB", commitSha: "a".repeat(40), createdAt: "2026-12-02T20:00:00.000Z" };
    await journal.set({ job });

    // The runner records its switch intent before it asks for the lease.
    const before = (await pointerRef.get()).data();
    await pointerRef.collection("publisherSwitches").doc("build-six").set({ schemaVersion: 1, commitSha: "b".repeat(40) });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await acquire("build-six", "b".repeat(40))).toEqual({ outcome: "busy", idempotent: false, journal: job });
    }
    expect((await pointerRef.get()).data()).toEqual(before);
    expect((await storedBatch("build-six")).status).toBe("ready");

    await journal.set({ job: null });
    expect(await acquire("build-six", "b".repeat(40))).toMatchObject({ outcome: "acquired" });
  });

  it("refuses the publisher's release claim under the runner's lease, and serializes a concurrent claim and lease (#1047)", async () => {
    const pointerRef = db.collection("system").doc("publicDeployment");
    const idle = { schemaVersion: 1, mediaLifecycleReady: true, state: "idle", activeGeneration: 5,
      activeDeploymentId: "deployment-5", activeCommitSha: "a".repeat(40), lastReservedGeneration: 5,
      newestEligibleGeneration: 5, newestEligibleBuildBatchId: "build-five" };
    const control = { schemaVersion: 1, phase: "ready", commitSha: "a".repeat(40),
      serializerId: "local-serializer", cloud: { phase: "ready", commitSha: "a".repeat(40), serializerId: "cloudflare-publisher" } };
    const journalRef = db.doc("cmsPublicationSerializerJournals/cloudflare-publisher");
    const journal = await openCmsPublicationCloudTokenJournal({ firestore: db, serializerId: "cloudflare-publisher",
      runtime: { owner: "cloudflare", release: "a".repeat(40) } });
    const claim = () => journal.reserve({ queueId: "OLDJOBaaaaaaaaaaaaaa", buildBatchId: "cms-OLDJOBaaaaaaaaaaaaaa", commitSha: "a".repeat(40) });
    const setUp = async () => {
      await clearFirestore();
      await pointerRef.set(idle);
      await reserve("build-six", "b".repeat(40));
      await markReady("build-six");
      await db.doc("system/cmsPublicationRuntime").set(control);
      await pointerRef.collection("publisherSwitches").doc("build-six").set({ schemaVersion: 1, commitSha: "b".repeat(40) });
    };

    // Lease first: the claim refuses and the journal stays empty.
    await setUp();
    expect(await acquire("build-six", "b".repeat(40))).toMatchObject({ outcome: "acquired" });
    await expect(claim()).rejects.toBeInstanceOf(PublicDeploymentInProgressError);
    expect((await journalRef.get()).exists).toBe(false);

    // Both at once: exactly one wins.
    for (let round = 0; round < 3; round++) {
      await setUp();
      const [claimed, leased] = await Promise.allSettled([claim(), acquire("build-six", "b".repeat(40))]);
      expect(leased.status).toBe("fulfilled");
      if (claimed.status === "fulfilled") {
        expect(leased.value).toMatchObject({ outcome: "busy" });
        expect((await storedPointer()).state).toBe("idle");
      } else {
        expect(claimed.reason).toBeInstanceOf(PublicDeploymentInProgressError);
        expect(leased.value).toMatchObject({ outcome: "acquired" });
        expect((await journalRef.get()).exists).toBe(false);
      }
    }
  });

  it("acquires without a switch intent whatever the publisher's journal holds", async () => {
    await db.collection("system").doc("publicDeployment").set({ schemaVersion: 1, mediaLifecycleReady: true, state: "idle",
      activeGeneration: 5, activeDeploymentId: "deployment-5", activeCommitSha: "a".repeat(40), lastReservedGeneration: 5,
      newestEligibleGeneration: 5, newestEligibleBuildBatchId: "build-five" });
    await reserve("build-six", "b".repeat(40));
    await markReady("build-six");
    await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: "a".repeat(40),
      serializerId: "cloudflare-publisher" });
    await db.doc("cmsPublicationSerializerJournals/cloudflare-publisher").set({ job: { queueId: "OLDJOB", commitSha: "a".repeat(40) } });
    expect(await acquire("build-six", "b".repeat(40))).toMatchObject({ outcome: "acquired" });
  });

  it("returns the exact persisted lease on an exact retry", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    const first = await acquire("build-one", "a".repeat(40));

    const retry = await acquire("build-one", "a".repeat(40));

    expect(retry).toEqual({
      outcome: "acquired",
      idempotent: true,
      lease: first.lease,
      candidate: first.candidate,
    });
  });

  it("refuses a reserved batch because only ready is eligible", async () => {
    await reserve("build-one", "a".repeat(40));

    await expect(acquire("build-one", "a".repeat(40))).rejects.toThrow(
      "build batch is invalid",
    );
    expect(await storedPointer()).toMatchObject({
      state: "idle",
      newestEligibleGeneration: 0,
    });
    expect(await storedBatch("build-one")).toMatchObject({ status: "reserved" });
  });

  it("preserves an active lease while a later build reserves a generation", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    const acquired = await acquire("build-one", "a".repeat(40));

    const later = await reserve("build-two", "b".repeat(40));
    const retry = await acquire("build-one", "a".repeat(40));

    expect(later.batch.generation).toBe(2);
    expect(await storedPointer()).toMatchObject({
      state: "deploying",
      lastReservedGeneration: 2,
      newestEligibleGeneration: 1,
      candidateBuildBatchId: "build-one",
      leaseToken: acquired.lease.leaseToken,
    });
    expect(retry).toEqual({
      outcome: "acquired",
      idempotent: true,
      lease: acquired.lease,
      candidate: acquired.candidate,
    });
  });

  it("supersedes an older ready generation after the newer generation acquires", async () => {
    await reserve("build-one", "a".repeat(40));
    await reserve("build-two", "b".repeat(40));
    await Promise.all([markReady("build-one"), markReady("build-two")]);
    await acquire("build-two", "b".repeat(40));

    const result = await acquire("build-one", "a".repeat(40));
    const retry = await acquire("build-one", "a".repeat(40));

    expect(result).toMatchObject({
      outcome: "superseded",
      idempotent: false,
      supersession: {
        buildBatchId: "build-one",
        generation: 1,
        supersededReason: "newer_eligible_generation",
        supersededByGeneration: 2,
        supersededByBuildBatchId: "build-two",
      },
    });
    expect(retry).toEqual({ ...result, idempotent: true });
    expect(await storedBatch("build-one")).toMatchObject({
      status: "superseded",
      supersededByGeneration: 2,
      supersededByBuildBatchId: "build-two",
    });
  });

  it("supersedes an older caller before the newest ready generation acquires", async () => {
    await reserve("build-one", "a".repeat(40));
    await reserve("build-two", "b".repeat(40));
    await Promise.all([markReady("build-one"), markReady("build-two")]);

    const older = await acquire("build-one", "a".repeat(40));
    const newer = await acquire("build-two", "b".repeat(40));

    expect(older).toMatchObject({
      outcome: "superseded",
      supersession: {
        generation: 1,
        supersededByGeneration: 2,
        supersededByBuildBatchId: "build-two",
      },
    });
    expect(newer).toMatchObject({
      outcome: "acquired",
      lease: { generation: 2, buildBatchId: "build-two" },
    });
    expect(await storedPointer()).toMatchObject({
      state: "deploying",
      newestEligibleGeneration: 2,
      newestEligibleBuildBatchId: "build-two",
      candidateGeneration: 2,
      candidateBuildBatchId: "build-two",
    });
  }, 10_000);

  it("leaves a newer ready generation busy while another lease is active", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    const first = await acquire("build-one", "a".repeat(40));
    await reserve("build-two", "b".repeat(40));
    await markReady("build-two");

    const result = await acquire("build-two", "b".repeat(40));
    const firstRetry = await acquire("build-one", "a".repeat(40));

    expect(result).toEqual({ outcome: "busy", idempotent: false });
    expect(firstRetry).toEqual({
      outcome: "acquired",
      idempotent: true,
      lease: first.lease,
      candidate: first.candidate,
    });
    expect(await storedBatch("build-two")).toMatchObject({ status: "ready" });
    expect(await storedPointer()).toMatchObject({
      state: "deploying",
      candidateBuildBatchId: "build-one",
      leaseToken: first.lease.leaseToken,
      newestEligibleGeneration: 2,
      newestEligibleBuildBatchId: "build-two",
      lastReservedGeneration: 2,
    });
  });

  it("does not supersede a ready batch still claimed by the active lease", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    await acquire("build-one", "a".repeat(40));
    await reserve("build-two", "b".repeat(40));
    await markReady("build-two");
    const batchRef = db
      .collection("system")
      .doc("publicDeployment")
      .collection("buildBatches")
      .doc("build-one");
    await batchRef.update({
      status: "ready",
      leaseToken: admin.firestore.FieldValue.delete(),
      leaseAcquiredAt: admin.firestore.FieldValue.delete(),
      predecessorGeneration: admin.firestore.FieldValue.delete(),
      predecessorDeploymentId: admin.firestore.FieldValue.delete(),
      predecessorCommitSha: admin.firestore.FieldValue.delete(),
    });

    const pointerBefore = await storedPointer();
    const batchBefore = await storedBatch("build-one");
    await expect(acquire("build-one", "a".repeat(40))).rejects.toThrow(
      "lease receipt is invalid",
    );

    expect(await storedPointer()).toEqual(pointerBefore);
    expect(await storedBatch("build-one")).toEqual(batchBefore);
    expect(await acquire("build-two", "b".repeat(40))).toEqual({
      outcome: "busy",
      idempotent: false,
    });
  });

  it("does not replace a lease because its timestamp is old", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    const first = await acquire("build-one", "a".repeat(40));
    const old = admin.firestore.Timestamp.fromDate(
      new Date("2020-01-01T00:00:00.000Z"),
    );
    await Promise.all([
      db.collection("system").doc("publicDeployment").update({
        leaseAcquiredAt: old,
      }),
      db
        .collection("system")
        .doc("publicDeployment")
        .collection("buildBatches")
        .doc("build-one")
        .update({ leaseAcquiredAt: old }),
    ]);
    await reserve("build-two", "b".repeat(40));
    await markReady("build-two");

    expect(await acquire("build-two", "b".repeat(40))).toEqual({
      outcome: "busy",
      idempotent: false,
    });
    expect(await storedPointer()).toMatchObject({
      state: "deploying",
      candidateBuildBatchId: "build-one",
      leaseToken: first.lease.leaseToken,
      leaseAcquiredAt: old,
    });
  });

  it("keeps the next release busy when a reconciling write may still land", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    const first = await acquire("build-one", "a".repeat(40));
    const pointerRef = db.collection("system").doc("publicDeployment");
    const batchRef = pointerRef.collection("buildBatches").doc("build-one");
    const fields = {
      reconcilingAt: admin.firestore.Timestamp.now(),
      cloudflareEvidenceDigest: "c".repeat(64),
    };
    await Promise.all([
      pointerRef.update({ state: "reconciling", ...fields }),
      batchRef.update({ status: "reconciling", ...fields }),
      pointerRef.collection("deploymentWrites").doc("build-one").update({ sent: true }),
    ]);
    await reserve("build-two", "b".repeat(40));
    await markReady("build-two");
    const pointerBefore = await storedPointer();
    const batchBefore = await storedBatch("build-one");

    expect(await acquire("build-two", "b".repeat(40))).toEqual({
      outcome: "busy", idempotent: false, reconcilingWrite: "sent", reconcilingBuildBatchId: "build-one",
    });
    expect(await storedPointer()).toEqual(pointerBefore);
    expect(await storedBatch("build-one")).toEqual(batchBefore);
    expect(await acquire("build-one", "a".repeat(40))).toMatchObject({
      outcome: "acquired", idempotent: true, lease: first.lease,
    });
  });

  it("supersedes a reconciling lease whose deployment write is proven unsent (#1072)", async () => {
    await reserve("build-one", "a".repeat(40));
    await markReady("build-one");
    const first = await acquire("build-one", "a".repeat(40));
    const pointerRef = db.collection("system").doc("publicDeployment");
    const batchRef = pointerRef.collection("buildBatches").doc("build-one");
    const reconcile = async (reconcilingAt) => {
      const fields = { reconcilingAt, cloudflareEvidenceDigest: "c".repeat(64) };
      await Promise.all([pointerRef.update({ state: "reconciling", ...fields }),
        batchRef.update({ status: "reconciling", ...fields })]);
    };
    await reserve("build-two", "b".repeat(40));
    await markReady("build-two");
    await pointerRef.collection("publisherSwitches").doc("build-one").set({ schemaVersion: 1, commitSha: "a".repeat(40) });

    // A deploying lease still holds the next release.
    expect(await acquire("build-two", "b".repeat(40))).toEqual({ outcome: "busy", idempotent: false });
    const old = admin.firestore.Timestamp.now();
    await reconcile(old);

    // The runner's switch intent makes the lease read the publisher's journal.
    await pointerRef.collection("publisherSwitches").doc("build-two").set({ schemaVersion: 1, commitSha: "b".repeat(40) });
    await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: "a".repeat(40),
      serializerId: "local-serializer", cloud: { phase: "ready", commitSha: "a".repeat(40), serializerId: "cloudflare-publisher" } });
    const journalRef = db.doc("cmsPublicationSerializerJournals/cloudflare-publisher");
    const requestRef = journalRef.collection("releases").doc("HELDJOB");
    const job = { queueId: "OTHERJOB", buildBatchId: "build-other", commitSha: "a".repeat(40), createdAt: "2026-12-03T18:00:00.000Z" };
    await journalRef.set({ job });
    expect(await acquire("build-two", "b".repeat(40))).toMatchObject({ outcome: "busy", journal: { queueId: "OTHERJOB" } });
    await journalRef.set({ job: { ...job, queueId: "HELDJOB", buildBatchId: "build-one" } });
    await requestRef.set({ status: "pending", attempts: 1, nextAttemptAt: 1, failureReason: null });

    const before = await storedPointer();
    expect((await pointerRef.collection("deploymentWrites").doc("build-one").get()).data())
      .toEqual({ schemaVersion: 1, leaseToken: first.lease.leaseToken, sent: false });
    const newer = await acquire("build-two", "b".repeat(40));
    expect((await journalRef.get()).data().job).toBeNull();
    expect((await requestRef.get()).data()).toMatchObject({ status: "superseded", nextAttemptAt: null });

    expect(newer).toMatchObject({
      outcome: "acquired",
      lease: { buildBatchId: "build-two", predecessorGeneration: before.activeGeneration },
      supersededReconciling: { buildBatchId: "build-one", generation: 1, commitSha: "a".repeat(40),
        reconcilingAt: old.toDate().toISOString() },
    });
    const pointer = await storedPointer();
    expect(pointer).toMatchObject({ state: "deploying", candidateBuildBatchId: "build-two",
      activeGeneration: before.activeGeneration, predecessorGeneration: before.activeGeneration });
    expect(pointer).not.toHaveProperty("reconcilingAt");
    expect(pointer).not.toHaveProperty("cloudflareEvidenceDigest");
    expect(await storedBatch("build-one")).toMatchObject({
      status: "superseded", supersededReason: "reconciling_lease", supersededByGeneration: 2,
      supersededByBuildBatchId: "build-two", leaseToken: first.lease.leaseToken, reconcilingAt: old,
    });
    expect((await pointerRef.collection("publisherSwitches").doc("build-one").get()).exists).toBe(false);
    expect(await acquire("build-one", "a".repeat(40))).toMatchObject({
      outcome: "superseded", supersession: { supersededReason: "reconciling_lease" },
    });
    // The superseded run's own settle is refused.
    await expect(settlePublicDeploymentOutcome({ firestore: db, lease: first.lease, evidence: { action: "reconcile" } }))
      .rejects.toThrow("A newer release superseded this reconciling lease; nothing was recorded");
  });

  it("serializes concurrent acquisitions to one lease", async () => {
    await reserve("build-one", "a".repeat(40));
    await reserve("build-two", "b".repeat(40));
    await Promise.all([markReady("build-one"), markReady("build-two")]);

    const results = await Promise.all([
      acquire("build-one", "a".repeat(40)),
      acquire("build-two", "b".repeat(40)),
    ]);

    expect(results).toEqual([
      expect.objectContaining({ outcome: "superseded" }),
      expect.objectContaining({ outcome: "acquired" }),
    ]);
    expect((await storedPointer()).candidateBuildBatchId).toBe("build-two");
    expect((await storedPointer()).state).toBe("deploying");
  });
});
