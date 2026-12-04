import sharp from "sharp";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";

// The plugin library (docs/cms/plugins.md, build-order item 5) in the real shell: cards with an
// icon or a monogram tile, and a detail view with branding, version and data connections.
const COMMIT = "4f1c2a9be8d07a63c15e2f90b7d4a8c6e3f21b05";
const OLDER_COMMIT = "1a".repeat(20);
const UPDATE_COMMIT = "2b".repeat(20);
const REPOSITORY = "example-org/coastal-figures";
const RELEASES = [
  { tag: "v2.0.0", name: "December release", publishedAt: "2026-12-03T14:00:00Z", prerelease: false },
  { tag: "archive/v1.0.0", name: "First release", publishedAt: "2026-11-20T14:00:00Z", prerelease: false },
];
const UPDATE = { ...RELEASES[0], tag: "v1.5.0" };
const status = (id: string, name: string, enabled: boolean, connections: object[], branding: object, iconDigest: string | null = null) => ({
  plugin: { id, name, repository: `njpbs/${id}`, enabled, version: 3, activeVersionId: `${id}-${COMMIT}`, screenAudience: "editor",
    installedAt: "2026-12-03T14:00:00Z", updatedAt: "2026-12-03T14:00:00Z" },
  activeVersion: { id: `${id}-${COMMIT}`, commit: COMMIT, manifestDigest: "9b".repeat(32), iconDigest,
    schemaDigests: { rates: "e7".repeat(32), outages: "3d".repeat(32) },
    manifest: { name, version: "1.4.0", permissions: ["datasets:read", "datasets:connect", "embeds"], datasets: [
      { key: "rates", title: "Residential electricity rates", kind: "dataset-release", schema: "schemas/rates.json" },
      { key: "outages", title: "Monthly outage minutes", kind: "dataset-release", schema: "schemas/outages.json" },
    ], ...branding } },
  connections,
});
const connection = (datasetKey: string, patch: object) => ({
  pluginId: "electricity", datasetKey, config: { datasetId: "nj-electricity" }, version: 2, configRevision: 1, authorizedConfigRevision: null,
  paused: false, lastCheckAt: "2026-12-03T15:10:00Z", lastSourceSuccessAt: "2026-12-03T15:10:00Z", lastGoodAt: null,
  lastHoldReason: null, holdKind: null, feedFailure: null, pendingCommit: "8e2d".repeat(10), pendingDigest: "5c".repeat(32),
  pendingGeneratedAt: "2026-12-03T14:55:00Z", pendingPointCount: 24, ...patch,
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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Answers the plugin and dataset calls; `delay` holds each answer back, as a slow network does. */
async function answer(page: Page, delay = 0) {
  const icon = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb400"/><stop offset="1" stop-color="#f06400"/></linearGradient></defs>
    <rect width="256" height="256" rx="56" fill="url(#g)"/><path d="M142 36 76 144h46l-12 76 70-112h-48z" fill="#fff"/></svg>`)).png().toBuffer();
  const state = { sourceOnly: false, updateUnavailable: false, emptyDatasets: false };
  const plugins = PLUGINS.map((item) => ({ ...item }));
  const iconData = { contentType: "image/png", size: 256, digest: "ab".repeat(32), data: icon.toString("base64") };
  const preview = { pluginId: "coastal-figures", repository: REPOSITORY, repositoryId: 77, commit: COMMIT, installed: false,
    manifestDigest: "9b".repeat(32), schemaDigests: { figures: "e7".repeat(32) }, icon: iconData,
    manifest: { name: "Coastal figures", version: "2.0.0", publisher: "Example newsroom",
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
    if (body.action === "reviewUpdate") {
      const versionId = `electricity-${UPDATE_COMMIT}`;
      return route.fulfill({ json: { success: true, update: { ...update, versionId },
        review: { source: state.sourceOnly ? "github" : "build",
          build: { state: state.sourceOnly ? "none" : "ready", reason: null }, versionId,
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
      installed.plugin = { ...installed.plugin, activeVersionId: body.versionId, version: installed.plugin.version + 1 };
      installed.activeVersion = { ...installed.activeVersion, id: body.versionId, commit: UPDATE_COMMIT,
        manifest: { ...installed.activeVersion.manifest, version: "1.5.0" } };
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
    if (body.action === "status") return route.fulfill({ json: { success: true, ...plugins.find((item) => item.plugin.id === body.pluginId) } });
    return route.fulfill({ json: { success: true, plugins, nextCursor: null } });
  });
  await page.route("**/cmsDatasets", async (route) => { await wait(delay); return route.fulfill({ json: { success: true, nextCursor: null,
    datasets: state.emptyDatasets ? [] : [{ id: "nj-electricity", title: "New Jersey electricity" }, { id: "nj-outages", title: "New Jersey outages" }] } }); });
  return state;
}

// Every layout shift counts, those right after a click included: the target is none at all.
const RECORD_SHIFTS = `window.__cls = 0; new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) window.__cls += entry.value;
}).observe({ type: "layout-shift", buffered: true });`;
const takeShift = async (page: Page) => page.evaluate(() => {
  const value = (window as unknown as { __cls: number }).__cls;
  (window as unknown as { __cls: number }).__cls = 0;
  return Math.round(value * 1000) / 1000;
});

async function measureShift(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return takeShift(page);
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`the plugin library and a plugin's detail view at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await answer(page);
    await page.goto("/gallery.html?embed=shell-plugins");
    const card = page.getByRole("link", { name: /NJ electricity/ });
    await expect(card.locator("img")).toBeVisible();
    await expect(page.getByRole("link", { name: /Data Hub/ }).getByText("DH")).toBeVisible();
    await expect(card.getByText("Held")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole("region", { name: "How plugins work" })).toBeVisible();
    // The rail scrolls: its last destination can always be reached.
    if (width >= 992) {
      const last = page.getByRole("navigation", { name: "Primary" }).getByRole("link").last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      await page.getByRole("navigation", { name: "Primary" }).evaluate((nav) => { nav.scrollTop = 0; });
    }
    await page.screenshot({ path: testInfo.outputPath(`plugins-library-${width}.png`), fullPage: true });

    await card.click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByText("Outage minutes by county")).toBeVisible();
    await expect(detail.getByText(/staff draft open\. It clears when the Boardwalk dataset/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`plugins-detail-${width}.png`), fullPage: true });

    await detail.getByRole("link", { name: "All plugins" }).click();
    await page.getByRole("button", { name: "Install a plugin" }).click();
    const install = page.getByRole("dialog", { name: "Install a plugin" });
    await install.getByLabel("GitHub link").fill(`https://github.com/${REPOSITORY}`);
    await install.getByRole("button", { name: "Review install" }).click();
    const review = page.getByRole("dialog", { name: "Install this plugin?" });
    await expect(review.getByRole("link", { name: new RegExp(COMMIT.slice(0, 8)) })).toBeVisible();
    await expect(review.getByText("Adds its own staff screens")).toBeVisible();
    await expect(review.getByLabel(/Who sees its screens/)).toHaveValue("admin");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The dialog scrolls inside the viewport, and its buttons stay in view at its foot.
    await expect(review.getByRole("button", { name: "Install" })).toBeInViewport({ ratio: 1 });
    await expect(review.getByRole("button", { name: "Back" })).toBeInViewport({ ratio: 1 });
    const box = await review.boundingBox();
    expect(box!.x).toBeGreaterThan(0);
    expect(box!.x + box!.width).toBeLessThan(width);
    await page.screenshot({ path: testInfo.outputPath(`plugins-install-${width}.png`) });
    await review.getByLabel(/Who sees its screens/).scrollIntoViewIfNeeded();
    await expect(review.getByRole("button", { name: "Install" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath(`plugins-install-end-${width}.png`) });
  });

  test(`a publisher sees connections without install or the off switch at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await answer(page);
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await expect(page.getByRole("button", { name: "Install a plugin" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Requests from staff" })).toHaveCount(0);
    await page.getByRole("button", { name: "Ask an admin for a plugin" }).click();
    const ask = page.getByRole("dialog", { name: "Ask an admin for a plugin" });
    await ask.getByLabel("What do you need?").fill("A plugin for the shore tide gauges.");
    await page.screenshot({ path: testInfo.outputPath(`plugins-ask-${width}.png`) });
    await ask.getByRole("button", { name: "Send request" }).click();
    await page.getByRole("dialog", { name: "Request sent" }).getByRole("button", { name: "Done" }).click();
    await page.getByRole("link", { name: /NJ electricity/ }).click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Turn (on|off)/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`plugins-publisher-${width}.png`), fullPage: true });
  });
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`no layout shift on the plugin library, a plugin, its dialogs and the way back at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.addInitScript(RECORD_SHIFTS);
    // Delay the app's data and icons while Vite serves the gallery modules at normal speed.
    const response = await answer(page, 1200);
    const shifts: Record<string, number> = {};
    await page.goto("/gallery.html?embed=shell-plugins");
    const card = page.getByRole("link", { name: /NJ electricity/ });
    await expect(card.locator("img")).toBeVisible({ timeout: 20_000 });
    // Staff requests come last in the library, so nothing above them moves when they arrive.
    await expect(page.getByRole("region", { name: "Requests from staff" })).toBeVisible();
    await wait(600);
    shifts.load = await takeShift(page);

    await card.click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByText("Outage minutes by county")).toBeVisible();
    await page.waitForResponse((response) => response.url().includes("cmsDatasets"));
    await expect(detail.getByText("Update available", { exact: true })).toBeVisible();
    shifts.openPlugin = await measureShift(page);

    const reviewUpdate = detail.getByRole("button", { name: "Review update" });
    const update = page.getByRole("dialog", { name: /^Update NJ electricity/ });
    response.sourceOnly = true;
    await reviewUpdate.click();
    await expect(update.getByText("Not ready to install", { exact: true })).toBeVisible();
    await expect(update.getByRole("button", { name: "Install update" })).toHaveCount(0);
    shifts.updateHold = await measureShift(page);
    await update.getByRole("button", { name: "Close" }).click();
    await measureShift(page);

    response.sourceOnly = false;
    await reviewUpdate.click();
    await expect(update.getByRole("link", { name: new RegExp(UPDATE_COMMIT.slice(0, 8)) })).toBeVisible();
    shifts.updateReview = await measureShift(page);
    await page.screenshot({ path: testInfo.outputPath(`plugins-update-${width}.png`) });
    await update.getByRole("button", { name: "Install update" }).click();
    await expect(update).toBeHidden();
    await expect(detail.getByText("1.5.0", { exact: true })).toBeVisible();
    await expect(detail.getByText("The installed version is current.", { exact: true })).toBeVisible();
    shifts.applyUpdate = await measureShift(page);

    response.updateUnavailable = true;
    await detail.getByRole("button", { name: "Check for updates" }).click();
    await expect(detail.getByText("This repository is not the one staff approved for the plugin.", { exact: true })).toBeVisible();
    shifts.updateError = await measureShift(page);
    response.updateUnavailable = false;

    await detail.getByRole("button", { name: "Approve" }).click();
    const approve = page.getByRole("dialog", { name: /Approve the waiting feed/ });
    await expect(approve).toBeVisible();
    await wait(400);
    shifts.approveDialog = await takeShift(page);
    await approve.getByRole("button", { name: "Cancel" }).click();
    await wait(400);
    await takeShift(page);

    await detail.getByRole("link", { name: "All plugins" }).click();
    await expect(card).toBeVisible();
    await wait(800);
    shifts.back = await takeShift(page);

    // A cleared request keeps its place: the badge takes the button's slot after the slow answer.
    const requests = page.getByRole("region", { name: "Requests from staff" });
    await requests.getByRole("button", { name: "Clear" }).first().click();
    await expect(requests.getByText("Cleared")).toBeVisible({ timeout: 10_000 });
    await wait(400);
    shifts.clearRequest = await takeShift(page);
    await page.evaluate(() => window.scrollTo(0, 0));

    await page.getByRole("button", { name: "Install a plugin" }).click();
    const install = page.getByRole("dialog", { name: "Install a plugin" });
    await expect(install).toBeVisible();
    await wait(400);
    shifts.installDialog = await takeShift(page);

    const input = install.getByLabel("GitHub link");
    await input.fill("https://example.org/coastal-figures");
    await install.getByRole("button", { name: "Review install" }).click();
    await expect(install.getByText(/Paste a GitHub repository link/)).toBeVisible();
    shifts.invalidLink = await measureShift(page);

    await input.fill("example-org/missing-files");
    await input.press("Enter");
    await expect(install.getByRole("status")).toContainText("The schema for dataset figures");
    shifts.installSourceError = await measureShift(page);

    await input.fill("example-org/repair-files");
    await input.press("Enter");
    const repairs = page.getByRole("dialog", { name: "Check the plugin files" });
    await expect(repairs.getByText("schemas/figures.json")).toBeVisible();
    await expect(repairs.getByText("package-lock.json")).toBeVisible();
    await expect(repairs.getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
    shifts.repositoryRepairs = await measureShift(page);
    await repairs.screenshot({ path: testInfo.outputPath(`plugins-repository-repairs-${width}.png`) });
    await repairs.getByRole("button", { name: "Back" }).click();

    await input.fill(`https://github.com/${REPOSITORY}`);
    await measureShift(page);
    await input.press("Enter");
    const review = page.getByRole("dialog", { name: "Install this plugin?" });
    await expect(review.getByRole("heading", { name: "Install this plugin?" })).toBeFocused();
    await expect(review.getByText("Adds its own staff screens")).toBeVisible({ timeout: 10_000 });
    const releases = review.getByRole("combobox", { name: /release/i });
    await expect(releases).toHaveValue(RELEASES[0].tag);
    shifts.installPreview = await measureShift(page);

    await releases.selectOption(RELEASES[1].tag);
    await expect(review.getByRole("button", { name: "Install", exact: true })).toBeDisabled();
    await expect(review.getByRole("link", { name: new RegExp(OLDER_COMMIT.slice(0, 8)) })).toBeVisible();
    shifts.switchRelease = await measureShift(page);

    await review.getByRole("button", { name: "Back" }).click();
    await input.fill("example-org/no-releases");
    await install.getByRole("button", { name: "Review install" }).click();
    await expect(review.getByText(/default branch/)).toBeVisible();
    await expect(review.getByText("package-lock.json")).toBeVisible();
    await expect(review.getByRole("button", { name: "Install", exact: true })).toBeEnabled();
    shifts.defaultBranch = await measureShift(page);

    await review.getByRole("button", { name: "Back" }).click();
    await input.fill(`https://github.com/${REPOSITORY}/releases/tag/${RELEASES[1].tag}`);
    await install.getByRole("button", { name: "Review install" }).click();
    await expect(review.getByRole("link", { name: new RegExp(OLDER_COMMIT.slice(0, 8)) })).toHaveAttribute("href", `https://github.com/${REPOSITORY}/commit/${OLDER_COMMIT}`);
    await measureShift(page);
    await review.getByRole("button", { name: "Install", exact: true }).click();
    await expect(review).toBeHidden();
    const installed = page.getByRole("article", { name: "Coastal figures" });
    await expect(installed).toBeVisible();
    shifts.install = await measureShift(page);
    await expect(installed.getByText("Off", { exact: true })).toBeVisible();
    await installed.getByRole("button", { name: "Turn on" }).click();
    const turnOn = page.getByRole("dialog", { name: "Turn on Coastal figures?" });
    await turnOn.getByRole("button", { name: "Turn on" }).click();
    await expect(installed.getByText("On", { exact: true })).toBeVisible();
    shifts.turnOn = await measureShift(page);

    testInfo.annotations.push({ type: "layout-shift", description: JSON.stringify(shifts) });
    console.log(`LAYOUT_SHIFT ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`no layout shift in the plugin dataset setup at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(RECORD_SHIFTS);
    const response = await answer(page, 650);
    response.emptyDatasets = true;
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await page.getByRole("link", { name: /NJ electricity/ }).click();
    const connected = page.getByRole("article", { name: "NJ electricity" });
    await expect(connected.getByText(/Select Approve to confirm the first feed/)).toBeVisible();
    const approval = await measureShift(page);
    await connected.getByRole("link", { name: "All plugins" }).click();
    await page.getByRole("link", { name: /Tide gauges/ }).click();

    const detail = page.getByRole("article", { name: "Tide gauges" });
    const setup = detail.getByRole("listitem").filter({ hasText: "Residential electricity rates" });
    await expect(setup.getByRole("link", { name: /^Open datasets for / }))
      .toHaveAttribute("href", "/content/library?panel=datasets");
    await expect(setup.getByRole("combobox", { name: "Boardwalk dataset" })).toHaveText("No approved datasets");
    const connection = await measureShift(page);
    await setup.screenshot({ path: testInfo.outputPath(`plugin-dataset-setup-${width}.png`) });
    console.log(`LAYOUT_SHIFT ${width} ${JSON.stringify({ approval, connection })}`);
    expect({ approval, connection }).toEqual({ approval: 0, connection: 0 });
  });

  test(`no layout shift when a publisher asks an admin at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.addInitScript(RECORD_SHIFTS);
    await answer(page, 1200);
    const shifts: Record<string, number> = {};
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await expect(page.getByRole("link", { name: /NJ electricity/ }).locator("img")).toBeVisible({ timeout: 20_000 });
    await wait(600);
    shifts.load = await takeShift(page);

    await page.getByRole("button", { name: "Ask an admin for a plugin" }).click();
    const ask = page.getByRole("dialog", { name: "Ask an admin for a plugin" });
    await expect(ask).toBeVisible();
    await wait(400);
    shifts.askDialog = await takeShift(page);
    await ask.getByLabel("What do you need?").fill("A plugin for the shore tide gauges.");
    await takeShift(page);
    await ask.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByRole("dialog", { name: "Request sent" })).toBeVisible({ timeout: 10_000 });
    await wait(400);
    shifts.askSent = await takeShift(page);
    await page.getByRole("button", { name: "Done" }).click();
    await wait(400);
    shifts.askClosed = await takeShift(page);

    await page.getByRole("link", { name: /Data Hub/ }).click();
    const detail = page.getByRole("article", { name: "Data Hub" });
    await expect(detail.getByRole("button", { name: "Ask an admin" })).toBeVisible();
    await wait(1500);
    shifts.openPlugin = await takeShift(page);

    console.log(`LAYOUT_SHIFT publisher ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });
}
