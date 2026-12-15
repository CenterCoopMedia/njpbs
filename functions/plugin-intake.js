"use strict";
// cmsPluginIntake: the record job of the host intake workflow sends one plugin build here with its
// GitHub Actions OIDC token (#879, docs/cms/plugins.md "Build, fetch and pin"). There is no shared secret.
const { app, db } = require("./lib/firebase");
const { errorLogFields } = require("./lib/error-log-fields");
const { cmsOnRequest } = require("./lib/cms-edge");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { PluginError: ContractError } = require("./lib/plugins");
const { verifyGithubToken } = require("./lib/plugin-feed");
const { PLUGIN_INTAKE_AUDIENCE, defaultArchiveStore, receiveBuild } = require("./lib/plugin-intake");
const { publicationTarget } = require("./lib/publication-target");

// A 5 MB archive in base64 plus the other fields.
const MAX_INTAKE_BODY_BYTES = 7 * 1024 * 1024;

function createPluginIntakeHandler({
  firestore = db,
  store = defaultArchiveStore(),
  now = () => new Date().toISOString(),
  fetchImpl = fetch,
  projectId = app.options.projectId,
} = {}) {
  // The Firebase project binds the token to the receiving environment even if a dispatch URL is wrong.
  const audience =
    projectId === publicationTarget("development").projectId
      ? "boardwalk-plugin-intake-development"
      : PLUGIN_INTAKE_AUDIENCE;
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
    try {
      validateBoundedJsonRequest(req, MAX_INTAKE_BODY_BYTES);
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (!token) return res.status(401).json({ error: "Send a GitHub Actions token." });
      const claims = await verifyGithubToken(token, { fetchImpl, audience });
      const result = await receiveBuild({ firestore, store, claims, body: req.body, now: now(), fetchImpl });
      // A failed check is a recorded result, shown on the plugin page; the workflow log shows it too.
      return res.status(202).json({ accepted: true, ...result });
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : error instanceof ContractError ? 400 : 500;
      if (status >= 500) console.error("Plugin intake failed", errorLogFields(error));
      return res
        .status(status)
        .json({ error: status >= 500 ? "Boardwalk could not take the build. Try again." : error.message });
    }
  };
}

module.exports = {
  MAX_INTAKE_BODY_BYTES,
  createPluginIntakeHandler,
  cmsPluginIntake: cmsOnRequest({ timeoutSeconds: 120, memory: "1GiB" }, createPluginIntakeHandler()),
};
