"use strict";

// Report what GitHub can prove about one pinned source tree. Install keeps its manifest, schemas
// and icon. Package and sample checks prepare authors for the separate trusted build.
const { jsonGet } = require("./election-source-http");
const { fingerprint } = require("./dataset-release-approval");
const { PluginError } = require("./plugin-connections");
const { remoteRef, schemaValidator } = require("./plugin-schema");
const { MAX_DATASET_BYTES } = require("./datasets");
const {
  MAX_PLUGIN_MANIFEST_BYTES,
  PluginError: ContractError,
  readPluginFeed,
  readPluginManifest,
} = require("./plugins");
const { MAX_PLUGIN_ICON_BYTES, PluginIconError, readPluginIcon } = require("./plugin-icon");

const RAW_HOST = "https://raw.githubusercontent.com";
const MANIFEST = "boardwalk-plugin.json";
const RAW_JSON_LIMIT = 512 * 1024;
const report = (path, repair, status = 400) => ({ path, repair, status });

function sourceUrl(repository, commit, path) {
  return `${RAW_HOST}/${repository}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function readFile(
  { repository, commit, fetchImpl },
  path,
  { limit = RAW_JSON_LIMIT, raw = false, tooLarge = `Keep this file at or below ${limit / 1024} KiB.` } = {},
) {
  try {
    const { data } = await jsonGet(sourceUrl(repository, commit, path), { fetchImpl, limit, raw });
    return { bytes: data };
  } catch (error) {
    if (error.name !== "ElectionSourceError") throw error;
    if (error.httpStatus === 404) return { missing: true };
    if (error.fetchCause === "size") return report(path, tooLarge, 409);
    if (["parse", "empty"].includes(error.fetchCause)) return report(path, "Save this file as valid JSON.", 409);
    return report(path, "GitHub could not read this file. Confirm the repository is public and try again.", 409);
  }
}

async function readManifest(input) {
  const file = await readFile(input, MANIFEST, { limit: MAX_PLUGIN_MANIFEST_BYTES, raw: true });
  if (file.missing)
    return report(
      MANIFEST,
      "Add boardwalk-plugin.json at the repository root of this commit, under that exact name.",
      409,
    );
  if (!file.bytes) return file;
  try {
    return { manifest: readPluginManifest(file.bytes) };
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    return report(MANIFEST, error.message);
  }
}

async function readSchema(input, path) {
  const file = await readFile(input, path);
  if (file.missing)
    return report(path, "Add a JSON Schema file at this path, or correct the schema path in the manifest.", 409);
  if (!Object.hasOwn(file, "bytes")) return file;
  if (remoteRef(file.bytes))
    return report(path, "Replace references to another file or host with definitions in this schema.");
  const pinned = { schema: file.bytes, digest: fingerprint(file.bytes) };
  try {
    schemaValidator(pinned);
  } catch (error) {
    return report(path, `Use strict JSON Schema 2020-12. ${String(error.message).slice(0, 200)}`);
  }
  return { pinned };
}

async function readIcon(input, path) {
  const file = await readFile(input, path, { limit: MAX_PLUGIN_ICON_BYTES, raw: true });
  if (file.missing)
    return report(path, "Add the square PNG at this path, or remove the icon field from the manifest.", 409);
  if (!file.bytes) return file;
  try {
    return { icon: await readPluginIcon(file.bytes) };
  } catch (error) {
    if (!(error instanceof PluginIconError)) throw error;
    return { ...report(path, error.message), legacyMessage: error.message };
  }
}

async function checkPackage(input) {
  const path = "package.json";
  const file = await readFile(input, path);
  if (file.missing) return report(path, "Add a package.json file with a build:plugin script at the repository root.");
  if (!Object.hasOwn(file, "bytes")) return file;
  const script = file.bytes?.scripts?.["build:plugin"];
  if (typeof script !== "string" || !script.trim())
    return report(path, "Add a build:plugin script that writes dist/plugin/.");
  return null;
}

async function checkLockfile(input) {
  const path = "package-lock.json";
  const file = await readFile(input, path, {
    limit: 2 * 1024 * 1024,
    tooLarge:
      "This file is too large for the repository check. Run npm ci --ignore-scripts to verify it before release.",
  });
  const repair = "Run npm install in the plugin repository and commit the lockfile at its root.";
  if (file.missing) return report(path, repair);
  if (!Object.hasOwn(file, "bytes")) return file;
  const version = file.bytes?.lockfileVersion;
  return Number.isSafeInteger(version) && version > 0 ? null : report(path, repair);
}

/** One dataset's example feed at the commit, or a report of what to repair. */
async function readSample(input, manifest, dataset, schema) {
  const path = `samples/${dataset.key}.json`;
  const file = await readFile(input, path, { limit: MAX_DATASET_BYTES, raw: true });
  if (file.missing)
    return report(path, "Add a valid example feed. If your build creates it, Boardwalk will check the built copy.");
  if (!file.bytes) return file;
  let feed;
  try {
    feed = readPluginFeed(file.bytes, manifest);
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    return report(path, error.message);
  }
  if (feed.dataset !== dataset.key) return report(path, `Set the dataset field to ${dataset.key}.`);
  if (schema) {
    const validate = schemaValidator(schema);
    if (!validate(feed.data)) {
      const error = validate.errors[0];
      return report(path, `Fix data${error.instancePath}: ${error.message}.`);
    }
  }
  return { feed };
}

async function readPluginSource(input, { checkBuildFiles = false } = {}) {
  if (!/^[a-f0-9]{40}$/.test(input.commit)) throw new PluginError("Choose a release or use a full GitHub commit SHA.");
  const { manifest, ...manifestProblem } = await readManifest(input);
  const datasets = manifest?.datasets ?? [];
  const sourceProblems = [];
  const schemas = {};
  let icon = null;

  // A full report waits for all files. The install reader stops at its first refusal.
  const keepSource = (result) => {
    if (!checkBuildFiles)
      throw new PluginError(result.legacyMessage ?? `Could not use ${result.path}. ${result.repair}`, result.status);
    sourceProblems.push(result);
  };
  if (!manifest) keepSource(manifestProblem);
  const schemaResults = checkBuildFiles
    ? await Promise.all(datasets.map((dataset) => readSchema(input, dataset.schema)))
    : null;
  for (const [index, dataset] of datasets.entries()) {
    const result = schemaResults?.[index] ?? (await readSchema(input, dataset.schema));
    if (result.pinned) schemas[dataset.key] = result.pinned;
    else keepSource(result);
  }
  if (manifest?.icon) {
    const result = await readIcon(input, manifest.icon);
    if (result.icon) icon = result.icon;
    else keepSource(result);
  }
  const buildProblems = checkBuildFiles
    ? (
        await Promise.all([
          checkPackage(input),
          checkLockfile(input),
          ...datasets.map((dataset) => readSample(input, manifest, dataset, schemas[dataset.key])),
        ])
      ).filter((result) => result && !result.feed)
    : [];

  return { source: sourceProblems.length ? null : { manifest, schemas, icon }, sourceProblems, buildProblems };
}

module.exports = { readPluginSource, readSample };
