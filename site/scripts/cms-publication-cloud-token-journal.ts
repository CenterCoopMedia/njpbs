import { randomUUID } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import {
  CmsPublicationTokenJournalError,
  type CmsPublicationJournalJob,
  type CmsPublicationTokenJournal,
} from "./cms-publication-token-journal";

type Runtime = { owner: "node-compute" | "cloudflare"; release: string };

const COLLECTION = "cmsPublicationSerializerJournals";
const SERIALIZER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const QUEUE_ID = /^[A-Za-z0-9]{20}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const CLAIM_TOKEN =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function fail(message: string): never {
  throw new CmsPublicationTokenJournalError(message);
}

/** A release job reserved under another batch's lease would belong to the publisher
 * that the settle replaces, and the new publisher would refuse it (#1047). The
 * request stays queued for the publisher that owns the release after the settle. */
export class PublicDeploymentInProgressError extends CmsPublicationTokenJournalError {
  constructor() { super("A public deployment is in progress; the release request stays queued"); }
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function exactFields(
  value: unknown,
  fields: string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function projectJob(value: unknown): CmsPublicationJournalJob {
  if (
    !exactFields(value, [
      "queueId",
      "buildBatchId",
      "commitSha",
      "claimToken",
      "createdAt",
    ]) ||
    !matches(value.queueId, QUEUE_ID) ||
    value.buildBatchId !== `cms-${value.queueId}` ||
    !matches(value.commitSha, COMMIT_SHA) ||
    !matches(value.claimToken, CLAIM_TOKEN) ||
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    new Date(value.createdAt).toISOString() !== value.createdAt
  ) {
    fail("The CMS publication cloud token journal job is invalid");
  }
  return Object.freeze({
    queueId: value.queueId,
    buildBatchId: value.buildBatchId as string,
    commitSha: value.commitSha,
    claimToken: value.claimToken,
    createdAt: value.createdAt,
  });
}

function projectState(
  value: unknown,
  serializerId: string,
  runtime?: Runtime,
): CmsPublicationJournalJob | null {
  if (
    !exactFields(value, ["schemaVersion", "serializerId", "job", ...(runtime ? ["runtime"] : [])]) ||
    value.schemaVersion !== 1 ||
    value.serializerId !== serializerId
  ) {
    fail("The CMS publication cloud token journal is invalid");
  }
  if (runtime && (!exactFields(value.runtime, ["owner", "release"]) ||
      value.runtime.owner !== runtime.owner || !COMMIT_SHA.test(String(value.runtime.release)) ||
      (value.job !== null && value.runtime.release !== runtime.release))) {
    fail("The cloud journal belongs to another runtime");
  }
  const job = value.job === null ? null : projectJob(value.job);
  if (runtime && job && job.commitSha !== runtime.release) fail("Cloud journal source differs");
  return job;
}

/** Server-only journal: persist the raw token before the caller claims a queue.
 * Firestore transactions retain one exact reservation across process restarts.
 */
export async function openCmsPublicationCloudTokenJournal({
  firestore,
  serializerId,
  runtime,
}: {
  firestore: Firestore;
  serializerId: string;
  runtime?: Runtime;
}): Promise<CmsPublicationTokenJournal> {
  if (!matches(serializerId, SERIALIZER_ID)) {
    fail("The CMS publication cloud token journal serializer id is invalid");
  }
  if (runtime && (runtime.owner !== "cloudflare" || !COMMIT_SHA.test(runtime.release))) fail("Invalid cloud journal runtime");
  const ref = firestore.collection(COLLECTION).doc(serializerId);
  const state = (job: CmsPublicationJournalJob | null) => ({
    schemaVersion: 1,
    serializerId,
    ...(runtime ? { runtime } : {}),
    job,
  });
  const readSnapshot = (snapshot: { exists: boolean; data(): unknown }) =>
    snapshot.exists ? projectState(snapshot.data(), serializerId, runtime) : null;

  return Object.freeze({
    journalPath: `firestore:${COLLECTION}/${serializerId}`,
    read: async () => readSnapshot(await ref.get()),
    reserve: async (
      input: Parameters<CmsPublicationTokenJournal["reserve"]>[0],
    ) => {
      if (
        !exactFields(input, ["queueId", "buildBatchId", "commitSha"]) ||
        !matches(input.queueId, QUEUE_ID) ||
        input.buildBatchId !== `cms-${input.queueId}` ||
        !matches(input.commitSha, COMMIT_SHA) || (runtime !== undefined && input.commitSha !== runtime.release)
      ) {
        fail("The CMS publication cloud token reservation is invalid");
      }
      const candidate = projectJob({
        ...input,
        claimToken: randomUUID(),
        createdAt: new Date().toISOString(),
      });
      return firestore.runTransaction(async (transaction) => {
        const job = readSnapshot(await transaction.get(ref));
        if (job) {
          if (
            job.queueId !== input.queueId ||
            job.buildBatchId !== input.buildBatchId ||
            job.commitSha !== input.commitSha
          ) {
            fail(
              "The CMS publication cloud token journal already has another job",
            );
          }
          return { idempotent: true, job };
        }
        // The lease acquire reads this journal in its own transaction, so a
        // claim and a lease serialize in either order.
        if ((await transaction.get(firestore.collection("system").doc("publicDeployment"))).data()?.state !== "idle") {
          throw new PublicDeploymentInProgressError();
        }
        transaction.set(ref, state(candidate));
        return { idempotent: false, job: candidate };
      });
    },
    clear: async (
      input: Parameters<CmsPublicationTokenJournal["clear"]>[0],
    ) => {
      if (
        !exactFields(input, ["queueId", "claimToken"]) ||
        !matches(input.queueId, QUEUE_ID) ||
        !matches(input.claimToken, CLAIM_TOKEN)
      ) {
        fail(
          "The CMS publication cloud token journal clear request is invalid",
        );
      }
      return firestore.runTransaction(async (transaction) => {
        const job = readSnapshot(await transaction.get(ref));
        if (!job) return { idempotent: true };
        if (
          job.queueId !== input.queueId ||
          job.claimToken !== input.claimToken
        ) {
          fail(
            "The CMS publication cloud token journal clear request conflicts",
          );
        }
        transaction.set(ref, state(null));
        return { idempotent: false };
      });
    },
  });
}
