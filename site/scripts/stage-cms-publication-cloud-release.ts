import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { parsePreviewStorageCredential } from "./cms-preview-storage-credential";
import { createCmsPublicationCloudStorage, type CloudPublicationIdentity } from "./cms-publication-cloud-storage";
import { assertCmsPublicationSourceCheckout, CmsPublicationRuntimeGuardError } from "./cms-publication-runtime-guard";
import { firebaseAdminRuntime } from "./firebase-admin-runtime";
import { buildFrozenPublication, freezeBackgroundPublicationInputs } from "./process-cms-publication";
import { installInterruptGuard } from "./release-interrupt-guard";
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
import { seedSearchVectors } from "./seed-search-vectors";
import { publicationTarget } from "../../functions/lib/publication-target.js";
import type { PublicationTarget } from "../../functions/lib/publication-target";
import { publicWorkerCandidateRendererSeal } from "./public-post-renderer-release";

const requireModule = createRequire(import.meta.url);
const { reservePublicBuildBatch } = requireModule("../../functions/lib/public-deployment-coordinator.js");
const { assertPublicDeploymentReservedBatch, assertPublicDeploymentRetiredCloudReleaseBatch } = requireModule(
  "../../functions/lib/public-deployment.js",
);
const { cloudCmsPublicationRuntimeControl } = requireModule("../../functions/lib/cms-publication-runtime-control.js");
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

const RELEASE_USAGE =
  "Usage: stage-cms-publication-cloud-release.sh --apply-runner|--retire <operation-id> <commit-sha>";
export function parseReleaseArguments(args: string[]): {
  action: "apply" | "retire";
  queueId: string;
  commitSha: string;
} {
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
    (publicSeal?.electionResultsVersion !== undefined && ![1, 2, 3].includes(publicSeal?.electionResultsVersion)) ||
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
      ...([1, 2, 3].includes(publicSeal?.electionResultsVersion)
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
  readContent: (
    firestore: Firestore,
    identity: { buildBatchId: string; commitSha: string },
    scratch: string,
  ) => Promise<Buffer>;
  freezeExternalInputs: typeof freezeBackgroundPublicationInputs;
  build: typeof buildFrozenPublication;
  prepareArtifact: typeof preparePublicWorkerArtifact;
  readPreparedArtifact: (directory: string) => Promise<PreparedArtifact>;
}

async function frozenContent(
  firestore: Firestore,
  identity: { buildBatchId: string; commitSha: string },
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
  readContent: frozenContent,
  freezeExternalInputs: freezeBackgroundPublicationInputs,
  build: buildFrozenPublication,
  prepareArtifact: preparePublicWorkerArtifact,
  readPreparedArtifact: preparedArtifact,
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
  /** Puts the last verified search index where the build reuses its vectors. */
  seedVectors?: (distDirectory: string) => Promise<void>;
  now?: () => number;
  interrupted?: () => boolean;
  dependencies?: Partial<StageDependencies>;
  target?: PublicationTarget;
};

function operatorErrorMessage(error: unknown): string | undefined {
  try {
    if (error instanceof CmsPublicationCloudReleaseOperatorError || error instanceof CmsPublicationRuntimeGuardError)
      return error.message;
  } catch {
    /* Provider error objects may be malformed. */
  }
}

/** Trusted release producer. It builds NEW while OLD stays ready and
 * publishing. The release runner uploads and activates the staged directory. */
export async function stageCmsPublicationCloudRelease({
  firestore,
  storage,
  queueId,
  commitSha,
  stateDirectory,
  distDirectory = path.join(site, "dist"),
  rendererDirectory = path.join(site, ".public-post-renderer"),
  buildEnvironment,
  mediaManagerCredential,
  readRetainedVideoCatalog: readCatalog,
  seedVectors,
  now = Date.now,
  interrupted = () => false,
  dependencies: overrides,
  target = PRODUCTION,
}: StageReleaseInput) {
  if (
    !QUEUE_ID.test(queueId ?? "") ||
    !COMMIT_SHA.test(commitSha ?? "") ||
    !path.isAbsolute(stateDirectory) ||
    !path.relative(path.resolve(site, ".."), path.resolve(stateDirectory)).startsWith("..")
  ) {
    operatorError("The cloud release input is invalid");
  }
  const dependencies = { ...defaultDependencies, ...overrides };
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
  if (cloud.serializerId !== target.serializerId || cloud.commitSha !== pointer.data()?.activeCommitSha) {
    operatorError("The cloud publisher is not pinned to this release");
  }
  // Lease acquisition checks the held write marker before taking over a reconciling lease.
  if (pointer.data()?.state === "deploying") {
    operatorError("A public deployment is in progress");
  }
  if (pointer.data()?.activeCommitSha === commitSha) operatorError("This release is already the active public source");
  await storage.assertReady();
  const stopIfInterrupted = () => {
    if (interrupted()) operatorError("The cloud release was interrupted; retry with the same operation id");
  };
  stopIfInterrupted();

  const { batch } = await dependencies.reserveBatch({ firestore, buildBatchId, commitSha, runtime });
  const directory = path.join(stateDirectory, "releases", queueId);
  // The runner keeps its first complete build here instead of an R2 checkpoint.
  const runnerComplete = `${directory}.complete`;
  const kept = await readFile(runnerComplete, "utf8").catch((error: NodeJS.ErrnoException) => {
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
      operatorError("The reservation expired before its input was frozen; retire it and use a new operation id");
    }
    input = await storage.freezeInput(
      queueId,
      await dependencies.readContent(firestore, { buildBatchId, commitSha }, stateDirectory),
    );
  }
  const identity: CloudPublicationIdentity = {
    queueId,
    buildBatchId,
    commitSha,
    inputSha256: createHash("sha256").update(input).digest("hex"),
  };

  // The first complete build of this input wins. A retry stages those kept
  // bytes; a second build can differ, because external feeds change.
  let prepared: PreparedArtifact;
  if (kept) {
    if (kept !== identity.inputSha256)
      operatorError("The kept runner build belongs to another input; use a new operation id");
    prepared = await dependencies.readPreparedArtifact(directory);
  } else {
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
    // A stale compiled graph from another source must never be staged.
    await rm(rendererDirectory, { recursive: true, force: true });
    await seedVectors?.(distDirectory);
    // The build script names its offline retained-input mode "background". The
    // reservation and the identity stay those of this release.
    const artifactReceipt = await dependencies.build({
      buildBatchId,
      commitSha,
      retainedInputDirectory: retained,
      artifactReceiptPath: path.join(directory, "artifact-inventory.json"),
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

/** Retires a reservation of this producer that will never be staged. A
 * candidate or a queue row belongs to another owner and refuses. */
export async function retireCmsPublicationCloudReleaseReservation({
  firestore,
  queueId,
  commitSha,
  serverTimestamp = () => firebaseAdminRuntime.FieldValue.serverTimestamp(),
}: {
  firestore: Firestore;
  queueId: string;
  commitSha: string;
  serverTimestamp?: () => unknown;
}) {
  if (!QUEUE_ID.test(queueId ?? "") || !COMMIT_SHA.test(commitSha ?? ""))
    operatorError("The cloud release input is invalid");
  const buildBatchId = `cms-${queueId}`;
  const batchRef = firestore.doc(`system/publicDeployment/buildBatches/${buildBatchId}`);
  return firestore.runTransaction(async (transaction) => {
    const [batch, pointer, candidate, queue] = await Promise.all([
      transaction.get(batchRef),
      transaction.get(firestore.doc("system/publicDeployment")),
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
    if (candidate.exists || queue.exists) {
      operatorError("This reservation has a candidate or a queue row; it cannot be retired");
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
    operatorErrorMessage(error) ?? "The cloud release command did not complete; read the reservation before a retry"
  );
}

export async function main(args = process.argv.slice(2), environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  let app: App | undefined;
  let storage: Storage | undefined;
  try {
    assertProductionFirestoreRouting(environment);
    const target = cloudReleaseTarget(environment);
    const { action, queueId, commitSha } = parseReleaseArguments(args);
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
    if (action === "retire") {
      const retired = await retireCmsPublicationCloudReleaseReservation({
        firestore: initialize(),
        queueId,
        commitSha,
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
    storage = createCmsPublicationCloudStorage({ ...storageCredential, target });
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
      seedVectors: (distDirectory) =>
        seedSearchVectors({ firestore, bucket: target.backgroundBucket, app, distDirectory }),
      interrupted: installInterruptGuard(),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`Cloud release refused: ${controlledErrorMessage(error)}\n`);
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
