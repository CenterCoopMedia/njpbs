"use strict";

// Only the installed plugin's reviewed release can be submitted. GitHub accepts the event
// without a run id, so the request id matches the workflow run name on a staff refresh.
const { defineString } = require("firebase-functions/params");
const { createInstallationTokenProvider } = require("./cms-dev-publish-app");
const { publisherAppSecrets, readPublisherAppCredentials } = require("./cms-publish-credentials");
const { publishGithubRepository } = require("./cms-publish-repository");
const { jsonGet } = require("./election-source-http");
const { PluginError } = require("./plugin-connections");
const { intakeRepository } = require("./plugin-intake");

// The publisher key was bound only in development. Opt in after the destination
// project has the existing key; intakeDispatchAvailable also checks it at runtime.
defineString("PLUGIN_INTAKE_DISPATCH_ENABLED", { default: "false" });
const dispatchEnabled = process.env.PLUGIN_INTAKE_DISPATCH_ENABLED === "true";
const pluginDispatchSecrets = dispatchEnabled ? publisherAppSecrets : [];
const tokenForApp = createInstallationTokenProvider();
const apiBase = (repository) => `https://api.github.com/repos/${repository}`;
const githubHeaders = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10" };
const DISPATCH_UNAVAILABLE = "Boardwalk cannot start the trusted build. Ask an admin to check the intake setup.";

function intakeDispatchAvailable() {
  if (!dispatchEnabled) return false;
  try {
    readPublisherAppCredentials();
    return publishGithubRepository() === intakeRepository().repository;
  } catch {
    return false;
  }
}

/** Signs in as the App, then returns the call that sends one event to the host workflow. */
async function prepareEvent({ type, payload, fetchImpl }) {
  if (!intakeDispatchAvailable()) throw new PluginError(DISPATCH_UNAVAILABLE, 409);
  const host = intakeRepository().repository;
  let token;
  try {
    token = await tokenForApp(readPublisherAppCredentials());
  } catch {
    throw new PluginError(DISPATCH_UNAVAILABLE, 409);
  }
  const target = process.env.CMS_DEPLOYMENT_ENVIRONMENT === "development" ? "development" : "production";
  const body = JSON.stringify({ event_type: type, client_payload: { target, ...payload } });
  return async () => {
    try {
      const response = await fetchImpl(`${apiBase(host)}/dispatches`, {
        method: "POST",
        headers: { ...githubHeaders, "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (response.status === 204) return "requested";
      return response.status >= 400 && response.status < 500 ? "refused" : "unknown";
    } catch {
      // A lost response can follow a successful dispatch. Check for the matching run before another request.
      return "unknown";
    }
  };
}

const prepareIntakeDispatch = ({ plugin, commit, request, fetchImpl = fetch }) =>
  prepareEvent({
    type: "plugin-intake",
    payload: { plugin: plugin.id, repository: plugin.repository, commit, request },
    fetchImpl,
  });

/**
 * Ends the GitHub run of a stopped request early. The stop event joins the plugin's concurrency group,
 * where it cancels the run in progress, so the App needs no Actions permission. A lost event is harmless:
 * the run then ends by itself and Boardwalk refuses its build, because the request is stopped.
 */
async function cancelIntakeRun({ plugin, request, fetchImpl = fetch }) {
  try {
    const send = await prepareEvent({ type: "plugin-intake-stop", payload: { plugin, request }, fetchImpl });
    return await send();
  } catch (error) {
    if (!(error instanceof PluginError)) throw error;
    return "refused";
  }
}

async function readIntakeRun(request, fetchImpl) {
  if (!request) return null;
  const { repository } = intakeRepository();
  const runUrl = (id) => `https://github.com/${repository}/actions/runs/${id}`;
  if (request.runId) return { state: "sent", url: runUrl(request.runId) };
  if (["refused", "stopped"].includes(request.state)) return { state: request.state, url: null };
  let runs;
  try {
    const { data } = await jsonGet(
      `${apiBase(repository)}/actions/workflows/plugin-intake.yml/runs?branch=main&event=repository_dispatch&per_page=30`,
      { fetchImpl, headers: githubHeaders, limit: 2 * 1024 * 1024 },
    );
    runs = data?.workflow_runs;
  } catch (error) {
    if (error.name !== "ElectionSourceError") throw error;
    return { state: "unknown", url: null };
  }
  if (!Array.isArray(runs)) return { state: "unknown", url: null };
  const run = runs.find((row) => row?.display_title === `Boardwalk intake ${request.id}`);
  if (!run) return { state: "notFound", url: null };
  if (!Number.isSafeInteger(run.id) || run.id <= 0) return { state: "unknown", url: null };
  const state = run.status === "completed" ? (run.conclusion === "success" ? "sent" : "failed") : "running";
  return { state, url: runUrl(run.id) };
}

module.exports = {
  intakeDispatchAvailable,
  prepareIntakeDispatch,
  cancelIntakeRun,
  readIntakeRun,
  pluginDispatchSecrets,
};
