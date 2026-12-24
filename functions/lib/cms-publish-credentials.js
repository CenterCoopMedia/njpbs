"use strict";

const { defineSecret, defineString } = require("firebase-functions/params");

// Firebase resolves deployment params into the environment before cold start.
defineString("CMS_PUBLISH_GITHUB_APP_ID", { default: "" });
const configuredAppId = (process.env.CMS_PUBLISH_GITHUB_APP_ID ?? "").trim();

const publisherAppSecrets =
  process.env.CMS_DEPLOYMENT_ENVIRONMENT === "development" || process.env.PLUGIN_INTAKE_DISPATCH_ENABLED === "true"
    ? [defineSecret("CMS_DEV_PUBLISH_APP_ID"), defineSecret("CMS_DEV_PUBLISH_APP_PRIVATE_KEY")]
    : [];

function readPublisherAppCredentials() {
  const appId = process.env.CMS_DEV_PUBLISH_APP_ID;
  const privateKey = process.env.CMS_DEV_PUBLISH_APP_PRIVATE_KEY;
  if (!/^[0-9]+$/.test(configuredAppId) || appId !== configuredAppId || !privateKey) {
    throw new Error("Development publication App credentials are not configured");
  }
  return { appId, privateKey };
}

module.exports = { publisherAppSecrets, readPublisherAppCredentials };
