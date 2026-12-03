// Compare each Functions secret that GitHub holds with the latest enabled version in the target's
// Secret Manager, and add a version where they differ (#1097). A rotated GitHub secret otherwise
// never reaches the Functions: releases deploy from the fleet and do not provision.
// Values stay in this process. The output names secrets and their states only.
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createReader } from "./lib/release-drift.mjs";
import { CMS_RELEASE_SECRET_NAMES } from "./lib/functions-configuration.mjs";

const PROJECTS = Object.freeze({ production: "njpbs-site", development: "njpbs-site-dev" });
// Dev-only Functions secrets with a copy in the GitHub development environment. provision-config skips them.
const DEVELOPMENT_SECRETS = Object.freeze(["CMS_DEV_ACCESS_CLIENT_ID", "CMS_DEV_ACCESS_CLIENT_SECRET"]);

export function secretNames(target) {
  return target === "development" ? [...CMS_RELEASE_SECRET_NAMES, ...DEVELOPMENT_SECRETS] : [...CMS_RELEASE_SECRET_NAMES];
}

const missing = error => /: HTTP 404$/.test(error?.message ?? "");

async function latestMatches(google, base, name, desired) {
  let version;
  try { version = await google.get(`${name} latest version`, `${base}/versions/latest`); }
  catch (error) { if (missing(error)) return false; throw error; }
  if (version?.state !== "ENABLED" || !/\/versions\/[1-9][0-9]*$/.test(version.name ?? "")) throw new Error(`${name}: the latest version is not enabled`);
  const accessed = await google.get(`${name} latest value`, `${base}/versions/${version.name.split("/").at(-1)}:access`);
  const encoded = accessed?.payload?.data;
  if (typeof encoded !== "string") throw new Error(`${name}: the latest value is unreadable`);
  const current = Buffer.from(encoded, "base64");
  try { return current.length === desired.length && timingSafeEqual(current, desired); }
  finally { current.fill(0); }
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
  const google = await createReader(http).google(env.FIREBASE_SERVICE_ACCOUNT);
  if (google.project !== project) throw new Error("The service account belongs to another project");
  const states = {};
  for (const name of secretNames(target)) {
    const value = env[name];
    if (!value) { states[name] = "no GitHub value"; continue; }
    const desired = Buffer.from(value, "utf8");
    const base = `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${name}`;
    try {
      if (await latestMatches(google, base, name, desired)) { states[name] = "matches"; continue; }
      if (mode === "report") { states[name] = "differs"; continue; }
      // One write, then a read-back. A lost answer is not retried: the version may exist.
      const added = await google.post(`${name} new version`, `${base}:addVersion`, { payload: { data: desired.toString("base64") } });
      if (added?.state !== "ENABLED") throw new Error(`${name}: the new version is not enabled`);
      if (!await latestMatches(google, base, name, desired)) throw new Error(`${name}: the new version does not read back`);
      states[name] = "repaired";
    } finally { desired.fill(0); }
  }
  for (const [name, state] of Object.entries(states)) log(`${name}: ${state}`);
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
