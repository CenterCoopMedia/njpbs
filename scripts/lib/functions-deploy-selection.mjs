import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fingerprintFunctionGraph } from "./cms-component-receipt.mjs";
import { functionsPaths } from "./cms-release-paths.mjs";
import { PRIVATE_INPUTS } from "./functions-configuration.mjs";

/**
 * Which Functions a CMS release deploys (scripts/deploy-cms.mjs), and which live Functions run older code
 * (scripts/check-release-drift.mjs).
 *
 * Each live Function carries the commit that deployed it in CMS_ADMIN_BUILD_REVISION. Its code is current
 * when its module closure in the function graph (fingerprintFunctionGraph) has the same fingerprint at that commit
 * and at the source; of functions/index.js, the fingerprint holds the startup code and the Function's own
 * registration line. Every Function deploys when the graph cannot be built; when the inputs shared by all Functions
 * (startup modules, the Functions lockfile, the contract compiler, build configuration, that startup code) or a
 * Functions file that no export reaches differ; when a deploy entry changed since that commit; or when
 * CMS_FUNCTIONS_RENDER_INPUTS differs from the live one. That variable is the hash of the deployment input values,
 * because the graph renders old and new source with today's values. Another changed runtime variable reaches the
 * Functions that name it (parametersOfEvery has the exceptions), and the two per-commit stamps the Functions whose
 * closure reads them.
 */

const run = promisify(execFile);
const SHA = /^[0-9a-f]{40}$/;
export const STAMP_KEYS = Object.freeze(["CMS_ADMIN_BUILD_REVISION", "CMS_PREVIEW_RENDERER_SHA"]);
// The scripts that write Functions files at deploy time are outside the graph's shared inputs. The selection code is
// not here: each release compares both commits with its own version, so a corrected rule also finds what an older one
// left out.
export const DEPLOY_ALL_PATHS = Object.freeze([
  "functions/lib/cloud-publication-wake-deployment.js",
  "scripts/prepare-cloud-publication-wake.mjs",
  "scripts/configure-cms-functions.mjs",
  "scripts/resolve-media-purge.sh",
  "scripts/resolve-cost-ledger-pulls.sh",
]);

const shortName = (fn) => fn.name.split("/").at(-1);
const vars = (fn) => fn?.serviceConfig?.environmentVariables ?? {};

export function gitSelectionSource({ cwd, env = process.env } = {}) {
  return {
    graphAt: (sha) => fingerprintFunctionGraph(sha, { cwd, env, includeRuntimeInputs: true }),
    async changedSince(sha, head) {
      const { stdout } = await run("git", ["diff", "--name-only", sha, head, "--", ...DEPLOY_ALL_PATHS], { cwd });
      return stdout.split("\n").filter(Boolean);
    },
    // Such a commit moves CMS_PREVIEW_RENDERER_SHA (deploy-cms.mjs).
    async functionsChanged(sha, head) {
      return Boolean((await run("git", ["diff", "--name-only", sha, head, "--", ...functionsPaths], { cwd })).stdout);
    },
  };
}

/**
 * The parameters of `keys` whose new value every Function must get: a private one, whose live values the release and
 * the drift check compare on every Function, and one that no Function names, because its reader is then unknown.
 * Another parameter goes to the Functions that name it; the rest keep the old value, which they cannot read.
 */
export function parametersOfEvery(keys, readers) {
  return keys.filter((key) => PRIVATE_INPUTS.includes(key) || !readers?.[key]?.length);
}

const differs = (before, after) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => before[key] !== after[key]);
// The runtime parameters that are new, or whose fixed value or default changed. No Function reads a removed one.
const changedSettings = (old, now) =>
  differs(old.parameterDefaults, now.parameterDefaults).filter((key) => key in now.parameterDefaults);

/**
 * The names among `live` ([{ name, revision }]) whose code differs from the source at `head`.
 * Returns { all: reason } when every Function must count as changed, else { all: null, changed: { name: [reasons] }, graph }.
 */
export async function closureChanges({ head, live, graphAt, changedSince }) {
  const current = await graphAt(head);
  if (!current?.graph) return { all: "function_graph_unavailable" };
  const changed = {},
    prior = new Map();
  for (const { name, revision } of live) {
    if (!SHA.test(revision ?? "")) {
      changed[name] = ["no_revision"];
      continue;
    }
    if (!prior.has(revision))
      prior.set(
        revision,
        (async () => {
          const at = await graphAt(revision);
          if (!at?.graph) return { graph: null };
          // A module that export closures reach counts in their fingerprints, so only the rest is shared.
          if (at.deploySharedFingerprint !== current.deploySharedFingerprint) return { all: "shared_inputs_changed" };
          if ((await changedSince(revision, head)).length) return { all: "deploy_entry_changed" };
          const settings = changedSettings(at, current);
          return parametersOfEvery(settings, current.parameterReaders).length
            ? { all: "runtime_config_changed" }
            : { graph: at, settings };
        })(),
      );
    const at = await prior.get(revision);
    if (at.all) return { all: at.all };
    const now = current.deployFingerprints[name];
    if (!at.graph) changed[name] = ["revision_graph_unavailable"];
    else {
      const why = at.settings
        .filter((key) => current.parameterReaders[key].includes(name))
        .map((key) => `runtime_parameter:${key}`);
      if (!now || now !== at.graph.deployFingerprints[name]) why.unshift("source_closure_changed");
      if (why.length) changed[name] = why;
    }
  }
  return { all: null, changed, graph: current };
}

/**
 * - names: the exports of this commit; live: Cloud Functions v2 rows of this codebase and region
 * - expected: the runtime variables this deploy sets (functions/.env files), stamps included; managed: every parameter
 *   name the configuration table defines, so a removed one counts as changed
 * - secretChanges: { name: [reasons] } from boundSecretVersionChanges, or null when unread
 * Returns { all: reason|null, targets, reasons: { name: [reasons] } }.
 */
export async function selectFunctionDeploy({
  head,
  names,
  live,
  expected,
  managed = [],
  secretChanges,
  graphAt,
  changedSince,
}) {
  const sorted = [...names].sort();
  const all = (reason) => ({
    all: reason,
    targets: sorted,
    reasons: Object.fromEntries(sorted.map((name) => [name, [reason]])),
  });
  const byName = new Map(live.map((fn) => [shortName(fn), fn]));
  const present = sorted.filter((name) => byName.get(name)?.state === "ACTIVE").map((name) => byName.get(name));
  // A managed parameter that left the environment must leave the live Functions too.
  const config = [...new Set([...Object.keys(expected), ...managed])].filter((key) => !STAMP_KEYS.includes(key));
  const differ = new Set(present.flatMap((fn) => config.filter((key) => vars(fn)[key] !== expected[key])));
  if (differ.has("CMS_FUNCTIONS_RENDER_INPUTS")) return all("render_inputs_changed");
  if (!secretChanges) return all("secret_versions_unread");
  const closure = await closureChanges({
    head,
    graphAt,
    changedSince,
    live: present.map((fn) => ({ name: shortName(fn), revision: vars(fn).CMS_ADMIN_BUILD_REVISION })),
  });
  if (closure.all) return all(closure.all);
  const { reads, rendererReaders, parameterReaders } = closure.graph;
  if (parametersOfEvery([...differ], parameterReaders).length) return all("runtime_config_changed");
  const reasons = {};
  for (const name of sorted) {
    const fn = byName.get(name);
    const why = !fn
      ? ["not_live"]
      : fn.state !== "ACTIVE"
        ? ["not_active"]
        : [
            ...new Set([
              ...(closure.changed[name] ?? []),
              ...(secretChanges[name] ?? []),
              ...[...differ]
                .filter((key) => parameterReaders[key].includes(name) && vars(fn)[key] !== expected[key])
                .map((key) => `runtime_parameter:${key}`),
            ]),
          ];
    // The renderer pin moves only with Functions source, and preview.js pairs with it.
    if (
      fn &&
      rendererReaders.includes(name) &&
      vars(fn).CMS_PREVIEW_RENDERER_SHA !== expected.CMS_PREVIEW_RENDERER_SHA
    ) {
      why.push("runtime_parameter:CMS_PREVIEW_RENDERER_SHA");
    }
    reasons[name] = why;
  }
  // A Function that reports the deploy commit (admin-status-revision.js) names the commit of the Functions that
  // changed, so it carries the new one when any Function deploys.
  if (sorted.some((name) => reasons[name].length)) {
    for (const name of sorted) {
      if (
        !reasons[name].length &&
        reads[name]?.keys.includes("CMS_ADMIN_BUILD_REVISION") &&
        vars(byName.get(name)).CMS_ADMIN_BUILD_REVISION !== expected.CMS_ADMIN_BUILD_REVISION
      ) {
        reasons[name].push("runtime_parameter:CMS_ADMIN_BUILD_REVISION");
      }
    }
  }
  for (const name of sorted) if (!reasons[name].length) reasons[name] = ["unchanged"];
  return { all: null, targets: sorted.filter((name) => reasons[name][0] !== "unchanged"), reasons };
}

// A whole deploy for one of these says the selection could not run, not that every Function changed.
export const FALLBACK_REASONS = Object.freeze([
  "function_graph_unavailable",
  "secret_versions_unread",
  "selection_unavailable",
]);

export function requireFunctionTargets(selection) {
  if (FALLBACK_REASONS.includes(selection.all)) throw new Error(`Cannot plan Functions deployment: ${selection.all}`);
  return selection.targets;
}

// A repeat of the firebase step finds what an earlier attempt deployed unchanged; the record keeps every attempt.
export function mergeSelections(earlier, next) {
  if (!earlier) return next;
  const reasons = { ...next.reasons };
  for (const name of earlier.targets)
    reasons[name] = [
      ...new Set([...(earlier.reasons[name] ?? []), ...(next.targets.includes(name) ? reasons[name] : [])]),
    ];
  return { all: earlier.all ?? next.all, targets: [...new Set([...earlier.targets, ...next.targets])].sort(), reasons };
}

// The record line that jawn-ops release run reads into the release record (njpbs-release-functions-deploy).
export function selectionRecord({ all, targets, reasons }, total, buildMinutes = null) {
  const counts = {};
  for (const name of targets) for (const reason of reasons[name]) counts[reason] = (counts[reason] ?? 0) + 1;
  // Any attempt that fell back counts, also after a merge with an earlier attempt that did not.
  const fallback = [all, ...Object.keys(counts)].some((reason) => FALLBACK_REASONS.includes(reason));
  return `FUNCTIONS_DEPLOY_RECORD ${JSON.stringify({
    deployed: targets.length,
    total,
    all: all ?? null,
    fallback,
    reasons: counts,
    buildMinutes,
  })}`;
}

// One line per reason, for the log and the release record.
export function describeSelection({ all, targets, reasons }, total) {
  if (all) return `Functions to deploy: all ${total} (${all})`;
  const by = new Map();
  for (const name of targets) for (const reason of reasons[name]) by.set(reason, [...(by.get(reason) ?? []), name]);
  return [
    `Functions to deploy: ${targets.length} of ${total}`,
    ...[...by].map(([reason, list]) => `  ${reason}: ${list.join(", ")}`),
  ].join("\n");
}

/**
 * What a release of `head` over `base` updates, from the two commits alone: the names, or the reason for all, and the
 * files that cause it with the number of Functions that each one reaches. Of the runtime parameters it knows only a new
 * one and a new default, not the values and secrets of the environment. Returns null when a graph cannot be built.
 */
export async function plannedUpdates({ base, head, graphAt, changedSince, functionsChanged }) {
  const [old, now] = await Promise.all([graphAt(base), graphAt(head)]);
  if (!old?.graph || !now?.graph) return null;
  const names = Object.keys(now.deployFingerprints);
  const live = names.filter((name) => old.deployFingerprints[name]).map((name) => ({ name, revision: base }));
  const { all, changed } = await closureChanges({ head, live, graphAt, changedSince });
  const settings = changedSettings(old, now);
  const table = (key) => `${key} in config/functions-configuration.json`;
  if (all) {
    const files =
      all === "shared_inputs_changed"
        ? differs(old.deployFiles.shared, now.deployFiles.shared)
        : all === "deploy_entry_changed"
          ? await changedSince(base, head)
          : parametersOfEvery(settings, now.parameterReaders).map(table);
    return {
      all,
      total: names.length,
      targets: names,
      causes: files.map((file) => [file, names.length]),
    };
  }
  const targets = new Set([...names.filter((name) => !old.deployFingerprints[name]), ...Object.keys(changed)]);
  const causes = settings.map((key) => [table(key), now.parameterReaders[key].length]);
  for (const file of differs(old.deployFiles.modules, now.deployFiles.modules)) {
    const count = names.filter((name) =>
      [old, now].some((graph) => graph.deployFiles.closures[name]?.includes(file)),
    ).length;
    causes.push([file, count]);
  }
  // The two stamps of selectFunctionDeploy.
  if (await functionsChanged(base, head)) for (const name of now.rendererReaders) targets.add(name);
  if (targets.size)
    for (const name of names) if (now.reads[name].keys.includes("CMS_ADMIN_BUILD_REVISION")) targets.add(name);
  return {
    all: null,
    total: names.length,
    targets: names.filter((name) => targets.has(name)),
    causes: causes.sort((a, b) => b[1] - a[1]),
  };
}
