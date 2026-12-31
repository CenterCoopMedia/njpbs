"use strict";

const { assertPublicDeploymentPointer } = require("./public-deployment-pointer");
const { publicationRuntime } = require("./publication-runtime-owner");
const { CURRENT_PATH, OUTPUTS } = require("./public-context-publication");
const {
  PUBLIC_CONTEXT_PATH,
  readPublicBackgroundContextInTransaction,
  publicContextDigest,
} = require("./public-context-revision");
const {
  backgroundOutputForPath: outputForPath,
  isBackgroundAssetPath,
  lastGood,
  SUPPORTED_OUTPUTS,
} = require("./post-background-outputs");
const {
  CHECKPOINT_FAMILIES,
  VIDEO_CATALOG_OUTPUT,
  contextOutputs,
  recordOutputForPath,
  recordFamilyRegistered,
} = require("./no-build-record-namespace");
const { recordManifestOwnsAsset } = require("./post-background-record-manifest");
const { publicationTarget } = require("./publication-target");
const { outputWithdrawalDelta } = require("./listed-withdrawal");

/** The registered aggregate namespaces keep their own cloud authority. Detail Post
 * ownership and new-operation admission do not govern their public readers.
 * @returns {Promise<{ kind: string, record?: any, recordIndex?: any, context?: any, aggregateAuthority?: any, prepared?: any, backgroundBucket?: string } | null>} */
async function readPublicContextBackgroundInTransaction({ firestore, transaction, path, rendererSha }) {
  const output = outputForPath(path);
  const videoCatalog = output === VIDEO_CATALOG_OUTPUT;
  const asset = isBackgroundAssetPath(path);
  const recordFamily = recordOutputForPath(path);
  if (!OUTPUTS.includes(output) && !recordFamily && !videoCatalog && !asset) return null;
  if (recordFamily && !(await recordFamilyRegistered({ firestore, transaction, family: recordFamily }))) return null;
  const current = (await transaction.get(firestore.doc(CURRENT_PATH))).data();
  if (!current) {
    if (recordFamily) throw new Error("Record namespace context is unavailable");
    return null;
  }
  const outputs = contextOutputs(current);
  if (recordFamily && !outputs.includes(recordFamily)) throw new Error("Record namespace context is unavailable");
  if (videoCatalog && !outputs.includes(output)) return null;
  publicationRuntime(current.runtime);
  if (
    current.schemaVersion !== 1 ||
    current.runtime.owner !== "cloudflare" ||
    !/^[A-Za-z0-9]{20}$/.test(current.operationId) ||
    !/^[a-f0-9]{64}$/.test(current.contextDigest)
  ) {
    throw new Error("Aggregate publication authority is unavailable");
  }
  const [deployment, context] = await transaction.getAll(
    firestore.doc("system/publicDeployment"),
    firestore.doc(PUBLIC_CONTEXT_PATH),
  );
  const pointer = assertPublicDeploymentPointer(deployment.data());
  if (
    rendererSha !== pointer.activeCommitSha &&
    (pointer.state === "idle" || rendererSha !== pointer.candidateCommitSha)
  ) {
    throw new Error("Aggregate reader release is unavailable");
  }
  if (pointer.state !== "idle" && rendererSha === pointer.candidateCommitSha) {
    const candidate = (
      await transaction.get(
        firestore.doc(`system/publicDeployment/buildBatches/${pointer.candidateBuildBatchId}/candidates/worker`),
      )
    ).data();
    // The existing static-return candidate verifies these namespaces against
    // its sealed artifact. Its normal reader still validates the lease/proof.
    if (candidate?.noBuildStatic && !recordFamily) return null;
  }
  if (asset) {
    const states = await transaction.getAll(
      ...SUPPORTED_OUTPUTS.map((family) => firestore.doc(`cmsBackgroundOutputs/${family}`)),
    );
    const owners = states.filter((row) =>
      [row.data()?.receipt, row.data()?.lastGood?.receipt, row.data()?.previousAssets?.good?.receipt].some(
        (receipt) =>
          receipt?.assets?.some((file) => file.path === path) ||
          ([...CHECKPOINT_FAMILIES, "search"].includes(row.id) &&
            receipt?.fileManifest &&
            recordManifestOwnsAsset(receipt, path)),
      ),
    );
    // No manifest names this file, so no output can serve it. Without this answer the caller
    // reads every Post to reach the same result, and the Worker's 3 s limit ends that read (#1771).
    if (!owners.length) return { kind: "pass" };
    if (!owners.some((row) => outputs.includes(row.id))) return null;
  }
  let prepared;
  if (output) {
    const state = (await transaction.get(firestore.doc(`cmsBackgroundOutputs/${output}`))).data();
    // The release's static catalog can answer while its first refresh is being
    // prepared. Subsequent refreshes have a verified predecessor to retain.
    if (videoCatalog && !lastGood(state)) return null;
    const job =
      current.servingEstablished === true
        ? null
        : (await transaction.get(firestore.doc(`cmsPublishQueue/${current.operationId}`))).data();
    const established = current.servingEstablished === true || job?.status === "success";
    const unchangedWithdrawals =
      Number.isSafeInteger(current.baselineWithdrawalRevision) &&
      outputWithdrawalDelta(
        context.data() ?? {},
        {
          withdrawalRevision: current.baselineWithdrawalRevision,
          pageWithdrawalRevision: current.baselinePageWithdrawalRevision,
        },
        output,
      ) === 0;
    if (!recordFamily && !lastGood(state) && !established && unchangedWithdrawals) return null;
    if (state?.contextOnly && output !== "home")
      prepared = {
        state,
        context: await readPublicBackgroundContextInTransaction(transaction, firestore, [context, deployment]),
      };
  }
  const revision = context.data()?.revision;
  const digest = publicContextDigest(revision);
  let record;
  if (
    recordFamily &&
    /^\/(programs|shows|events)\/[^/]+\/$/.test(path) &&
    require("./no-build-record-contract").recordFamilyForPath(path) === recordFamily
  ) {
    const {
      recordRouteRef,
      readNoBuildRecordOwner,
      assertRecordOwnerSnapshot,
    } = require("./no-build-record-ownership");
    const claim = (await transaction.get(recordRouteRef(firestore, path))).data();
    if (claim) {
      if (
        claim.schemaVersion !== 1 ||
        claim.family !== recordFamily ||
        claim.path !== path ||
        Object.keys(claim).length !== 4
      ) {
        throw new Error("Record route claim is unavailable");
      }
      const { state } = await readNoBuildRecordOwner({ firestore, transaction, documentId: claim.documentId });
      if (!state || state.family !== recordFamily || !state.ownedPaths.includes(path))
        throw new Error("Record route owner is unavailable");
      assertRecordOwnerSnapshot(state, (await transaction.get(firestore.doc(`cmsPosts/${state.documentId}`))).data());
      record = {
        documentId: state.documentId,
        family: state.family,
        operationId: state.operationId,
        sourceVersion: state.sourceVersion,
        generation: state.generation,
        snapshotDigest: state.snapshotDigest,
        contextRevision: state.contextRevision,
        visible: state.visible,
      };
    }
  }
  // An Event's own page waits for the full build, so a newer list would link to a missing page.
  // An author page lists Posts too, so it is as old as the list of Posts.
  const indexFamily = /^\/authors\/[^/]+\/$/.test(path)
    ? "posts"
    : { "/programs/": "programs", "/posts/": "posts" }[path];
  const indexRevision = indexFamily && context.data()?.recordRevisions?.[indexFamily];
  return {
    kind: "background",
    ...(record ? { record } : {}),
    ...(Number.isSafeInteger(indexRevision)
      ? {
          recordIndex: {
            family: indexFamily,
            contextRevision: indexRevision,
            deferredRemovals: context.data()?.deferredRecordRemovals?.[indexFamily] ?? 0,
          },
        }
      : {}),
    context: { contextRevision: revision, contextDigest: digest, rendererSha },
    prepared,
    aggregateAuthority: {
      runtime: current.runtime,
      withdrawalRevision: context.data()?.withdrawalRevision ?? 0,
      homeRevision: context.data()?.homeRevision ?? 0,
    },
    backgroundBucket: publicationTarget(firestore.projectId === "njpbs-site-dev" ? "development" : "production")
      .backgroundBucket,
  };
}

module.exports = { readPublicContextBackgroundInTransaction };
