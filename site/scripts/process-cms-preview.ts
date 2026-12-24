import { previewDiagnostics } from "./preview-diagnostics.ts";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";
import { readCmsPreviewInput, resolveCmsPreviewInput, type CmsPreviewInput } from "../src/lib/cms-preview-input.ts";
import { exportPreviewLibraryCards } from "../src/lib/record-card-resolution.ts";
import { readPreviewPublicContext } from "./read-preview-public-context.ts";
import { EditorialPreviewContextNotReadyError } from "./cms-preview-editorial-context.ts";
import { assertCmsPreviewSourceCheckout, assertCmsPublicationDirectoriesSeparated } from "./cms-publication-runtime-guard.ts";
import { preparePrivatePreview } from "./prepare-private-preview.mjs";
import { previewOutputTarget } from "./preview-output-target.mjs";
import { readPreviewHomeHeroPages } from "./preview-home-hero-pages.ts";
import { usesSchedulePacket } from "../src/lib/preview-schedule.ts";
import type { capturePreviewSchedule } from "./preview-schedule-capture.ts";
import { runReadOnlyTransaction } from "../../functions/lib/read-only-transaction.js";

const require = createRequire(import.meta.url);
const { claimCmsPreviewQueue, finishCmsPreviewQueue, setCmsPreviewContextRefreshing } = require("../../functions/lib/cms-preview-serializer.js");
const { timestampMillis } = require("../../functions/lib/public-deployment.js");
const { PREVIEW_HEADS_COLLECTION, previewContentKey } = require("../../functions/lib/preview-target.js");
const siteDirectory = fileURLToPath(new URL("..", import.meta.url));

type PreviewArtifact = Awaited<ReturnType<typeof preparePrivatePreview>>;
interface PreviewClaim {
  queueId: string;
  rendererSha: string;
  serializerId: string;
  claimToken: string;
}
interface PreviewDependencies {
  assertSource: typeof assertCmsPreviewSourceCheckout;
  claim: typeof claimCmsPreviewQueue;
  finish: typeof finishCmsPreviewQueue;
  readPublicContext: (onRefreshing?: () => Promise<void>) => Promise<Awaited<ReturnType<typeof readPreviewPublicContext>> & {
    verifyBeforeFreeze?: () => Promise<void>;
  }>;
  readSchedule: () => ReturnType<typeof capturePreviewSchedule>;
  readReportingInput: (key: string) => Promise<Buffer>;
  setRefreshing: typeof setCmsPreviewContextRefreshing;
  build: typeof buildPrivatePreview;
  prepare: typeof preparePrivatePreview;
}

/** The settings of a renderer process that do not depend on one preview. */
export function previewRendererSettings(rendererSha: string, deploymentEnvironment = "production") {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    NODE_ENV: "production",
    ASTRO_TELEMETRY_DISABLED: "1",
    CMS_OFFLINE_BUILD: "1",
    TZ: "America/New_York",
    CMS_CONTENT_MODE: "draft",
    CMS_PREVIEW_RENDERER_SHA: rendererSha,
    // Environment-aware layouts must render the dev branches in a dev preview.
    ...(deploymentEnvironment === "development" ? { CMS_DEPLOYMENT_ENVIRONMENT: "development" } : {}),
  };
}

/** No shell, ambient secret, NODE_OPTIONS or inherited credential descriptor. */
export function privatePreviewBuildEnvironment(inputPath: string, sha256: string, claim: PreviewClaim, pageId: string,
  collection = "cmsPages", persistent = false, deploymentEnvironment = "production") {
  const environment = {
    ...previewRendererSettings(claim.rendererSha, deploymentEnvironment),
    CMS_PREVIEW_PAGE_ID: pageId,
    CMS_PREVIEW_QUEUE_ID: claim.queueId,
    CMS_PREVIEW_INPUT_PATH: inputPath,
    CMS_PREVIEW_INPUT_SHA256: sha256,
    ...(collection === "cmsPosts" ? { CMS_PREVIEW_COLLECTION: collection } : {}),
    ...(persistent ? { CMS_PREVIEW_PERSISTENT: "1" } : {}),
  };
  resolveCmsPreviewInput(environment);
  return environment;
}

async function assertPrivateBuildOutput(outputDirectory: string) {
  // Never let a stale symlink or broad caller-supplied path write outside the job.
  if (!path.isAbsolute(outputDirectory) || path.basename(outputDirectory) !== "dist") {
    throw new Error("Private preview output must be a job dist directory");
  }
  const parent = await lstat(path.dirname(outputDirectory));
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0) {
    throw new Error("Private preview output requires an owner-only job directory");
  }
  await mkdir(outputDirectory, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  const output = await lstat(outputDirectory);
  if (!output.isDirectory() || output.uid !== process.getuid?.() || (output.mode & 0o077) !== 0) {
    throw new Error("Private preview output must be an owner-only directory");
  }
}

export async function privatePreviewSandbox(environment: Record<string, string>, outputDirectory: string) {
  if (environment.CMS_OFFLINE_BUILD !== "1") throw new Error("Offline build signal is missing");
  await assertPrivateBuildOutput(outputDirectory);
  const repository = path.resolve(siteDirectory, "..");
  const dependencies = [...new Set(await Promise.all([
    realpath(path.join(repository, "node_modules")), realpath(path.join(siteDirectory, "node_modules")),
  ]))];
  const args = ["--unshare-all", "--unshare-user", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--ro-bind", "/etc/passwd", "/etc/passwd",
    "--ro-bind", repository, repository];
  for (const directory of dependencies) args.push("--ro-bind", directory, directory);
  const gitPath = path.join(repository, ".git");
  const git = await lstat(gitPath).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (git?.isFile()) args.push("--ro-bind", "/dev/null", gitPath);
  else if (git) args.push("--tmpfs", gitPath);

  // Templates and release assets stay read-only. Content rendering needs only
  // its frozen input and output mount; no compiler or shared build cache runs.
  args.push("--ro-bind", environment.CMS_PREVIEW_INPUT_PATH, "/preview/input.json",
    "--bind", outputDirectory, "/preview/dist", "--chdir", siteDirectory, "--");
  return { args, environment: { ...environment, CMS_PREVIEW_INPUT_PATH: "/preview/input.json" } };
}

/** One renderer process, for one preview. It starts in its own empty workspace
 * and loads the templates. It holds no content until render() writes the input
 * of its only preview there, and it ends with that preview. */
export async function startPrivateRender(settings: Record<string, string>, workspace: string) {
  await mkdir(workspace, { mode: 0o700 });
  const inputPath = path.join(workspace, "input.json"), dist = path.join(workspace, "dist");
  await writeFile(inputPath, "", { flag: "wx", mode: 0o600 });
  const sandbox = await privatePreviewSandbox({ ...settings, CMS_PREVIEW_INPUT_PATH: inputPath }, dist);
  const child = spawn("/usr/bin/bwrap", [...sandbox.args, "/usr/bin/node", "--experimental-strip-types",
    path.join(siteDirectory, "scripts/render-compiled-preview.ts")],
  { cwd: siteDirectory, env: sandbox.environment, stdio: ["pipe", "ignore", "ignore"] });
  let ended = false;
  const succeeded = new Promise<boolean>(resolve => {
    child.once("error", () => { ended = true; resolve(false); });
    child.once("close", code => { ended = true; resolve(code === 0); });
  });
  // A process that ended early is reported by its result, not by its closed pipe.
  child.stdin.on("error", () => undefined);
  // A waiting process must not keep a stopping container alive. It dies with its parent.
  child.unref();
  if (child.stdin instanceof Socket) child.stdin.unref();
  return {
    ended: () => ended,
    stop: async () => {
      child.kill("SIGKILL");
      await succeeded;
      await rm(workspace, { recursive: true, force: true });
    },
    render: async (environment: Record<string, string>, outputDirectory: string) => {
      child.ref();
      const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
      try {
        // The sandbox already sees this file, so its bytes must replace the empty ones in place.
        await writeFile(inputPath, await readFile(environment.CMS_PREVIEW_INPUT_PATH));
        child.stdin.end(JSON.stringify({ ...environment, CMS_PREVIEW_INPUT_PATH: "/preview/input.json" }));
        if (!await succeeded) throw new Error("Private preview renderer failed");
        await rm(outputDirectory, { recursive: true, force: true });
        await rename(dist, outputDirectory);
      } finally {
        clearTimeout(timer);
        child.kill("SIGKILL");
        await rm(workspace, { recursive: true, force: true });
      }
    },
  };
}

/** Render one preview in a renderer process of its own. */
export async function buildPrivatePreview(environment: Record<string, string>, outputDirectory: string,
  start: () => ReturnType<typeof startPrivateRender> = async () => {
    const workspace = path.join(path.dirname(outputDirectory), "renderer");
    // An interrupted render of the same preview can have left its workspace.
    await rm(workspace, { recursive: true, force: true });
    return startPrivateRender(
      previewRendererSettings(environment.CMS_PREVIEW_RENDERER_SHA, environment.CMS_DEPLOYMENT_ENVIRONMENT), workspace);
  }): Promise<void> {
  if (environment.CMS_OFFLINE_BUILD !== "1") throw new Error("Offline build signal is missing");
  await assertPrivateBuildOutput(outputDirectory);
  await (await start()).render(environment, outputDirectory);
}

async function privateJobDirectory(stateDirectory: string, queueId: string) {
  if (!/^[A-Za-z0-9]{20}$/.test(queueId)) throw new Error("Invalid private preview job identity");
  await assertCmsPublicationDirectoriesSeparated(stateDirectory, siteDirectory);
  const directories = [stateDirectory, path.join(stateDirectory, "jobs"), path.join(stateDirectory, "jobs", queueId)];
  for (const directory of directories) {
    if (directory !== stateDirectory) await mkdir(directory, { mode: 0o700 }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    const status = await lstat(directory);
    if (!status.isDirectory() || (status.mode & 0o077) !== 0 || status.uid !== process.getuid?.()) {
      throw new Error("Preview processing requires owner-only state directories");
    }
  }
  return directories[2];
}

/** Call only after confirmed terminal writeback. The journal stays until this
 * exact private job has been removed, so interrupted cleanup can be retried.
 */
export async function removePrivatePreviewJob(stateDirectory: string, queueId: string) {
  const directory = await privateJobDirectory(stateDirectory, queueId);
  await rm(directory, { recursive: true, force: true });
}

async function existingPreviewInput(file: string): Promise<Buffer | null> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const status = await handle.stat();
    if (!status.isFile() || (status.mode & 0o077) !== 0 || status.uid !== process.getuid?.()) {
      throw new Error("Preview input must be an owner-only regular file");
    }
    return await handle.readFile();
  } finally { await handle.close(); }
}

/** Process one already journaled claim. The service keeps its token until the
 * terminal result is confirmed; uncertain writeback must not clear ownership.
 * Upload is supplied by the operator and never enters the renderer environment.
 */
export async function processCmsPreview({ firestore, claim, stateDirectory, publisherStateDirectory,
  upload, retain, removeRetained, inputStorage, startup, signal, newJob = false, deploymentEnvironment = "production", projectId = "njpbs-site", dependencies = {} }: {
  firestore: Firestore;
  claim: PreviewClaim;
  stateDirectory: string;
  publisherStateDirectory?: string;
  upload: (artifact: PreviewArtifact) => Promise<void>;
  retain?: (identity: { contentKey: string; queueId: string; requestedAtMs: number }) => Promise<boolean>;
  removeRetained?: (queueId: string) => Promise<void>;
  inputStorage?: {
    read(queueId: string): Promise<Buffer | null>;
    freeze(queueId: string, payload: Buffer): Promise<Buffer>;
  };
  startup?: () => import("./preview-diagnostics.ts").PreviewStartup;
  /** Ends when this renderer must stop. */
  signal?: AbortSignal;
  /** This process just reserved the pending queue row. No earlier attempt can
   * have frozen an input, so the public context may load beside the claim and
   * the input may freeze beside the render. */
  newJob?: boolean;
  deploymentEnvironment?: string;
  projectId?: string;
  dependencies?: Partial<PreviewDependencies>;
}) {
  const target = previewOutputTarget(deploymentEnvironment, projectId);
  const operations: PreviewDependencies = { assertSource: assertCmsPreviewSourceCheckout,
    claim: claimCmsPreviewQueue, finish: finishCmsPreviewQueue, setRefreshing: setCmsPreviewContextRefreshing, readPublicContext: () => {
      if (!publisherStateDirectory) throw new Error("Preview public context is not configured");
      return readPreviewPublicContext(publisherStateDirectory);
    },
    readSchedule: () => { throw new Error("Preview schedule storage is not configured"); },
    readReportingInput: () => { throw new Error("Preview reporting storage is not configured"); },
    build: buildPrivatePreview, prepare: preparePrivatePreview, ...dependencies };
  const measure = previewDiagnostics({ ...claim, ...startup?.() });
  await measure("source-check", () => operations.assertSource(claim.rendererSha));
  const claiming = measure("claim", () => operations.claim({ firestore, ...claim }));
  let contextRefreshing = false;
  const readContext = () => measure("public-context", () => operations.readPublicContext(async () => {
    // Only the owner of the queue may report progress or wait for a refresh.
    if ((await claiming).outcome !== "claimed") throw new Error("Preview context is not needed");
    await operations.setRefreshing({ firestore, ...claim, refreshing: true });
    contextRefreshing = true;
  }));
  const earlyContext = newJob ? readContext() : undefined;
  void earlyContext?.catch(() => undefined);
  const ownership = await claiming;
  if (ownership.outcome !== "claimed" && !(ownership.outcome === "terminal" &&
      ["ready", "failed", "expired"].includes(ownership.status))) return ownership;

  const snapshot = await measure("queue-read", () => firestore.collection("cmsPreviewQueue").doc(claim.queueId).get());
  const queue = snapshot.data();
  const collection = queue?.collection ?? "cmsPages";
  const identity = { pageId: queue?.pageId, sourceVersion: queue?.sourceVersion,
    expiresAtMs: timestampMillis(queue?.expiresAt),
    ...(queue?.persistent === true ? { persistent: true } : {}),
    ...(collection === "cmsPosts" ? { collection } : {}) };
  const completion = { firestore, ...claim, ...identity,
    deploymentEnvironment: process.env.CMS_DEPLOYMENT_ENVIRONMENT ?? "production" };
  // A retained journal can resume after ready writeback but before its current
  // pointer settled. It completes these small writes without rebuilding HTML.
  const settleSavedExport = async (result: { status: string }) => {
    if (queue?.persistent !== true) return result;
    if (!removeRetained) throw new Error("Saved preview cleanup is not configured");
    if (result.status !== "ready") {
      await removeRetained(claim.queueId);
      return result;
    }
    const contentKey = previewContentKey(collection, queue.pageId);
    const requestedAtMs = timestampMillis(queue.requestedAt);
    if (!retain || queue.contentKey !== contentKey || requestedAtMs === null || queue.rendererSha !== claim.rendererSha) {
      throw new Error("Persistent preview completion is not configured");
    }
    const expireSavedQueue = async (queueId: string) => {
      await firestore.runTransaction(async transaction => {
        const ref = firestore.collection("cmsPreviewQueue").doc(queueId);
        const saved = (await transaction.get(ref)).data();
        if (!saved || saved.persistent !== true || saved.contentKey !== contentKey) {
          throw new Error("Saved preview cleanup does not match its queue");
        }
        if (saved.status === "ready") transaction.update(ref, { status: "expired", previewUrl: null });
      });
    };
    if (!await retain({ contentKey, queueId: claim.queueId, requestedAtMs })) {
      await expireSavedQueue(claim.queueId);
      await removeRetained(claim.queueId);
      return { ...result, status: "expired" };
    }
    const cleanupQueueId = await firestore.runTransaction(async transaction => {
      const ref = firestore.collection(PREVIEW_HEADS_COLLECTION).doc(contentKey);
      const head = (await transaction.get(ref)).data();
      if (!head || head.collection !== collection || head.pageId !== queue.pageId) {
        throw new Error("Persistent preview head does not match its queue");
      }
      if ((head.readyRequestedAtMs ?? 0) > requestedAtMs) return;
      const previous = head.readyQueueId !== claim.queueId ? head.readyQueueId : head.cleanupQueueId;
      transaction.update(ref, { readyQueueId: claim.queueId, readyRequestedAtMs: requestedAtMs,
        cleanupQueueId: previous ?? null });
      return previous;
    });
    if (typeof cleanupQueueId === "string" && cleanupQueueId !== claim.queueId) {
      await expireSavedQueue(cleanupQueueId);
      await removeRetained(cleanupQueueId);
      await firestore.runTransaction(async transaction => {
        const ref = firestore.collection(PREVIEW_HEADS_COLLECTION).doc(contentKey);
        const head = (await transaction.get(ref)).data();
        if (head?.readyQueueId === claim.queueId && head.cleanupQueueId === cleanupQueueId) {
          transaction.update(ref, { cleanupQueueId: null });
        }
      });
    }
    return result;
  };
  if (ownership.outcome === "terminal") return settleSavedExport(ownership);
  let freezing: Promise<Buffer> | undefined;
  try {
    const jobDirectory = await privateJobDirectory(stateDirectory, claim.queueId);
    const inputPath = path.join(jobDirectory, "input.json");
    const localInput = await existingPreviewInput(inputPath);
    let payload = localInput;
    if (inputStorage) payload = newJob ? null : await measure("input-read", () => inputStorage.read(claim.queueId));
    if (localInput && (!payload || !localInput.equals(payload))) {
      throw new Error("Local preview input differs from its durable copy");
    }
    contextRefreshing ||= queue?.contextRefreshing === true;
    if (!payload) {
      const retained = await (earlyContext ?? readContext());
      const publicContext = { ...retained.publicContext };
      const homeHeroPages = identity.pageId === "home" && collection === "cmsPages"
        ? await readPreviewHomeHeroPages(firestore, queue?.snapshot?.homeHero, new Date()) : undefined;
      let draftLibraryCards: CmsPreviewInput["draftLibraryCards"];
      const referencedLibraryIds = new Set<string>();
      for (const block of queue?.snapshot?.blocks ?? []) {
        if (block.type === "record_card" &&
            (block.data?.recordKind === "sponsor" || block.data?.recordKind === "newsletter") &&
            typeof block.data.recordId === "string") {
          referencedLibraryIds.add(block.data.recordId);
        }
        if (block.type === "sponsor_strip" && Array.isArray(block.data?.sponsorIds)) {
          for (const id of block.data.sponsorIds) if (typeof id === "string") referencedLibraryIds.add(id);
        }
        if (block.type === "newsletter_signup" && Array.isArray(block.data?.newsletterIds)) {
          for (const id of block.data.newsletterIds) if (typeof id === "string") referencedLibraryIds.add(id);
        }
      }
      if (referencedLibraryIds.size) {
        const ids = [...referencedLibraryIds].sort();
        const snapshots = await firestore.getAll(...ids.map(id => firestore.collection("cmsPosts").doc(id)));
        const records: (Record<string, unknown> & { id: string })[] = snapshots.filter(snapshot => snapshot.exists).map(snapshot => ({
          ...(snapshot.data() as Record<string, unknown>), id: snapshot.id,
        }));
        const assetIds = [...new Set(records.flatMap(record => [record.logoAssetId, record.imageAssetId])
          .filter((id): id is string => typeof id === "string" && !!id && !id.includes("/")))];
        const assetSnapshots = assetIds.length
          ? await firestore.getAll(...assetIds.map(id => firestore.collection("media_assets_public").doc(id))) : [];
        const assets = assetSnapshots.flatMap(asset => {
          const data = asset.data();
          return asset.exists && typeof data?.url === "string" && typeof data.mimeType === "string"
            ? [{ id: asset.id, url: data.url, mimeType: data.mimeType,
          ...(Number.isInteger(data.width) ? { width: Number(data.width) } : {}),
          ...(Number.isInteger(data.height) ? { height: Number(data.height) } : {}) }] : [];
        });
        const freshCards = exportPreviewLibraryCards(records, new Date(), assets);
        draftLibraryCards = { recordIds: ids, cards: freshCards };
      }
      const dataHubSources = identity.pageId === "data-hub" && collection === "cmsPages"
        ? await runReadOnlyTransaction(firestore,transaction => require("../../functions/lib/data-hub-reporting-context.js").readReportingContext({
          firestore,transaction,now:new Date(),page:queue?.snapshot,readProviderInput:operations.readReportingInput})) : undefined;
      const capture = usesSchedulePacket(collection, identity.pageId)
        ? await measure("public-context", () => operations.readSchedule()) : undefined;
      payload = Buffer.from(JSON.stringify({ schemaVersion: 2,
        queueId: claim.queueId, rendererSha: claim.rendererSha, ...identity,
        snapshot: queue?.snapshot, assets: queue?.assets, publicContext,
        ...(homeHeroPages === undefined ? {} : { homeHeroPages }),
        ...(dataHubSources ? {dataHubSources} : {}),
        ...(capture ? { schedule: capture.schedule } : {}),
        ...(draftLibraryCards ? { draftLibraryCards } : {}) }));
      await retained.verifyBeforeFreeze?.();
      await capture?.verifyBeforeFreeze();
      if (inputStorage) {
        const input = payload;
        freezing = measure("input-freeze", () => inputStorage.freeze(claim.queueId, input));
        void freezing.catch(() => undefined);
        if (!newJob) payload = await freezing;
      }
    }
    if (contextRefreshing) await operations.setRefreshing({ firestore, ...claim, refreshing: false });
    if (!localInput) await writeFile(inputPath, payload, { flag: "wx", mode: 0o600 });
    const digest = createHash("sha256").update(payload).digest("hex");
    const environment = privatePreviewBuildEnvironment(inputPath, digest, claim, String(identity.pageId), collection,
      queue?.persistent === true, target.environment);
    const request = resolveCmsPreviewInput(environment)!;
    const frozen = await readCmsPreviewInput(request, new Date());
    if (!isDeepStrictEqual(frozen.page, JSON.parse(JSON.stringify(queue?.snapshot))) ||
        !isDeepStrictEqual(frozen.assets, queue?.assets) ||
        JSON.parse(payload.toString("utf8")).expiresAtMs !== identity.expiresAtMs) {
      throw new Error("Retained preview input does not match the immutable queue");
    }
    const renderDirectory = path.join(jobDirectory, "render");
    await mkdir(renderDirectory, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    const outputDirectory = path.join(renderDirectory, "dist");
    await measure("render", () => operations.build(environment, outputDirectory));
    // Nothing is packed or uploaded until the durable copy holds the exact
    // bytes that this output was rendered from.
    if (freezing && !payload.equals(await freezing)) throw new Error("Another claim froze a different preview input");
    await measure("source-check", () => operations.assertSource(claim.rendererSha));
    // A build cannot change the frozen input used to identify its output.
    if (!payload.equals(await readFile(inputPath))) throw new Error("Preview input changed during build");
    const artifact = await measure("pack", () => operations.prepare({ buildDirectory: outputDirectory,
      queueId: claim.queueId, pageId: identity.pageId, expiresAtMs: identity.expiresAtMs,
      collection, deploymentEnvironment: target.environment, projectId: target.projectId,
      ...(frozen.schedule ? { schedulePdf: frozen.schedule.pdf } : {}),
      // The homepage has a fixed root route, including drafts with a preserved legacy slug.
      snapshot: collection === "cmsPages" && identity.pageId === "home" ? undefined : queue?.snapshot,
      ...(queue?.persistent === true ? { contentKey: queue.contentKey } : {}) }));
    await measure("upload", () => upload(artifact));
  } catch (error) {
    // Cleanup removes the durable input, so its write must end first.
    await freezing?.catch(() => undefined);
    // A stop interrupts the work and does not judge the preview. The queue keeps
    // its claim and the journal its token, so the next renderer completes the job.
    if (signal?.aborted) throw error;
    // Finalizer errors propagate. The retained token then permits an exact
    // retry after uncertain writeback; build logs never become CMS error text.
    return settleSavedExport(await measure("finish", () => operations.finish({
      ...completion, status: "failed", timingsMs: measure.timings(), startup: startup?.(),
      ...(error instanceof EditorialPreviewContextNotReadyError ? { failureReason: error.code } : {}),
      // Cloud Storage answers 403 when the renderer's account cannot use a bucket.
      ...((error as { code?: unknown } | null)?.code === 403 ? { failureReason: "storage_access_refused" } : {}),
    })));
  }
  // Keep successful completion outside the build catch. A lost ready response
  // is uncertain, not a reason to overwrite success with a failed result.
  return settleSavedExport(await measure("finish", () => operations.finish({
    ...completion, status: "ready", timingsMs: measure.timings(), startup: startup?.(),
  })));
}
