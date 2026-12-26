"use strict";
// cmsPlugins: staff actions for Boardwalk plugins (#879, docs/cms/plugins.md). Install pins a
// plugin to one commit of its repository; connections bind its datasets to Boardwalk datasets.
const { randomUUID } = require("node:crypto");
const { errorLogFields } = require("./lib/error-log-fields");
const { db } = require("./lib/firebase");
const { cmsOnRequest } = require("./lib/cms-edge");
const { requirePrincipal } = require("./lib/auth");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { fingerprint } = require("./lib/dataset-release-approval");
const { DATASET_COLLECTION } = require("./lib/datasets");
const { publicProjection } = require("./lib/dataset-dependencies");
const {
  GITHUB_LINK_HINT,
  PluginError: ContractError,
  parseGitHubPluginLink,
  validGitRefName,
  pluginAccessIncrease,
} = require("./lib/plugins");
const {
  PluginError: ReviewError,
  PLUGIN_AUTHOR_PROVIDERS,
  acceptPluginReviewResult,
  validatePluginReviewResult,
} = require("./lib/plugin-review");
const {
  PLUGIN_REVIEW_JOBS,
  intakeRequestPath,
  defaultArchiveStore,
  readArchive,
  reviewPrincipal,
  moveActivePointer,
  versionActivation,
  manualVersionActivation,
} = require("./lib/plugin-intake");
const {
  PLUGINS,
  PLUGIN_VERSIONS,
  PLUGIN_CONNECTIONS,
  PluginError,
  staffPrincipal,
  readInstall,
  view,
  connectionRef,
  mutatePluginConnection,
  decidePluginFeeds,
} = require("./lib/plugin-connections");
const { approvedDatasetId, embedProblem } = require("./lib/plugin-embed-reader");
const { pluginIconPath } = require("./lib/plugin-icon");
const { readPluginSource, readSample } = require("./lib/plugin-source-readiness");
const { readRepository, listReleases, resolveTag, resolveBranchHead, isAhead } = require("./lib/plugin-releases");
const {
  intakeDispatchAvailable,
  prepareIntakeDispatch,
  cancelIntakeRun,
  readIntakeRun,
  pluginDispatchSecrets,
} = require("./lib/plugin-intake-dispatch");
const { can, isAccessTier } = require("./lib/rbac");

const fail = (message, status = 400) => {
  throw new PluginError(message, status);
};
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const validPluginId = (value) => typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(value);
const validKey = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validBase = (value) => Number.isSafeInteger(value) && value >= 0;
// "Ask an admin" rows (docs/cms/plugins.md, "Install model"): one per staff member and plugin, or for
// a plugin not yet installed. A repeat replaces that person's row, so nobody can fill the list.
const PLUGIN_REQUESTS = "cmsPluginRequests";
const NEW_PLUGIN = "+new";
const MAX_REQUEST_NOTE = 500;
// Requests are few: one read returns them all up to this cap, and the page says when it is reached.
const PLUGIN_REQUEST_LIMIT = 200;
const REQUEST_FIELDS = Object.freeze({
  list: ["cursor"],
  status: ["pluginId"],
  icon: ["pluginId"],
  screens: [],
  embeds: [],
  preview: ["repository", "commit"],
  install: ["repository", "repositoryId", "commit", "screenAudience", "authorProvider", "baseVersion"],
  // Older open Boardwalk tabs still call reviewInstall and require a preview or an HTTP error.
  // checkInstall also returns the files that need work. The update actions use a separate review.
  reviewInstall: ["link"],
  checkInstall: ["link"],
  checkUpdate: ["pluginId"],
  reviewUpdate: ["pluginId", "tag", "commit"],
  startUpdateBuild: ["pluginId", "tag", "commit"],
  stopUpdateBuild: ["pluginId", "commit", "buildRequest"],
  applyUpdate: ["pluginId", "versionId", "digest", "baseVersion"],
  request: ["subject", "note"],
  requests: [],
  dismissRequest: ["requestId", "requestedAt"],
  enable: ["pluginId", "baseVersion"],
  disable: ["pluginId", "baseVersion"],
  remove: ["pluginId", "baseVersion"],
  datasetSample: ["pluginId", "datasetKey"],
  connect: ["pluginId", "datasetKey", "datasetId", "baseVersion"],
  approve: ["pluginId", "datasetKey", "pendingDigest", "baseVersion"],
  decline: ["pluginId", "datasetKey", "pendingDigest", "baseVersion", "reason"],
  reviewFeeds: ["pluginId", "datasetKey", "baseVersion", "reviewFeeds"],
  pause: ["pluginId", "datasetKey", "baseVersion"],
  resume: ["pluginId", "datasetKey", "baseVersion"],
  activate: ["pluginId", "versionId", "baseVersion"],
  rollback: ["pluginId", "baseVersion"],
  // The review identity only.
  reviewJobs: [],
  reviewArchive: ["jobId"],
  reviewResult: ["result"],
});
const matches = (pattern) => (value) => typeof value === "string" && pattern.test(value);
// Each request field and the reply when its value is malformed.
/** @type {Readonly<Record<string, [(value: unknown) => boolean, string]>>} */
const FIELD_CHECKS = Object.freeze({
  pluginId: [validPluginId, "Choose an installed plugin."],
  cursor: [(value) => value === null || validPluginId(value), "Reload the plugin list."],
  datasetKey: [validKey, "Choose a plugin dataset."],
  datasetId: [validKey, "Choose a Boardwalk dataset."],
  baseVersion: [validBase, "Reload the plugin before changing it."],
  repository: [matches(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/), "Use a GitHub repository as owner/name."],
  commit: [matches(/^[a-f0-9]{40}$/), "Use a full 40-character commit SHA."],
  buildRequest: [matches(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/), "Check the build status before you stop it."],
  versionId: [matches(/^[a-z0-9-]{1,64}-[a-f0-9]{40}$/), "Choose a plugin version."],
  jobId: [matches(/^[A-Za-z0-9_-]{20,64}$/), "Choose a review job."],
  screenAudience: [isAccessTier, "Choose who sees the plugin's screens."],
  authorProvider: [
    (value) => PLUGIN_AUTHOR_PROVIDERS.some((provider) => provider === value),
    "Choose who wrote the plugin's code.",
  ],
  pendingDigest: [matches(/^[a-f0-9]{64}$/), "Reload the plugin before approving its feed."],
  reason: [
    (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 500,
    "Say why in 500 characters or fewer.",
  ],
  reviewFeeds: [(value) => typeof value === "boolean", "Choose whether each feed waits for approval."],
  repositoryId: [
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0,
    "Review the plugin again before installing it.",
  ],
  subject: [(value) => value === null || validPluginId(value), "Choose a plugin, or ask for a new one."],
  note: [
    (value) => typeof value === "string" && value.trim().length > 0 && value.length <= MAX_REQUEST_NOTE,
    `Say what you need in ${MAX_REQUEST_NOTE} characters or fewer.`,
  ],
  requestId: [matches(/^(?:\+new|[a-z0-9-]{1,64}):[^/]{1,128}$/), "Choose a request."],
  requestedAt: [(value) => typeof value === "string" && !Number.isNaN(Date.parse(value)), "Reload the requests."],
  // The contract parser reads the link itself; the request body cap bounds its length.
  link: [(value) => typeof value === "string", GITHUB_LINK_HINT],
  tag: [validGitRefName, "Check for updates again."],
  digest: [matches(/^[a-f0-9]{64}$/), "Review the update again."],
});

function parseRequest(body) {
  if (!object(body) || !Object.hasOwn(REQUEST_FIELDS, body.action)) fail("Choose a plugin action.");
  const fields = ["action", ...REQUEST_FIELDS[body.action]];
  if (fields.some((key) => !Object.hasOwn(body, key)) || Object.keys(body).some((key) => !fields.includes(key)))
    fail("Unknown or missing plugin request fields.");
  for (const [key, [valid, message]] of Object.entries(FIELD_CHECKS))
    if (body[key] !== undefined && !valid(body[key])) fail(message);
  if (body.result !== undefined) validatePluginReviewResult(body.result);
  return body;
}

/** The manifest, schemas and icon at one full commit SHA, checked as install keeps them. */
async function readSource(input) {
  return (await readPluginSource(input)).source;
}

async function readPinned({ repository, commit, fetchImpl }) {
  // GitHub's spelling of the name and the default branch are what a nudge token carries.
  const repo = await readRepository({ repository, fetchImpl });
  return { ...repo, ...(await readSource({ repository, commit, fetchImpl })) };
}

const iconView = (icon) =>
  icon
    ? {
        contentType: icon.contentType,
        size: icon.size,
        digest: icon.digest,
        data: Buffer.from(icon.data).toString("base64"),
      }
    : null;

/** The facts staff review: what install would keep, or what an update would make active. */
function previewView({ repository, repositoryId, commit, installed, manifest, schemas, icon }) {
  return {
    pluginId: manifest.id,
    repository,
    repositoryId,
    commit,
    installed,
    manifest,
    manifestDigest: fingerprint(manifest),
    schemaDigests: Object.fromEntries(Object.entries(schemas).map(([key, item]) => [key, item.digest])),
    icon: iconView(icon),
  };
}

const settingsManager = ({ firestore, actor }) =>
  firestore.runTransaction((transaction) =>
    staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" }),
  );
const isInstalled = async (firestore, pluginId) => (await firestore.doc(`${PLUGINS}/${pluginId}`).get()).exists;

/** What install would keep, read and checked the same way, with nothing saved. */
async function preview({ firestore, actor, request, fetchImpl }) {
  await settingsManager({ firestore, actor });
  const pinned = await readPinned({ repository: request.repository, commit: request.commit, fetchImpl });
  return {
    preview: previewView({
      ...pinned,
      commit: request.commit,
      installed: await isInstalled(firestore, pinned.manifest.id),
    }),
  };
}

/**
 * The install review from a pasted link. The link's tag, else the newest published release, else
 * the default branch head resolves to one commit here, before any plugin file is read; install then
 * pins that commit as the admin saw it and never resolves the tag again. `releases` lets staff
 * choose another release, which is reviewed by calling this again with that tag's link.
 */
async function reviewInstall({ firestore, actor, request, fetchImpl }) {
  await settingsManager({ firestore, actor });
  const link = parseGitHubPluginLink(request.link);
  const repo = await readRepository({ repository: link.repository, fetchImpl });
  const releases = await listReleases({ repository: repo.repository, fetchImpl });
  const tag = link.tag ?? releases[0]?.tag ?? null;
  let selection;
  if (tag !== null) {
    const release = releases.find((item) => item.tag === tag) ?? null;
    selection = {
      kind: release ? "release" : "tag",
      tag,
      branch: null,
      release,
      commit: await resolveTag({ repository: repo.repository, tag, fetchImpl }),
    };
  } else {
    selection = {
      kind: "branch",
      tag: null,
      branch: repo.defaultBranch,
      release: null,
      commit: await resolveBranchHead({ repository: repo.repository, branch: repo.defaultBranch, fetchImpl }),
    };
  }
  const checkFiles = request.action === "checkInstall";
  const { source, sourceProblems, buildProblems } = await readPluginSource(
    { repository: repo.repository, commit: selection.commit, fetchImpl },
    { checkBuildFiles: checkFiles },
  );
  const preview = source
    ? previewView({
        ...repo,
        ...source,
        commit: selection.commit,
        installed: await isInstalled(firestore, source.manifest.id),
      })
    : null;
  const review = { preview, selection, releases };
  return checkFiles
    ? {
        ...review,
        repository: repo.repository,
        sourceProblems: sourceProblems.map(({ path, repair }) => ({ path, repair })),
        buildProblems: buildProblems.map(({ path, repair }) => ({ path, repair })),
      }
    : review;
}

async function install({ firestore, actor, request, now, fetchImpl }) {
  await firestore.runTransaction((transaction) =>
    staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" }),
  );
  const pinned = await readPinned({ repository: request.repository, commit: request.commit, fetchImpl });
  // The admin approved the repository the preview read; one transferred or replaced at that name since is refused.
  if (pinned.repositoryId !== request.repositoryId)
    fail("The repository changed since the preview. Review it again.", 409);
  const pluginId = pinned.manifest.id;
  const ref = firestore.doc(`${PLUGINS}/${pluginId}`);
  const versionRef = firestore.doc(`${PLUGIN_VERSIONS}/${pluginId}-${request.commit}`);
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const before = (await transaction.get(ref)).data();
    // Install is the first approval only. Later versions pass the intake checks and the review. An
    // installed plugin stays off until an admin turns it on, so installing changes nothing live.
    if (before) fail("This plugin is installed. Send a new version through plugin intake.", 409);
    if (request.baseVersion !== 0) fail("This plugin changed. Reload it before continuing.", 409);
    // Versions go on from the last removed install, so a page opened before the removal cannot change this one.
    const removals = await transaction.get(
      firestore.collection(PLUGIN_REMOVALS).where("pluginId", "==", pluginId).select("plugin.version"),
    );
    const lastVersion = Math.max(0, ...removals.docs.map((row) => row.data().plugin.version));
    const after = {
      schemaVersion: 1,
      id: pluginId,
      name: pinned.manifest.name,
      repository: pinned.repository,
      repositoryId: pinned.repositoryId,
      defaultBranch: pinned.defaultBranch,
      activeVersionId: versionRef.id,
      enabled: false,
      previousVersionId: null,
      requireVersionApproval: false,
      screenAudience: request.screenAudience,
      authorProvider: request.authorProvider,
      version: lastVersion + 1,
      installedAt: now,
      installedBy: actor.uid,
      updatedAt: now,
      updatedBy: actor.uid,
    };
    transaction.set(versionRef, {
      schemaVersion: 1,
      pluginId,
      commit: request.commit,
      repositoryId: pinned.repositoryId,
      manifest: pinned.manifest,
      manifestDigest: fingerprint(pinned.manifest),
      schemas: pinned.schemas,
      iconDigest: pinned.icon?.digest ?? null,
      pinnedBy: actor.uid,
      pinnedAt: now,
    });
    if (pinned.icon) transaction.set(firestore.doc(pluginIconPath(versionRef.id)), pinned.icon);
    transaction.set(ref, after);
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.install",
        target: ref.path,
        after: {
          version: after.version,
          activeVersionId: after.activeVersionId,
          commit: request.commit,
          screenAudience: after.screenAudience,
          authorProvider: after.authorProvider,
        },
      }),
    );
    return { plugin: after };
  });
}

async function setEnabled({ firestore, actor, request, now }) {
  const ref = firestore.doc(`${PLUGINS}/${request.pluginId}`);
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const before = (await transaction.get(ref)).data();
    if (!before) fail("This plugin is not installed.", 404);
    if (before.version !== request.baseVersion) fail("This plugin changed. Reload it before continuing.", 409);
    const enabled = request.action === "enable";
    const after = { ...before, enabled, version: before.version + 1, updatedAt: now, updatedBy: actor.uid };
    transaction.set(ref, after);
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: enabled ? "plugin.enable" : "plugin.disable",
        target: ref.path,
        before: { version: before.version, enabled: before.enabled },
        after: { version: after.version, enabled: after.enabled },
      }),
    );
    return { plugin: after };
  });
}

// Remove (docs/cms/plugins.md, "Remove a plugin"): an admin turns a plugin off and frees its id, so the
// same id can be installed again, from another repository too. The install record, its connections
// and their configuration rows move to one removal record, because a new install of the id reuses the
// connection paths. Version records, published dataset releases and the audit log stay where they are.
const PLUGIN_REMOVALS = "cmsPluginRemovals";

async function remove({ firestore, actor, request, now }) {
  const ref = firestore.doc(`${PLUGINS}/${request.pluginId}`);
  const removal = firestore.collection(PLUGIN_REMOVALS).doc();
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const before = (await transaction.get(ref)).data();
    if (!before) fail("This plugin is not installed.", 404);
    if (before.version !== request.baseVersion) fail("This plugin changed. Reload it before continuing.", 409);
    const connections = (
      await transaction.get(firestore.collection(PLUGIN_CONNECTIONS).where("pluginId", "==", before.id))
    ).docs;
    const configurations = await Promise.all(
      connections.map(async (row) => (await transaction.get(row.ref.collection("configurations"))).docs),
    );
    // Build requests sit under the install path, and a new install at a shared commit reads them as its own.
    const intakeRequests = (await transaction.get(ref.collection("intakeRequests"))).docs;
    transaction.create(removal, {
      schemaVersion: 1,
      pluginId: before.id,
      plugin: before,
      connectionCount: connections.length,
      removedAt: now,
      removedBy: actor.uid,
    });
    connections.forEach((row, index) => {
      const archived = removal.collection("connections").doc(row.id);
      // A pending feed can hold a whole dataset release, so the archive keeps its commit and digest
      // only, which keeps the one commit small (docs/cms/plugins.md, "Remove a plugin", gives the bound).
      const { pendingData, ...connection } = row.data();
      transaction.create(archived, { ...connection, pendingCommit: pendingData?.commit ?? null });
      for (const configuration of configurations[index]) {
        transaction.create(archived.collection("configurations").doc(configuration.id), configuration.data());
        transaction.delete(configuration.ref);
      }
      transaction.delete(row.ref);
    });
    for (const row of intakeRequests) {
      transaction.create(removal.collection("intakeRequests").doc(row.id), row.data());
      transaction.delete(row.ref);
    }
    transaction.delete(ref);
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.remove",
        target: ref.path,
        before: {
          version: before.version,
          enabled: before.enabled,
          repository: before.repository,
          repositoryId: before.repositoryId,
          activeVersionId: before.activeVersionId,
        },
        after: { removal: removal.path, connections: connections.length },
      }),
    );
    return { removed: { pluginId: before.id, removalId: removal.id } };
  });
}

// A plugin, its active version and its connections. Only the active version: the staff read of held
// and failed versions belongs to the plugin page's later slice (docs/cms/plugins.md, item 7).
/**
 * What a publisher compares before approval: the waiting feed, and the release that the dataset shows now. The shared
 * public projection chooses the fields, so the dialog gets everything that an approval publishes and nothing private.
 */
async function approvalFigures({ firestore, transaction, connection }) {
  const waiting = connection.pendingData?.release;
  if (!Array.isArray(waiting?.points)) return {};
  const publicRelease = (release) => publicProjection({ release }).release;
  const datasetRef = firestore.doc(`${DATASET_COLLECTION}/${connection.config.datasetId}`);
  const releaseId = (await transaction.get(datasetRef)).data()?.approvedReleaseId;
  let current = null;
  if (releaseId) {
    const releaseRef = datasetRef.collection("releases").doc(releaseId);
    const revision = (await transaction.get(releaseRef)).data()?.approvedRevision;
    if (revision)
      current = (await transaction.get(releaseRef.collection("revisions").doc(String(revision)))).data()?.release;
  }
  return { pendingRelease: publicRelease(waiting), currentRelease: current ? publicRelease(current) : null };
}

/** The charts of a version that Boardwalk draws on pages, each with the dataset its address names. */
const drawnCharts = (version) =>
  (version.manifest.embeds ?? [])
    .filter((embed) => !embedProblem(version, embed))
    .map((embed) => `${embed.id} ${embed.datasets[0]}`);

/** What `rollback` brings back and what it changes, for an admin to read before the return. */
function previousVersionView(active, previous) {
  const full = ({ manifest }) => ({ ...manifest, secrets: manifest.secrets ?? [], embeds: manifest.embeds ?? [] });
  const kept = drawnCharts(previous);
  return {
    version: previous.manifest.version,
    accessIncrease: pluginAccessIncrease(full(active), full(previous)),
    losesCharts: drawnCharts(active).some((chart) => !kept.includes(chart)),
  };
}

async function readStatus({ firestore, transaction, plugin, version, withFigures = false }) {
  const connections = await transaction.get(
    firestore.collection(PLUGIN_CONNECTIONS).where("pluginId", "==", plugin.id).limit(50),
  );
  return {
    plugin,
    activeVersion: {
      id: plugin.activeVersionId,
      commit: version.commit,
      manifest: version.manifest,
      manifestDigest: version.manifestDigest,
      iconDigest: version.iconDigest ?? null,
      // Screens open only from a version that went through the host build; a first install has none.
      built: Boolean(version.build?.digest),
      drawsCharts: drawnCharts(version).length > 0,
      schemaDigests: Object.fromEntries(Object.entries(version.schemas).map(([key, item]) => [key, item.digest])),
    },
    connections: await Promise.all(
      connections.docs.map(async (row) => ({
        ...view(row.data()),
        ...(withFigures ? await approvalFigures({ firestore, transaction, connection: row.data() }) : {}),
      })),
    ),
  };
}

/**
 * The active version's own example of one dataset, for staff to check and save as a new Boardwalk
 * dataset. It comes from the pinned commit and meets the pinned schema, so the dataset can connect.
 */
async function datasetSample({ firestore, actor, request, fetchImpl }) {
  const { plugin, version } = await firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    return readInstall({ firestore, transaction, pluginId: request.pluginId });
  });
  if (!plugin) fail("This plugin is not installed.", 404);
  const dataset = version.manifest.datasets.find((item) => item.key === request.datasetKey);
  if (dataset?.kind !== "dataset-release") fail("This plugin has no example for this dataset.", 404);
  const sample = await readSample(
    { repository: plugin.repository, commit: version.commit, fetchImpl },
    version.manifest,
    dataset,
    version.schemas[dataset.key],
  );
  if (!sample.feed)
    fail(
      `The plugin's example could not be used. ${sample.path}: ${sample.repair} You can create the dataset by hand.`,
      409,
    );
  return { sample: { title: dataset.title, release: sample.feed.data } };
}

const PLUGIN_ACTIVITY_LIMIT = 6;
const PLUGIN_ACTIVITY_PAGE = 20;
// Each shown action and its sentence. `name` is the plugin version's own number, such as "version 1.2.0".
const PLUGIN_ACTIVITY = Object.freeze({
  "plugin.install": () => "Installed",
  "plugin.enable": () => "Turned on",
  "plugin.disable": () => "Turned off",
  "plugin.remove": () => "Removed",
  "plugin.connection.approve": () => "Feed approved",
  "plugin.connection.decline": () => "Feed declined",
  "plugin.connection.reviewFeeds": () => "Feed review setting changed",
  "plugin.data.publish": () => "Feed published",
  "plugin.version.activate": (name) => `Updated to ${name}`,
  "plugin.version.rollback": (name) => `Returned to ${name}`,
  "plugin.version.review": (name, verdict) =>
    verdict === "pass" ? `Code review passed for ${name}` : `Code review found a problem in ${name}`,
});
const ACTIVITY_FIELDS = ["action", "at", "target", "after.activeVersionId", "after.verdict"];

async function readPluginActivity({ firestore, transaction, status }) {
  const { plugin, connections } = status;
  const audit = firestore.collection(AUDIT_COLLECTIONS.adminLogs);
  // Reviews are logged on the version they read. A rebuild clears the version's own review, so this follows the
  // log of every version from this repository. An id can be installed again from another repository.
  const versions = await transaction.get(
    firestore.collection(PLUGIN_VERSIONS).where("pluginId", "==", plugin.id).select("repositoryId"),
  );
  const ownVersions = versions.docs.filter((row) => row.data().repositoryId === plugin.repositoryId);
  const targets = [
    `${PLUGINS}/${plugin.id}`,
    ...ownVersions.map((row) => row.ref.path),
    ...connections.map((row) => connectionRef(firestore, plugin.id, row.datasetKey).path),
  ];
  const shown = (docs) =>
    docs.flatMap((doc) => {
      const { action, at, target, after } = doc.data();
      if (!Object.hasOwn(PLUGIN_ACTIVITY, action) || typeof at !== "string") return [];
      // Updates before the current install belong to the install that was removed.
      if (action.startsWith("plugin.version.") && at < plugin.installedAt) return [];
      const versionPath =
        action === "plugin.version.review"
          ? target
          : action.startsWith("plugin.version.")
            ? `${PLUGIN_VERSIONS}/${after.activeVersionId}`
            : null;
      return [{ id: doc.id, action, at, versionPath, verdict: after?.verdict }];
    });
  // The targets also log actions this list does not show (builds, connect, pause). Each
  // target query reads on past them until it has a full list of shown rows or no rows are left.
  async function newestShown(query) {
    const rows = [];
    for (let page = await transaction.get(query.limit(PLUGIN_ACTIVITY_PAGE)); ;) {
      rows.push(...shown(page.docs));
      if (rows.length >= PLUGIN_ACTIVITY_LIMIT || page.size < PLUGIN_ACTIVITY_PAGE) return rows;
      page = await transaction.get(query.startAfter(page.docs.at(-1)).limit(PLUGIN_ACTIVITY_PAGE));
    }
  }
  const reads = [];
  // Firestore permits at most 30 target values in one query.
  for (let start = 0; start < targets.length; start += 30) {
    reads.push(
      newestShown(
        audit
          .where("target", "in", targets.slice(start, start + 30))
          .orderBy("at", "desc")
          .select(...ACTIVITY_FIELDS),
      ),
    );
  }
  reads.push(
    transaction
      .get(
        audit
          .where("actorUid", "==", `system:plugin:${plugin.id}`)
          .where("action", "==", "plugin.data.publish")
          .orderBy("timestamp")
          .limitToLast(PLUGIN_ACTIVITY_LIMIT)
          .select(...ACTIVITY_FIELDS),
      )
      .then((page) => shown(page.docs)),
  );
  // A passed review can turn its version on in the same moment. The update is the later step, so it comes first.
  const updated = (row) => Number(row.action === "plugin.version.activate");
  const rows = (await Promise.all(reads))
    .flat()
    .sort((a, b) => b.at.localeCompare(a.at) || updated(b) - updated(a))
    .slice(0, PLUGIN_ACTIVITY_LIMIT);
  return Promise.all(
    rows.map(async ({ id, action, at, versionPath, verdict }) => {
      const number = versionPath && (await transaction.get(firestore.doc(versionPath))).data()?.manifest?.version;
      return { id, label: PLUGIN_ACTIVITY[action](number ? `version ${number}` : "another version", verdict), at };
    }),
  );
}

async function status({ firestore, actor, request }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    const { plugin, version } = await readInstall({ firestore, transaction, pluginId: request.pluginId });
    if (!plugin) fail("This plugin is not installed.", 404);
    const details = await readStatus({ firestore, transaction, plugin, version, withFigures: true });
    const previous = plugin.previousVersionId
      ? (await transaction.get(firestore.doc(`${PLUGIN_VERSIONS}/${plugin.previousVersionId}`))).data()
      : null;
    return {
      ...details,
      previousVersion: previous ? previousVersionView(version, previous) : null,
      activity: await readPluginActivity({ firestore, transaction, status: details }),
    };
  });
}

// The plugin page reads installs a page at a time, in id order; `nextCursor` names the next page.
const PLUGIN_PAGE_SIZE = 20;

async function list({ firestore, actor, request }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    let query = firestore.collection(PLUGINS).orderBy("id").limit(PLUGIN_PAGE_SIZE);
    if (request.cursor) query = query.startAfter(request.cursor);
    const rows = await transaction.get(query);
    const plugins = [];
    for (const row of rows.docs) {
      const plugin = row.data();
      const version = (await transaction.get(firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`))).data();
      plugins.push(await readStatus({ firestore, transaction, plugin, version }));
    }
    return { plugins, nextCursor: rows.size === PLUGIN_PAGE_SIZE ? rows.docs.at(-1).data().id : null };
  });
}

// The active version's icon, as Boardwalk re-encoded it at install or intake.
async function icon({ firestore, actor, request }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    const { plugin } = await readInstall({ firestore, transaction, pluginId: request.pluginId });
    if (!plugin) fail("This plugin is not installed.", 404);
    const stored = (await transaction.get(firestore.doc(pluginIconPath(plugin.activeVersionId)))).data();
    return {
      icon: stored
        ? {
            contentType: stored.contentType,
            size: stored.size,
            digest: stored.digest,
            data: Buffer.from(stored.data).toString("base64"),
          }
        : null,
    };
  });
}

async function lockedPlugin({ firestore, transaction, request }) {
  const plugin = (await transaction.get(firestore.doc(`${PLUGINS}/${request.pluginId}`))).data();
  if (!plugin) fail("This plugin is not installed.", 404);
  if (plugin.version !== request.baseVersion) fail("This plugin changed. Reload it before continuing.", 409);
  return plugin;
}

/**
 * An admin activates a version that waits for approval: an access increase or the per-version switch.
 * `applyUpdate` comes from the update panel and also names the archive digest the admin reviewed, so a
 * newer build of the same commit is never activated unseen; `activate` keeps its operator callers.
 */
async function activate({ firestore, actor, request, now }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const plugin = await lockedPlugin({ firestore, transaction, request });
    const version = (await transaction.get(firestore.doc(`${PLUGIN_VERSIONS}/${request.versionId}`))).data();
    if (!version || version.pluginId !== plugin.id || !version.build)
      fail("This plugin has no build of that version.", 404);
    if (
      request.digest !== undefined &&
      (version.build.digest !== request.digest || version.repositoryId !== plugin.repositoryId)
    ) {
      fail("The build changed since you reviewed it. Review the update again.", 409);
    }
    // The admin decides the access increase and the per-version switch; the checks and the review still apply.
    const decision = manualVersionActivation(version, plugin);
    if (!decision.activate) fail(decision.reason, 409);
    transaction.update(firestore.doc(`${PLUGIN_VERSIONS}/${request.versionId}`), { waitReason: null });
    return {
      plugin: moveActivePointer({
        firestore,
        transaction,
        plugin,
        versionId: request.versionId,
        actorUid: actor.uid,
        action: "plugin.version.activate",
        now,
      }),
    };
  });
}

// ---- Updates from GitHub releases ----

/** The install and its active version, for a settings manager, read before any GitHub call. */
async function installedPlugin({ firestore, actor, request }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const { plugin, version } = await readInstall({ firestore, transaction, pluginId: request.pluginId });
    if (!plugin || !version) fail("This plugin is not installed.", 404);
    return { plugin, active: version };
  });
}

/** Offer the newest stable release first, with a newer prerelease as the fallback. */
async function latestRelease({ plugin, active, fetchImpl }) {
  const repo = await readRepository({ repository: plugin.repository, fetchImpl });
  if (repo.repositoryId !== plugin.repositoryId)
    fail("This repository is not the one staff approved for the plugin.", 409);
  const releases = await listReleases({ repository: repo.repository, fetchImpl });
  const newest = releases[0];
  if (!newest) return { state: "no-release", release: null, commit: null };
  const check = async (release) => {
    const commit = await resolveTag({ repository: repo.repository, tag: release.tag, fetchImpl });
    if (commit === active.commit) return { state: "current", release, commit };
    const ahead = await isAhead({ repository: repo.repository, base: active.commit, head: commit, fetchImpl });
    return { state: ahead ? "available" : "not-ahead", release, commit };
  };

  const preferred = releases.find((release) => !release.prerelease) ?? newest;
  const result = await check(preferred);
  if (result.state === "available" || preferred === newest) return result;
  const prerelease = await check(newest);
  return prerelease.state === "not-ahead" ? result : prerelease;
}

async function checkUpdate({ firestore, actor, request, fetchImpl }) {
  const { plugin, active } = await installedPlugin({ firestore, actor, request });
  return { update: await latestRelease({ plugin, active, fetchImpl }) };
}

/** Where intake stands with a version: none, failed, reviewing, rejected, stale (built on another base) or ready. */
function buildState(version, plugin) {
  // A record from the repository of a removed install is no build for this one (see remove).
  if (!version?.build || version.repositoryId !== plugin.repositoryId) return { state: "none", reason: null };
  if (version.build.passed !== true) return { state: "failed", reason: null };
  if (!version.review) return { state: "reviewing", reason: null };
  if (version.review.verdict !== "pass") return { state: "rejected", reason: null };
  if (version.build.baseVersionId !== plugin.activeVersionId) return { state: "stale", reason: null };
  const decision = manualVersionActivation(version, plugin);
  return { state: "ready", reason: decision.activate ? null : decision.reason };
}

/**
 * The review of the one release the check announced. It is checked again to be the newest release at
 * the same commit. A build that passed intake and review against the active version is reviewed from
 * what Boardwalk stored (manifest, schemas, icon) and can be applied by its digest; otherwise staff see
 * the GitHub source at that commit, and the update waits for a build that passes Boardwalk's checks.
 */
async function updateRelease({ firestore, actor, request, fetchImpl }) {
  const { plugin, active } = await installedPlugin({ firestore, actor, request });
  const latest = await latestRelease({ plugin, active, fetchImpl });
  if (
    !latest.release ||
    latest.release.tag !== request.tag ||
    latest.commit !== request.commit ||
    !["available", "current"].includes(latest.state)
  ) {
    fail("The newest release changed since the check. Check for updates again.", 409);
  }
  return { plugin, active, latest };
}

async function startUpdateBuild(context) {
  const { firestore, actor, fetchImpl, intakeDispatch } = context;
  const { plugin, latest } = await updateRelease(context);
  const versionId = `${plugin.id}-${latest.commit}`;
  if (latest.state !== "available" || versionId === plugin.previousVersionId)
    fail("This version is already installed.", 409);
  const ref = firestore.doc(intakeRequestPath(plugin.id, latest.commit));
  const candidate = firestore.doc(`${PLUGIN_VERSIONS}/${versionId}`);
  const selected = (await ref.get()).data();
  const prior = await readIntakeRun(selected, fetchImpl);
  if (prior && !["failed", "refused", "stopped", "sent", "notFound"].includes(prior.state))
    fail("Boardwalk already requested this build. Check its status.", 409);

  const id = randomUUID();
  const dispatch = await intakeDispatch.prepare({ plugin, commit: latest.commit, request: id, fetchImpl });
  await firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const { plugin: current } = await readInstall({ firestore, transaction, pluginId: plugin.id });
    if (
      !current ||
      current.activeVersionId !== plugin.activeVersionId ||
      current.repositoryId !== plugin.repositoryId ||
      current.previousVersionId === versionId
    )
      fail("This plugin changed. Reload it before continuing.", 409);
    const [requestRow, version] = (await Promise.all([transaction.get(ref), transaction.get(candidate)])).map((row) =>
      row.data(),
    );
    const state = buildState(version, current).state;
    if (
      requestRow?.id !== selected?.id ||
      !["none", "failed", "stale"].includes(state) ||
      (prior?.state === "sent" && state === "none")
    ) {
      fail("This build changed. Check its status.", 409);
    }
    transaction.set(ref, { id, state: "requested" });
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.version.build.request",
        target: candidate.path,
        after: { commit: latest.commit, request: id },
      }),
    );
  });
  const state = await dispatch();
  if (state !== "requested")
    await firestore.runTransaction(async (transaction) => {
      const current = (await transaction.get(ref)).data();
      if (current?.id === id && current.state === "requested") transaction.update(ref, { state });
    });
  return { run: { state, url: null, request: id } };
}

/**
 * Stops the build an admin requested. The stored request decides: Boardwalk refuses every build that
 * arrives for a stopped request, also when GitHub never gets the stop event. It reads nothing from
 * GitHub first, so an admin can stop a build while GitHub is slow or a newer release is out. The request
 * names the build the admin saw, so a slow stop cannot end a build that started after it.
 */
async function stopUpdateBuild({ firestore, actor, request, fetchImpl, intakeDispatch }) {
  const ref = firestore.doc(intakeRequestPath(request.pluginId, request.commit));
  const stopped = await firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const row = (await transaction.get(ref)).data();
    if (!row || row.state === "refused") fail("No build of this release is running.", 409);
    if (row.id !== request.buildRequest) fail("This build changed. Check its status.", 409);
    if (row.state === "stopped") return null;
    if (row.runId) fail("Boardwalk already received this build. Check its status.", 409);
    transaction.update(ref, { state: "stopped" });
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.version.build.stop",
        target: `${PLUGIN_VERSIONS}/${request.pluginId}-${request.commit}`,
        after: { commit: request.commit, request: row.id },
      }),
    );
    return row.id;
  });
  // A second click finds the request stopped and sends nothing.
  if (stopped) await intakeDispatch.cancel({ plugin: request.pluginId, request: stopped, fetchImpl });
  return { run: { state: "stopped", url: null, request: request.buildRequest } };
}

async function reviewUpdate(context) {
  const { firestore, actor, fetchImpl, intakeDispatch } = context;
  const { plugin, latest } = await updateRelease(context);
  const versionId = `${plugin.id}-${latest.commit}`;
  const stored = await firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const [current, version, icon, dispatchRequest] = (
      await Promise.all(
        [
          `${PLUGINS}/${plugin.id}`,
          `${PLUGIN_VERSIONS}/${versionId}`,
          pluginIconPath(versionId),
          intakeRequestPath(plugin.id, latest.commit),
        ].map((path) => transaction.get(firestore.doc(path))),
      )
    ).map((row) => row.data());
    return { current, version, icon, dispatchRequest };
  });
  const { current } = stored;
  if (!current || current.activeVersionId !== plugin.activeVersionId || current.repositoryId !== plugin.repositoryId) {
    fail("This plugin changed. Reload it before continuing.", 409);
  }
  const version =
    stored.version?.pluginId === plugin.id &&
    stored.version.commit === latest.commit &&
    stored.version.repositoryId === plugin.repositoryId
      ? stored.version
      : null;
  const build = latest.state === "current" ? { state: "active", reason: null } : buildState(version, current);
  const read = ["none", "failed", "stale"].includes(build.state)
    ? await readIntakeRun(stored.dispatchRequest, fetchImpl)
    : null;
  // The request of a stale build is over: staff see the replacement, which has not started.
  const run =
    read && !(build.state === "stale" && read.state === "sent")
      ? { ...read, request: stored.dispatchRequest.id }
      : null;
  const canStartBuild =
    intakeDispatch.available() &&
    ["none", "failed", "stale"].includes(build.state) &&
    (!run ||
      ["failed", "refused", "stopped", "notFound"].includes(run.state) ||
      (run.state === "sent" && build.state !== "none"));
  const canStopBuild = ["running", "unknown", "notFound"].includes(run?.state);
  const update = { state: latest.state, release: latest.release, commit: latest.commit, versionId };
  const facts = {
    repository: current.repository,
    repositoryId: current.repositoryId,
    commit: latest.commit,
    installed: true,
  };
  if (build.state === "ready" || (build.state === "active" && version?.build)) {
    return {
      update,
      review: {
        source: "build",
        build,
        run,
        canStartBuild,
        canStopBuild,
        problems: [],
        versionId,
        digest: version.build.digest,
        baseVersion: current.version,
        accessIncrease: version.build.accessIncrease ?? [],
        preview: previewView({
          ...facts,
          manifest: version.manifest,
          schemas: version.schemas,
          icon: stored.icon ?? null,
        }),
      },
    };
  }
  const source = await readSource({ repository: current.repository, commit: latest.commit, fetchImpl });
  return {
    update,
    review: {
      source: "github",
      build,
      run,
      canStartBuild,
      canStopBuild,
      problems: build.state === "failed" ? version.build.problems.map(({ path, message }) => ({ path, message })) : [],
      versionId,
      digest: null,
      baseVersion: current.version,
      accessIncrease: [],
      preview: previewView({ ...facts, ...source }),
    },
  };
}

/** One click moves the pointer back to the version that was active before. */
async function rollback({ firestore, actor, request, now }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const plugin = await lockedPlugin({ firestore, transaction, request });
    if (!plugin.previousVersionId) fail("This plugin has no earlier version.", 409);
    return {
      plugin: moveActivePointer({
        firestore,
        transaction,
        plugin,
        versionId: plugin.previousVersionId,
        actorUid: actor.uid,
        action: "plugin.version.rollback",
        now,
      }),
    };
  });
}

// The capability that separates each access level from the one below it, so older role grants resolve too.
const AUDIENCE_CAPABILITY = Object.freeze({
  viewer: "guide.view",
  contributor: "content.create",
  editor: "content.edit.any",
  publisher: "datasets.approve",
  admin: "settings.manage",
  owner: "roles.grant",
});

/**
 * The plugin screens this staff member can open: the plugin is on, the active version came through host
 * intake (so its files exist and passed review), and the member holds the level the admin chose.
 */
async function screens({ firestore, actor }) {
  return firestore.runTransaction(async (transaction) => {
    const principal = await staffPrincipal({ firestore, transaction, actor, capability: "guide.view" });
    const rows = await transaction.get(firestore.collection(PLUGINS).where("enabled", "==", true));
    const plugins = [];
    for (const row of rows.docs) {
      const plugin = row.data();
      const capability = AUDIENCE_CAPABILITY[plugin.screenAudience];
      if (!capability || !can(principal, capability, {})) continue;
      const version = (await transaction.get(firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`))).data();
      if (!version?.build?.digest || !version.manifest.permissions.includes("screens")) continue;
      if (!version.manifest.screens.length) continue;
      const datasets = [];
      for (const { key, title } of version.manifest.datasets) {
        const connection = (await transaction.get(connectionRef(firestore, plugin.id, key))).data();
        datasets.push({ key, title, datasetId: connection?.config?.datasetId ?? null });
      }
      plugins.push({
        id: plugin.id,
        name: plugin.name,
        version: version.manifest.version,
        hostApi: version.manifest.hostApi,
        digest: version.build.digest,
        permissions: version.manifest.permissions,
        screens: version.manifest.screens,
        datasets,
      });
    }
    return { plugins };
  });
}

/** The embeds of every enabled plugin. `problem` says why one cannot be placed. The page itself is reviewed code with no data. */
async function embeds({ firestore, actor }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "guide.view" });
    const rows = await transaction.get(firestore.collection(PLUGINS).where("enabled", "==", true));
    const found = [];
    for (const row of rows.docs) {
      const plugin = row.data();
      const version = (await transaction.get(firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`))).data();
      for (const embed of version?.manifest.embeds ?? []) {
        const problem = embedProblem(version, embed);
        const [datasetKey] = embed.datasets;
        const datasetId = problem
          ? null
          : approvedDatasetId((await transaction.get(connectionRef(firestore, plugin.id, datasetKey))).data());
        found.push({
          plugin: plugin.id,
          pluginName: plugin.name,
          id: embed.id,
          title: embed.title,
          entry: embed.entry,
          digest: version.build?.digest ?? null,
          datasetKey,
          datasetId,
          problem: problem ?? (datasetId ? null : "feed"),
        });
      }
    }
    return { embeds: found };
  });
}

/** Open review jobs, with the plugin repository the fleet diffs. */
async function reviewJobs({ firestore, actor, now }) {
  return firestore.runTransaction(async (transaction) => {
    await reviewPrincipal({ firestore, transaction, actor });
    // Unexpired jobs first by end time, so expired rows never fill the page.
    const rows = await transaction.get(
      firestore
        .collection(PLUGIN_REVIEW_JOBS)
        .where("state", "==", "open")
        .where("expiresAt", ">", now)
        .orderBy("expiresAt")
        .limit(50),
    );
    const open = rows.docs.map((row) => row.data());
    const plugins = new Map();
    for (const job of open) {
      if (!plugins.has(job.plugin))
        plugins.set(job.plugin, (await transaction.get(firestore.doc(`${PLUGINS}/${job.plugin}`))).data());
    }
    return { jobs: open.map((job) => ({ ...job, repository: plugins.get(job.plugin)?.repository ?? null })) };
  });
}

/**
 * The archive of an open job, checked against its digest. Only the candidate: the fleet watch builds the
 * base itself, since the first base (the install commit) never had a host build (docs/cms/plugins.md, item 6).
 */
async function reviewArchive({ firestore, actor, request, now, store }) {
  const job = await firestore.runTransaction(async (transaction) => {
    await reviewPrincipal({ firestore, transaction, actor });
    return (await transaction.get(firestore.doc(`${PLUGIN_REVIEW_JOBS}/${request.jobId}`))).data();
  });
  if (!job || job.state !== "open" || Date.parse(job.expiresAt) <= Date.parse(now))
    fail("No open review job has this id.", 404);
  return {
    jobId: job.id,
    digest: job.digest,
    archive: (await readArchive(store, job.plugin, job.digest)).toString("base64"),
  };
}

/**
 * The review identity answers one open job, one time. The same transaction closes the job, records
 * the verdict on the version and moves the active pointer when nothing else waits.
 */
async function reviewResult({ firestore, actor, request, now }) {
  const result = request.result;
  const jobRef = firestore.doc(`${PLUGIN_REVIEW_JOBS}/${result.jobId}`);
  return firestore.runTransaction(async (transaction) => {
    await reviewPrincipal({ firestore, transaction, actor });
    const job = (await transaction.get(jobRef)).data();
    if (!job) fail("No review job has this id.", 404);
    const versionRef = firestore.doc(`${PLUGIN_VERSIONS}/${job.plugin}-${job.commit}`);
    const [version, plugin] = (
      await Promise.all([transaction.get(versionRef), transaction.get(firestore.doc(`${PLUGINS}/${job.plugin}`))])
    ).map((row) => row.data());
    let closed;
    try {
      closed = acceptPluginReviewResult(job, result, new Date(now));
    } catch (error) {
      if (error instanceof ReviewError) fail(error.message, 409);
      throw error;
    }
    if (!version || !plugin || version.reviewJobId !== job.id || version.build?.digest !== job.digest)
      fail("A newer build replaced this review job.", 409);
    const reviewed = {
      ...version,
      review: {
        jobId: job.id,
        verdict: result.verdict,
        blockingFindings: result.blockingFindings,
        by: actor.uid,
        at: now,
      },
    };
    const decision = versionActivation(reviewed, plugin);
    transaction.set(jobRef, closed);
    transaction.set(versionRef, { ...reviewed, waitReason: decision.activate ? null : decision.reason });
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.version.review",
        target: versionRef.path,
        after: {
          jobId: job.id,
          commit: job.commit,
          digest: job.digest,
          verdict: result.verdict,
          blockingFindings: result.blockingFindings,
        },
      }),
    );
    const after = decision.activate
      ? moveActivePointer({
          firestore,
          transaction,
          plugin,
          versionId: versionRef.id,
          actorUid: actor.uid,
          action: "plugin.version.activate",
          now,
        })
      : plugin;
    return {
      activated: decision.activate,
      reason: decision.activate ? null : decision.reason,
      activeVersionId: after.activeVersionId,
    };
  });
}

const requestView = (row) => ({
  id: row.id,
  subject: row.subject,
  pluginName: row.pluginName,
  note: row.note,
  requestedByName: row.requestedByName,
  requestedAt: row.requestedAt,
});

/** A staff member asks an admin to install a plugin or to turn one on. */
async function askAdmin({ firestore, actor, request, now }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    let pluginName = null;
    if (request.subject !== null) {
      const plugin = (await transaction.get(firestore.doc(`${PLUGINS}/${request.subject}`))).data();
      if (!plugin) fail("This plugin is not installed.", 404);
      pluginName = plugin.name;
    }
    const profile = (await transaction.get(firestore.doc(`users/${actor.uid}`))).data();
    const ref = firestore.doc(`${PLUGIN_REQUESTS}/${request.subject ?? NEW_PLUGIN}:${actor.uid}`);
    const row = {
      schemaVersion: 1,
      id: ref.id,
      subject: request.subject,
      pluginName,
      note: request.note.trim(),
      requestedBy: actor.uid,
      requestedByName:
        typeof profile?.displayName === "string" && profile.displayName.trim()
          ? profile.displayName.trim().slice(0, 120)
          : null,
      requestedAt: now,
    };
    transaction.set(ref, row);
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.request",
        target: ref.path,
        after: { subject: row.subject, note: row.note },
      }),
    );
    return { request: requestView(row) };
  });
}

/** Open requests, newest first, in one read for the admins' list on the plugin page. */
async function requests({ firestore, actor }) {
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const rows = await transaction.get(
      firestore
        .collection(PLUGIN_REQUESTS)
        .orderBy("requestedAt", "desc")
        .limit(PLUGIN_REQUEST_LIMIT + 1),
    );
    return {
      requests: rows.docs.slice(0, PLUGIN_REQUEST_LIMIT).map((row) => requestView(row.data())),
      more: rows.size > PLUGIN_REQUEST_LIMIT,
    };
  });
}

/** An admin clears a request once it is handled; the audit log keeps it. */
async function dismissRequest({ firestore, actor, request }) {
  const ref = firestore.doc(`${PLUGIN_REQUESTS}/${request.requestId}`);
  return firestore.runTransaction(async (transaction) => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const before = (await transaction.get(ref)).data();
    if (!before) fail("This request was already cleared.", 404);
    // A newer request from the same person replaces the row; clearing the one the admin read must not remove it.
    if (before.requestedAt !== request.requestedAt)
      fail("This request changed. Reload the requests before clearing it.", 409);
    transaction.delete(ref);
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        action: "plugin.request.dismiss",
        target: ref.path,
        before: { subject: before.subject, requestedBy: before.requestedBy },
      }),
    );
    return { dismissed: ref.id };
  });
}

const ACTIONS = {
  list,
  status,
  icon,
  screens,
  embeds,
  datasetSample,
  preview,
  reviewInstall,
  checkInstall: reviewInstall,
  install,
  request: askAdmin,
  requests,
  dismissRequest,
  enable: setEnabled,
  disable: setEnabled,
  remove,
  activate,
  applyUpdate: activate,
  checkUpdate,
  reviewUpdate,
  decline: decideFeeds,
  reviewFeeds: decideFeeds,
  startUpdateBuild,
  stopUpdateBuild,
  rollback,
  reviewJobs,
  reviewArchive,
  reviewResult,
};

async function decideFeeds(context) {
  return { connection: view(await decidePluginFeeds(context)) };
}

function createPluginsHandler({
  firestore = db,
  store = defaultArchiveStore(),
  now = () => new Date().toISOString(),
  fetchImpl = fetch,
  intakeDispatch = { available: intakeDispatchAvailable, prepare: prepareIntakeDispatch, cancel: cancelIntakeRun },
} = {}) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
    try {
      validateBoundedJsonRequest(req, 16 * 1024);
      const actor = await requirePrincipal(req, { cacheRevocation: false });
      const request = parseRequest(req.body);
      const context = { firestore, actor, request, now: now(), fetchImpl, store, intakeDispatch };
      let result;
      if (Object.hasOwn(ACTIONS, request.action)) result = await ACTIONS[request.action](context);
      else {
        // An approval publishes the feed that waited for it in the same transaction.
        const { connection, publication } = await mutatePluginConnection(context);
        result = { connection: view(connection), ...(publication ? { publication } : {}) };
      }
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      const status = Number.isInteger(error.status)
        ? error.status
        : error instanceof ContractError || error instanceof ReviewError
          ? 400
          : 500;
      if (status >= 500) console.error("Plugin request failed", errorLogFields(error));
      return res.status(status).json({ error: status >= 500 ? "Plugins are unavailable. Try again." : error.message });
    }
  };
}

module.exports = {
  parseRequest,
  createPluginsHandler,
  cmsPlugins: cmsOnRequest({ cors: true, timeoutSeconds: 60, secrets: pluginDispatchSecrets }, createPluginsHandler()),
};
