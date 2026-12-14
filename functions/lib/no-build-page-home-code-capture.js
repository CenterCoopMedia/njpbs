"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const { isDeepStrictEqual } = require("node:util");
const { assertPublicDeploymentPointer } = require("./public-deployment-pointer");
const { pagePublicationTarget } = require("./no-build-page-target");
const { PUBLIC_CONTEXT_PATH } = require("./public-context-revision");
const { refuse } = require("./no-build-page-ownership");
const { createPageCurrentCodeContextReader } = require("./no-build-page-schedule-reader");

const captures = new WeakMap();

async function authority({ firestore, transaction, rendererSha, reference }) {
  const [deployment, context, manifest] = await transaction.getAll(
    firestore.doc("system/publicDeployment"),
    firestore.doc(PUBLIC_CONTEXT_PATH),
    firestore.doc(`cmsPreviewPublicContexts/${reference.publication.buildBatchId}`),
  );
  const pointer = assertPublicDeploymentPointer(deployment.data());
  const stored = manifest.data();
  if (
    pointer.activeCommitSha !== rendererSha ||
    reference.publication.commitSha !== rendererSha ||
    pointer.activeGeneration !== reference.publication.generation ||
    context.data()?.schemaVersion !== 1 ||
    !Number.isSafeInteger(context.data().revision) ||
    context.data().revision < 1 ||
    Object.keys(reference.manifest).some((key) => stored?.[key] !== reference.manifest[key])
  ) {
    refuse("The Home CODE publication is unavailable.");
  }
  return { deployment: deployment.data(), context: context.data(), manifest: stored };
}

/** Read the full private CODE object before final writes. Its original Home
 * publication and provider clocks remain separate from current Page rendering. */
async function capturePageHomeCodeSources({
  firestore,
  target,
  rendererSha,
  request,
  now = Date.now,
  deadline = now() + 45_000,
}) {
  target = pagePublicationTarget({ firestore, target });
  if (!Number.isFinite(deadline) || deadline <= now()) refuse("The Home CODE deadline expired.");
  const signal = AbortSignal.timeout(Math.max(1, Math.ceil(deadline - now())));
  const readCode = createPageCurrentCodeContextReader({ firestore, rendererSha, target, request, signal });
  const code = await readCode();
  if (!code.publicContext.homeSources) refuse("The current CODE Home sources are unavailable.");
  const read = (reference) =>
    runReadOnlyTransaction(firestore, (transaction) => authority({ firestore, transaction, rendererSha, reference }));
  const before = await read(code.reference);
  const afterCode = await readCode();
  const after = await read(afterCode.reference);
  if (!isDeepStrictEqual(code, afterCode) || !isDeepStrictEqual(before, after))
    refuse("The Home CODE source moved after IO.");
  signal.throwIfAborted();
  const capture = Object.freeze({});
  captures.set(capture, {
    target,
    rendererSha,
    reference: code.reference,
    homeSources: code.publicContext.homeSources,
    selection: after,
    now,
    deadline,
    signal,
  });
  return capture;
}

/** A private process-local seal is mandatory. Re-read local authority on every
 * SDK retry; this path contains no HTTP, CODE, R2 or provider IO. */
async function readCapturedPageHomeCodeSourcesInTransaction({ firestore, transaction, target, rendererSha, capture }) {
  target = pagePublicationTarget({ firestore, target });
  const data = captures.get(capture);
  if (!data || data.target !== target || data.rendererSha !== rendererSha || data.now() >= data.deadline) {
    refuse("The sealed Home CODE capture is unavailable.");
  }
  data.signal.throwIfAborted();
  const current = await authority({ firestore, transaction, rendererSha, reference: data.reference });
  if (!isDeepStrictEqual(current, data.selection)) refuse("The captured Home CODE authority moved.");
  return { homeSources: structuredClone(data.homeSources), codeSource: structuredClone(data.reference) };
}

/** Owned Home uses its retained or accepted provider source when one exists.
 * Unowned Home and first transfer must qualify the actual CODE baseline. */
async function capturePageHomeCodeSourcesIfNeeded(options) {
  const { firestore } = options;
  const needed = await runReadOnlyTransaction(firestore, async (transaction) => {
    const [owner, background, context] = await transaction.getAll(
      firestore.doc("system/publicDeployment/noBuildPageOwners/home"),
      firestore.doc("cmsBackgroundOutputs/home"),
      firestore.doc(PUBLIC_CONTEXT_PATH),
    );
    return !owner.exists || (background.data()?.retainedSource == null && context.data()?.externalInputs == null);
  });
  return needed ? capturePageHomeCodeSources(options) : undefined;
}

module.exports = {
  capturePageHomeCodeSources,
  capturePageHomeCodeSourcesIfNeeded,
  readCapturedPageHomeCodeSourcesInTransaction,
};
