import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { stripVTControlCharacters } from "node:util";
import { repeatAfterProviderLimit } from "./firebase-provider-limit.mjs";
import { CALLER_REFUSED, readBackWrite } from "./provider-call.mjs";

/**
 * The Firebase part of a CMS release: rules and indexes, then Functions.
 *
 * `rules` names the rules parts to deploy; deploy-cms.mjs leaves out each one whose file equals the live release.
 * `changed(parts)` answers the parts whose live release differs from the file; the deploy completes the rules
 * only when it reads each one back equal (readBackWrite).
 * `answered()` (indexesAnswer) resolves when Firestore answers a query on each index of the file. It runs on each
 * release: a run that stopped during a build leaves equal definitions and an index that still refuses its query.
 *
 * With `selected` (names), only those Functions deploy, each by name; an empty list deploys none.
 * Without it, Functions deploy as the whole codebase first. Firebase skips them only when no file of the
 * codebase, parameter or secret changed; any change updates every Function. Firebase retries
 * each "Quota Exceeded" answer itself; the repeat below covers what it still reports as failed.
 * When a live Function that the source no longer exports is in the project, Firebase
 * asks before it deletes it and, without a terminal, stops before any change. The
 * release then names each export: Firebase considers only those, deploys every one
 * of them, and leaves the other live Functions in place. The functions-retirement step
 * of deploy-cms.mjs deletes those afterwards.
 * The whole-codebase deploy never uses --force: it would delete live indexes and Functions that the source
 * does not name. A Function that newly gets a failure policy (retry: true) makes Firebase ask first, and without
 * a terminal it stops before any change ("Pass the --force option to deploy functions with a failure policy").
 * The release then deploys exactly the exports that Firebase names, by name with --force, and repeats the step.
 * Firebase narrows a named deploy's live Functions to those it names (firebase-tools 15.36.0
 * lib/deploy/functions/release/planner.js, createDeploymentPlan: haveBackend keeps only wanted or filtered
 * endpoints), so --force there can delete only a live endpoint of a named Function that the source does not
 * deploy, for example in another region. Each name must be an export, and `checkForced(names)` (the inventory
 * check, assertNoFunctionDeletions) must pass before each forced attempt.
 *
 * `deploy(args)` runs one `npx --no-install <args>` and returns { ok, log, error }.
 */
export function firebaseDeployArgs({ project, config, only, force = false }) {
  return [
    "firebase",
    "deploy",
    "--project",
    project,
    "--config",
    config,
    "--only",
    only,
    ...(force ? ["--force"] : []),
    "--non-interactive",
  ];
}

// Every rules part of a target; `rules` names the ones a deploy sends (deploy-cms.mjs leaves out the live ones).
export function rulesTargets(dev) {
  return dev ? ["firestore:rules", "firestore:indexes"] : ["firestore:rules", "firestore:indexes", "storage"];
}

/**
 * The source of the live Firestore or Storage rules release, or null when there is none.
 * get(label, url) reads one Firebase Rules API answer as JSON.
 */
export async function liveRulesSource(get, projectId, kind) {
  const releases =
    (await get("rules releases", `https://firebaserules.googleapis.com/v1/projects/${projectId}/releases?pageSize=100`))
      .releases ?? [];
  const found = releases.find((item) =>
    kind === "firestore"
      ? item.name.endsWith("/releases/cloud.firestore")
      : /\/releases\/firebase\.storage\//.test(item.name),
  );
  if (!found) return null;
  return (
    (await get("ruleset", `https://firebaserules.googleapis.com/v1/${found.rulesetName}`)).source?.files?.[0]
      ?.content ?? ""
  );
}

// The rules parts whose file (named in the Firebase `config` file) differs from the live release. A failed read
// throws, so a readback reaches the provider-call retry and its permanent faults; before a deploy, `unreadIsChanged`
// counts it as a difference instead. Live indexes and field overrides the file no longer names do not count, before
// or after a deploy: a deploy without --force keeps them, so counting them would deploy the indexes at every release
// (#1240). `client` is a google-auth-library client.
export async function changedRules({ client, project, config, parts, unreadIsChanged = false, log = console.log }) {
  const { firestore, storage } = JSON.parse(readFileSync(config, "utf8"));
  const get = async (label, url) => (await client.request({ url })).data;
  const unchanged = {
    "firestore:rules": async () =>
      (await liveRulesSource(get, project, "firestore")) === readFileSync(firestore.rules, "utf8"),
    storage: async () => (await liveRulesSource(get, project, "storage")) === readFileSync(storage.rules, "utf8"),
    "firestore:indexes": async () => {
      const database = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)`;
      const read = async (path) => (await client.request({ url: `${database}${path}` })).data;
      return indexesUnchanged({
        file: JSON.parse(readFileSync(firestore.indexes, "utf8")),
        ...(await readIndexInventory(read)),
        edition: (await read("")).databaseEdition ?? "STANDARD",
        retained: true,
      });
    },
  };
  const changed = [];
  for (const part of parts) {
    const read = unreadIsChanged
      ? unchanged[part]().catch((error) => {
          log(`${part} not compared: ${String(error.message).slice(0, 200)}`);
          return false;
        })
      : unchanged[part]();
    if (!(await read)) changed.push(part);
  }
  return changed;
}

// The days the release keeps Functions build images (firebase functions:artifacts:setpolicy --days).
export const CLEANUP_POLICY_DAYS = 7;

// True when the Functions artifact repository has the release's cleanup policy, undefined while it does not.
export async function cleanupPolicySet(client, project) {
  const { GCF_REPO_ID, hasSameCleanupPolicy } = createRequire(import.meta.url)(
    "firebase-tools/lib/functions/artifacts",
  );
  return (
    hasSameCleanupPolicy(
      (
        await client.request({
          url: `https://artifactregistry.googleapis.com/v1/projects/${project}/locations/us-central1/repositories/${GCF_REPO_ID}`,
        })
      ).data,
      CLEANUP_POLICY_DAYS,
    ) || undefined
  );
}

// Whether the live indexes and field overrides already equal the indexes file by the rules `firebase deploy` applies.
// With `retained`, live entries the file no longer names may stay: a deploy without --force keeps them
// itself (firebase-tools FirestoreApi): nothing to create, update or delete. `indexes` and `fields` are what the
// Firestore Admin API lists, read as the CLI reads them.
export function indexesUnchanged({ file, indexes, fields, edition = "STANDARD", retained = false }) {
  const require = createRequire(import.meta.url);
  const { FirestoreApi } = require("firebase-tools/lib/firestore/api.js");
  const { parseFieldName } = require("firebase-tools/lib/firestore/util.js");
  const api = new FirestoreApi();
  const spec = api.upgradeOldSpec({ indexes: file.indexes ?? [], fieldOverrides: file.fieldOverrides ?? [] });
  api.validateSpec(spec);
  const named = (field, row) => {
    const name = parseFieldName(field.name);
    return name.collectionGroupId === row.collectionGroup && name.fieldPath === row.fieldPath;
  };
  const deployed =
    spec.indexes.every((row) => indexes.some((index) => api.indexMatchesSpec(index, row, edition))) &&
    spec.fieldOverrides.every((row) => fields.some((field) => api.fieldMatchesSpec(field, row)));
  return (
    deployed &&
    (retained ||
      (indexes.every((index) => spec.indexes.some((row) => api.indexMatchesSpec(index, row, edition))) &&
        fields.every((field) => spec.fieldOverrides.some((row) => named(field, row)))))
  );
}

// Every live index and field override, as the Firestore Admin API lists them across pages. `read(path)` answers one
// response of the database path.
export async function readIndexInventory(read) {
  const all = async (path, key) => {
    const rows = [];
    for (let page = ""; page !== undefined;) {
      const answer = await read(
        `${path}${page ? `${path.includes("?") ? "&" : "?"}pageToken=${encodeURIComponent(page)}` : ""}`,
      );
      rows.push(...(answer[key] ?? []));
      page = answer.nextPageToken || undefined;
    }
    return rows;
  };
  const overrides = encodeURIComponent("indexConfig.usesAncestorConfig=false OR ttlConfig:*");
  return {
    indexes: await all("/collectionGroups/-/indexes", "indexes"),
    fields: (await all(`/collectionGroups/-/fields?filter=${overrides}`, "fields")).filter(
      (field) => !field.name.includes("__default__"),
    ),
  };
}

const indexName = ({ collectionGroup, queryScope = "COLLECTION", fields }) =>
  `${collectionGroup} (${fields.map(({ fieldPath, order, arrayConfig }) => `${fieldPath} ${order ?? arrayConfig}`).join(", ")}) ${queryScope}`;

/**
 * A query for this index. Firestore uses an index with an array field only when each field before the array field
 * is an equality filter; the fields after it are the sort order. An index without an array field is a sort order.
 */
export function indexQuery({ collectionGroup, queryScope = "COLLECTION", fields }) {
  const sortFrom = fields.findIndex(({ arrayConfig }) => arrayConfig) + 1;
  const sorted = fields.slice(sortFrom);
  if (sorted.some(({ order }) => !order)) throw new Error("unsupported index fields");
  const filters = fields.slice(0, sortFrom).map(({ fieldPath, arrayConfig }) => ({
    fieldFilter: {
      field: { fieldPath },
      op: arrayConfig ? "ARRAY_CONTAINS" : "EQUAL",
      value: { stringValue: "__index_readiness__" },
    },
  }));
  return {
    from: [{ collectionId: collectionGroup, allDescendants: queryScope === "COLLECTION_GROUP" }],
    select: { fields: [{ fieldPath: "__name__" }] },
    ...(filters.length && { where: { compositeFilter: { op: "AND", filters } } }),
    orderBy: sorted.map(({ fieldPath, order }) => ({ field: { fieldPath }, direction: order })),
    limit: 1,
  };
}

/**
 * Resolves when Firestore answers a query on each index of the Firebase `config`. The Admin API can list an index
 * as ready while Firestore still refuses its queries. The queries run together, and only the refused ones run again.
 * A refusal other than "currently building" throws with the name of the index.
 */
export async function indexesAnswer({ client, project, config, wait, say = console.log }) {
  const { firestore } = JSON.parse(readFileSync(config, "utf8"));
  const { indexes } = JSON.parse(readFileSync(firestore.indexes, "utf8"));
  const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`;
  const building = async (index) => {
    let fault, rows;
    try {
      rows = (await client.request({ url, method: "POST", data: { structuredQuery: indexQuery(index) } })).data;
    } catch (error) {
      fault = error;
      rows = error.response?.data;
    }
    const answers = [rows].flat();
    const refusal = answers.find((row) => row?.error)?.error.message;
    if (/index is currently building/i.test(refusal)) return true;
    if (!fault && !refusal && answers.some((row) => row?.readTime)) return false;
    fault ??= Object.assign(new Error("no query result"), { code: CALLER_REFUSED });
    fault.message = `The Firestore index ${indexName(index)} did not answer its query: ${refusal ?? fault.message}`;
    throw fault;
  };
  let pending = indexes;
  await readBackWrite(
    "Firestore index queries",
    async () => {
      const refused = await Promise.all(pending.map(building));
      const left = pending.filter((_, at) => refused[at]);
      if (left.length && (left.length < pending.length || pending === indexes))
        say(`Firestore still builds ${left.length} of ${indexes.length} indexes: ${left.map(indexName).join("; ")}`);
      pending = left;
      return left.length ? undefined : true;
    },
    { wait },
  );
  say(`Firestore answered a query on each of ${indexes.length} indexes`);
}

export function functionTargets(names, codebase) {
  if (!names.length) throw new Error("The source exports no Function");
  return names
    .map((name) => (codebase === "default" ? `functions:${name}` : `functions:${codebase}:${name}`))
    .join(",");
}

const askedToDelete =
  /found in your project but do not exist in your local source code:((?:\r?\n[ \t]+\S+\([\w-]+\))+)/;

// The Functions Firebase stops for because they newly get a failure policy (firebase-tools prompts.js
// promptForFailurePolicies), by export name; null when the log does not show that refusal.
export function newlyRetried(log) {
  const text = stripVTControlCharacters(log);
  if (!text.includes("Pass the --force option to deploy functions with a failure policy")) return null;
  const labels = text.match(
    /will newly be retried in case of failure:\s+((?:[\w-]+:)?\w+\([\w-]+\)(?:,\s*(?:[\w-]+:)?\w+\([\w-]+\))*)/,
  )?.[1];
  if (!labels) throw new Error("Firebase asks for --force for a failure policy but names no Function");
  return [...labels.matchAll(/(?:[\w-]+:)?(\w+)\([\w-]+\)/g)].map((match) => match[1]);
}

export async function deployFirebase({
  project,
  config,
  dev,
  codebase,
  exported,
  selected = null,
  rules = rulesTargets(dev),
  changed,
  answered,
  deploy,
  checkForced,
  wait,
  say = console.log,
}) {
  const forced = new Set();
  if (rules.length) {
    await repeating(rules.join(","));
    await readBackWrite(
      `Firebase ${rules.join(", ")}`,
      async () => ((await changed(rules)).length ? undefined : true),
      { wait },
    );
    say(`Read back the live ${rules.join(", ")}: each equals its file`);
  }
  await answered();
  // A selection (functions-deploy-selection.mjs) deploys by name, so Firebase considers only those Functions.
  if (selected) {
    if (selected.length) await repeating(functionTargets(selected, codebase));
    return;
  }
  const kept = await repeating("functions", true);
  if (kept.length) {
    say(
      `Live Functions that the source does not export: ${kept.join(", ")}. They stay; each export is deployed by name.`,
    );
    await repeating(functionTargets(exported, codebase));
  }

  async function repeating(first, whole = false, force = false) {
    // The provider's next answer decides progress. The release operator can
    // stop the run if the limit persists (#1211).
    for (let only = first; ;) {
      if (force) await checkForced(only.split(",").map((target) => target.split(":").at(-1)));
      const { ok, log = "", error } = await deploy(firebaseDeployArgs({ project, config, only, force }));
      if (ok) return [];
      const kept = [
        ...(stripVTControlCharacters(log).match(askedToDelete)?.[1] ?? "").matchAll(/(\S+)\([\w-]+\)/g),
      ].map((match) => match[1]);
      // Firebase asks after a whole deploy planned its changes and before it makes any.
      if (whole && only === first && kept.length) return kept;
      // Firebase stops for a new failure policy while it prepares, before any change.
      const retried = newlyRetried(log);
      if (retried) {
        const unknown = retried.filter((name) => !exported.includes(name) || forced.has(name));
        if (unknown.length) {
          throw new Error(
            `Firebase asks for --force for ${unknown.join(", ")}, which the source does not export or which was already deployed with it`,
          );
        }
        retried.forEach((name) => forced.add(name));
        say(`New failure policy on ${retried.join(", ")}: deploying them by name with --force, then ${only} again`);
        await repeating(functionTargets(retried, codebase), false, true);
        continue;
      }
      const repeat = repeatAfterProviderLimit(log, only);
      if (!repeat) throw error;
      ({ only } = repeat);
      say(
        `${repeat.error}\nWaiting 60 s for the provider's minute, then deploying ${repeat.left.length ? repeat.left.join(", ") : "everything again"}`,
      );
      await wait(60_000);
    }
  }
}
