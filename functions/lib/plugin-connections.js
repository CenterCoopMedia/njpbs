"use strict";
// Plugin data connections (#879, docs/cms/plugins.md "Data path"). One connection binds one manifest
// dataset of an installed plugin to one Boardwalk dataset. Staff actions run through the shared
// source connection core; publishConnectedRelease is the system publication operation.
const { createHash } = require("node:crypto");
const { can } = require("./rbac");
const { registeredPrincipalFromUserDoc } = require("./principal");
const { sessionPredatesWatermark } = require("./auth");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./audit");
const { mutateSourceConnection } = require("./source-connection-core");
const { fingerprint, writeApprovedRelease } = require("./dataset-release-approval");
const { DATASET_COLLECTION, DatasetError } = require("./datasets");
const { readApprovedDatasetRelease } = require("./dataset-dependencies");
const { schemaValidator } = require("./plugin-schema");

const PLUGINS = "cmsPlugins";
const PLUGIN_VERSIONS = "cmsPluginVersions";
const PLUGIN_CONNECTIONS = "cmsPluginConnections";
const PLUGIN_CONNECTION_ACTIONS = Object.freeze(["connect", "approve", "pause", "resume"]);
/** Staff decisions about feeds that need no new connection revision. */
const PLUGIN_FEED_DECISIONS = Object.freeze(["decline", "reviewFeeds"]);
// A pending feed older than this needs a newer feed before approval.
const FEED_MAX_AGE_SECONDS = 30 * 86400;

// The names staff see on the dataset form (admin/src/components/DatasetReleaseFields.tsx).
const DATASET_FIELD_NAMES = {
  label: "Measure label",
  unit: "Unit",
  value: "Value",
  marginOfError: "Margin of error",
  adjustment: "Adjustment",
  period: "Reporting period",
  geography: "Geography",
  points: "Source observations",
  breakdowns: "Categories",
  comparators: "Reviewed comparisons",
  source: "Source",
  "source.seriesId": "Source series",
  releasedOn: "Released on",
  verifiedOn: "Verified on",
  nextReviewOn: "Next review",
  nextReleaseOn: "Next release date",
  chartText: "Chart text",
  methodNote: "Method",
  reuse: "Reuse permission",
  changeNote: "Change note",
};

function datasetFieldName({ instancePath, params }) {
  const path = [...instancePath.split("/").slice(1), params.missingProperty].filter(Boolean);
  return DATASET_FIELD_NAMES[path.join(".")] ?? DATASET_FIELD_NAMES[path[0]] ?? path[0] ?? "Dataset";
}

class PluginError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "PluginError";
    this.status = status;
  }
}
const fail = (message, status = 400) => {
  throw new PluginError(message, status);
};
const hash = (value) => createHash("sha256").update(value).digest("hex");
const connectionRef = (firestore, pluginId, datasetKey) =>
  firestore.doc(`${PLUGIN_CONNECTIONS}/${hash(JSON.stringify([pluginId, datasetKey]))}`);

async function staffPrincipal({ firestore, transaction, actor, capability }) {
  const profile = (await transaction.get(firestore.doc(`users/${actor.uid}`))).data();
  if (
    !profile ||
    profile.active === false ||
    actor.emailVerified !== true ||
    sessionPredatesWatermark(actor.authTime, profile)
  )
    fail("An active verified staff account is required.", 403);
  const principal = await registeredPrincipalFromUserDoc(firestore, actor.uid, profile, transaction);
  if (!can(principal, capability, {})) fail("You do not have access to this plugin action.", 403);
  return principal;
}

async function readInstall({ firestore, transaction, pluginId }) {
  const plugin = (await transaction.get(firestore.doc(`${PLUGINS}/${pluginId}`))).data();
  if (!plugin) return {};
  const version = (await transaction.get(firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`))).data();
  return { plugin, version };
}

function view(record) {
  if (!record) return null;
  const keys = [
    "pluginId",
    "datasetKey",
    "config",
    "version",
    "configRevision",
    "paused",
    "authorizedConfigRevision",
    "lastCheckAt",
    "lastSourceSuccessAt",
    "lastGoodAt",
    "lastGoodDigest",
    "lastHoldReason",
    "holdKind",
    "feedFailure",
    "pendingDigest",
    "publicationRevision",
    "declined",
  ];
  // The waiting feed in staff terms: when the plugin made it and how many data points it carries.
  const points = record.pendingData?.release?.points;
  return {
    ...Object.fromEntries(keys.map((key) => [key, record[key] ?? null])),
    reviewFeeds: record.reviewFeeds === true,
    pendingCommit: record.pendingData?.commit ?? null,
    pendingGeneratedAt: record.pendingData?.generatedAt ?? null,
    pendingPointCount: Array.isArray(points) ? points.length : null,
  };
}

/** Staff actions. Every one needs datasets.approve, the right that approves a dataset release. */
async function mutatePluginConnection({ firestore, actor, request, now }) {
  if (!PLUGIN_CONNECTION_ACTIONS.includes(request.action)) fail("Choose a connection action.");
  const ref = connectionRef(firestore, request.pluginId, request.datasetKey);
  let published = null;
  const connection = await mutateSourceConnection({
    firestore,
    actor,
    request,
    now,
    ref,
    fail,
    scope: firestore.collection(PLUGIN_CONNECTIONS).where("pluginId", "==", request.pluginId),
    source: {
      async load(transaction) {
        await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
        const { plugin, version } = await readInstall({ firestore, transaction, pluginId: request.pluginId });
        if (!plugin) fail("This plugin is not installed.", 404);
        const dataset = version.manifest.datasets.find((item) => item.key === request.datasetKey);
        // Pause works on a stored connection whose key a newer version removed, so it stops counting toward the limit.
        if (!dataset && request.action !== "pause")
          fail("The active plugin version has no dataset with this key.", 404);
        return { plugin, version, dataset };
      },
      admit({ context: { plugin } }) {
        if (request.action !== "pause" && !plugin.enabled)
          fail("Turn the plugin on before you change its connections.", 409);
      },
      async configure({ transaction, before, context: { plugin, version, dataset } }) {
        if (!version.manifest.permissions.includes("datasets:connect"))
          fail("The active plugin version does not ask for automatic data updates.", 403);
        if (dataset.kind !== "dataset-release") fail("Only dataset-release feeds can connect to a Boardwalk dataset.");
        const target = (await transaction.get(firestore.doc(`${DATASET_COLLECTION}/${request.datasetId}`))).data();
        if (!target || target.archived) fail("Choose an active Boardwalk dataset.", 409);
        const schema = version.schemas[dataset.key];
        let release = target.workingRelease;
        if (target.approvedReleaseId) {
          ({ release } = await readApprovedDatasetRelease({
            firestore,
            transaction,
            datasetId: request.datasetId,
            version: { mode: "latestApproved" },
            record: target,
          }));
        }
        // An empty dataset can receive its first release through the usual approval flow. Connecting the
        // same dataset again after a schema change skips the check: its release predates the new schema,
        // and the next feed waits for approval.
        if (release && before?.config?.datasetId !== request.datasetId) {
          const validate = schemaValidator(schema, { allErrors: true });
          // The check asks whether the dataset holds this plugin's kind of data. changeKind records how
          // staff approved the revision (a correction keeps its release), so the check reads it as new.
          // A field the plugin does not send, such as Boardwalk's reuse.license, is not a mismatch.
          validate({ ...release, changeKind: "new_release" });
          const errors = (validate.errors ?? []).filter((item) => item.keyword !== "additionalProperties");
          if (errors.length) {
            const fields = [...new Set(errors.map(datasetFieldName))].join(", ");
            fail(
              `This dataset does not match the data this plugin sends. Fields to check: ${fields}. Correct the dataset, or choose a different one.`,
              409,
            );
          }
        }
        return {
          mode: "approve-once",
          maxAgeSeconds: FEED_MAX_AGE_SECONDS,
          datasetId: request.datasetId,
          versionId: plugin.activeVersionId,
          schemaDigest: schema.digest,
        };
      },
      connected: ({ before, config, configRevision, version, authorizedConfigRevision, authorizedBy }) => ({
        schemaVersion: 1,
        pluginId: request.pluginId,
        datasetKey: request.datasetKey,
        config,
        configRevision,
        version,
        paused: false,
        authorizedConfigRevision,
        authorizedBy,
        lastCheckAt: null,
        lastSourceSuccessAt: null,
        lastHoldReason: null,
        holdKind: null,
        feedFailure: null,
        pendingData: null,
        pendingDigest: null,
        // The last good digest describes the bound dataset; a new target starts with none. Feed order
        // restarts with each revision, so the current feed can wait for the new approval.
        ...(before?.config.datasetId === config.datasetId
          ? { lastGoodDigest: before.lastGoodDigest, lastGoodAt: before.lastGoodAt }
          : { lastGoodDigest: null, lastGoodAt: null }),
        lastGoodGeneratedAt: null,
        lastGoodCommit: null,
        checkSequence: before?.checkSequence ?? 0,
        publicationRevision: before?.publicationRevision ?? 0,
        reviewFeeds: before?.reviewFeeds === true,
        declined: null,
        lease: null,
        nextPollAt: 0,
        updatedAt: now,
        updatedBy: actor.uid,
      }),
      admitExisting() {},
      // Approval publishes the pending feed in the approval transaction: a feed that fails any host
      // check now refuses the approval, so the authorization never outlives it.
      async approved({ transaction, before, after, context: { plugin, version } }) {
        // The publisher approves the feed they were shown; a newer feed waits for its own look.
        if (before.pendingDigest !== request.pendingDigest)
          fail("The feed changed since you looked. Review it again.", 409);
        let result;
        try {
          result = await publication({
            firestore,
            transaction,
            pluginId: request.pluginId,
            datasetKey: request.datasetKey,
            plugin,
            version,
            connection: after,
            feed: before.pendingData,
            now,
            approving: true,
          });
        } catch (error) {
          if (error instanceof DatasetError && error.status < 500) fail(error.message, 409);
          throw error;
        }
        if (!result.fields || result.outcome.held)
          fail(result.outcome.held ?? "Wait for a valid source check before approving.", 409);
        published = result.outcome;
        return checked(before, now, result.fields);
      },
      resume() {},
      statusKeys: () => fail("Plugin connections have no status approvals."),
      configuration: () => ({}),
      audit: ({ before, after }) =>
        adminLogEntry({
          actorUid: actor.uid,
          action: `plugin.connection.${request.action}`,
          target: ref.path,
          before: before
            ? { version: before.version, configRevision: before.configRevision, paused: before.paused }
            : null,
          after: {
            version: after.version,
            configRevision: after.configRevision,
            paused: after.paused,
            datasetId: after.config.datasetId,
          },
        }),
    },
  });
  return { connection, publication: published };
}

/**
 * Staff decide about a source's updates. `reviewFeeds` makes every feed wait for approval, not only the
 * first. `decline` drops the waiting feed with a reason: the public release stays, and only a feed the
 * plugin made later can wait or publish (staleFeed).
 */
async function decidePluginFeeds({ firestore, actor, request, now }) {
  const ref = connectionRef(firestore, request.pluginId, request.datasetKey);
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    const before = (await transaction.get(ref)).data();
    if (!before) fail("Connect a dataset first.", 409);
    if (before.version !== request.baseVersion) fail("This connection changed. Reload it before continuing.", 409);
    let fields, detail;
    if (request.action === "decline") {
      if (!before.pendingData || before.pendingDigest !== request.pendingDigest)
        fail("The feed changed since you looked. Review it again.", 409);
      const { commit, generatedAt } = before.pendingData;
      const name = (await transaction.get(firestore.doc(`users/${actor.uid}`))).data()?.displayName;
      const reason = request.reason.trim();
      detail = { commit, digest: before.pendingDigest, reason };
      const byName = typeof name === "string" && name ? name.slice(0, 120) : "a staff member";
      fields = {
        pendingData: null,
        pendingDigest: null,
        declined: { commit, generatedAt, reason, at: now, byName },
        // A check that began before this decision no longer matches (unchangedSince).
        checkSequence: (before.checkSequence ?? 0) + 1,
      };
    } else {
      // The waiting feed would otherwise publish at the next check, with no decision by staff.
      if (!request.reviewFeeds && before.pendingData) fail("Approve or decline the waiting feed first.", 409);
      detail = { reviewFeeds: request.reviewFeeds };
      fields = { reviewFeeds: request.reviewFeeds };
    }
    const after = { ...before, ...fields, version: before.version + 1, updatedAt: now, updatedBy: actor.uid };
    transaction.set(ref, after);
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: `plugin.connection.${request.action}`,
        target: ref.path,
        before: { version: before.version },
        after: { version: after.version, ...detail },
      }),
    );
    return after;
  });
}

// A feed time the contract accepted (Z or +00:00, up to nine fraction digits), as a string that sorts in time order.
const feedInstant = (value) => {
  const match = /^(.{19})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/.exec(value ?? "");
  return match ? `${match[1]}.${(match[2] ?? "").padEnd(9, "0")}` : null;
};
// Nudges and the sweep can deliver feeds out of order. The pending feed itself may run again.
function staleFeed(connection, feed) {
  const at = feedInstant(feed.generatedAt);
  const last = feedInstant(connection.lastGoodGeneratedAt);
  const pending = feedInstant(connection.pendingData?.generatedAt);
  const declined = feedInstant(connection.declined?.generatedAt);
  return (last !== null && at <= last) || (declined !== null && at <= declined) || (pending !== null && at < pending);
}

// Every stored check counts, so a hold from a check that started before it no longer matches (recordHold).
const checked = (connection, now, fields) => ({
  lastCheckAt: now,
  checkSequence: (connection.checkSequence ?? 0) + 1,
  ...fields,
});

/**
 * Two kinds of status. `lastHoldReason` says why the connection cannot take a feed now; `holdKind` says
 * what clears it: "source" (a read failure or a missing dataset key) clears when a feed is read,
 * "binding" (a changed schema or a missing permission) and "dataset" (a draft, a refresh or an
 * unavailable dataset) clear when a feed passes those checks. `feedFailure` says why a feed failed
 * validation; it stays until that feed or a newer feed passes, so an older pending feed that publishes
 * later, or a repeat check of it, does not hide it. A passing feed calls clearFailure.
 */
const clearFailure = (connection, feed) => {
  const failure = connection.feedFailure;
  return failure &&
    failure.commit !== feed.commit &&
    failure.after !== null &&
    feedInstant(feed.generatedAt) <= feedInstant(failure.after)
    ? {}
    : { feedFailure: null };
};

// `basis` is the connection a check started from; false when another check has stored a result since then.
const unchangedSince = (current, basis) =>
  current.configRevision === basis.configRevision && (current.checkSequence ?? 0) === (basis.checkSequence ?? 0);

/** Records a temporary hold of `kind` (see above). A check stored since `basis` stands. */
async function recordHold({ firestore, ref, now, reason, basis, kind }) {
  await firestore.runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (!current || !unchangedSince(current, basis)) return;
    transaction.update(ref, checked(current, now, { lastHoldReason: reason, holdKind: kind }));
  });
  return { held: reason };
}

const latest = (marks) =>
  marks.filter((mark) => feedInstant(mark) !== null).sort((a, b) => (feedInstant(a) < feedInstant(b) ? 1 : -1))[0] ??
  null;

/**
 * Records why the feed at `commit` failed validation; the last good release stays public. `generatedAt`
 * is a time the feed contract accepted, or null. A failure with no usable time (none read, or more than
 * five minutes ahead) counts as newer than every feed stored when its check began (`basis`), so only a
 * later feed clears it; when another check stored a result since then, it cannot be ordered and is dropped.
 * `resolves` names the hold kinds that the failing check passed; such a hold clears with the failure.
 */
async function recordFeedFailure({ firestore, ref, now, reason, commit, basis, generatedAt = null, resolves = [] }) {
  await firestore.runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (!current || current.configRevision !== basis.configRevision) return;
    const timed = feedInstant(generatedAt) !== null && Date.parse(generatedAt) <= Date.parse(now) + 300_000;
    // Staff already decided about the declined feed and every feed before it.
    const declined = feedInstant(current.declined?.generatedAt);
    if (timed && declined !== null && feedInstant(generatedAt) <= declined) return;
    // A failure of the stored feed at the newest stored time is a recheck of that feed against newer
    // rules, recorded only when no other check stored a result while it ran.
    const newest = feedInstant(latest([current.pendingData?.generatedAt, current.lastGoodGeneratedAt])) ?? "";
    const stored = [
      current.pendingData,
      { generatedAt: current.lastGoodGeneratedAt, commit: current.lastGoodCommit },
    ].some((feed) => feed?.commit === commit && feedInstant(feed.generatedAt) === newest);
    const unchanged = unchangedSince(current, basis);
    if (
      timed
        ? feedInstant(generatedAt) < newest || (feedInstant(generatedAt) === newest && stored && !unchanged)
        : !unchanged
    )
      return;
    const after = timed
      ? generatedAt
      : latest([
          current.pendingData?.generatedAt,
          current.lastGoodGeneratedAt,
          current.declined?.generatedAt,
          current.feedFailure?.after,
        ]);
    // An older failure never replaces a newer one.
    if (current.feedFailure?.after && (after === null || feedInstant(after) < feedInstant(current.feedFailure.after)))
      return;
    const settled = unchanged && resolves.includes(current.holdKind) ? { lastHoldReason: null, holdKind: null } : {};
    transaction.update(ref, checked(current, now, { feedFailure: { reason, commit, after, at: now }, ...settled }));
  });
  return { held: reason };
}

// Why the bound dataset cannot take a release now; an unfinished refresh keeps the feed as pending.
async function datasetHold({ firestore, transaction, dataset }) {
  if (!dataset || dataset.archived) return ["The bound Boardwalk dataset is unavailable."];
  if (["draft", "review"].includes(dataset.state)) return ["Staff have a draft or review open on this dataset."];
  if (!dataset.refreshJobId) return null;
  const refresh = (await transaction.get(firestore.doc(`cmsDatasetRefreshJobs/${dataset.refreshJobId}`))).data();
  return refresh?.status === "success" ? null : ["The last dataset refresh has not finished.", true];
}

// Thrown to roll back a complete publication of a feed that still needs staff approval.
class AwaitingApproval extends Error {}
async function storePending({ firestore, ref, now, feed, digest }) {
  /** @type {{ pendingApproval?: boolean, held?: string | boolean }} */
  let result = { pendingApproval: true };
  await firestore.runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (current?.configRevision !== feed.binding.configRevision || current.paused || staleFeed(current, feed)) return;
    // The dry run ran in another transaction: a draft opened since then holds the feed.
    const dataset = (await transaction.get(firestore.doc(`${DATASET_COLLECTION}/${current.config.datasetId}`))).data();
    const blocked = await datasetHold({ firestore, transaction, dataset });
    transaction.update(
      ref,
      checked(current, now, {
        lastSourceSuccessAt: now,
        lastHoldReason: blocked ? blocked[0] : null,
        holdKind: blocked ? "dataset" : null,
        ...(blocked ? {} : clearFailure(current, feed)),
        ...(!blocked || blocked[1] ? { pendingData: feed, pendingDigest: digest } : {}),
      }),
    );
    result = blocked ? { held: blocked[0] } : { pendingApproval: true };
  });
  return result;
}

// A connection made again after a plugin removal (functions/plugins.js, remove) starts with no last good
// digest, so its first feed can derive a release this commit already published with the same data.
async function alreadyPublic({ transaction, datasetRef, releaseId, connection, digest }) {
  if (digest === connection.lastGoodDigest) return true;
  const release = (await transaction.get(datasetRef.collection("releases").doc(releaseId))).data();
  return release?.approvedDigest === digest;
}

/**
 * One publication of `feed` inside `transaction`. Returns the outcome and the connection fields to
 * store, with no fields when the feed changes nothing. A feed that fails a dataset rule throws
 * DatasetError; a feed that still needs approval runs the whole publication, then throws
 * AwaitingApproval so that the caller rolls it back.
 */
async function publication({
  firestore,
  transaction,
  pluginId,
  datasetKey,
  plugin,
  version,
  connection,
  feed,
  now,
  approving = false,
}) {
  const schemaDigest = version.schemas[datasetKey]?.digest ?? null;
  // A feed validated against another repository, version, schema or connection revision goes back to validation.
  if (
    feed.binding.repositoryId !== plugin.repositoryId ||
    feed.binding.versionId !== plugin.activeVersionId ||
    feed.binding.schemaDigest !== schemaDigest ||
    feed.binding.configRevision !== connection.configRevision
  )
    return { outcome: { revalidate: true } };
  if (!plugin.enabled) return { outcome: { refused: "plugin-off" } };
  if (connection.paused) return { outcome: { refused: "paused" } };
  // The feed was read, so a source hold ends, also when this feed is the public one or an older one.
  if (staleFeed(connection, feed))
    return {
      outcome: { stale: true },
      ...(connection.holdKind === "source" ? { fields: { lastHoldReason: null, holdKind: null } } : {}),
    };
  const digest = fingerprint(feed.release);
  const hold = (reason, kind, pending = false) => ({
    outcome: { held: reason },
    fields: {
      lastHoldReason: reason,
      holdKind: kind,
      ...(pending ? { pendingData: feed, pendingDigest: digest } : {}),
    },
  });
  // A new schema needs a new connection revision, which meets the approve-once hold.
  if (connection.config.schemaDigest !== schemaDigest)
    return hold(
      "An update changed the plugin's data format. Reconnect the dataset, then approve its next feed.",
      "binding",
    );
  // Each installed version names its own permissions: a version without automatic updates publishes nothing.
  if (!version.manifest.permissions.includes("datasets:connect"))
    return hold("The active plugin version does not ask for automatic data updates.", "binding");
  // A feed that still needs approval runs the whole publication below, then rolls it back, so staff
  // approve only a feed that the dataset and Data Hub rules accept.
  const unauthorized = connection.authorizedConfigRevision !== connection.configRevision;
  // The authorization stays while each feed is reviewed, because the public embed of approved data needs it.
  const awaitingApproval = unauthorized || (connection.reviewFeeds === true && !approving);
  const datasetRef = firestore.doc(`${DATASET_COLLECTION}/${connection.config.datasetId}`);
  const dataset = (await transaction.get(datasetRef)).data();
  const blocked = await datasetHold({ firestore, transaction, dataset });
  if (blocked) return hold(blocked[0], "dataset", blocked[1] === true);
  const passed = { lastHoldReason: null, holdKind: null, ...clearFailure(connection, feed) };
  const releaseId = hash(JSON.stringify([pluginId, datasetKey, feed.commit])).slice(0, 32);
  if (await alreadyPublic({ transaction, datasetRef, releaseId, connection, digest })) {
    // The public release already holds this data: approval publishes nothing new.
    return unauthorized
      ? { outcome: { pendingApproval: true }, fields: { ...passed, pendingData: feed, pendingDigest: digest } }
      : {
          outcome: { unchanged: true },
          fields: {
            ...passed,
            pendingData: null,
            pendingDigest: null,
            lastGoodDigest: digest,
            lastGoodAt: connection.lastGoodAt ?? now,
            lastGoodGeneratedAt: feed.generatedAt,
            lastGoodCommit: feed.commit,
          },
        };
  }
  if (feed.release.changeKind !== "new_release")
    throw new DatasetError("A correction needs staff review in Boardwalk.", 409);
  const actorUid = `system:plugin:${pluginId}`;
  const { refresh } = await writeApprovedRelease({
    firestore,
    transaction,
    datasetRef,
    release: feed.release,
    releaseId,
    // No staff reviewed a use count: every current use is checked as it stands.
    expectedUseCount: undefined,
    requestId: releaseId,
    approval: { approvedBy: actorUid, authorizedBy: connection.authorizedBy.uid, approvedAt: now },
  });
  if (awaitingApproval) throw new AwaitingApproval();
  transaction.set(datasetRef, {
    ...dataset,
    version: dataset.version + 1,
    state: "approved",
    workingRelease: feed.release,
    workingReleaseId: releaseId,
    approvedReleaseId: releaseId,
    refreshJobId: refresh.ref.id,
    updatedBy: actorUid,
    updatedAt: now,
  });
  refresh.write();
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
    adminLogEntry({
      actorUid,
      action: "plugin.data.publish",
      target: datasetRef.path,
      after: {
        datasetKey,
        commit: feed.commit,
        releaseId,
        digest,
        configRevision: connection.configRevision,
        authorizedBy: connection.authorizedBy.uid,
        refreshJobId: refresh.ref.id,
      },
    }),
  );
  return {
    outcome: { published: true, releaseId, refreshJobId: refresh.ref.id },
    fields: {
      ...passed,
      pendingData: null,
      pendingDigest: null,
      lastGoodDigest: digest,
      lastGoodAt: now,
      lastGoodGeneratedAt: feed.generatedAt,
      lastGoodCommit: feed.commit,
      publicationRevision: (connection.publicationRevision ?? 0) + 1,
    },
  };
}

/**
 * The system publication operation, called by checkPluginFeed (functions/lib/plugin-feed.js). `feed`
 * is a feed that passed validation: { commit, generatedAt, release, binding: { repositoryId,
 * versionId, schemaDigest, configRevision } }. Publishes nothing unless every check passes; a refused feed leaves the last good
 * release public. Staff approval runs the same publication in its own transaction.
 */
async function publishConnectedRelease({ firestore, pluginId, datasetKey, feed, now }) {
  const ref = connectionRef(firestore, pluginId, datasetKey);
  let basis;
  try {
    return await firestore.runTransaction(async (transaction) => {
      const { plugin, version } = await readInstall({ firestore, transaction, pluginId });
      const connection = (await transaction.get(ref)).data();
      basis = connection;
      if (!plugin || !connection) return { refused: "not-connected" };
      const { outcome, fields } = await publication({
        firestore,
        transaction,
        pluginId,
        datasetKey,
        plugin,
        version,
        connection,
        feed,
        now,
      });
      if (fields) transaction.update(ref, checked(connection, now, { lastSourceSuccessAt: now, ...fields }));
      return outcome;
    });
  } catch (error) {
    if (error instanceof AwaitingApproval)
      return storePending({ firestore, ref, now, feed, digest: fingerprint(feed.release) });
    // A dataset rule (release shape, Data Hub rule, use repair, a correction) refused the feed: record why.
    if (!(error instanceof DatasetError) || error.status >= 500) throw error;
    // The publication passed the binding and dataset checks before the rule refused the feed.
    return recordFeedFailure({
      firestore,
      ref,
      now,
      reason: error.message,
      commit: feed.commit,
      basis,
      generatedAt: feed.generatedAt,
      resolves: ["source", "binding", "dataset"],
    });
  }
}

module.exports = {
  PLUGINS,
  PLUGIN_VERSIONS,
  PLUGIN_CONNECTIONS,
  PLUGIN_CONNECTION_ACTIONS,
  PLUGIN_FEED_DECISIONS,
  PluginError,
  staffPrincipal,
  readInstall,
  connectionRef,
  view,
  mutatePluginConnection,
  decidePluginFeeds,
  recordHold,
  recordFeedFailure,
  publishConnectedRelease,
};
