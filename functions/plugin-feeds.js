"use strict";
// cmsPluginNudge and the recovery sweep for Boardwalk plugin feeds (#879, docs/cms/plugins.md "Data path").
// A plugin's data workflow sends the nudge with its GitHub Actions OIDC token; there is no shared secret.
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { errorLogFields } = require("./lib/error-log-fields");
const { db } = require("./lib/firebase");
const { cmsOnRequest } = require("./lib/cms-edge");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { PluginError: ContractError, validatePluginNudge } = require("./lib/plugins");
const { verifyGithubToken, admitNudge, checkPluginFeed, sweepPluginFeeds } = require("./lib/plugin-feed");

function createPluginNudgeHandler({ firestore = db, now = () => new Date().toISOString(), fetchImpl = fetch } = {}) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
    try {
      validateBoundedJsonRequest(req, 2 * 1024);
      const nudge = req.body;
      validatePluginNudge(nudge);
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (!token) return res.status(401).json({ error: "Send a GitHub Actions token." });
      const claims = await verifyGithubToken(token, { fetchImpl });
      await admitNudge({ firestore, nudge, claims, now: now() });
      // The result of the check appears on the plugin page; the reply only confirms the nudge.
      const result = await checkPluginFeed({
        firestore,
        fetchImpl,
        pluginId: nudge.plugin,
        datasetKey: nudge.dataset,
        commit: nudge.commit,
        now: now(),
      });
      // The workflow's curl --retry repeats a server error, so a GitHub read failure gets another attempt.
      if (result.retry) return res.status(503).json({ error: "GitHub did not return the feed. Try again." });
      return res.status(202).json({ accepted: true });
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : error instanceof ContractError ? 400 : 500;
      if (status >= 500) console.error("Plugin nudge failed", errorLogFields(error));
      if (error.retryAfterSeconds) res.setHeader("Retry-After", String(error.retryAfterSeconds));
      return res.status(status).json({
        error: status >= 500 ? "Boardwalk could not take the nudge. Try again." : error.message,
        ...error.reply,
      });
    }
  };
}

const onPluginFeedSweep = onSchedule(
  {
    schedule: "0 8,20 * * *",
    timeZone: "America/New_York",
    region: "us-central1",
    timeoutSeconds: 300,
    maxInstances: 1,
    concurrency: 1,
    memory: "256MiB",
  },
  async () => {
    if (process.env.FUNCTIONS_EMULATOR === "true") return;
    await sweepPluginFeeds({ firestore: db });
  },
);

module.exports = {
  createPluginNudgeHandler,
  onPluginFeedSweep,
  cmsPluginNudge: cmsOnRequest({ timeoutSeconds: 60 }, createPluginNudgeHandler()),
};
