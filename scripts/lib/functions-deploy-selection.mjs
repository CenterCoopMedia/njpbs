import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { fingerprintFunctionGraph } from "./cms-component-receipt.mjs";

/**
 * Which Functions a CMS release deploys (scripts/deploy-cms.mjs), and which live Functions run older code
 * (scripts/check-release-drift.mjs).
 *
 * Each live Function carries the commit that deployed it in CMS_ADMIN_BUILD_REVISION. Its code is current
 * when its module closure in the function graph (fingerprintFunctionGraph) has the same fingerprint at that commit
 * and at the source. Every Function deploys when the graph cannot be built; when the inputs shared by all Functions
 * (startup modules, lockfiles, build configuration, functions/index.js), the Functions configuration table, or a
 * Functions file that no export reaches differ; when a deploy entry or this selector changed since that commit; or
 * when a runtime variable differs from the live one. The two
 * per-commit stamps reach only the Functions whose closure reads them.
 */

const run = promisify(execFile);
const SHA = /^[0-9a-f]{40}$/;
export const STAMP_KEYS = Object.freeze(["CMS_ADMIN_BUILD_REVISION", "CMS_PREVIEW_RENDERER_SHA"]);
// The scripts that write Functions files at deploy time and the selection itself are outside the graph's shared
// inputs.
export const DEPLOY_ALL_PATHS = Object.freeze([
  "functions/lib/cloud-publication-wake-deployment.js",
  "scripts/prepare-cloud-publication-wake.mjs",
  "scripts/configure-cms-functions.mjs",
  "scripts/resolve-media-purge.sh",
  "scripts/resolve-cost-ledger-pulls.sh",
  "scripts/lib/functions-deploy-selection.mjs",
  "scripts/lib/cms-component-receipt.mjs",
  "scripts/lib/cms-firebase-deploy.mjs",
]);

// The hash of what the deploy changed in tracked Functions files (the rendered deployment inputs). The graph renders
// old and new source with today's inputs, so every Function carries this hash as CMS_FUNCTIONS_RENDER_INPUTS and a
// changed one deploys them all. Only the file names and the changed lines count, so a source edit elsewhere in a
// rendered file leaves it as it was. The .env files are runtime variables, compared on their own.
export async function renderedFunctionsFingerprint(cwd) {
  const { stdout } = await run(
    "git",
    ["diff", "--unified=0", "--no-color", "--text", "HEAD", "--", "functions", ":(exclude)functions/.env.*"],
    { cwd, maxBuffer: 64 * 1024 * 1024 },
  );
  return createHash("sha256")
    .update(
      stdout
        .split("\n")
        .filter((line) => /^[-+]/.test(line))
        .join("\n"),
    )
    .digest("hex");
}

const shortName = (fn) => fn.name.split("/").at(-1);
const vars = (fn) => fn?.serviceConfig?.environmentVariables ?? {};

export function gitSelectionSource({ cwd, env = process.env } = {}) {
  return {
    graphAt: (sha) => fingerprintFunctionGraph(sha, { cwd, env, includeRuntimeInputs: true }),
    async changedSince(sha, head) {
      try {
        await run("git", ["diff", "--quiet", sha, head, "--", ...DEPLOY_ALL_PATHS], { cwd });
        return false;
      } catch (error) {
        if (error.code === 1) return true;
        throw error;
      }
    },
  };
}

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
          if (at.configurationContract !== current.configurationContract) return { all: "configuration_table_changed" };
          return (await changedSince(revision, head)) ? { all: "deploy_entry_changed" } : { graph: at.graph };
        })(),
      );
    const at = await prior.get(revision);
    if (at.all) return { all: at.all };
    const now = current.graph.exports[name]?.fingerprint;
    if (!at.graph) changed[name] = ["revision_graph_unavailable"];
    else if (!now || now !== at.graph.exports[name]?.fingerprint) changed[name] = ["source_closure_changed"];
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
  if (differ.size)
    return all(
      [...differ].every((key) => key === "CMS_FUNCTIONS_RENDER_INPUTS")
        ? "render_inputs_changed"
        : "runtime_config_changed",
    );
  if (!secretChanges) return all("secret_versions_unread");
  const closure = await closureChanges({
    head,
    graphAt,
    changedSince,
    live: present.map((fn) => ({ name: shortName(fn), revision: vars(fn).CMS_ADMIN_BUILD_REVISION })),
  });
  if (closure.all) return all(closure.all);
  const { reads, rendererReaders } = closure.graph;
  const reasons = {};
  for (const name of sorted) {
    const fn = byName.get(name);
    const why = !fn
      ? ["not_live"]
      : fn.state !== "ACTIVE"
        ? ["not_active"]
        : [...(closure.changed[name] ?? []), ...(secretChanges[name] ?? [])];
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
