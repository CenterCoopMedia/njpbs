import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { repeatAfterProviderLimit } from "./firebase-provider-limit.mjs";
import { CALLER_REFUSED, readBackWrite } from "./provider-call.mjs";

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

export async function deployFirebase({
  project,
  config,
  dev,
  codebase,
  functions,
  rules = rulesTargets(dev),
  changed,
  answered,
  deploy,
  checkForced,
  wait,
  say = console.log,
}) {
  if (rules.length) {
    await repeating(rules.join(","));
    await readBackWrite(
      `Firebase ${rules.join(", ")}`,
      async () => ((await changed(rules)).length ? undefined : true),
      { wait },
    );
    say(`Read back the live ${rules.join(", ")}: each equals its file`);
  }
  // A run that stopped during an index build leaves equal definitions and an index that still refuses its query.
  await answered();
  for (const { names, force } of functions) {
    await repeating(functionTargets(names, codebase), names, force);
  }

  async function repeating(first, pending, force = false) {
    for (let only = first; ;) {
      if (force) await checkForced(pending);
      const { ok, log = "", error } = await deploy(firebaseDeployArgs({ project, config, only, force }));
      if (ok) return;
      const repeat = repeatAfterProviderLimit(log);
      if (!repeat) throw error;
      if (pending && repeat.left.length) {
        const names = repeat.left.map((name) =>
          name.startsWith(`${codebase}:`) ? name.slice(codebase.length + 1) : name,
        );
        if (names.some((name) => !pending.includes(name))) throw error;
        pending = pending.filter((name) => names.includes(name));
        only = functionTargets(pending, codebase);
      }
      say(`${repeat.error}\nWaiting 60 s for the provider's minute, then deploying ${only}`);
      await wait(60_000);
    }
  }
}
