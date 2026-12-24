"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { assertPublicDeploymentPointer } = require("./public-deployment");
const { pagePublicationTarget } = require("./no-build-page-target");
const { PUBLIC_CONTEXT_PATH, publicContextDigest } = require("./public-context-revision");
const { refuse, digest, readNoBuildPageCapability, readServingPageRelease } = require("./no-build-page-ownership");
const { readCachedPageSchedule } = require("./page-schedule-immutable-cache");
const { withinWakeDeadline } = require("./no-build-post-recovery");

const JSON_PATH = "/_schedule-sources.json";
const PDF_PATH = "/schedule/downloads/nj-pbs-schedule.pdf";
const isPageScheduleExportPath = (path) => [JSON_PATH, PDF_PATH].includes(path);

/** Only source transport, immutable validation and deadline failures defer an
 * individual scheduled row. Unexpected code/SDK errors still stop the run. */
function isPageScheduleAvailabilityError(error) {
  return (
    error?.status === 409 ||
    ["AbortError", "TimeoutError", "SyntaxError", "PublicArtifactInventoryError", "PublicWorkerArtifactError"].includes(
      error?.name,
    ) ||
    [401, 403, 404, 408, 429, 500, 502, 503, 504].includes(error?.code) ||
    [
      "fetch failed",
      "Cloud schedule packet is unavailable",
      "Retained public context does not match the current publication",
      "Qualified current CODE bytes differ",
      "Background artifact is too large",
      "Schedule projection exceeds its bound",
      "Public Post confirmation timed out",
    ].includes(error?.message)
  );
}

/** The root-approved private CODE transport. It never substitutes mutable
 * Assets or a retained family input. */
function createPageCurrentCodeContextReader({
  firestore,
  rendererSha,
  target,
  request,
  signal,
  readSecret = undefined,
}) {
  let reader;
  const getReader = () => {
    target = pagePublicationTarget({ firestore, target });
    // A deadline wrapper must not hide an implicit live fetch from the existing
    // transport's local-fixture guard.
    if ((process.env.FUNCTIONS_EMULATOR === "true" || process.env.FIRESTORE_EMULATOR_HOST) && !request) {
      refuse("Emulated Page CODE reads require an explicit local fixture transport.");
    }
    const boundedRequest = signal
      ? (url, options) =>
          (request ?? fetch)(url, {
            ...options,
            signal: AbortSignal.any([signal, options.signal].filter(Boolean)),
          })
      : request;
    reader ??= require("./home-retained-sources").createCurrentCodeContextReader({
      target,
      firestore,
      rendererSha,
      request: boundedRequest,
      readSecret: readSecret ?? require("./cms-edge").configuredEdgeSecret,
    });
    return reader;
  };
  const read = () => getReader().readCurrentCodeContext();
  read.readHistoricalCodeContext = () => getReader().readHistoricalCodeContext();
  read.readReference = async () => {
    try {
      return await getReader().readCurrentCodeReference();
    } catch (error) {
      // An older API/renderer can lack the reference-only RPC during rollout.
      // Its existing full CODE reader still verifies the same current authority.
      if (![400, 404, 405, 501, 503].includes(error?.rpcStatus)) throw error;
      return (await read()).reference;
    }
  };
  return read;
}

async function currentCode(readCurrentCodeContext) {
  if (typeof readCurrentCodeContext !== "function") refuse("Current Page CODE qualification is unavailable.");
  const qualified = structuredClone(await readCurrentCodeContext());
  const publication = qualified?.publication;
  const receipt = qualified?.publicContext?.receipt;
  if (
    publication?.schemaVersion !== 1 ||
    publication.digestAlgorithm !== "sha256" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(publication.buildBatchId ?? "") ||
    !Number.isSafeInteger(publication.generation) ||
    publication.generation < 1 ||
    !/^[a-f0-9]{40}$/.test(publication.commitSha ?? "") ||
    ["artifactDigest", "artifactReceiptDigest", "mediaManifestDigest"].some(
      (key) => !/^[a-f0-9]{64}$/.test(publication[key] ?? ""),
    ) ||
    ["buildBatchId", "generation", "commitSha", "mediaManifestDigest"].some(
      (key) => receipt?.[key] !== publication[key],
    )
  ) {
    refuse("The qualified current Page CODE context differs.");
  }
  return qualified;
}

/** The qualified actual CODE DTO and exact public context belong to one decision.
 * Provider source/runtime/clock stay original and are never relabeled as CODE. */
async function readScheduleSelectionInTransaction({ firestore, transaction, rendererSha, reference, target }) {
  pagePublicationTarget({ firestore, target });
  const [deployment, context] = await transaction.getAll(
    firestore.doc("system/publicDeployment"),
    firestore.doc(PUBLIC_CONTEXT_PATH),
  );
  assertPublicDeploymentPointer(deployment.data());
  const current = context.data();
  const release = await readServingPageRelease({
    firestore,
    transaction,
    rendererSha,
    deployment,
    generation: reference.publication.generation,
  });
  const capability = release?.capability;
  const publication = reference.publication;
  if (
    !/^[a-f0-9]{40}$/.test(rendererSha ?? "") ||
    !release ||
    publication.commitSha !== rendererSha ||
    release.generation < 1 ||
    release.generation !== publication.generation ||
    current?.schemaVersion !== 1 ||
    !capability?.servingEnabled ||
    capability.rendererSha !== rendererSha ||
    !current.externalInputs?.schedulePacket
  ) {
    refuse("The Page schedule context is unavailable.");
  }
  publicContextDigest(current.revision);
  return {
    deployment: structuredClone(deployment.data()),
    context: structuredClone(current),
    capability,
    deploymentId: release.deploymentId,
  };
}
/** The fresh selection with the immutable CODE it names. */
function pageScheduleAuthority(selection, code) {
  const { context, deploymentId } = selection;
  return {
    contextRevision: context.revision,
    contextDigest: publicContextDigest(context.revision),
    code: { ...code.qualifiedCode.publication, deploymentId, contextDigest: code.contextDigest },
    inputs: context.externalInputs,
    // Full private selection is compared after IO; the packet adapter projects
    // only its explicit public receipt fields and never exposes these rows.
    selection,
  };
}

// Captures are process-local and cannot be forged, stored or supplied by a
// browser. Their complete qualified CODE and mutable selection stay private.
class PageScheduleCaptureRequired extends Error {
  constructor(pageId) {
    super("Qualified schedule authority must be captured before rendering.");
    this.pageId = pageId;
  }
}
const captures = new WeakMap();
function captureData(capture, target, rendererSha) {
  const data = captures.get(capture);
  if (
    !data ||
    data.target !== target ||
    (rendererSha && data.rendererSha !== rendererSha) ||
    data.now() >= data.deadline
  ) {
    refuse("The qualified Page schedule capture is unavailable.");
  }
  data.signal.throwIfAborted();
  return data;
}
const capturedCodeGeneration = (capture) => captures.get(capture)?.code.qualifiedCode.publication.generation;
async function capturePageSchedule({
  firestore,
  target,
  rendererSha,
  request,
  now = Date.now,
  deadline = now() + 45_000,
}) {
  target = pagePublicationTarget({ firestore, target });
  if (!Number.isFinite(deadline) || deadline <= now()) refuse("The Page schedule deadline expired.");
  if (!rendererSha) {
    const pointer = assertPublicDeploymentPointer((await firestore.doc("system/publicDeployment").get()).data());
    rendererSha = pointer.activeCommitSha;
  }
  if (!/^[a-f0-9]{40}$/.test(rendererSha ?? "")) refuse("The Page renderer is invalid.");
  const signal = AbortSignal.timeout(Math.max(1, Math.ceil(deadline - now())));
  const readCurrentCodeContext = createPageCurrentCodeContextReader({
    firestore,
    target,
    rendererSha,
    request,
    signal,
  });
  const reference = await readCurrentCodeContext.readReference();
  const readSelection = (reference) =>
    runReadOnlyTransaction(firestore, (transaction) =>
      readScheduleSelectionInTransaction({
        firestore,
        transaction,
        rendererSha,
        reference,
        target,
      }),
    );
  const selection = await readSelection(reference);
  const inputs = selection.context.externalInputs;
  // The two immutable parts have their own keys. A new packet reads only the packet, and a
  // publication that changes neither part reads nothing: the full context record is no key.
  const { code, packet } = await withinWakeDeadline(deadline - now(), async () => {
    const code = await readCachedPageSchedule({
      firestore,
      identity: digest({ target: target.environment, reference }),
      byteSize: (value) => value.qualifiedCode.reference.manifest.byteLength,
      load: async () => {
        const qualifiedCode = await currentCode(readCurrentCodeContext);
        if (!isDeepStrictEqual(qualifiedCode.reference, reference))
          refuse("The Page schedule source moved before packet IO.");
        return {
          qualifiedCode,
          contextDigest: createHash("sha256").update(JSON.stringify(qualifiedCode.publicContext)).digest("hex"),
        };
      },
    });
    const packet = await readCachedPageSchedule({
      firestore,
      identity: digest({ target: target.environment, reference, inputs }),
      byteSize: (value) => Buffer.byteLength(JSON.stringify(value.schedule)) + value.json.length + value.pdf.length,
      load: async () => {
        const storage = require("./post-background-storage").createPostBackgroundStorage(target.backgroundBucket);
        const packet = await require("./home-retained-sources").readPageSchedulePacket({
          authority: pageScheduleAuthority(selection, code),
          storage: {
            get: (key, options) => storage.get(key, { ...options, signal: AbortSignal.any([signal, options.signal]) }),
            put: () => {
              refuse("A Page schedule reader cannot generate an output.");
            },
          },
        });
        signal.throwIfAborted();
        return packet;
      },
    });
    return { code, packet };
  });
  // The bytes are sealed by the reference and the inputs. This check after IO covers both.
  const afterReference = await readCurrentCodeContext.readReference();
  if (
    !isDeepStrictEqual(afterReference, reference) ||
    !isDeepStrictEqual(await readSelection(afterReference), selection)
  )
    refuse("The Page schedule authority moved after cache reuse.");
  signal.throwIfAborted();
  const capture = Object.freeze({});
  const authority = pageScheduleAuthority(selection, code);
  // A stored packet can carry the receipt of an earlier context revision.
  const receipt = {
    ...packet.schedule.receipt,
    contextRevision: authority.contextRevision,
    contextDigest: authority.contextDigest,
    code: authority.code,
  };
  captures.set(capture, {
    target,
    rendererSha,
    code,
    packet: { ...packet, schedule: { ...packet.schedule, receipt } },
    authority,
    deadline,
    now,
    signal,
  });
  return capture;
}
async function readCapturedPageScheduleInTransaction({ firestore, transaction, target, rendererSha, capture }) {
  target = pagePublicationTarget({ firestore, target });
  const data = captureData(capture, target, rendererSha);
  const current = await readScheduleSelectionInTransaction({
    firestore,
    transaction,
    rendererSha: data.rendererSha,
    reference: data.code.qualifiedCode.reference,
    target,
  });
  if (!isDeepStrictEqual(current, data.authority.selection)) refuse("The captured Page schedule selection moved.");
  return structuredClone(data.packet.schedule);
}
async function readPageScheduleInputsInTransaction({ firestore, transaction, target, rendererSha, scheduleCapture }) {
  if (!scheduleCapture) refuse("A qualified Page schedule capture is required before the transaction.");
  return readCapturedPageScheduleInTransaction({
    firestore,
    transaction,
    target,
    rendererSha,
    capture: scheduleCapture,
  });
}
async function readNoBuildPageScheduleExport({
  firestore,
  path,
  target,
  rendererSha,
  currentCodeRequest,
  scheduleCapture,
}) {
  target = pagePublicationTarget({ firestore, target });
  if (!isPageScheduleExportPath(path)) refuse("The Page schedule route is invalid.");
  const enabled = async (transaction, sha) => {
    const capability =
      (await readServingPageRelease({ firestore, transaction, rendererSha: sha }))?.capability ??
      (await readNoBuildPageCapability({ firestore, transaction }));
    return capability?.servingEnabled === true && capability.rendererSha === sha;
  };
  if (
    rendererSha !== undefined &&
    !(await runReadOnlyTransaction(firestore, (transaction) => enabled(transaction, rendererSha)))
  )
    return { kind: "pass", path };
  const capture =
    scheduleCapture ?? (await capturePageSchedule({ firestore, target, rendererSha, request: currentCodeRequest }));
  const data = captureData(capture, target, rendererSha);
  const schedule = await runReadOnlyTransaction(firestore, async (transaction) => {
    if (!(await enabled(transaction, data.rendererSha))) return null;
    return readCapturedPageScheduleInTransaction({ firestore, transaction, target, rendererSha, capture });
  });
  if (!schedule) return { kind: "pass", path };
  return {
    kind: "schedule-export",
    path,
    scheduleReceipt: schedule.receipt,
    bytes: (path === JSON_PATH ? data.packet.json : data.packet.pdf).toString("base64"),
  };
}
function assertPageScheduleCapture({ firestore, target, rendererSha, capture }) {
  captureData(capture, pagePublicationTarget({ firestore, target }), rendererSha);
}
/** A cache key names the freshly qualified immutable packet and all of its
 * selected authority. The opaque capture and private selection stay local. */
function pageScheduleCaptureIdentity({ firestore, target, rendererSha, capture }) {
  const data = captureData(capture, pagePublicationTarget({ firestore, target }), rendererSha);
  return digest({ reference: data.code.qualifiedCode.reference, authority: data.authority });
}
module.exports = {
  capturedCodeGeneration,
  isPageScheduleAvailabilityError,
  assertPageScheduleCapture,
  PageScheduleCaptureRequired,
  createPageCurrentCodeContextReader,
  isPageScheduleExportPath,
  capturePageSchedule,
  pageScheduleCaptureIdentity,
  readCapturedPageScheduleInTransaction,
  readPageScheduleInputsInTransaction,
  readNoBuildPageScheduleExport,
};
