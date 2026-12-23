"use strict";
// Plugin feeds (#879, docs/cms/plugins.md "Data path"): verify a nudge token, pull a feed at one commit,
// check it against the pinned schema and the host rules, then publish it through publishConnectedRelease.
// The nudge, the retry after a dataset refresh and the recovery sweep all run checkPluginFeed.
const { createPublicKey } = require("node:crypto");
const { errorLogFields } = require("./error-log-fields");
const { FieldPath } = require("firebase-admin/firestore");
const { OAuth2Client } = require("google-auth-library");
const { remoteRef, schemaValidator } = require("./plugin-schema");
const { jsonGet } = require("./election-source-http");
const { MAX_DATASET_BYTES } = require("./datasets");
const { GITHUB_OIDC_ISSUER, PluginError: ContractError, readPluginFeed, checkPluginNudgeClaims } = require("./plugins");
const {
  PLUGINS,
  PLUGIN_VERSIONS,
  PLUGIN_CONNECTIONS,
  PluginError,
  connectionRef,
  recordHold,
  recordFeedFailure,
  publishConnectedRelease,
} = require("./plugin-connections");

// Feeds and schemas come from this host only, at a full commit SHA; branch heads from the GitHub API.
const RAW_HOST = "https://raw.githubusercontent.com";
const API_HOST = "https://api.github.com";
const DATA_BRANCH = "boardwalk-data";
const PLUGIN_NUDGE_AUDIENCE = "boardwalk-plugin-nudge";
const NUDGES_PER_HOUR = 12;
const SWEEP_CURSOR = "system/pluginFeedSweep";
// `reply` carries the 409 reason the author guide names; contract errors carry their own `reason`.
const fail = (message, status = 400, reason) => {
  throw Object.assign(new PluginError(message, status), reason ? { reply: { reason } } : {});
};
// Read failures that a later attempt can clear; a missing commit or file is not one.
const TRANSIENT_CAUSES = new Set(["timeout", "dns", "tls", "network", "quota", "http-5xx"]);
const rawUrl = (repository, commit, path) =>
  `${RAW_HOST}/${repository}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;

let githubKeys = { pems: null, at: 0 };
async function signingKeys({ fetchImpl, kid }) {
  const age = Date.now() - githubKeys.at;
  // A key GitHub rotated in is fetched again, at most once a minute.
  if (githubKeys.pems && ((age < 3_600_000 && Object.hasOwn(githubKeys.pems, kid)) || age < 60_000))
    return githubKeys.pems;
  const { data } = await jsonGet(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`, { fetchImpl, limit: 64 * 1024 });
  const pems = {};
  for (const key of Array.isArray(data?.keys) ? data.keys : []) {
    if (key?.kty === "RSA" && typeof key.kid === "string")
      pems[key.kid] = createPublicKey({ key, format: "jwk" }).export({ type: "spki", format: "pem" });
  }
  githubKeys = { pems, at: Date.now() };
  return pems;
}

/** The signature-verified claims of a GitHub Actions OIDC token for one Boardwalk audience. */
async function verifyGithubToken(token, { fetchImpl = fetch, audience = PLUGIN_NUDGE_AUDIENCE } = {}) {
  let header;
  try {
    header = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
  } catch {
    header = null;
  }
  if (header?.alg !== "RS256" || typeof header.kid !== "string") fail("Send a GitHub Actions token.", 401);
  let pems;
  try {
    pems = await signingKeys({ fetchImpl, kid: header.kid });
  } catch (error) {
    if (error.name === "ElectionSourceError") fail("GitHub token keys are unavailable. Try again.", 503);
    throw error;
  }
  try {
    return (
      await new OAuth2Client().verifySignedJwtWithCertsAsync(token, pems, audience, [GITHUB_OIDC_ISSUER])
    ).getPayload();
  } catch {
    fail(`Send a valid GitHub Actions token for the ${audience} audience.`, 401);
  }
}

/** Checks the token against the install record, then counts the nudge. */
async function admitNudge({ firestore, nudge, claims, now }) {
  const ref = connectionRef(firestore, nudge.plugin, nudge.dataset);
  return firestore.runTransaction(async (transaction) => {
    const plugin = (await transaction.get(firestore.doc(`${PLUGINS}/${nudge.plugin}`))).data();
    if (!plugin) fail("No installed plugin has this id.", 403);
    try {
      checkPluginNudgeClaims(
        claims,
        {
          audience: PLUGIN_NUDGE_AUDIENCE,
          repository: plugin.repository,
          repositoryId: String(plugin.repositoryId),
          defaultBranch: plugin.defaultBranch,
        },
        Math.floor(Date.parse(now) / 1000),
      );
    } catch (error) {
      if (error instanceof ContractError) fail(error.message, 403);
      throw error;
    }
    const connection = (await transaction.get(ref)).data();
    if (!connection) fail("Staff have not connected this dataset.", 409, "not-connected");
    if (!plugin.enabled) fail("The plugin is off.", 409, "plugin-off");
    if (connection.paused) fail("The connection is paused.", 409, "paused");
    const recent = (connection.nudgedAt ?? []).filter((at) => Date.parse(at) > Date.parse(now) - 3_600_000);
    if (recent.length >= NUDGES_PER_HOUR) {
      throw Object.assign(new PluginError(`Send at most ${NUDGES_PER_HOUR} nudges an hour for one dataset.`, 429), {
        retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(recent[0]) + 3_600_000 - Date.parse(now)) / 1000)),
      });
    }
    transaction.update(ref, { nudgedAt: [...recent, now] });
  });
}

/**
 * Pulls the feed at `commit`, validates it and publishes it. A feed that fails a check records a hold
 * reason and changes nothing public. A binding that changed during validation validates again once.
 */
async function checkPluginFeed({ firestore, fetchImpl = fetch, pluginId, datasetKey, commit, now }) {
  const ref = connectionRef(firestore, pluginId, datasetKey);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const plugin = (await firestore.doc(`${PLUGINS}/${pluginId}`).get()).data();
    const connection = (await ref.get()).data();
    if (!plugin || !connection) return { refused: "not-connected" };
    const version = (await firestore.doc(`${PLUGIN_VERSIONS}/${plugin.activeVersionId}`).get()).data();
    const dataset = version.manifest.datasets.find((item) => item.key === datasetKey);
    const pinned = version.schemas[datasetKey];
    if (!dataset || !pinned)
      return recordHold({
        firestore,
        ref,
        now,
        reason: "The active plugin version has no dataset with this key.",
        basis: connection,
        kind: "source",
      });
    let feed,
      acceptedAt = null;
    try {
      const { data } = await jsonGet(rawUrl(plugin.repository, commit, dataset.feed), {
        fetchImpl,
        limit: MAX_DATASET_BYTES,
      });
      // The size limit applies to the fetched bytes; the contract reads the same JSON again.
      const value = readPluginFeed(JSON.stringify(data), version.manifest);
      acceptedAt = value.generatedAt;
      if (value.dataset !== datasetKey) fail("The feed names another dataset.");
      const validate = schemaValidator(pinned);
      if (!validate(value.data)) {
        const [error] = validate.errors;
        fail(`data${error.instancePath}: ${error.message}`.slice(0, 300));
      }
      feed = {
        commit,
        generatedAt: value.generatedAt,
        release: value.data,
        binding: {
          // A removed id can be installed again from another repository at the same version, schema and
          // connection revision, so the binding also names the repository the feed was read from.
          repositoryId: plugin.repositoryId,
          versionId: plugin.activeVersionId,
          schemaDigest: pinned.digest,
          configRevision: connection.configRevision,
        },
      };
    } catch (error) {
      // A feed read for this key settles a read failure or a missing key; a missing file settles nothing.
      const failed = (reason, resolves = ["source"]) =>
        recordFeedFailure({
          firestore,
          ref,
          now,
          reason,
          commit,
          basis: connection,
          generatedAt: acceptedAt,
          resolves,
        });
      if (error.name === "ElectionSourceError") {
        const reason = "The feed could not be read at this commit.";
        // A read that a later attempt can clear holds the connection; a missing commit or file is a failed feed.
        if (!TRANSIENT_CAUSES.has(error.fetchCause)) return failed(reason, []);
        return {
          ...(await recordHold({ firestore, ref, now, reason, basis: connection, kind: "source" })),
          retry: true,
        };
      }
      if (error instanceof ContractError || error instanceof PluginError) return failed(error.message);
      throw error;
    }
    const result = await publishConnectedRelease({ firestore, pluginId, datasetKey, feed, now });
    if (!result.revalidate) return result;
  }
  return { revalidate: true };
}

async function* everyRow(query) {
  let last = null;
  do {
    const page = await (last ? query.startAfter(last) : query).limit(100).get();
    yield* page.docs;
    last = page.size === 100 ? page.docs[99] : null;
  } while (last);
}

/**
 * A feed held for a dataset refresh runs again when that refresh succeeds. A failure that a later
 * attempt can clear throws, so the refresh trigger retries the event instead of waiting for the sweep.
 */
async function retryPendingFeeds({ firestore, fetchImpl = fetch, datasetId, now }) {
  const pending = [];
  for await (const row of everyRow(
    firestore.collection(PLUGIN_CONNECTIONS).where("config.datasetId", "==", datasetId),
  )) {
    // Every pending feed runs: a later check may have replaced its dataset hold with another reason.
    const { pluginId, datasetKey, pendingData, paused } = row.data();
    if (pendingData && !paused) pending.push({ pluginId, datasetKey, commit: pendingData.commit });
  }
  // In parallel: one slow GitHub read must not use up the trigger's time limit for the rest.
  const results = await Promise.allSettled(
    pending.map((item) => checkPluginFeed({ firestore, fetchImpl, ...item, now })),
  );
  const failed = results.filter((result, index) => {
    if (result.status === "fulfilled") return result.value.retry;
    console.error("Plugin pending feed retry failed", {
      ...pending[index],
      commit: undefined,
      name: result.reason?.name,
    });
    return true;
  }).length;
  if (failed) throw new Error(`${failed} pending plugin feeds need another attempt.`);
}

/** The head commit of the data branch, or null when GitHub answers that the branch does not exist. */
async function branchHead(repository, fetchImpl) {
  try {
    const { data } = await jsonGet(`${API_HOST}/repos/${repository}/branches/${DATA_BRANCH}`, { fetchImpl });
    return data?.commit?.sha;
  } catch (error) {
    if (error.httpStatus === 404) return null;
    throw error;
  }
}

async function sweepConnection({ firestore, fetchImpl, now, heads, row }) {
  const { pluginId, datasetKey } = row.data();
  try {
    const plugin = (await firestore.doc(`${PLUGINS}/${pluginId}`).get()).data();
    if (!plugin?.enabled) return;
    if (!heads.has(pluginId)) heads.set(pluginId, await branchHead(plugin.repository, fetchImpl));
    const commit = heads.get(pluginId);
    if (commit === null) {
      const ref = connectionRef(firestore, pluginId, datasetKey);
      const reason = `Boardwalk cannot find the ${DATA_BRANCH} branch in the plugin repository, so it has no feed to read.`;
      await recordHold({ firestore, ref, now: now(), reason, basis: row.data(), kind: "source" });
      return;
    }
    if (typeof commit !== "string" || !/^[a-f0-9]{40}$/.test(commit)) return;
    await checkPluginFeed({ firestore, fetchImpl, pluginId, datasetKey, commit, now: now() });
  } catch (error) {
    console.error("Plugin feed sweep failed", { pluginId, datasetKey, ...errorLogFields(error) });
  }
}

/**
 * Recovery for a missed nudge: reads each connected plugin's data branch head. Each run starts after the
 * last connection the previous run checked, so the time limit never leaves the same rows unchecked.
 */
async function sweepPluginFeeds({
  firestore,
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
  deadline = Date.now() + 240_000,
}) {
  const cursor = firestore.doc(SWEEP_CURSOR);
  const start = (await cursor.get()).data()?.after ?? null;
  const base = firestore.collection(PLUGIN_CONNECTIONS).where("paused", "==", false).orderBy(FieldPath.documentId());
  const heads = new Map();
  for (const query of start ? [base.startAfter(start), base.endAt(start)] : [base]) {
    for await (const row of everyRow(query)) {
      if (Date.now() > deadline) return;
      await sweepConnection({ firestore, fetchImpl, now, heads, row });
      await cursor.set({ after: row.id });
    }
  }
}

module.exports = {
  PLUGIN_NUDGE_AUDIENCE,
  NUDGES_PER_HOUR,
  DATA_BRANCH,
  remoteRef,
  schemaValidator,
  verifyGithubToken,
  admitNudge,
  checkPluginFeed,
  retryPendingFeeds,
  sweepPluginFeeds,
};
