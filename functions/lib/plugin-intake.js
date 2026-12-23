"use strict";
// Host intake for Boardwalk plugin versions (#879, docs/cms/plugins.md "Build, fetch and pin"). The
// host intake workflow sends the archive it built. Boardwalk checks the token, runs checks 2, 3, 4
// and 6 on the received bytes, stores the archive under its digest and, when every check passes,
// opens the one review job that the review identity may answer.
const { createHash, randomBytes } = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const { defineString } = require("firebase-functions/params");
const { getStorage } = require("firebase-admin/storage");
const { app } = require("./firebase");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./audit");
const { sessionPredatesWatermark } = require("./auth");
const { AUTOMATION_ACCOUNTS_COLLECTION } = require("./automation-accounts");
const { repositoryIdentity } = require("./bug-report-github-config");
const { fingerprint } = require("./dataset-release-approval");
const { jsonGet } = require("./election-source-http");
const {
  MAX_PLUGIN_ARCHIVE_BYTES,
  MAX_PLUGIN_UNPACKED_BYTES,
  PluginError: ArchiveError,
  readPluginTar,
  checkPluginArchive,
} = require("./plugin-archive");
const { PluginIconError, pluginIconPath, readPluginIcon } = require("./plugin-icon");
const { manualPluginActivation, newPluginReviewJob, pluginActivation } = require("./plugin-review");
const { remoteRef, schemaValidator } = require("./plugin-schema");
const { PLUGINS, PLUGIN_VERSIONS, PluginError } = require("./plugin-connections");

const PLUGIN_REVIEW_JOBS = "cmsPluginReviewJobs";
const PLUGIN_INTAKE_AUDIENCE = "boardwalk-plugin-intake";
const INTAKE_WORKFLOW = ".github/workflows/plugin-intake.yml";
const INTAKE_ACTOR = "plugin-intake";
const INTAKE_REPOSITORY = defineString("PLUGIN_INTAKE_REPOSITORY");
const INTAKE_REPOSITORY_ID = defineString("PLUGIN_INTAKE_REPOSITORY_ID");
const REVIEW_UID = defineString("PLUGIN_REVIEW_UID");

const fail = (message, status = 400) => {
  throw new PluginError(message, status);
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const intakeRequestPath = (id, commit) => `${PLUGINS}/${id}/intakeRequests/${commit}`;
const archivePath = (pluginId, digest) => `plugins/${pluginId}/${digest}.tgz`;

/** The repository whose intake workflow may send builds. Nothing is accepted until it is configured. */
function intakeRepository() {
  const repository = (process.env.PLUGIN_INTAKE_REPOSITORY ?? INTAKE_REPOSITORY.value() ?? "").trim();
  const id = (process.env.PLUGIN_INTAKE_REPOSITORY_ID ?? INTAKE_REPOSITORY_ID.value() ?? "").trim();
  try {
    return repositoryIdentity(repository, id);
  } catch {
    return fail("Plugin intake is not set up.", 503);
  }
}

/** The one Boardwalk account that reads review jobs and posts results. */
function reviewUid() {
  const uid = (process.env.PLUGIN_REVIEW_UID ?? REVIEW_UID.value() ?? "").trim();
  return /^[A-Za-z0-9]{1,128}$/.test(uid) ? uid : fail("Plugin review is not set up.", 503);
}

/** The archive store: the Functions default bucket. Every read checks the digest. */
function defaultArchiveStore() {
  const file = (path) => getStorage(app).bucket().file(path);
  return {
    save: (path, bytes) => file(path).save(bytes, { resumable: false, contentType: "application/gzip" }),
    read: async (path) => (await file(path).download())[0],
  };
}

async function readArchive(store, pluginId, digest) {
  const bytes = await store.read(archivePath(pluginId, digest));
  if (sha256(bytes) !== digest) fail("The stored archive does not match its digest.", 409);
  return bytes;
}

/**
 * Check 1: the token comes from the host intake workflow on main, started by Boardwalk or by hand. A token from any plugin repository's workflow names another repository and is refused.
 */
function checkIntakeClaims(claims) {
  const host = intakeRepository();
  const workflow = `${host.repository}/${INTAKE_WORKFLOW}@refs/heads/main`;
  const refused =
    claims.repository !== host.repository ||
    claims.repository_id !== String(host.repositoryId) ||
    claims.ref !== "refs/heads/main" ||
    !["workflow_dispatch", "repository_dispatch"].includes(claims.event_name) ||
    claims.workflow_ref !== workflow ||
    (claims.job_workflow_ref !== undefined && claims.job_workflow_ref !== workflow) ||
    // The review job names the run, so the fleet can match a finished intake run to its job.
    !/^[1-9][0-9]{0,19}$/.test(claims.run_id ?? "");
  if (refused) fail("Only the Boardwalk plugin intake workflow on main can send a build.", 403);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** The record job's body. The digest is the workflow's; Boardwalk computes its own and compares. */
function readBuildRequest(body, dispatched) {
  const keys = ["plugin", "repository", "commit", "digest", "archive", ...(dispatched ? ["request"] : [])];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    keys.some((key) => typeof body[key] !== "string")
  )
    fail("Send plugin, repository, commit, digest and archive.");
  if (dispatched && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(body.request))
    fail("Send the Boardwalk build request id.");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(body.plugin)) fail("Use the installed plugin id.");
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(body.repository)) fail("Use owner/name.");
  if (!/^[a-f0-9]{40}$/.test(body.commit)) fail("Use a full commit SHA.");
  if (!/^[a-f0-9]{64}$/.test(body.digest)) fail("Use the archive SHA-256 digest.");
  if (
    body.archive.length % 4 ||
    body.archive.length > Math.ceil(MAX_PLUGIN_ARCHIVE_BYTES / 3) * 4 ||
    !BASE64.test(body.archive)
  ) {
    fail("Send the archive as base64, at most 5 MB.", 413);
  }
  const archive = Buffer.from(body.archive, "base64");
  if (archive.length > MAX_PLUGIN_ARCHIVE_BYTES) fail("The archive is over 5 MB.", 413);
  const digest = sha256(archive);
  if (digest !== body.digest) fail("The archive does not match its digest.");
  return {
    pluginId: body.plugin,
    repository: body.repository,
    commit: body.commit,
    digest,
    archive,
    request: body.request,
  };
}

/** The same rules a live feed meets (plugin-feed.js), applied to a sample. */
function validateSample(schema, data) {
  if (remoteRef(schema)) return ["The schema refers to another file or host."];
  let validate;
  try {
    validate = schemaValidator({ schema, digest: fingerprint(schema) });
  } catch (error) {
    return [`The schema is not a strict JSON Schema 2020-12 file: ${String(error.message).slice(0, 200)}`];
  }
  return validate(data)
    ? []
    : validate.errors.slice(0, 5).map((error) => `data${error.instancePath}: ${error.message}`.slice(0, 300));
}

/** Checks 2, 3, 4 and 6 on the received bytes. A broken archive is a failed check, not an error. */
function checkBuild(archive, pluginId, activeManifest) {
  let files;
  try {
    files = readPluginTar(gunzipSync(archive, { maxOutputLength: 2 * MAX_PLUGIN_UNPACKED_BYTES }));
  } catch (error) {
    if (!(error instanceof ArchiveError) && error.code !== "ERR_BUFFER_TOO_LARGE" && !/^Z_/.test(error.code ?? ""))
      throw error;
    const message = error instanceof ArchiveError ? error.message : "Use a gzip ustar archive within the size limits.";
    return {
      manifest: null,
      problems: [{ check: "static", path: "plugin.tgz", message }],
      accessIncrease: [],
      schemas: {},
    };
  }
  const result = checkPluginArchive(files, pluginId, activeManifest, validateSample);
  if (result.problems.length) return { ...result, schemas: {}, iconBytes: null };
  const schemas = {};
  for (const dataset of result.manifest.datasets) {
    // Decoded as the archive checks decode it: TextDecoder drops a byte order mark.
    const schema = JSON.parse(new TextDecoder().decode(files.get(dataset.schema)));
    schemas[dataset.key] = { schema, digest: fingerprint(schema) };
  }
  return { ...result, schemas, iconBytes: result.manifest.icon ? files.get(result.manifest.icon) : null };
}

/** The icon check runs on the build's bytes after the archive checks pass; a bad icon fails the build. */
async function checkIcon(checked) {
  if (!checked.iconBytes) return { ...checked, icon: null };
  try {
    return { ...checked, icon: await readPluginIcon(checked.iconBytes) };
  } catch (error) {
    if (!(error instanceof PluginIconError)) throw error;
    return {
      ...checked,
      schemas: {},
      icon: null,
      problems: [{ check: "static", path: checked.manifest.icon, message: error.message }],
    };
  }
}

/**
 * Records one build. A passing build gets a new review job, which replaces any earlier job for the
 * version; a failing one keeps the reasons for the plugin page. The active version never changes here.
 */
/** The workflow names the repository; GitHub's numeric id proves it is still the one staff approved. */
async function checkRepositoryId(repository, repositoryId, fetchImpl) {
  let id;
  try {
    id = (await jsonGet(`https://api.github.com/repos/${repository}`, { fetchImpl, limit: 256 * 1024 })).data?.id;
  } catch (error) {
    if (error.name === "ElectionSourceError") fail("GitHub could not read the plugin repository. Try again.", 503);
    throw error;
  }
  if (id !== repositoryId) fail("This repository is not the one staff approved for the plugin.", 409);
}

// The App can send events for both environments. Only the project where an admin
// requested this exact build can record it. One workflow run can answer that request.
function checkDispatchRequest(row, request, runId) {
  if (
    row?.id !== request ||
    !["requested", "unknown"].includes(row.state) ||
    !/^[1-9][0-9]*$/.test(runId) ||
    (row.runId && row.runId !== runId)
  ) {
    fail("This build does not match a Boardwalk request in this environment.", 403);
  }
}

async function receiveBuild({ firestore, store, claims, body, now, fetchImpl }) {
  checkIntakeClaims(claims);
  const build = readBuildRequest(body, claims.event_name === "repository_dispatch");
  const requestRef = build.request ? firestore.doc(intakeRequestPath(build.pluginId, build.commit)) : null;
  if (requestRef) checkDispatchRequest((await requestRef.get()).data(), build.request, claims.run_id);
  const ref = firestore.doc(`${PLUGINS}/${build.pluginId}`);
  const plugin = (await ref.get()).data();
  if (!plugin) fail("No installed plugin has this id.", 404);
  if (plugin.repository.toLowerCase() !== build.repository.toLowerCase())
    fail("This plugin is installed from another repository.", 409);
  await checkRepositoryId(build.repository, plugin.repositoryId, fetchImpl);
  const versionRef = firestore.doc(`${PLUGIN_VERSIONS}/${build.pluginId}-${build.commit}`);
  // The active and previous versions keep the record they were reviewed with: rollback reads it.
  if ([plugin.activeVersionId, plugin.previousVersionId].includes(versionRef.id))
    fail("This commit is the active or the rollback version.", 409);
  const active = (await firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`).get()).data();
  const checked = await checkIcon(checkBuild(build.archive, build.pluginId, active.manifest));
  await store.save(archivePath(build.pluginId, build.digest), build.archive);
  const jobRef = firestore.collection(PLUGIN_REVIEW_JOBS).doc(randomBytes(24).toString("base64url"));
  const write = (result) =>
    writeBuild({ firestore, ref, versionRef, requestRef, jobRef, plugin, active, build, claims, now, checked: result });
  try {
    return await write(checked);
  } catch (error) {
    // Firestore refuses a schema it cannot store (size, depth, nested arrays, field names). The build
    // then fails with a bounded record instead of leaving no record at all.
    if (!unstorable(error) || !Object.keys(checked.schemas).length) throw error;
    return write({
      ...checked,
      schemas: {},
      problems: [
        {
          check: "static",
          path: checked.manifest.datasets[0].schema,
          message:
            "Boardwalk cannot store these schemas: keep them small and plain, with no array directly inside an array.",
        },
      ],
    });
  }
}

/** At most 50 problems of at most 300 characters each, so a failed build always fits in its record. */
const boundedProblems = (problems) =>
  problems.slice(0, 50).map(({ check, path, message }) => ({
    check,
    path: String(path).slice(0, 300),
    message: String(message).slice(0, 300),
  }));

/** A refusal of the record's content: Firestore's INVALID_ARGUMENT, or the SDK's own check before sending. */
const unstorable = (error) =>
  error?.code === 3 || /not a valid Firestore (?:document|value)/i.test(error?.message ?? "");

const runAttempt = (claims) => claims.run_attempt ?? null;

/**
 * The workflow sends a build again when it gets no answer. The first record then stays, with its review.
 * A run that staff start again has a new attempt number, so it still gets a new review.
 */
const isRepeatedBuild = (earlier, { plugin, build, claims }) =>
  runAttempt(claims) !== null &&
  earlier?.build?.runId === claims.run_id &&
  earlier.build.runAttempt === runAttempt(claims) &&
  earlier.build.digest === build.digest &&
  earlier.build.baseVersionId === plugin.activeVersionId &&
  earlier.repositoryId === plugin.repositoryId;

const buildResult = (versionId, { build }) => ({
  versionId,
  passed: build.passed,
  problems: build.problems,
  accessIncrease: build.accessIncrease,
});

async function writeBuild({
  firestore,
  ref,
  versionRef,
  requestRef,
  jobRef,
  plugin,
  active,
  build,
  claims,
  now,
  checked,
}) {
  const passed = checked.problems.length === 0;
  return firestore.runTransaction(async (transaction) => {
    const [current, earlier] = (await Promise.all([transaction.get(ref), transaction.get(versionRef)])).map((row) =>
      row.data(),
    );
    if (current && isRepeatedBuild(earlier, { plugin: current, build, claims }))
      return buildResult(versionRef.id, earlier);
    // The access difference was measured against this active version, and the rollback version stays as reviewed.
    if (current?.activeVersionId !== plugin.activeVersionId || current.previousVersionId === versionRef.id) {
      fail("The active version changed during intake. Run intake again.", 409);
    }
    if (requestRef) {
      const request = (await transaction.get(requestRef)).data();
      checkDispatchRequest(request, build.request, claims.run_id);
      transaction.update(requestRef, { runId: claims.run_id });
    }
    const job = passed
      ? newPluginReviewJob(
          {
            id: jobRef.id,
            plugin: build.pluginId,
            baseCommit: active.commit,
            commit: build.commit,
            digest: build.digest,
            runId: claims.run_id,
            // Installs from before the install-time choice have none, so their reviews take both reviewers.
            authorProvider: current.authorProvider ?? "unknown",
          },
          new Date(now),
        )
      : null;
    const record = {
      schemaVersion: 1,
      pluginId: build.pluginId,
      commit: build.commit,
      repositoryId: plugin.repositoryId,
      manifest: checked.manifest,
      manifestDigest: checked.manifest ? fingerprint(checked.manifest) : null,
      schemas: checked.schemas,
      iconDigest: checked.icon?.digest ?? null,
      pinnedBy: INTAKE_ACTOR,
      pinnedAt: now,
      build: {
        digest: build.digest,
        storagePath: archivePath(build.pluginId, build.digest),
        passed,
        problems: boundedProblems(checked.problems),
        accessIncrease: checked.accessIncrease,
        baseVersionId: plugin.activeVersionId,
        runId: claims.run_id,
        runAttempt: runAttempt(claims),
        workflowSha: String(claims.sha ?? ""),
        receivedAt: now,
      },
      reviewJobId: job?.id ?? null,
      review: null,
      waitReason: passed ? "Waiting for review." : "A build check failed.",
    };
    transaction.set(versionRef, record);
    const iconRef = firestore.doc(pluginIconPath(versionRef.id));
    if (checked.icon) transaction.set(iconRef, checked.icon);
    else transaction.delete(iconRef);
    if (job) transaction.create(jobRef, job);
    // A replaced job closes, so open jobs are only live work.
    if (earlier?.reviewJobId)
      transaction.update(firestore.doc(`${PLUGIN_REVIEW_JOBS}/${earlier.reviewJobId}`), { state: "replaced" });
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: INTAKE_ACTOR,
        action: "plugin.version.build",
        target: versionRef.path,
        source: `github-actions:${record.build.runId}`,
        after: {
          commit: build.commit,
          digest: build.digest,
          passed,
          problems: checked.problems.length,
          reviewJobId: record.reviewJobId,
        },
      }),
    );
    return buildResult(versionRef.id, record);
  });
}

/** The review identity: the configured uid, marked as an automation account, active and verified. */
async function reviewPrincipal({ firestore, transaction, actor }) {
  const uid = reviewUid();
  if (actor.uid !== uid) fail("Only the plugin review identity can read or answer review jobs.", 403);
  const [profile, marker] = await Promise.all([
    transaction.get(firestore.doc(`users/${uid}`)),
    transaction.get(firestore.doc(`${AUTOMATION_ACCOUNTS_COLLECTION}/${uid}`)),
  ]);
  const data = profile.data();
  if (
    !marker.exists ||
    !data ||
    data.active === false ||
    actor.emailVerified !== true ||
    sessionPredatesWatermark(actor.authTime, data)
  ) {
    fail("Only the plugin review identity can read or answer review jobs.", 403);
  }
}

/** Moves the active pointer in the caller's transaction and writes its audit entry. */
function moveActivePointer({ firestore, transaction, plugin, versionId, actorUid, action, now }) {
  const ref = firestore.doc(`${PLUGINS}/${plugin.id}`);
  const after = {
    ...plugin,
    activeVersionId: versionId,
    previousVersionId: plugin.activeVersionId,
    version: plugin.version + 1,
    updatedAt: now,
    updatedBy: actorUid,
  };
  transaction.set(ref, after);
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
    adminLogEntry({
      actorUid,
      action,
      target: ref.path,
      before: { version: plugin.version, activeVersionId: plugin.activeVersionId },
      after: { version: after.version, activeVersionId: versionId },
    }),
  );
  return after;
}

const STALE_BASE = { activate: false, reason: "Another version became active. Run intake again." };
// A removed plugin's id can be installed again from another repository (functions/plugins.js, remove),
// so a build or review that started under the old install must not activate under the new one.
const OTHER_REPOSITORY = { activate: false, reason: "This version came from another repository. Run intake again." };
const staleVersion = (version, plugin) =>
  version.repositoryId !== plugin.repositoryId
    ? OTHER_REPOSITORY
    : version.build?.baseVersionId !== plugin.activeVersionId
      ? STALE_BASE
      : null;
const versionState = (version) => ({
  checksPassed: version.build.passed === true,
  accessIncrease: version.build.accessIncrease,
  reviewVerdict: version.review?.verdict,
});

/** Whether a version can activate now, from its record and the install. */
function versionActivation(version, plugin) {
  const stale = staleVersion(version, plugin);
  if (stale) return stale;
  return pluginActivation(versionState(version), {
    enabled: plugin.enabled,
    requireVersionApproval: plugin.requireVersionApproval === true,
  });
}

/** Whether an admin may activate a version by hand: the same base, checks and review, without the access and per-version holds. */
function manualVersionActivation(version, plugin) {
  const stale = staleVersion(version, plugin);
  if (stale) return stale;
  return manualPluginActivation(versionState(version), { enabled: plugin.enabled });
}

module.exports = {
  PLUGIN_REVIEW_JOBS,
  PLUGIN_INTAKE_AUDIENCE,
  archivePath,
  defaultArchiveStore,
  readArchive,
  checkIntakeClaims,
  intakeRepository,
  intakeRequestPath,
  receiveBuild,
  reviewPrincipal,
  moveActivePointer,
  versionActivation,
  manualVersionActivation,
};
