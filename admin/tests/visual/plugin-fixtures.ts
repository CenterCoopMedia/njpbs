import sharp from "sharp";
import type { Page } from "@playwright/test";

export const COMMIT = "4f1c2a9be8d07a63c15e2f90b7d4a8c6e3f21b05";
export const OLDER_COMMIT = "1a".repeat(20);
export const UPDATE_COMMIT = "2b".repeat(20);
export const REPOSITORY = "example-org/coastal-figures";
export const RELEASES = [
  { tag: "v2.0.0", name: "December release", publishedAt: "2026-12-03T14:00:00Z", prerelease: false },
  { tag: "archive/v1.0.0", name: "First release", publishedAt: "2026-11-20T14:00:00Z", prerelease: false },
];
const UPDATE = { ...RELEASES[0], tag: "v1.5.0" };
const status = (id: string, name: string, enabled: boolean, connections: object[], branding: object, iconDigest: string | null = null) => ({
  plugin: { id, name, repository: `njpbs/${id}`, enabled, version: 3, activeVersionId: `${id}-${COMMIT}`, screenAudience: "editor",
    installedAt: "2026-12-03T14:00:00Z", updatedAt: "2026-12-03T14:00:00Z" },
  activeVersion: { id: `${id}-${COMMIT}`, commit: COMMIT, manifestDigest: "9b".repeat(32), iconDigest,
    schemaDigests: { rates: "e7".repeat(32), outages: "3d".repeat(32) },
    manifest: { name, version: "1.4.0", maintainers: ["example-maintainer"], permissions: ["datasets:read", "datasets:connect", "embeds"], datasets: [
      { key: "rates", title: "Residential electricity rates", kind: "dataset-release", schema: "schemas/rates.json" },
      { key: "outages", title: "Monthly outage minutes", kind: "dataset-release", schema: "schemas/outages.json" },
    ], ...branding } },
  connections,
});
/** A made-up dataset release; an empty license keeps its public downloads closed. */
export const release = (license: string) => ({ label: "Made-up electricity price", unit: "cents_kwh", value: 18.4, period: { start: "2026-09-01", end: "2026-09-30", label: "September 2026" }, geography: { level: "state", code: "NJ", label: "New Jersey" }, adjustment: "not_applicable", points: [{ period: "2026-09-01", value: 18.4 }], chartText: "Made-up numbers.", methodNote: "Made-up data.", comparators: [], source: { publisher: "Example agency", title: "Example", url: "https://example.test/rates" }, releasedOn: "2026-10-15", verifiedOn: "2026-10-16", changeKind: "new_release", changeNote: "", reuse: { display: "allowed", exports: license ? "allowed" : "unknown", evidence: "", note: "", license } });
const feedFigures = (step: number) => ({ ...release(""),
  label: "Average residential price", unit: "cents_kwh", value: 18.4, period: { label: "December 2026", start: "2025-01-01", end: "2026-12-31" }, releasedOn: "2026-12-02",
  source: { publisher: "Example agency", title: "Monthly electricity prices", url: "https://example.org/prices" },
  points: Array.from({ length: 24 }, (_, i) => ({ period: new Date(Date.UTC(2025, i + 1, 0)).toISOString().slice(0, 10), value: Number((18.4 - (23 - i) * step / 4).toFixed(1)) })),
});
const connection = (datasetKey: string, patch: object) => ({
  pluginId: "electricity", datasetKey, config: { datasetId: "nj-electricity" }, version: 2, configRevision: 1, authorizedConfigRevision: null,
  paused: false, lastCheckAt: "2026-12-03T15:10:00Z", lastSourceSuccessAt: "2026-12-03T15:10:00Z", lastGoodAt: null,
  lastHoldReason: null, holdKind: null, feedFailure: null, pendingCommit: "8e2d".repeat(10), pendingDigest: "5c".repeat(32),
  pendingGeneratedAt: "2026-12-03T14:55:00Z", pendingPointCount: 24,
  pendingRelease: feedFigures(0.4), currentRelease: null, reviewFeeds: false, declined: null, ...patch,
});
const PLUGINS = [
  status("electricity", "NJ electricity", true, [
    connection("rates", {}),
    connection("outages", { pendingCommit: null, lastGoodAt: "2026-12-02T09:00:00Z",
      lastHoldReason: "The Boardwalk dataset has a staff draft open.", holdKind: "dataset" }),
  ], { publisher: "NJ Spotlight News", summary: "Monthly electricity prices and outages for New Jersey, with sources.",
    description: "Brings the Board of Public Utilities' monthly residential electricity rates and outage minutes into Boardwalk datasets, so charts and figures in stories stay current without hand edits.",
    features: ["Monthly residential rates by utility", "Outage minutes by county", "Source and date on every figure", "Updates only after a publisher approves the first feed"] },
  "ab".repeat(32)),
  status("data-hub", "Data Hub", false, [], { publisher: "NJ PBS data team", summary: "Figures with sources and embeds for stories.",
    description: "New Jersey figures with sources and embeds." }),
  status("tide-gauges", "Tide gauges", true, [], { summary: "Water levels from coastal gauges, every hour.", description: "Coastal water levels." }),
];

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Answers the plugin and dataset calls; `delay` holds each answer back, as a slow network does. */
export async function answerPlugins(page: Page, delay = 0) {
  const icon = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb400"/><stop offset="1" stop-color="#f06400"/></linearGradient></defs>
    <rect width="256" height="256" rx="56" fill="url(#g)"/><path d="M142 36 76 144h46l-12 76 70-112h-48z" fill="#fff"/></svg>`)).png().toBuffer();
  const state = { sourceOnly: false, updateUnavailable: false, emptyDatasets: false, intake: "none" as "none" | "requested" | "notFound" | "running" | "reviewing" | "failed" | "stopped" };
  const jobUrl = "https://github.com/example-org/boardwalk-host/actions/runs/123";
  const plugins = PLUGINS.map((item) => ({ ...item }));
  const previous: Record<string, { manifest: (typeof plugins)[number]["activeVersion"]["manifest"] }> = {};
  const iconData = { contentType: "image/png", size: 256, digest: "ab".repeat(32), data: icon.toString("base64") };
  const preview = { pluginId: "coastal-figures", repository: REPOSITORY, repositoryId: 77, commit: COMMIT, installed: false,
    manifestDigest: "9b".repeat(32), schemaDigests: { figures: "e7".repeat(32) }, icon: iconData,
    manifest: { name: "Coastal figures", version: "2.0.0", publisher: "Example newsroom", maintainers: ["example-maintainer"],
      description: "Coastal figures with sources.",
      permissions: ["datasets:read", "datasets:connect", "screens", "embeds"],
      datasets: [{ key: "figures", title: "Figures with sources", kind: "dataset-release", schema: "schemas/figures.json" }] } };
  await page.route("**/cmsPlugins", async (route) => {
    const body = route.request().postDataJSON() as { action: string; pluginId?: string; link?: string; commit?: string; digest?: string; versionId?: string };
    // Icons come last, so their tiles must already hold their size.
    await wait(body.action === "icon" ? delay * 2 : delay);
    if (body.action === "icon") return route.fulfill({ json: { success: true, icon: body.pluginId === "electricity"
      ? { contentType: "image/png", size: 256, digest: "ab".repeat(32), data: icon.toString("base64") } : null } });
    if (body.action === "checkInstall") {
      if (body.link?.endsWith("/missing-files")) {
        const error = "The schema for dataset figures is not a strict JSON Schema 2020-12 file: " +
          "The collection must contain a value, a source, an approved date, a title, an author, and a publication date.";
        return route.fulfill({ status: 409, json: { error } });
      }
      const branch = body.link?.includes("no-releases") ? "main" : null;
      const older = body.link?.endsWith("archive/v1.0.0");
      const release = branch ? null : RELEASES[older ? 1 : 0];
      const commit = older ? OLDER_COMMIT : COMMIT;
      const needsRepair = body.link?.endsWith("/repair-files");
      const buildWarning = needsRepair || body.link?.endsWith("/no-releases");
      return route.fulfill({ json: { success: true, repository: REPOSITORY,
        preview: needsRepair ? null : { ...preview, commit, manifest: { ...preview.manifest, version: older ? "1.0.0" : "2.0.0" } },
        sourceProblems: needsRepair ? [{ path: "schemas/figures.json", repair: "Add the schema or correct its path in boardwalk-plugin.json." }] : [],
        buildProblems: buildWarning ? [{ path: "package-lock.json", repair: "Run npm install and commit the lockfile at the repository root." }] : [],
        selection: { kind: branch ? "branch" : "release", branch, tag: release?.tag ?? null, release, commit },
        releases: branch ? [] : RELEASES } });
    }
    const update = { state: "available", release: UPDATE, commit: UPDATE_COMMIT };
    if (body.action === "checkUpdate") {
      if (state.updateUnavailable) return route.fulfill({ status: 409, json: { error: "This repository is not the one staff approved for the plugin." } });
      const commit = plugins.find(({ plugin }) => plugin.id === body.pluginId)?.activeVersion.commit;
      return route.fulfill({ json: { success: true, update: body.pluginId === "electricity" && commit !== UPDATE_COMMIT
        ? update : { state: "current", release: UPDATE, commit } } });
    }
    if (body.action === "reviewFeeds" || body.action === "decline") {
      const { datasetKey, reason, reviewFeeds } = body as { datasetKey?: string; reason?: string; reviewFeeds?: boolean };
      const row = plugins.findIndex(({ plugin }) => plugin.id === body.pluginId);
      plugins[row] = { ...plugins[row], connections: plugins[row].connections.map((item) =>
        (item as { datasetKey: string }).datasetKey !== datasetKey ? item : { ...item, ...(body.action === "decline"
          ? { pendingCommit: null, pendingDigest: null, pendingRelease: undefined, declined: { reason, at: "2026-12-03T16:00:00Z", byName: "Sample Publisher" } }
          : { reviewFeeds }) }) };
      return route.fulfill({ json: { success: true, connection: {} } });
    }
    if (body.action === "startUpdateBuild") {
      if (body.commit !== UPDATE_COMMIT) throw new Error("Build must use the reviewed commit.");
      state.intake = "requested";
      return route.fulfill({ json: { success: true, run: { state: "requested", url: null, request: "r1" } } });
    }
    if (body.action === "stopUpdateBuild") {
      if (body.commit !== UPDATE_COMMIT) throw new Error("Stop must name the reviewed commit.");
      state.intake = "stopped";
      return route.fulfill({ json: { success: true, run: { state: "stopped", url: null, request: "r1" } } });
    }
    if (body.action === "reviewUpdate") {
      const versionId = `electricity-${UPDATE_COMMIT}`;
      return route.fulfill({ json: { success: true, update: { ...update, versionId },
        review: { source: state.sourceOnly ? "github" : "build",
          build: { state: state.sourceOnly ? ["reviewing", "failed"].includes(state.intake) ? state.intake : "none" : "ready", reason: null },
          canStartBuild: state.sourceOnly && ["none", "notFound", "failed", "stopped"].includes(state.intake),
          canStopBuild: ["running", "notFound"].includes(state.intake),
          problems: state.intake === "failed" ? [{ path: "samples/rates.json", message: "data/value: must be <= 50" }] : [],
          run: state.intake === "running" ? { state: "running", url: jobUrl, request: "r1" } :
            state.intake === "failed" ? { state: "sent", url: jobUrl, request: "r1" } :
            state.intake === "notFound" || state.intake === "stopped" ? { state: state.intake, url: null, request: "r1" } : null, versionId,
          digest: state.sourceOnly ? null : "d4".repeat(32), baseVersion: PLUGINS[0].plugin.version,
          accessIncrease: state.sourceOnly ? [] : ["permission screens"], preview: { ...preview, installed: true,
            pluginId: "electricity", repository: "njpbs/electricity", commit: UPDATE_COMMIT,
            manifest: { ...preview.manifest, name: "NJ electricity", version: "1.5.0" } } } } });
    }
    if (body.action === "applyUpdate") {
      const installed = plugins.find(({ plugin }) => plugin.id === body.pluginId);
      if (!installed || body.versionId !== `electricity-${UPDATE_COMMIT}` || body.digest !== "d4".repeat(32)) {
        throw new Error("The update must use the reviewed build.");
      }
      previous[installed.plugin.id] = { manifest: installed.activeVersion.manifest };
      installed.plugin = { ...installed.plugin, activeVersionId: body.versionId, version: installed.plugin.version + 1 };
      installed.activeVersion = { ...installed.activeVersion, id: body.versionId, commit: UPDATE_COMMIT,
        manifest: { ...installed.activeVersion.manifest, version: "1.5.0" } };
      return route.fulfill({ json: { success: true, plugin: installed.plugin } });
    }
    if (body.action === "rollback") {
      const installed = plugins.find(({ plugin }) => plugin.id === body.pluginId);
      const back = previous[body.pluginId ?? ""];
      if (!installed || !back) throw new Error("There must be a version to return to.");
      previous[installed.plugin.id] = { manifest: installed.activeVersion.manifest };
      installed.plugin = { ...installed.plugin, activeVersionId: `electricity-${COMMIT}`, version: installed.plugin.version + 1 };
      installed.activeVersion = { ...installed.activeVersion, id: `electricity-${COMMIT}`, commit: COMMIT, manifest: back.manifest };
      return route.fulfill({ json: { success: true, plugin: installed.plugin } });
    }
    if (body.action === "install") {
      const version = body.commit === OLDER_COMMIT ? "1.0.0" : preview.manifest.version;
      const installed = status(preview.pluginId, preview.manifest.name, false, [], { ...preview.manifest, version });
      const activeVersion = { ...installed.activeVersion, id: `${preview.pluginId}-${body.commit}`, commit: body.commit ?? COMMIT };
      const plugin = { ...installed.plugin, repository: REPOSITORY, activeVersionId: activeVersion.id };
      if (plugins.some(({ plugin: row }) => row.id === plugin.id)) throw new Error("The plugin was installed twice.");
      plugins.push({ plugin, activeVersion, connections: [] });
      return route.fulfill({ json: { success: true, plugin } });
    }
    if (body.action === "enable") {
      const installed = plugins.find(({ plugin }) => plugin.id === body.pluginId);
      if (!installed) throw new Error("The plugin must be installed before it can be turned on.");
      installed.plugin = { ...installed.plugin, enabled: true, version: installed.plugin.version + 1 };
      return route.fulfill({ json: { success: true, plugin: installed.plugin } });
    }
    if (body.action === "requests") return route.fulfill({ json: { success: true, more: false, requests: [
      { id: "data-hub:staff-1", subject: "data-hub", pluginName: "Data Hub", note: "Please turn it on so we can connect the county figures for the election pages.",
        requestedByName: "Pat Publisher", requestedAt: "2026-12-03T13:00:00Z" },
      { id: "+new:staff-2", subject: null, pluginName: null, note: "A plugin for the shore tide gauges, from the state's open data repository.",
        requestedByName: "Sam Editor", requestedAt: "2026-12-03T12:00:00Z" }] } });
    if (body.action === "dismissRequest") return route.fulfill({ json: { success: true, dismissed: "data-hub:staff-1" } });
    if (body.action === "request") return route.fulfill({ json: { success: true, request: { id: "+new:staff", subject: null, pluginName: null,
      note: "A tide plugin.", requestedByName: null, requestedAt: "2026-12-03T15:00:00Z" } } });
    if (body.action === "status") return route.fulfill({ json: { success: true, ...plugins.find((item) => item.plugin.id === body.pluginId),
      previousVersion: previous[body.pluginId ?? ""] ? { version: previous[body.pluginId ?? ""].manifest.version, accessIncrease: [], losesCharts: true } : null } });
    return route.fulfill({ json: { success: true, plugins, nextCursor: null } });
  });
  await page.route("**/cmsDatasets", async (route) => { await wait(delay); return route.fulfill({ json: { success: true, nextCursor: null,
    datasets: state.emptyDatasets ? [] : [{ id: "nj-electricity", title: "New Jersey electricity" }, { id: "nj-outages", title: "New Jersey outages" }] } }); });
  return state;
}

// Every layout shift counts, those right after a click included: the target is none at all.
export const RECORD_SHIFTS = `window.__cls = 0; new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    window.__cls += entry.value;
  }
}).observe({ type: "layout-shift", buffered: true });`;
export const takeShift = async (page: Page) => page.evaluate(() => {
  const value = (window as unknown as { __cls: number }).__cls;
  (window as unknown as { __cls: number }).__cls = 0;
  return Math.round(value * 1000) / 1000;
});

export async function measureShift(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return takeShift(page);
}
