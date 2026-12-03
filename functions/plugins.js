"use strict";
// cmsPlugins: staff actions for Boardwalk plugins (#879, docs/cms/plugins.md). Install pins a
// plugin to one commit of its repository; connections bind its datasets to Boardwalk datasets.
const { db } = require("./lib/firebase");
const { cmsOnRequest } = require("./lib/cms-edge");
const { requirePrincipal } = require("./lib/auth");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { jsonGet } = require("./lib/election-source-http");
const { fingerprint } = require("./lib/dataset-release-approval");
const { schemaValidator } = require("./lib/plugin-feed");
const { MAX_PLUGIN_MANIFEST_BYTES, PluginError: ContractError, readPluginManifest } = require("./lib/plugins");
const { PLUGINS, PLUGIN_VERSIONS, PLUGIN_CONNECTIONS, PluginError, staffPrincipal, readInstall, view,
  mutatePluginConnection, publishConnectedRelease } = require("./lib/plugin-connections");

const fail = (message, status = 400) => { throw new PluginError(message, status); };
const object = value => value && typeof value === "object" && !Array.isArray(value);
const validPluginId = value => typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(value);
const validKey = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validBase = value => Number.isSafeInteger(value) && value >= 0;
const REQUEST_FIELDS = Object.freeze({
  status: ["pluginId"],
  install: ["repository", "commit", "baseVersion"],
  enable: ["pluginId", "baseVersion"], disable: ["pluginId", "baseVersion"],
  connect: ["pluginId", "datasetKey", "datasetId", "baseVersion"],
  approve: ["pluginId", "datasetKey", "baseVersion"], pause: ["pluginId", "datasetKey", "baseVersion"], resume: ["pluginId", "datasetKey", "baseVersion"],
});
// Plugin files come from this host only, at a full commit SHA; repository ids from the GitHub API.
const RAW_HOST = "https://raw.githubusercontent.com";
const API_HOST = "https://api.github.com";

function parseRequest(body) {
  if (!object(body) || !Object.hasOwn(REQUEST_FIELDS, body.action)) fail("Choose a plugin action.");
  const fields = ["action", ...REQUEST_FIELDS[body.action]];
  if (fields.some(key => !Object.hasOwn(body, key)) || Object.keys(body).some(key => !fields.includes(key))) fail("Unknown or missing plugin request fields.");
  if (body.pluginId !== undefined && !validPluginId(body.pluginId)) fail("Choose an installed plugin.");
  if (body.datasetKey !== undefined && !validKey(body.datasetKey)) fail("Choose a plugin dataset.");
  if (body.datasetId !== undefined && !validKey(body.datasetId)) fail("Choose a Boardwalk dataset.");
  if (body.baseVersion !== undefined && !validBase(body.baseVersion)) fail("Reload the plugin before changing it.");
  if (body.repository !== undefined && (typeof body.repository !== "string" || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(body.repository))) fail("Use a GitHub repository as owner/name.");
  if (body.commit !== undefined && (typeof body.commit !== "string" || !/^[a-f0-9]{40}$/.test(body.commit))) fail("Use a full 40-character commit SHA.");
  return body;
}

/** A schema may refer only to its own definitions; a remote $ref would load rules Boardwalk never pinned. */
function remoteRef(value) {
  if (Array.isArray(value)) return value.some(remoteRef);
  if (!object(value)) return false;
  return Object.entries(value).some(([key, item]) => key === "$ref" ? typeof item !== "string" || !item.startsWith("#") : remoteRef(item));
}

async function readPinned({ repository, commit, fetchImpl }) {
  const read = async (url, failure, limit) => {
    try { return (await jsonGet(url, { fetchImpl, limit })).data; }
    catch (error) { if (error.name === "ElectionSourceError") fail(failure, 409); throw error; }
  };
  const repo = await read(`${API_HOST}/repos/${repository}`, "GitHub could not read this repository.");
  if (!Number.isSafeInteger(repo?.id) || repo.full_name?.toLowerCase() !== repository.toLowerCase() ||
      typeof repo.default_branch !== "string") fail("GitHub could not read this repository.", 409);
  // The size limit applies to the fetched bytes; the contract reads the same JSON again.
  const manifest = readPluginManifest(JSON.stringify(await read(`${RAW_HOST}/${repository}/${commit}/boardwalk-plugin.json`,
    "The plugin manifest could not be read at this commit.", MAX_PLUGIN_MANIFEST_BYTES)));
  const schemas = {};
  for (const dataset of manifest.datasets) {
    const schema = await read(`${RAW_HOST}/${repository}/${commit}/${dataset.schema.split("/").map(encodeURIComponent).join("/")}`,
      `The schema for dataset ${dataset.key} could not be read at this commit.`);
    if (remoteRef(schema)) fail(`The schema for dataset ${dataset.key} refers to another file or host.`);
    schemas[dataset.key] = { schema, digest: fingerprint(schema) };
    try { schemaValidator(schemas[dataset.key]); }
    catch (error) { fail(`The schema for dataset ${dataset.key} is not a strict JSON Schema 2020-12 file: ${String(error.message).slice(0, 200)}`); }
  }
  // GitHub's spelling of the name and the default branch are what a nudge token carries.
  return { repository: repo.full_name, repositoryId: repo.id, defaultBranch: repo.default_branch, manifest, schemas };
}

async function install({ firestore, actor, request, now, fetchImpl }) {
  await firestore.runTransaction(transaction => staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" }));
  const pinned = await readPinned({ repository: request.repository, commit: request.commit, fetchImpl });
  const pluginId = pinned.manifest.id;
  const ref = firestore.doc(`${PLUGINS}/${pluginId}`);
  const versionRef = firestore.doc(`${PLUGIN_VERSIONS}/${pluginId}-${request.commit}`);
  return firestore.runTransaction(async transaction => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const before = (await transaction.get(ref)).data();
    if ((before?.version ?? 0) !== request.baseVersion) fail("This plugin changed. Reload it before continuing.", 409);
    if (before && before.repositoryId !== pinned.repositoryId) fail("This plugin id belongs to another repository.", 409);
    const after = { schemaVersion: 1, id: pluginId, name: pinned.manifest.name, repository: pinned.repository,
      repositoryId: pinned.repositoryId, defaultBranch: pinned.defaultBranch, activeVersionId: versionRef.id, enabled: before?.enabled ?? true,
      version: (before?.version ?? 0) + 1, installedAt: before?.installedAt ?? now, installedBy: before?.installedBy ?? actor.uid,
      updatedAt: now, updatedBy: actor.uid };
    transaction.set(versionRef, { schemaVersion: 1, pluginId, commit: request.commit, repositoryId: pinned.repositoryId,
      manifest: pinned.manifest, manifestDigest: fingerprint(pinned.manifest), schemas: pinned.schemas, pinnedBy: actor.uid, pinnedAt: now });
    transaction.set(ref, after);
    transaction.create(firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(), adminLogEntry({ actorUid: actor.uid,
      action: "plugin.install", target: ref.path,
      before: before ? { version: before.version, activeVersionId: before.activeVersionId } : null,
      after: { version: after.version, activeVersionId: after.activeVersionId, commit: request.commit } }));
    return { plugin: after };
  });
}

async function setEnabled({ firestore, actor, request, now }) {
  const ref = firestore.doc(`${PLUGINS}/${request.pluginId}`);
  return firestore.runTransaction(async transaction => {
    await staffPrincipal({ firestore, transaction, actor, capability: "settings.manage" });
    const before = (await transaction.get(ref)).data();
    if (!before) fail("This plugin is not installed.", 404);
    if (before.version !== request.baseVersion) fail("This plugin changed. Reload it before continuing.", 409);
    const enabled = request.action === "enable";
    const after = { ...before, enabled, version: before.version + 1, updatedAt: now, updatedBy: actor.uid };
    transaction.set(ref, after);
    transaction.create(firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(), adminLogEntry({ actorUid: actor.uid,
      action: enabled ? "plugin.enable" : "plugin.disable", target: ref.path,
      before: { version: before.version, enabled: before.enabled }, after: { version: after.version, enabled: after.enabled } }));
    return { plugin: after };
  });
}

async function status({ firestore, actor, request }) {
  return firestore.runTransaction(async transaction => {
    await staffPrincipal({ firestore, transaction, actor, capability: "datasets.approve" });
    const { plugin, version } = await readInstall({ firestore, transaction, pluginId: request.pluginId });
    if (!plugin) fail("This plugin is not installed.", 404);
    const connections = await transaction.get(firestore.collection(PLUGIN_CONNECTIONS).where("pluginId", "==", request.pluginId).limit(50));
    return { plugin, activeVersion: { id: plugin.activeVersionId, commit: version.commit, manifest: version.manifest,
      manifestDigest: version.manifestDigest, schemaDigests: Object.fromEntries(Object.entries(version.schemas).map(([key, item]) => [key, item.digest])) },
    connections: connections.docs.map(row => view(row.data())) };
  });
}

function createPluginsHandler({ firestore = db, now = () => new Date().toISOString(), fetchImpl = fetch } = {}) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
    try {
      validateBoundedJsonRequest(req, 16 * 1024);
      const actor = await requirePrincipal(req, { cacheRevocation: false });
      const request = parseRequest(req.body);
      const context = { firestore, actor, request, now: now(), fetchImpl };
      let result;
      if (request.action === "status") result = await status(context);
      else if (request.action === "install") result = await install(context);
      else if (["enable", "disable"].includes(request.action)) result = await setEnabled(context);
      else {
        const connection = await mutatePluginConnection(context);
        // The approval covers the feed that waited for it.
        const publication = request.action === "approve" && connection.pendingData ? await publishConnectedRelease({ firestore,
          pluginId: request.pluginId, datasetKey: request.datasetKey, feed: connection.pendingData, now: now() }) : null;
        result = { connection: view(connection), ...(publication ? { publication } : {}) };
      }
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : error instanceof ContractError ? 400 : 500;
      if (status >= 500) console.error("Plugin request failed", { name: error.name });
      return res.status(status).json({ error: status >= 500 ? "Plugins are unavailable. Try again." : error.message });
    }
  };
}

module.exports = { parseRequest, createPluginsHandler,
  cmsPlugins: cmsOnRequest({ cors: true, timeoutSeconds: 60 }, createPluginsHandler()) };
