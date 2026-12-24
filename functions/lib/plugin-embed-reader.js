"use strict";
const { readApprovedDatasetProjection } = require("./dataset-dependencies");
const { revisionIsPublic } = require("./dataset-download-reader");
const { errorLogFields } = require("./error-log-fields");
const { PLUGINS, PLUGIN_VERSIONS, connectionRef } = require("./plugin-connections");
const {
  MAX_PLUGIN_EMBED_FILE_BYTES,
  MAX_PLUGIN_EMBED_REPLY_BYTES,
  fillPluginEmbed,
  isPluginEmbedRequest,
  pluginEmbedFilePath,
} = require("./plugin-embed");

/** Why Boardwalk never draws this embed of this version, or null: built and reviewed here, no scripts, one dataset. */
function embedProblem(version, embed) {
  if (embed.scripted) return "scripts";
  if (embed.datasets.length !== 1) return "datasets";
  return version.build?.digest ? null : "build";
}

/** The dataset that a publisher approved for the plugin's data, or null. */
function approvedDatasetId(connection) {
  return connection?.config && connection.authorizedConfigRevision === connection.configRevision
    ? connection.config.datasetId
    : null;
}

/** The active build and manifest entry of an embed Boardwalk may draw, or null. */
async function readActiveEmbed(firestore, { plugin: id, embed: embedId }) {
  const plugin = (await firestore.doc(`${PLUGINS}/${id}`).get()).data();
  if (!plugin?.enabled) return null;
  const version = (await firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`).get()).data();
  const embed = version?.manifest.embeds.find((item) => item.id === embedId);
  return embed && !embedProblem(version, embed) ? { digest: version.build.digest, embed } : null;
}

/** The dataset's latest approved release, if readers may see it. */
async function readPublicRelease(firestore, datasetId) {
  const transaction = { get: (ref) => ref.get() };
  const record = (await firestore.doc(`cmsDatasets/${datasetId}`).get()).data();
  if (!record?.approvedReleaseId) return { kind: "missing" };
  if (record.archived) return { kind: "gone" };
  const projection = await readApprovedDatasetProjection({
    firestore,
    transaction,
    datasetId,
    version: { mode: "latestApproved" },
    record,
  });
  return (await revisionIsPublic({ firestore, transaction, record, projection }))
    ? { kind: "figure", projection }
    : { kind: "missing" };
}

/**
 * What the public address of an embed shows (PluginEmbedReply). `unpack` returns the files of a stored build.
 * Any reason that keeps the plugin's page away leaves the approved data, which Boardwalk draws.
 */
async function readPluginEmbed({ firestore, unpack, request, log = console }) {
  if (!isPluginEmbedRequest(request)) throw Object.assign(new Error("Invalid plugin embed request"), { status: 400 });
  const { plugin, datasetId, file } = request;
  if (file !== null) {
    const active = await readActiveEmbed(firestore, request);
    const bytes = active && (await unpack(plugin, active.digest)).get(pluginEmbedFilePath(active.embed.entry, file));
    return bytes && bytes.length <= MAX_PLUGIN_EMBED_FILE_BYTES
      ? { kind: "file", base64: Buffer.from(bytes).toString("base64") }
      : { kind: "missing" };
  }
  const data = await readPublicRelease(firestore, datasetId);
  if (data.kind !== "figure") return data;
  try {
    const active = await readActiveEmbed(firestore, request);
    if (!active) return data;
    const [datasetKey] = active.embed.datasets;
    const connection = (await connectionRef(firestore, plugin, datasetKey).get()).data();
    // The plugin draws only the dataset that a publisher approved for it.
    if (approvedDatasetId(connection) !== datasetId) return data;
    const bytes = (await unpack(plugin, active.digest)).get(active.embed.entry);
    const html =
      bytes?.length <= MAX_PLUGIN_EMBED_FILE_BYTES &&
      fillPluginEmbed(new TextDecoder().decode(bytes), datasetKey, data.projection);
    const page = { kind: "page", html };
    if (html && Buffer.byteLength(JSON.stringify(page)) <= MAX_PLUGIN_EMBED_REPLY_BYTES) return page;
    log.error("A plugin embed cannot show this release", { plugin, embed: request.embed, datasetId });
  } catch (error) {
    log.error("A plugin embed could not be read", { plugin, embed: request.embed, ...errorLogFields(error) });
  }
  return data;
}

module.exports = { approvedDatasetId, embedProblem, readPluginEmbed };
