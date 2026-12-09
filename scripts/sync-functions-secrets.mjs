// Compare each Functions secret that GitHub holds with the latest enabled version in the target's
// Secret Manager, and add a version where they differ (#1097). A rotated GitHub secret otherwise
// never reaches the Functions: releases deploy from the fleet and do not provision.
// Values stay in this process. The output names secrets and their states only.
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createReader } from "./lib/release-drift.mjs";
import { CMS_RELEASE_SECRET_NAMES, desiredSecret } from "./lib/functions-configuration.mjs";

const PROJECTS = Object.freeze({ production: "njpbs-site", development: "njpbs-site-dev" });
// Dev-only Functions secrets with a copy in the GitHub development environment. provision-config skips them.
const DEVELOPMENT_SECRETS = Object.freeze(["CMS_DEV_ACCESS_CLIENT_ID", "CMS_DEV_ACCESS_CLIENT_SECRET"]);
// The shapes the dev Access token has wherever this repository reads it (development-install-credentials.mjs).
const DEVELOPMENT_SHAPES = Object.freeze({
  CMS_DEV_ACCESS_CLIENT_ID: /^[A-Za-z0-9]+\.access$/,
  CMS_DEV_ACCESS_CLIENT_SECRET: /^[\x21-\x7e]{1,4096}$/,
});

// Every GitHub value present passes the checks provision-config applies, before the first request,
// so a truncated or malformed copy never becomes the latest version. The error names the secret only.
function checkValues(names, env) {
  for (const name of names) {
    // config-input: CMS_DEV_ACCESS_CLIENT_ID, CMS_DEV_ACCESS_CLIENT_SECRET
    const value = env[name];
    if (!value) continue;
    if (DEVELOPMENT_SHAPES[name] ? !DEVELOPMENT_SHAPES[name].test(value) : !desiredSecret(name, env, false)) {
      throw new Error(`Invalid provisioning value: ${name}`);
    }
  }
}

export function secretNames(target) {
  return target === "development"
    ? [...CMS_RELEASE_SECRET_NAMES, ...DEVELOPMENT_SECRETS]
    : [...CMS_RELEASE_SECRET_NAMES];
}

const missing = (error) => /: HTTP 404$/.test(error?.message ?? "");

const VERSION_NAME = /\/versions\/([1-9][0-9]*)$/;

async function latestMatches(google, base, name, desired) {
  let version;
  try {
    version = await google.get(`${name} latest version`, `${base}/versions/latest`);
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
  if (version?.state !== "ENABLED" || !VERSION_NAME.test(version.name ?? ""))
    throw new Error(`${name}: the latest version is not enabled`);
  return versionMatches(google, base, name, version.name, desired);
}

// A numeric version reads back at once; the latest alias may still name the one before (Secret Manager
// resource consistency), so a new version is read back by its own number.
async function versionMatches(google, base, name, versionName, desired) {
  const accessed = await google.get(`${name} value`, `${base}/versions/${VERSION_NAME.exec(versionName)[1]}:access`);
  const encoded = accessed?.payload?.data;
  if (typeof encoded !== "string") throw new Error(`${name}: the value is unreadable`);
  const current = Buffer.from(encoded, "base64");
  try {
    return current.length === desired.length && timingSafeEqual(current, desired);
  } finally {
    current.fill(0);
  }
}

export async function syncFunctionsSecrets({ env = process.env, http = fetch, log = console.log } = {}) {
  const target = env.CMS_TARGET;
  const project = Object.hasOwn(PROJECTS, target ?? "") ? PROJECTS[target] : null;
  if (!project) throw new Error("CMS_TARGET must be production or development");
  const mode = env.SECRET_SYNC_MODE;
  if (!["report", "repair"].includes(mode)) throw new Error("SECRET_SYNC_MODE must be report or repair");
  // Production secrets change only inside a release run. Outside one, production only reports.
  if (mode === "repair" && target === "production" && !/^[A-Za-z0-9_-]{8,128}$/.test(env.RELEASE_DISPATCH_ID ?? "")) {
    throw new Error("A production repair runs only inside a release");
  }
  checkValues(secretNames(target), env);
  const google = await createReader(http).google(env.FIREBASE_SERVICE_ACCOUNT);
  if (google.project !== project) throw new Error("The service account belongs to another project");
  const states = {};
  // Each state prints when it is known, so a later failure still leaves a record of each repair before it.
  const record = (name, state) => {
    states[name] = state;
    log(`${name}: ${state}`);
  };
  for (const name of secretNames(target)) {
    // config-input: CMS_BUG_REPORT_GITHUB_TOKEN, CMS_BUG_REPORT_GITHUB_WEBHOOK_SECRET, CMS_BUG_REPORT_TELEGRAM_BOT_TOKEN
    // config-input: CMS_BUG_REPORT_TELEGRAM_WEBHOOK_SECRET, CMS_EDGE_ORIGIN_SECRET, CMS_MEDIA_CACHE_PURGE_TOKEN
    // config-input: CMS_STAFF_EMAIL_API_TOKEN, CMS_VOICEOVER_R2_ACCESS_KEY_ID, CMS_VOICEOVER_R2_SECRET_ACCESS_KEY
    // config-input: CMS_DEV_ACCESS_CLIENT_ID, CMS_DEV_ACCESS_CLIENT_SECRET
    const value = env[name];
    if (!value) {
      record(name, "no GitHub value");
      continue;
    }
    const desired = Buffer.from(value, "utf8");
    const base = `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${name}`;
    try {
      if (await latestMatches(google, base, name, desired)) {
        record(name, "matches");
        continue;
      }
      if (mode === "report") {
        record(name, "differs");
        continue;
      }
      // One write, then a read-back. A lost answer is not retried: the version may exist.
      const added = await google.post(`${name} new version`, `${base}:addVersion`, {
        payload: { data: desired.toString("base64") },
      });
      if (added?.state !== "ENABLED" || !VERSION_NAME.test(added.name ?? ""))
        throw new Error(`${name}: the new version is not enabled`);
      if (!(await versionMatches(google, base, name, added.name, desired)))
        throw new Error(`${name}: the new version does not read back`);
      record(name, "repaired");
    } finally {
      desired.fill(0);
    }
  }
  if (Object.values(states).includes("repaired")) log("Deploy the Functions so that they bind the new versions.");
  return states;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const states = await syncFunctionsSecrets();
    if (Object.values(states).includes("differs")) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Functions secret sync failed");
    process.exitCode = 1;
  }
}
