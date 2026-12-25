import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Firestore } from "firebase-admin/firestore";
import type { PublicationTarget } from "../../functions/lib/publication-target";
import {
  assertPreparedPublicWorkerArtifact,
  type PreparedPublicWorkerArtifact,
} from "../src/lib/public-worker-artifact.ts";
import {
  PublicWorkerActivationOperatorError,
  activationTarget,
  assertProductionFirestoreRouting,
  parsePublicationAccess,
  postLines,
  publicationReadHeaders,
  type FailedPost,
  type PublicationAccess,
} from "./activate-public-worker-candidate.ts";
import { parseCmsPublicationFirebaseServiceAccount } from "./cms-publication-credentials";
import { firebaseAdminRuntime } from "./firebase-admin-runtime.ts";
import { readReleasePostRecord } from "./release-post-check";
import { checkSearchFile } from "../src/search/check-search-file";

const requireModule = createRequire(import.meta.url);
const { verifyNoBuildPostPublicRoute } = requireModule("../../functions/lib/no-build-post-recovery.js") as {
  verifyNoBuildPostPublicRoute(input: Record<string, unknown>): Promise<FailedPost[]>;
};
const { listNoBuildPostOwners } = requireModule("../../functions/lib/no-build-post-ownership.js") as {
  listNoBuildPostOwners(input: {
    firestore: Firestore;
  }): Promise<{ state: { postId: string }; updateTime?: { toMillis(): number } }[]>;
};
const { publicWorkerCandidateRef } = requireModule("../../functions/lib/public-deployment-coordinator.js") as {
  publicWorkerCandidateRef(firestore: Firestore, buildBatchId: string): FirebaseFirestore.DocumentReference;
};

function refuse(message: string): never {
  throw new PublicWorkerActivationOperatorError(message);
}

/**
 * Reads the Posts of a release on the public site after its publisher runs: the Posts that the
 * check before the lease chose, and the Posts that staff changed since then.
 */
export async function checkLiveReleasePosts({
  firestore,
  prepared,
  preparedArtifactPath,
  target,
  publicationAccess,
  verify = verifyNoBuildPostPublicRoute,
}: {
  firestore: Firestore;
  prepared: PreparedPublicWorkerArtifact;
  preparedArtifactPath: string;
  target: PublicationTarget;
  publicationAccess?: PublicationAccess;
  verify?: typeof verifyNoBuildPostPublicRoute;
}): Promise<FailedPost[]> {
  const record = await readReleasePostRecord(preparedArtifactPath, prepared.commitSha);
  if (!record) refuse("The release has no list of Posts to read; its check before the lease did not run");
  const pointer = (await firestore.doc("system/publicDeployment").get()).data();
  if (pointer?.activeCommitSha !== prepared.commitSha) refuse("Another release has the traffic");
  const candidate = (await publicWorkerCandidateRef(firestore, prepared.buildBatchId).get()).data();
  if (candidate?.commitSha !== prepared.commitSha) refuse("The candidate of this release was not found");
  const checkedAt = Date.parse(record.checkedAt);
  const changed = (await listNoBuildPostOwners({ firestore }))
    .filter(({ updateTime }) => (updateTime?.toMillis() ?? 0) >= checkedAt)
    .map(({ state }) => state.postId);
  return verify({
    firestore,
    candidate,
    target,
    headers: publicationReadHeaders(publicationAccess),
    posts: new Set([...record.posts, ...changed]),
    knownFailures: new Map(record.alreadyBroken),
    nameWrongAnswers: true,
  });
}

/** The withdrawn Posts are last, because the release tool repeats the last lines of a failed step. */
export function failedPostText(failedPosts: FailedPost[]): string {
  const wrong = failedPosts.filter((post) => !post.withdrawnServed);
  const served = failedPosts.filter((post) => post.withdrawnServed);
  return [
    ...(wrong.length ? [`The live release gives a wrong answer for ${wrong.length} Post(s):`, postLines(wrong)] : []),
    ...(served.length ? [`The live release shows ${served.length} withdrawn Post(s) again:`, postLines(served)] : []),
  ].join("\n");
}

/** Asks the live search file one question, as the search page does. */
export async function checkLiveSearch(
  target: PublicationTarget,
  publicationAccess?: PublicationAccess,
): ReturnType<typeof checkSearchFile> {
  try {
    const response = await fetch(new URL("/search/meaning-index.json", target.origin), {
      headers: publicationReadHeaders(publicationAccess),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    return response.ok
      ? await checkSearchFile(await response.json())
      : { fault: `The search file answers ${response.status}` };
  } catch {
    return { fault: "The search file was not read" };
  }
}

/** Credentials arrive as they do for the activation: the service account on descriptor 4, development Access on 5. */
export async function main([preparedArtifactPath] = process.argv.slice(2)): Promise<void> {
  try {
    assertProductionFirestoreRouting(process.env);
    if (!preparedArtifactPath || !path.isAbsolute(preparedArtifactPath))
      refuse("Usage: check-release-posts.sh <absolute-prepared-artifact-path>");
    const target = activationTarget(process.env);
    const serviceAccount = parseCmsPublicationFirebaseServiceAccount(readFileSync(4, "utf8"), target.projectId);
    const publicationAccess =
      target.environment === "development" ? parsePublicationAccess(readFileSync(5, "utf8")) : undefined;
    const prepared = assertPreparedPublicWorkerArtifact(JSON.parse(await readFile(preparedArtifactPath, "utf8")));
    const app = firebaseAdminRuntime.initializeApp(
      { credential: firebaseAdminRuntime.cert(serviceAccount), projectId: target.projectId },
      "release-post-check",
    );
    try {
      const failedPosts = await checkLiveReleasePosts({
        firestore: firebaseAdminRuntime.getFirestore(app),
        prepared,
        preparedArtifactPath,
        target,
        publicationAccess,
      });
      const search = await checkLiveSearch(target, publicationAccess);
      process.stdout.write(`${JSON.stringify({ ok: !failedPosts.length && !search.fault, failedPosts, search })}\n`);
      if (search.leftOut)
        process.stderr.write(`Warning: search by meaning leaves out ${search.leftOut} bad passage(s).\n`);
      if (search.fault) {
        process.stderr.write(`Search by meaning is off on the live release. ${search.fault}.\n`);
        process.exitCode = 1;
      }
      if (failedPosts.length) {
        process.stderr.write(`${failedPostText(failedPosts)}\n`);
        process.exitCode = 1;
      }
    } finally {
      await firebaseAdminRuntime.deleteApp(app);
    }
  } catch (error) {
    const reason = error instanceof PublicWorkerActivationOperatorError ? error.message : "The Posts were not read";
    process.stderr.write(`Release Post check refused: ${reason}\n`);
    process.exitCode = 1;
  }
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  void main();
}
