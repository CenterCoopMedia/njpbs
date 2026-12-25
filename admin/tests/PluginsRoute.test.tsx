import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginsRoute } from "../src/routes/PluginsRoute";
import type { PluginConnection, PluginStatus } from "../src/lib/plugins";
import { ContentQuickActionsBoundary } from "../src/context/ContentQuickActionsContext";
import templateFeed from "../../tests/fixtures/plugins/electricity-feed.json";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";

const mocks = vi.hoisted(() => ({ postFunction: vi.fn(), admin: true, failPause: false, datasetFailures: 0, installed: false, requestFailures: 0, moreRequests: false,
  /** Replaces the synthetic checkInstall answer, to hold or fail one release's read. */
  checkInstall: null as null | ((link: string) => Promise<unknown>),
  getIdToken: async () => "staff-token", update: null as unknown, updateFailure: "", updateReview: null as unknown }));

vi.mock("../src/lib/functions", () => ({ postFunction: mocks.postFunction, pluginNoticeUrl: () => "https://api.example.org/cmsPluginNudge" }));
vi.mock("../src/components/PluginEmbedPreview", () => ({ PluginEmbedPreview: ({ embed }: { embed: { title: string } }) => <p>Preview of {embed.title}</p> }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: mocks.getIdToken }) }));
vi.mock("../src/routes/ShellContext", () => ({ useShell: () => ({ principal: { id: "staff", grants: [{ role: "editor", tier: "publisher" }] } }) }));
vi.mock("../src/routes/RequireCapability", () => ({
  RequireCapability: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../src/lib/access", () => ({ canApproveDatasets: () => true, canManageSettings: () => mocks.admin }));

const COMMIT = "a".repeat(40);
const connection = (patch: Partial<PluginConnection>): PluginConnection => ({
  pluginId: "data-hub", datasetKey: "electricity", config: { datasetId: "rates" }, version: 3, configRevision: 1,
  authorizedConfigRevision: null, paused: false, lastCheckAt: "2026-12-03T12:00:00Z", lastSourceSuccessAt: "2026-12-03T12:00:00Z",
  lastGoodAt: null, lastHoldReason: null, holdKind: null, feedFailure: null, pendingCommit: "b".repeat(40), pendingDigest: "f".repeat(64),
  pendingGeneratedAt: "2026-12-03T11:00:00Z", pendingPointCount: 12, reviewFeeds: false, declined: null, ...patch,
});
const status = (enabled: boolean, connections: PluginConnection[]): PluginStatus => ({
  plugin: { id: "data-hub", name: "Data Hub", repository: "owner/data-hub", enabled, version: 4, activeVersionId: `data-hub-${COMMIT}`,
    screenAudience: "editor", installedAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z" },
  activeVersion: { id: `data-hub-${COMMIT}`, commit: COMMIT, manifestDigest: "c".repeat(64), iconDigest: null,
    schemaDigests: { electricity: "d".repeat(64) },
    manifest: { name: "Data Hub", version: "1.2.0", description: "New Jersey figures with sources.", summary: "Figures for New Jersey stories.",
      publisher: "NJ Spotlight News", maintainers: ["example-maintainer"], features: ["Monthly electricity prices", "Sources on every figure"], permissions: ["datasets:connect"],
      datasets: [{ key: "electricity", title: "Electricity rates", kind: "dataset-release", schema: "schemas/electricity.json" }] } },
  connections,
});

/** The same plugin with a chart that Boardwalk can show on pages. */
const withCharts = (item: PluginStatus): PluginStatus => ({ ...item, activeVersion: { ...item.activeVersion, drawsCharts: true } });

const RC = "e".repeat(40);
const HEAD = "9".repeat(40);
const RELEASES = [
  { tag: "v1.2.0-rc.1", name: "Spring preview", publishedAt: "2026-11-20T00:00:00Z", prerelease: true },
  { tag: "v1.1.0", name: null, publishedAt: "2026-11-01T00:00:00Z", prerelease: false },
];
/** The server's review of a link: the linked tag, else the newest release; owner/empty has no release and reads its branch head. */
function installReview(link: string) {
  const { manifest, manifestDigest, schemaDigests } = status(false, []).activeVersion;
  const empty = link.endsWith("owner/empty");
  const linked = /\/releases\/tag\/(.+)$/.exec(link)?.[1];
  const tag = empty ? null : linked ? decodeURIComponent(linked) : RELEASES[0].tag;
  const commit = empty ? HEAD : tag === "v1.2.0-rc.1" ? RC : COMMIT;
  const release = RELEASES.find((item) => item.tag === tag) ?? null;
  return { repository: "owner/data-hub", sourceProblems: [], buildProblems: [],
    preview: { pluginId: "data-hub", repository: "owner/data-hub", repositoryId: 77, commit, installed: mocks.installed,
    manifest: { ...manifest, permissions: ["datasets:connect", "screens"] }, manifestDigest, schemaDigests, icon: null },
  selection: empty ? { kind: "branch", tag: null, branch: "main", release: null, commit }
    : { kind: release ? "release" : "tag", tag, branch: null, release, commit },
  releases: empty ? [] : RELEASES };
}
const NEXT = "7".repeat(40);
const BUILD_REQUEST = "11111111-1111-4111-8111-111111111111";
const available = { state: "available", release: { tag: "v1.3.0", name: null, publishedAt: "2026-12-01T00:00:00Z", prerelease: false }, commit: NEXT };
function updateReview(source: "build" | "github") {
  const { manifest, manifestDigest, schemaDigests } = status(true, []).activeVersion;
  return { update: { ...available, versionId: `data-hub-${NEXT}` }, review: { source, versionId: `data-hub-${NEXT}`,
    build: source === "build" ? { state: "ready", reason: null } : { state: "reviewing", reason: null },
    run: null, canStartBuild: false, canStopBuild: false, problems: [],
    digest: source === "build" ? "8".repeat(64) : null, baseVersion: 4, accessIncrease: source === "build" ? ["permission datasets:read"] : [],
    preview: { pluginId: "data-hub", repository: "owner/data-hub", repositoryId: 77, commit: NEXT, installed: true,
      manifest: { ...manifest, version: "1.3.0" }, manifestDigest, schemaDigests, icon: null } } };
}

/** Answers each cmsPlugins and cmsDatasets call; datasets come in two pages. */
function serve(plugins: PluginStatus[], detail: PluginStatus | undefined = plugins[0]) {
  mocks.postFunction.mockImplementation(async (endpoint: string, _token: string, body: { action: string; cursor?: string }) => {
    if (endpoint === "cmsDatasets") {
      if (mocks.datasetFailures > 0) { mocks.datasetFailures -= 1; throw new Error("offline"); }
      return body.cursor ? { datasets: [{ id: "outages", title: "Outage minutes" }], nextCursor: null }
        : { datasets: [{ id: "rates", title: "Utility rates" }], nextCursor: "page-2" };
    }
    if (body.action === "list") return { plugins, nextCursor: null };
    if (body.action === "status") return detail;
    if (body.action === "icon") return { icon: plugins[0]?.activeVersion.iconDigest
      ? { contentType: "image/png", size: 128, digest: plugins[0].activeVersion.iconDigest, data: "iVBORw0KGgo=" } : null };
    if (body.action === "preview") {
      const { manifest, manifestDigest, schemaDigests } = status(false, []).activeVersion;
      return { preview: { pluginId: "data-hub", repository: "owner/data-hub", repositoryId: 77, commit: COMMIT, installed: mocks.installed,
        manifest: { ...manifest, permissions: ["datasets:connect", "screens"] }, manifestDigest, schemaDigests, icon: null } };
    }
    if (body.action === "checkInstall") {
      const link = (body as unknown as { link: string }).link;
      return mocks.checkInstall ? mocks.checkInstall(link) : installReview(link);
    }
    if (body.action === "checkUpdate") {
      if (mocks.updateFailure) throw new Error(mocks.updateFailure);
      return { update: mocks.update ?? { state: "current", release: RELEASES[1], commit: COMMIT } };
    }
    if (body.action === "reviewUpdate") return mocks.updateReview ?? updateReview("build");
    if (body.action === "startUpdateBuild") return { run: { state: "requested", url: null, request: BUILD_REQUEST } };
    if (body.action === "stopUpdateBuild") return { run: { state: "stopped", url: null, request: BUILD_REQUEST } };
    if (body.action === "applyUpdate") return { plugin: { ...status(true, []).plugin, version: 5 } };
    if (body.action === "install") return { plugin: { ...status(false, []).plugin } };
    if (body.action === "requests") {
      if (mocks.requestFailures > 0) { mocks.requestFailures -= 1; throw new Error("offline"); }
      return { more: mocks.moreRequests, requests: [{ id: "data-hub:staff-1", subject: "data-hub", pluginName: "Data Hub",
        note: "Please turn it on for the rates story.", requestedByName: "Pat Publisher", requestedAt: "2026-12-03T09:00:00Z" }] };
    }
    if (body.action === "dismissRequest") return { dismissed: "data-hub:staff-1" };
    if (body.action === "request") return { request: { id: "+new:staff", subject: null, pluginName: null, note: "x", requestedByName: null,
      requestedAt: "2026-12-03T09:00:00Z" } };
    if (body.action === "enable") return { plugin: { ...status(true, []).plugin } };
    if (body.action === "rollback") return { plugin: { ...status(true, []).plugin, version: 5 } };
    if (body.action === "embeds") return { embeds: [] };
    if (body.action === "remove") {
      plugins.splice(0);
      return { removed: { pluginId: "data-hub", removalId: "removal-1" } };
    }
    if (body.action === "pause" && mocks.failPause) throw new Error("Reload the plugin before changing it.");
    return { connection: connection({}) };
  });
}
const calls = (action: string) => mocks.postFunction.mock.calls.filter(([endpoint, , body]) => endpoint === "cmsPlugins" && body.action === action);
const renderAt = (path = "/plugins") => render(<MemoryRouter initialEntries={[path]}><PluginsRoute /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admin = true;
  mocks.failPause = false;
  mocks.datasetFailures = 0;
  mocks.installed = false;
  mocks.requestFailures = 0;
  mocks.moreRequests = false;
  mocks.checkInstall = null;
  mocks.update = null;
  mocks.updateFailure = "";
  mocks.updateReview = null;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

describe("plugin library", () => {
  it("lists each plugin with its icon, summary and status, and installs one off after showing the full commit", async () => {
    serve([status(false, [])]);
    renderAt();
    const card = await screen.findByRole("link", { name: /Data Hub/ });
    expect(card).toHaveAttribute("href", "/plugins?plugin=data-hub");
    expect(within(card).queryByText(COMMIT.slice(0, 7))).not.toBeInTheDocument();
    expect(screen.getByText(/1 installed · 0 on/)).toBeVisible();
    expect(within(card).getByText("Figures for New Jersey stories.")).toBeInTheDocument();
    expect(within(card).getByText("Off")).toBeInTheDocument();
    expect(within(card).getByText("DH")).toBeInTheDocument();
    // The steps that explain plugins come after the staff requests answer, so they never move.
    const steps = (await screen.findByText("How plugins work")).closest("details")!;
    expect(steps).not.toHaveAttribute("open");
    expect(within(steps).getByText("Boardwalk data plugin template on GitHub"))
      .toHaveAttribute("href", "https://github.com/CenterCoopMedia/boardwalk-plugin-template");

    fireEvent.click(screen.getByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("GitHub link"), { target: { value: "https://gitlab.com/owner/data-hub" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    expect(within(dialog).getByText("Paste a GitHub repository link or owner/name, or the link to one of its releases or tags.")).toBeInTheDocument();
    expect(calls("checkInstall")).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText("GitHub link"), { target: { value: " https://github.com/owner/data-hub/releases/tag/v1.1.0 " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    // The review reads the release first; every permission shows in plain words before install.
    // The review's heading takes focus, since the button that asked for it is gone.
    await waitFor(() => expect(within(dialog).getByRole("heading", { name: "Install this plugin?" })).toHaveFocus());
    expect(calls("checkInstall")[0][2]).toEqual({ action: "checkInstall", link: "https://github.com/owner/data-hub/releases/tag/v1.1.0" });
    expect(within(dialog).getByLabelText("Release to review")).toHaveValue("v1.1.0");
    // The commit is a short linked detail.
    expect(within(dialog).getByRole("link", { name: /aaaaaaaa/ })).toHaveAttribute("href", `https://github.com/owner/data-hub/commit/${COMMIT}`);
    expect(within(dialog).getByText("Sends data updates to the datasets it is connected to")).toBeInTheDocument();
    expect(within(dialog).getByText("Adds its own staff screens")).toBeInTheDocument();
    expect(within(dialog).getByText("Electricity rates")).toBeInTheDocument();
    expect(within(dialog).getByText("c".repeat(64))).toBeInTheDocument();
    expect(within(dialog).getByText(/stays off until an admin turns it on/)).toBeInTheDocument();
    expect(calls("install")).toHaveLength(0);
    const audience = within(dialog).getByLabelText(/Who sees its screens/);
    expect(audience).toHaveValue("admin");
    fireEvent.change(audience, { target: { value: "publisher" } });
    // Who wrote the code picks the reviewer of later versions; not known is the default and gets two reviews.
    const author = within(dialog).getByLabelText(/Who wrote its code/);
    expect(author).toHaveValue("unknown");
    fireEvent.change(author, { target: { value: "openai" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await screen.findByRole("heading", { name: "Data Hub" })).toBeInTheDocument();
    expect(calls("install")[0][2]).toEqual({ action: "install", repository: "owner/data-hub", repositoryId: 77, commit: COMMIT, screenAudience: "publisher",
      authorProvider: "openai", baseVersion: 0 });
  });

  it("lists the file repairs for a repository that cannot install yet", async () => {
    serve([]);
    mocks.checkInstall = async (link) => ({
      ...installReview(link), preview: null,
      sourceProblems: [{ path: "boardwalk-plugin.json", repair: "Add the manifest to the repository root." }],
      buildProblems: [{ path: "package-lock.json", repair: "Run npm install and commit the lockfile." }],
    });
    renderAt();
    fireEvent.click(await screen.findByRole("button", { name: "Install a plugin" }));
    expect(screen.getByText(/needs a public repository/i)).toBeVisible();
    fireEvent.change(screen.getByLabelText("GitHub link"), { target: { value: "owner/empty" } });
    fireEvent.click(screen.getByRole("button", { name: "Review install" }));

    const dialog = await screen.findByRole("dialog", { name: "Check the plugin files" });
    expect(within(dialog).getByText("boardwalk-plugin.json")).toBeVisible();
    expect(within(dialog).getByText("Add the manifest to the repository root.")).toBeVisible();
    expect(within(dialog).getByText("package-lock.json")).toBeVisible();
    expect(within(dialog).getByText("Run npm install and commit the lockfile.")).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Install" })).toBeNull();
  });

  it("opens a detail view with the description, version and access, and confirms before turning it on", async () => {
    const plugin = status(false, []);
    plugin.activeVersion.manifest.permissions.push("screens");
    serve([plugin]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByText("New Jersey figures with sources.")).toBeInTheDocument();
    expect(within(detail).getByRole("link", { name: /^owner\/data-hub/ })).toHaveAttribute("href", "https://github.com/owner/data-hub");
    expect(within(detail).getByText("Technical details").closest("details")).not.toHaveAttribute("open");
    expect(within(detail).getByText("Sends data updates to the datasets it is connected to")).toBeInTheDocument();
    expect(within(detail).getByText("Version 1.2.0")).toBeInTheDocument();
    expect(within(detail).getByText(/Screens seen by Editors and above/)).toBeInTheDocument();
    expect(within(detail).getByText("Turn the plugin on before you connect its datasets.")).toBeInTheDocument();
    const toggle = within(detail).getByRole("switch", { name: "Plugin enabled" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Turn on Data Hub?" })).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(calls("enable")).toHaveLength(1));
    expect(calls("enable")[0][2]).toEqual({ action: "enable", pluginId: "data-hub", baseVersion: 4 });
  });

  it("says why a first install's screens do not open, and opens the rest of the activity on request", async () => {
    const first = status(true, [connection({ pendingCommit: null })]);
    first.activeVersion = { ...first.activeVersion, built: false, manifest: { ...first.activeVersion.manifest, permissions: ["datasets:connect", "screens"],
      screens: [{ id: "review", title: "Review rates", entry: "screens/review.html" }] } } as PluginStatus["activeVersion"];
    const activity = [{ id: "a", label: "Updated to version 1.2.0", at: "2026-12-03T12:00:00Z" }, { id: "b", label: "Installed", at: "2026-12-03T10:00:00Z" }];
    serve([first], { ...first, activity });
    const view = renderAt("/plugins?plugin=data-hub");
    expect(await screen.findByText("Screens do not open yet")).toBeInTheDocument();
    const all = await screen.findByRole("button", { name: "Show all 2" });
    expect(all).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(all);
    expect(screen.getByRole("button", { name: "Show the newest" })).toHaveAttribute("aria-expanded", "true");
    view.unmount();

    const built = { ...first, activeVersion: { ...first.activeVersion, built: true } };
    serve([built], built);
    renderAt("/plugins?plugin=data-hub");
    expect(await screen.findByText(/Screens seen by/)).toBeInTheDocument();
    expect(screen.queryByText("Screens do not open yet")).toBeNull();
  });

  it("shows the waiting numbers beside the published ones before approval", async () => {
    mocks.admin = false;
    const figures = { ...datasetRelease(), label: "Residential price", unit: "cents_kwh" as const, value: 17.1, period: { label: "September 2026", start: "2026-08-01", end: "2026-09-30" },
      releasedOn: "2026-10-15", source: { publisher: "Example agency", title: "Monthly prices", url: "https://example.org/prices" },
      points: [{ period: "2026-08-31", value: 16.4 }, { period: "2026-09-30", value: 17.1 }] };
    const current = { ...figures, value: 16.2, points: [{ period: "2026-07-31", value: 15.9 }, { period: "2026-08-31", value: 16.2 }] };
    const listed = status(true, [connection({})]);
    serve([listed], status(true, [connection({ pendingRelease: figures, currentRelease: current })]));
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    await waitFor(() => expect(within(detail).getByRole("button", { name: "Approve" })).toBeEnabled());
    fireEvent.click(within(detail).getByRole("button", { name: "Approve" }));
    const dialog = screen.getByRole("dialog", { name: "Approve the waiting feed for Electricity rates?" });
    expect(within(within(dialog).getByRole("table", { name: "Changes from the published release" })).getAllByRole("row").map((row) => row.textContent)).toEqual([
      "FieldWaiting feedPublished now",
      "Value17.1 cents per kWh16.2 cents per kWh",
    ]);
    expect(within(within(dialog).getByRole("table", { name: "History" })).getAllByRole("row").map((row) => row.textContent)).toEqual([
      "DateWaiting feedPublished now",
      "September 30, 202617.1 cents per kWhNot published",
      "August 31, 202616.4 cents per kWh16.2 cents per kWh",
      "July 31, 2026Not in this feed15.9 cents per kWh",
    ]);
    expect(within(dialog).getByText("2 numbers in the table differ from the published release. 1 published date is not in this feed.")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: /Example agency: Monthly prices/ })).toHaveAttribute("href", "https://example.org/prices");
    expect(calls("approve")).toHaveLength(0);
  });

  it("shows a changed category, comparison and margin of error when the headline and its history stay the same", async () => {
    const county = (value: number) => [{ title: "County", rows: [{ label: "Essex", value }, { label: "Bergen", value: 3.1 }] }];
    const comparator = { label: "United States", unit: "percent", value: 5, period: datasetRelease().period, geography: datasetRelease().geography,
      adjustment: "seasonally_adjusted", source: datasetRelease().source, comparisonNote: "" };
    const current = { ...datasetRelease(), breakdowns: county(19.4), comparators: [comparator], points: [{ period: "2026-09-30", value: 4.2, marginOfError: 0.1 }] };
    const open = async (pendingRelease: PluginConnection["pendingRelease"], currentRelease: PluginConnection["currentRelease"]) => {
      serve([status(true, [connection({})])], status(true, [connection({ pendingRelease, currentRelease })]));
      const view = renderAt("/plugins?plugin=data-hub");
      const button = within(await screen.findByRole("article", { name: "Data Hub" })).getByRole("button", { name: "Approve" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      const dialog = screen.getByRole("dialog", { name: "Approve the waiting feed for Electricity rates?" });
      const rows = within(dialog).getAllByRole("table").map((table) => within(table).getAllByRole("row").slice(1).map((row) => row.textContent));
      const text = dialog.textContent;
      view.unmount();
      return { rows, text };
    };
    const history = ["September 30, 20264.2% ± 0.1 percentage points4.2% ± 0.1 percentage points"];
    const waiting = { ...current, breakdowns: county(49.4), comparators: [{ ...comparator, value: 6, marginOfError: 0.3 }] };
    const changed = await open(waiting, current);
    expect(changed.rows).toEqual([["County: Essex49.4%19.4%", "United States: value6% ± 0.3 percentage points5%"], history]);
    expect(changed.text).not.toMatch(/No number|same numbers/);

    const margin = await open({ ...current, points: [{ period: "2026-09-30", value: 4.2, marginOfError: 0.9 }] }, current);
    expect(margin.rows).toEqual([["September 30, 20264.2% ± 0.9 percentage points4.2% ± 0.1 percentage points"]]);
    expect(margin.text).toContain("1 observation in the history differs from the published release.");

    const same = await open(current, current);
    expect(same.rows).toEqual([history]);
    expect(same.text).toContain("This feed has the same numbers and text as the published release.");

    // Nothing is public before the first release, so the dialog lists each value.
    const first = await open(waiting, null);
    expect(first.rows[0]).toEqual(expect.arrayContaining(["County: Essex49.4%", "County: Bergen3.1%", "United States: value6% ± 0.3 percentage points"]));
  });

  it("keeps approval unavailable when the waiting feed cannot be shown", async () => {
    serve([status(true, [connection({ pendingRelease: undefined })])]);
    renderAt("/plugins?plugin=data-hub");
    const approve = await screen.findByRole("button", { name: "Approve", exact: true });
    expect(await screen.findByText("Refresh the plugin to review the waiting feed before approval.")).toBeVisible();
    expect(approve).toBeDisabled();
    fireEvent.click(approve);
    expect(screen.queryByRole("dialog", { name: /Approve the waiting feed/ })).not.toBeInTheDocument();
    expect(calls("approve")).toHaveLength(0);
  });

  it("declines a waiting feed only with a reason, and lets a publisher approve each feed", async () => {
    serve([status(true, [connection({ authorizedConfigRevision: 1, reviewFeeds: true, pendingRelease: datasetRelease() })])]);
    const view = renderAt("/plugins?plugin=data-hub");
    let detail = await screen.findByRole("article", { name: "Data Hub" });
    // The setting stays while a feed waits for a decision.
    expect(within(detail).getByRole("checkbox", { name: "Approve each feed before it publishes" })).toBeChecked();
    expect(within(detail).getByRole("checkbox")).toBeDisabled();
    await waitFor(() => expect(within(detail).getByRole("button", { name: "Approve" })).toBeEnabled());
    fireEvent.click(within(detail).getByRole("button", { name: "Decline" }));
    const dialog = screen.getByRole("dialog", { name: "Decline the waiting feed for Electricity rates?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Decline feed" }));
    expect(await within(dialog).findByText("Say why you decline this feed.")).toBeVisible();
    expect(calls("decline")).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), { target: { value: " The table shows a sum. " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Decline feed" }));
    await waitFor(() => expect(calls("decline").map((item) => item[2])).toEqual([{ action: "decline", pluginId: "data-hub",
      datasetKey: "electricity", baseVersion: 3, pendingDigest: "f".repeat(64), reason: "The table shows a sum." }]));
    view.unmount();

    serve([status(true, [connection({ authorizedConfigRevision: 1, pendingCommit: null, pendingDigest: null, pendingGeneratedAt: null,
      lastGoodAt: "2026-12-02T12:00:00Z", declined: { reason: "The table shows a sum.", at: "2026-12-03T13:00:00Z", byName: "Pat Publisher" } })])]);
    renderAt("/plugins?plugin=data-hub");
    detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByText(/^Feed declined .* by Pat Publisher: The table shows a sum\.$/)).toBeVisible();
    fireEvent.click(within(detail).getByRole("checkbox", { name: "Approve each feed before it publishes" }));
    await waitFor(() => expect(calls("reviewFeeds").map((item) => item[2])).toEqual([{ action: "reviewFeeds", pluginId: "data-hub",
      datasetKey: "electricity", baseVersion: 3, reviewFeeds: true }]));
  });

  it("lets a publisher decline a waiting feed while its source is held", async () => {
    serve([status(true, [connection({ authorizedConfigRevision: 1, lastHoldReason: "The source is not answering.", holdKind: "source" })])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(within(detail).getByRole("button", { name: "Decline" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("The next feed publishes on its own.");
  });

  it("lets a publisher approve, pause a held connection and change a connection's dataset at its version", async () => {
    mocks.admin = false;
    mocks.failPause = true;
    const dropped = connection({ datasetKey: "gas", pendingCommit: null, lastHoldReason: "The source is not answering.", holdKind: "source", version: 7 });
    serve([status(true, [connection({ pendingRelease: datasetRelease() }), dropped])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).queryByRole("switch")).toBeNull();
    const rates = within(detail).getByText("Electricity rates", { selector: "strong" }).closest("li")!;
    expect(await within(rates).findByRole("link", { name: "Utility rates" }))
      .toHaveAttribute("href", "/plugins?plugin=data-hub&panel=datasets&connectionKey=electricity&dataset=rates");
    expect(within(rates).getByText(/12 data points/)).toBeInTheDocument();
    expect(within(rates).getByText("Feed details").closest("details")).not.toHaveAttribute("open");
    await waitFor(() => expect(within(rates).getByRole("button", { name: "Approve" })).toBeEnabled());
    fireEvent.click(within(rates).getByRole("button", { name: "Approve" }));
    const approval = screen.getByRole("dialog", { name: "Approve the waiting feed for Electricity rates?" });
    expect(within(approval).getByText(/cannot show this feed's numbers/)).toBeInTheDocument();
    fireEvent.click(within(approval).getByRole("button", { name: "Approve and publish" }));
    await waitFor(() => expect(calls("approve")).toHaveLength(1));
    expect(calls("approve")[0][2]).toEqual({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", baseVersion: 3, pendingDigest: "f".repeat(64) });

    // A dataset a newer version dropped stays listed, held, with its pause.
    const gas = within(detail).getByText("gas", { selector: "strong" }).closest("li")!;
    expect(within(gas).getByText(/no longer offers this dataset/)).toBeInTheDocument();
    expect(within(gas).getByText(/The source is not answering\. It clears when Boardwalk next reads a feed/)).toBeInTheDocument();
    fireEvent.click(within(gas).getByRole("button", { name: "Pause" }));
    expect(await within(gas).findByText("Reload the plugin before changing it.")).toBeInTheDocument();
    expect(within(gas).queryByRole("button", { name: "Change dataset" })).toBeNull();

    // Every page of approved datasets fills the choice; the change sends the connection's version.
    fireEvent.click(within(rates).getByRole("button", { name: "Change dataset" }));
    const select = within(rates).getByLabelText("Boardwalk dataset");
    await within(rates).findByRole("option", { name: "Outage minutes" });
    fireEvent.change(select, { target: { value: "outages" } });
    fireEvent.click(within(rates).getByRole("button", { name: "Change dataset" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Change the dataset for Electricity rates?" })).getByRole("button", { name: "Confirm dataset" }));
    await waitFor(() => expect(calls("connect")).toHaveLength(1));
    expect(calls("connect")[0][2]).toEqual({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: "outages", baseVersion: 3 });

    mocks.failPause = false;
    serve([], status(true, [connection({}), { ...dropped, paused: true }]));
    fireEvent.click(within(gas).getByRole("button", { name: "Pause" }));
    expect(await within(gas).findByText("Paused")).toBeInTheDocument();
    expect(within(gas).queryByText(/Pause the connection to free its place/)).toBeNull();
    expect(within(gas).queryByText(/The source is not answering/)).toBeNull();
    const waiting = within(detail).getByText("Needs approval.").closest("p")!;
    expect(waiting).toHaveTextContent("Needs approval. Select Approve to publish the waiting feed for Electricity rates.");
    fireEvent.click(within(waiting).getByRole("link", { name: "Electricity rates" }));
    expect(document.activeElement).toBe(rates);
  });

  it("tells an unconnected plugin from a working one, and shows an approval that waits beside a held connection", async () => {
    const held = connection({ datasetKey: "gas", pendingCommit: null, lastHoldReason: "The source is not answering.", holdKind: "source" });
    const named = (id: string, connections: PluginConnection[]) => {
      const item = status(true, connections);
      return { ...item, plugin: { ...item.plugin, id, name: id } };
    };
    const noDatasets = named("Screens only", []);
    noDatasets.activeVersion.manifest.datasets = [];
    serve([named("Unconnected", []), noDatasets, named("Both", [held, connection({})]), named("Held only", [held])]);
    renderAt();
    const card = (name: string) => within(screen.getByRole("link", { name: new RegExp(`^(\\w\\w)? ?${name}`) }));
    await screen.findByText("Unconnected");
    expect(card("Unconnected").getByText("Not connected")).toBeInTheDocument();
    expect(card("Screens only").getByText("On")).toBeInTheDocument();
    expect(card("Both").getByText("Held")).toBeInTheDocument();
    expect(card("Both").getByText("Needs approval")).toBeInTheDocument();
    expect(card("Held only").queryByText("Needs approval")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: /Both/ }));
    const detail = await screen.findByRole("article", { name: "Both" });
    const strip = within(detail).getByText(/^\s*Boardwalk is holding/, { selector: "p" });
    expect(strip).toHaveTextContent("Held. Boardwalk is holding a feed for gas. A feed needs approval for Electricity rates.");
    fireEvent.click(within(strip).getByRole("link", { name: "gas" }));
    expect(document.activeElement).toHaveTextContent("The source is not answering.");
    fireEvent.click(within(strip).getByRole("link", { name: "Electricity rates" }));
    expect(within(document.activeElement as HTMLElement).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(within(detail).getByText(/^Plugin owner: NJ Spotlight News\. Contact on GitHub:/)).toBeInTheDocument();
    expect(within(detail).getByRole("link", { name: /^example-maintainer/ })).toHaveAttribute("href", "https://github.com/example-maintainer");
  });

  it("shows AP dates without seconds, and the year only when it is not this year", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 22, 12) });
    try {
      const at = (...parts: [number, number, number, number, number, number]) => new Date(...parts).toISOString();
      serve([status(true, [connection({ pendingCommit: null, pendingGeneratedAt: null,
        lastSourceSuccessAt: at(2026, 11, 3, 10, 10, 42), lastCheckAt: at(2026, 5, 9, 0, 5, 0), lastGoodAt: at(2025, 8, 30, 12, 0, 0) })])]);
      renderAt("/plugins?plugin=data-hub");
      const detail = await screen.findByRole("article");
      expect(within(detail).getByText("Dec. 3, 10:10 AM")).toBeInTheDocument();
      expect(within(detail).getByText("June 9, 12:05 AM")).toBeInTheDocument();
      expect(within(detail).getByText("Sept. 30, 2025, 12:00 PM")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reconnects the same dataset only when an update changed the data format", async () => {
    mocks.admin = false;
    const hold = { pendingCommit: null, lastHoldReason: "An update changed the plugin's data format. Reconnect the dataset, then approve its next feed.", holdKind: "binding" as const };
    serve([status(true, [connection({ ...hold, config: { datasetId: "rates", schemaDigest: "0".repeat(64) } })])]);
    const view = renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    await within(detail).findByRole("link", { name: "Utility rates" });
    expect(within(detail).queryByText(/It clears when/)).toBeNull();
    fireEvent.click(within(detail).getByRole("button", { name: "Reconnect" }));
    const dialog = screen.getByRole("dialog", { name: "Reconnect Electricity rates?" });
    expect(within(dialog).getByText(/same Boardwalk dataset, Utility rates,/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(calls("connect")).toHaveLength(1));
    expect(calls("connect")[0][2]).toEqual({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: "rates", baseVersion: 3 });
    view.unmount();

    // The same hold kind also covers a version without automatic updates, which a reconnection cannot clear.
    serve([status(true, [connection({ ...hold, lastHoldReason: "No automatic updates.", config: { datasetId: "rates", schemaDigest: "d".repeat(64) } })])]);
    renderAt("/plugins?plugin=data-hub");
    expect(await screen.findByText(/No automatic updates\. It clears when/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
  });

  it("moves focus into a plugin and back to its card, and reads its status again on request", async () => {
    serve([status(true, [])]);
    renderAt();
    fireEvent.click(await screen.findByRole("link", { name: /Data Hub/ }));
    const heading = await screen.findByRole("heading", { name: "Data Hub", level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());
    const reads = calls("status").length;
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(calls("status").length).toBe(reads + 1));
    expect(screen.getByRole("link", { name: "Read the plugin guide" })).toHaveAttribute("href", "/guide/plugins");
    fireEvent.click(screen.getByRole("link", { name: "All plugins" }));
    expect(await screen.findByRole("link", { name: "Read the plugin guide" })).toHaveAttribute("href", "/guide/plugins");
    await waitFor(() => expect(screen.getByRole("link", { name: /Data Hub/ })).toHaveFocus());
  });

  it("reads only the open plugin on a check, so the loaded pages and the card to return to stay put", async () => {
    serve([status(true, [])]);
    renderAt();
    fireEvent.click(await screen.findByRole("link", { name: /Data Hub/ }));
    await screen.findByRole("heading", { name: "Data Hub", level: 2 });
    const lists = calls("list").length;
    serve([status(true, [])], status(false, []));
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Plugin enabled" })).toHaveAttribute("aria-checked", "false"));
    expect(calls("list")).toHaveLength(lists);
    fireEvent.click(screen.getByRole("link", { name: "All plugins" }));
    const card = screen.getByRole("link", { name: /Data Hub/ });
    await waitFor(() => expect(card).toHaveFocus());
    expect(within(card).getByText("Off")).toBeInTheDocument();
  });

  it("shows the monogram again when a newer version drops its icon", async () => {
    const withIcon = status(true, []);
    withIcon.activeVersion.iconDigest = "e".repeat(64);
    serve([withIcon]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    await waitFor(() => expect(detail.querySelector("img.plugins-tile")).not.toBeNull());
    serve([withIcon], status(true, []));
    fireEvent.click(within(detail).getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(detail.querySelector("img.plugins-tile")).toBeNull());
    expect(within(detail).getByText("DH")).toBeInTheDocument();
  });

  it("keeps a failed dataset list apart from an empty one and lets staff try again", async () => {
    mocks.datasetFailures = 1;
    serve([status(true, [])]);
    renderAt("/plugins?plugin=data-hub");
    const failure = await screen.findByText("Boardwalk could not list the approved datasets.", { exact: false });
    fireEvent.click(within(failure.closest("[role=alert], .inline-message") as HTMLElement).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: "Utility rates" })).toBeInTheDocument();
  });
});

describe("install preview and staff requests", () => {
  it("refuses to install a plugin id that is already installed", async () => {
    mocks.installed = true;
    serve([status(false, [])]);
    renderAt();
    fireEvent.click(await screen.findByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("GitHub link"), { target: { value: "owner/data-hub" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    expect(await within(dialog).findByText(/A plugin with the id data-hub is installed/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Install" })).toBeDisabled();
    // The warning leads to the installed plugin, where updates are checked.
    expect(within(dialog).getByRole("link", { name: "Open it to check for updates" })).toHaveAttribute("href", "/plugins?plugin=data-hub");
    // Back returns to the form, and its heading takes focus.
    fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(within(dialog).getByRole("heading", { name: "Install a plugin" })).toHaveFocus();
  });

  it("tells a publisher on an Off plugin to ask an admin, not to turn it on", async () => {
    mocks.admin = false;
    serve([status(false, [])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByRole("status")).toHaveTextContent("Off. An admin turns plugins on. Use Ask an admin to request it.");
    expect(within(detail).queryByText(/Turn the plugin on before/)).toBeNull();
    expect(within(detail).queryByRole("button", { name: "Remove plugin" })).toBeNull();
  });

  it("confirms before an admin removes a plugin, then returns to the library without it", async () => {
    serve([status(true, [connection({})])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    fireEvent.click(within(detail).getByRole("button", { name: "Remove plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Data Hub?" });
    expect(dialog).toHaveTextContent("Its published data stays on the site.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove plugin" }));
    await waitFor(() => expect(calls("remove")).toHaveLength(1));
    expect(calls("remove")[0][2]).toEqual({ action: "remove", pluginId: "data-hub", baseVersion: 4 });
    await waitFor(() => expect(screen.queryByRole("article", { name: "Data Hub" })).toBeNull());
    await waitFor(() => expect(calls("list").length).toBeGreaterThan(1));
    expect(document.querySelector('[data-plugin-id="data-hub"]')).toBeNull();
  });

  it("tells an admin that charts on pages change when the plugin goes off or away", async () => {
    const sentence = "Charts on pages change to Boardwalk's own chart; the pages stay up.";
    for (const withChart of [true, false]) {
      serve([withChart ? withCharts(status(true, [])) : status(true, [])]);
      const { unmount } = renderAt("/plugins?plugin=data-hub");
      const detail = await screen.findByRole("article", { name: "Data Hub" });
      for (const [control, name] of [["switch", "Turn off Data Hub?"], ["button", "Remove Data Hub?"]]) {
        fireEvent.click(within(detail).getByRole(control, { name: control === "switch" ? "Plugin enabled" : "Remove plugin" }));
        const dialog = screen.getByRole("dialog", { name });
        expect(dialog.textContent?.includes(sentence)).toBe(withChart);
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      }
      unmount();
    }
  });

  it("returns to the previous version after a confirmation that names what changes", async () => {
    const current = withCharts(status(true, []));
    const previousVersion = { version: "1.1.0", accessIncrease: ["permission screens", "dataset outages"], losesCharts: true };
    serve([current], { ...current, previousVersion });
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    const button = within(detail).getByRole("button", { name: "Return to the previous version" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "Return Data Hub to version 1.1.0?" });
    expect(dialog).toHaveTextContent("Version 1.1.0 was active before version 1.2.0.");
    expect(dialog).toHaveTextContent("Version 1.1.0 does not have every chart of this version. Charts on pages change to Boardwalk's own chart; the pages stay up.");
    expect(within(dialog).getByText("More access")).toBeInTheDocument();
    expect(within(dialog).getByText("Adds its own staff screens")).toBeInTheDocument();
    expect(within(dialog).getByText("dataset outages")).toBeInTheDocument();
    expect(calls("rollback")).toHaveLength(0);
    const [reads, checks] = [calls("status").length, calls("checkUpdate").length];
    fireEvent.click(within(dialog).getByRole("button", { name: "Return to version 1.1.0" }));
    await waitFor(() => expect(calls("rollback")).toHaveLength(1));
    expect(calls("rollback")[0][2]).toEqual({ action: "rollback", pluginId: "data-hub", baseVersion: 4 });
    await waitFor(() => expect(calls("status").length).toBeGreaterThan(reads));
    expect(calls("checkUpdate").length).toBeGreaterThan(checks);
  });

  it("warns about charts only when a return changes them", async () => {
    const current = withCharts(status(true, []));
    for (const losesCharts of [true, false]) {
      serve([current], { ...current, previousVersion: { version: "1.1.0", accessIncrease: [], losesCharts } });
      const { unmount } = renderAt("/plugins?plugin=data-hub");
      const button = await screen.findByRole("button", { name: "Return to the previous version" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      const dialog = screen.getByRole("dialog", { name: "Return Data Hub to version 1.1.0?" });
      expect(dialog.textContent?.includes("does not have every chart")).toBe(losesCharts);
      expect(within(dialog).queryByText("More access")).toBeNull();
      unmount();
    }
  });

  it("offers no return without a previous version, and none to a publisher", async () => {
    serve([status(true, [])], { ...status(true, []), previousVersion: null });
    const { unmount } = renderAt("/plugins?plugin=data-hub");
    expect(await screen.findByRole("button", { name: "Return to the previous version" })).toBeDisabled();
    unmount();
    mocks.admin = false;
    renderAt("/plugins?plugin=data-hub");
    await screen.findByRole("article", { name: "Data Hub" });
    expect(screen.queryByRole("button", { name: "Return to the previous version" })).toBeNull();
  });

  it("lets a publisher ask an admin for a new plugin or to turn one on", async () => {
    mocks.admin = false;
    serve([status(false, [])]);
    renderAt();
    fireEvent.click(await screen.findByRole("button", { name: "Ask an admin for a plugin" }));
    let dialog = screen.getByRole("dialog", { name: "Ask an admin for a plugin" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    expect(within(dialog).getByText("Say what you need.")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("What do you need?"), { target: { value: " A tide gauge plugin. " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    expect(await within(dialog).findByRole("status")).toHaveTextContent("Admins see your request on the Plugins page.");
    expect(within(dialog).getByRole("heading", { name: "Request sent" })).toHaveFocus();
    expect(calls("request")[0][2]).toEqual({ action: "request", subject: null, note: "A tide gauge plugin." });
    expect(calls("requests")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

    fireEvent.click(screen.getByRole("link", { name: /Data Hub/ }));
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    fireEvent.click(within(detail).getByRole("button", { name: "Ask an admin" }));
    dialog = screen.getByRole("dialog", { name: "Ask an admin about Data Hub" });
    fireEvent.change(within(dialog).getByLabelText("What do you need?"), { target: { value: "Turn it on, please." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(calls("request")).toHaveLength(2));
    expect(calls("request")[1][2]).toEqual({ action: "request", subject: "data-hub", note: "Turn it on, please." });
  });

  it("shows admins the staff requests at the end of the library and clears one in place", async () => {
    serve([status(false, [])]);
    renderAt();
    const requests = await screen.findByRole("region", { name: "Requests from staff" });
    expect(within(requests).getByText("Please turn it on for the rates story.")).toBeInTheDocument();
    expect(within(requests).getByText(/Pat Publisher/)).toBeInTheDocument();
    fireEvent.click(within(requests).getByRole("button", { name: "Clear" }));
    expect(await within(requests).findByText("Cleared")).toBeInTheDocument();
    expect(calls("dismissRequest")[0][2]).toEqual({ action: "dismissRequest", requestId: "data-hub:staff-1", requestedAt: "2026-12-03T09:00:00Z" });
    // Under the cap the cleared row keeps its place, and the list is not read again.
    expect(calls("requests")).toHaveLength(1);
    expect(within(requests).getByText("Please turn it on for the rates story.")).toBeInTheDocument();
    expect(within(requests).queryByText(/The oldest are hidden/)).toBeNull();
  });

  it("says when the server's cap hides the oldest requests", async () => {
    mocks.moreRequests = true;
    serve([status(false, [])]);
    renderAt();
    const requests = await screen.findByRole("region", { name: "Requests from staff" });
    expect(within(requests).getByText("There are more than 1 requests. The oldest show as you clear handled ones.")).toBeInTheDocument();
    // At the cap, each clear reads the list again so hidden requests come in.
    fireEvent.click(within(requests).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(calls("requests")).toHaveLength(2));
  });

  it("says when the staff requests could not be read and reads them again on request", async () => {
    mocks.requestFailures = 1;
    mocks.moreRequests = true;
    serve([status(false, [])]);
    renderAt();
    const failure = await screen.findByText("Boardwalk could not read the requests from staff.", { exact: false });
    expect(screen.getByRole("link", { name: /Data Hub/ })).toBeInTheDocument();
    fireEvent.click(within(failure.closest(".inline-message, [role=alert]") as HTMLElement).getByRole("button", { name: "Try again" }));
    const requests = await screen.findByRole("region", { name: "Requests from staff" });

    // Clearing a request at the cap refreshes the list while the library stays open.
    mocks.requestFailures = 1;
    fireEvent.click(within(requests).getByRole("button", { name: "Clear" }));
    expect(await within(requests).findByText("Boardwalk could not read the requests from staff.", { exact: false })).toBeInTheDocument();
    expect(within(requests).getByText("Please turn it on for the rates story.")).toBeInTheDocument();
    fireEvent.click(within(requests).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(requests).queryByText("Boardwalk could not read the requests from staff.", { exact: false })).toBeNull());
  });

  it("reviews the newest release by default and installs another release only once its own review has arrived", async () => {
    serve([status(false, [])]);
    renderAt();
    fireEvent.click(await screen.findByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("GitHub link"), { target: { value: "owner/data-hub" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    const choice = await within(dialog).findByLabelText("Release to review");
    // The newest publication is a prerelease, said in words in the choice and the review.
    expect(choice).toHaveValue("v1.2.0-rc.1");
    expect(within(choice).getByRole("option", { name: /^v1\.2\.0-rc\.1 \(Spring preview\), prerelease, published/ })).toBeInTheDocument();
    expect(within(dialog).getByText(/This release is a prerelease\./)).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: /eeeeeeee/ })).toBeInTheDocument();

    // Another release is read while Install waits; the answer for it is the one installed.
    let release: (value: unknown) => void = () => undefined;
    mocks.checkInstall = (link) => new Promise((resolve) => { release = () => resolve(installReview(link)); });
    fireEvent.change(choice, { target: { value: "v1.1.0" } });
    expect(within(dialog).getByRole("button", { name: "Install" })).toBeDisabled();
    expect(within(dialog).getByText("Reading the selected release")).toBeInTheDocument();
    await waitFor(() => expect(calls("checkInstall").map(([, , body]) => body)).toContainEqual({
      action: "checkInstall", link: "https://github.com/owner/data-hub/releases/tag/v1.1.0",
    }));
    release(undefined);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Install" })).toBeEnabled());
    expect(within(dialog).getByRole("link", { name: /aaaaaaaa/ })).toBeInTheDocument();

    // A failed read of the prerelease leaves Install off: the review on screen is of another release.
    mocks.checkInstall = async () => { throw new Error("This repository has no tag named v1.2.0-rc.1."); };
    fireEvent.change(choice, { target: { value: "v1.2.0-rc.1" } });
    expect(await within(dialog).findByText("This repository has no tag named v1.2.0-rc.1.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Install" })).toBeDisabled();
    // Choosing the reviewed release again needs no read and allows its install.
    fireEvent.change(choice, { target: { value: "v1.1.0" } });
    expect(within(dialog).getByRole("button", { name: "Install" })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    await waitFor(() => expect(calls("install")).toHaveLength(1));
    expect(calls("install")[0][2]).toMatchObject({ repository: "owner/data-hub", repositoryId: 77, commit: COMMIT });
  });

  it("says when a repository with no release is read from its default branch head", async () => {
    serve([status(false, [])]);
    renderAt();
    fireEvent.click(await screen.findByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("GitHub link"), { target: { value: "https://github.com/owner/empty" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    expect(await within(dialog).findByText(/no published release\. Boardwalk will use the newest copy from the default branch \(main\)/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Release to review")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    await waitFor(() => expect(calls("install")).toHaveLength(1));
    expect(calls("install")[0][2]).toMatchObject({ commit: HEAD });
  });

  it("shows a plain value for a plugin record with no screen audience", async () => {
    const record = status(false, []);
    delete (record.plugin as Partial<typeof record.plugin>).screenAudience;
    record.activeVersion.manifest.permissions.push("screens");
    serve([record]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByText(/Screens seen by None yet/)).toBeInTheDocument();
  });
});

it("guides a publisher through dataset setup and the first feed", async () => {
  serve([status(true, [])]);
  const view = renderAt("/plugins?plugin=data-hub");
  expect(await screen.findByRole("link", { name: /^Open datasets for / })).toHaveAttribute("href", "/plugins?plugin=data-hub&panel=datasets&connectionKey=electricity");
  expect(screen.getByRole("link", { name: /^Create from example for / }))
    .toHaveAttribute("href", "/plugins?plugin=data-hub&panel=datasets&connectionKey=electricity&samplePlugin=data-hub&sampleDataset=electricity");
  expect(screen.getByText(/Choose an approved Boardwalk dataset that will show Electricity rates/)).toBeVisible();
  view.unmount();

  serve([status(true, [connection({ lastGoodAt: null, pendingCommit: null, pendingDigest: null, pendingPointCount: null })])]);
  renderAt("/plugins?plugin=data-hub");
  expect(await screen.findByText(/Ask the plugin owner to send the first feed/)).toBeVisible();
});

describe("the first feed", () => {
  const none = { lastGoodAt: null, lastSourceSuccessAt: null, pendingCommit: null, pendingDigest: null, pendingPointCount: null, pendingGeneratedAt: null };
  const missing = "Boardwalk cannot find the boardwalk-data branch in the plugin repository, so it has no feed to read.";

  it("says that no feed has arrived, with the last check and the steps, instead of a hold", async () => {
    serve([status(true, [connection({ ...none, lastHoldReason: missing, holdKind: "source" })])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByText("Waiting for first feed.")).toBeInTheDocument();
    expect(within(detail).queryByText("Held")).toBeNull();
    expect(within(detail).getByText(`No feed has arrived yet. ${missing}`)).toBeVisible();
    expect(within(detail).getByText("https://api.example.org/cmsPluginNudge")).toBeInTheDocument();
    expect(within(detail).getByRole("link", { name: /^repository's variables/, hidden: true })).toHaveAttribute("href", "https://github.com/owner/data-hub/settings/variables/actions");
    expect(within(detail).getByRole("link", { name: /^data workflow/, hidden: true })).toHaveAttribute("href", "https://github.com/owner/data-hub/actions/workflows/data.yml");
  });

  it("keeps the reason of a first feed that failed beside the steps", async () => {
    serve([status(true, [connection({ ...none, feedFailure: { reason: "The feed names another dataset.", commit: "b".repeat(40), at: "2026-12-03T12:00:00Z" } as never })])]);
    renderAt("/plugins?plugin=data-hub");
    expect(await screen.findByText(/The feed names another dataset\./)).toBeVisible();
    expect(screen.getByText("Send the first feed")).toBeVisible();
  });

  it("drops the steps when a feed waits, has published, or the connection is paused", async () => {
    for (const patch of [{}, { lastGoodAt: "2026-12-03T12:00:00Z", pendingDigest: null, pendingCommit: null }, { ...none, paused: true }]) {
      serve([status(true, [connection(patch)])]);
      const view = renderAt("/plugins?plugin=data-hub");
      expect(await screen.findByRole("button", { name: /^(Pause|Resume)$/ })).toBeVisible();
      expect(screen.queryByText("Send the first feed")).toBeNull();
      view.unmount();
    }
  });

  it("still holds a connection that had a feed before its source stopped answering", async () => {
    serve([status(true, [connection({ pendingDigest: null, pendingCommit: null, lastHoldReason: "The feed could not be read at this commit.", holdKind: "source" })])]);
    renderAt("/plugins?plugin=data-hub");
    expect(await screen.findByText("Held", { selector: "strong, h2, h3, h4, p" })).toBeVisible();
  });
});

it("links a connected dataset with an approved release to the page picker before the first feed", async () => {
  const waiting = { lastGoodAt: null, pendingCommit: null, pendingDigest: null, pendingPointCount: null };
  serve([status(true, [connection(waiting)])]);
  const view = renderAt("/plugins?plugin=data-hub");
  expect(await screen.findByRole("link", { name: "Utility rates" })).toBeVisible();
  expect(screen.getByRole("link", { name: /^Place on a page for / })).toHaveAttribute("href", "/content?figure=rates");
  view.unmount();

  // The approved list does not have this dataset, so a figure has nothing to show.
  serve([status(true, [connection({ ...waiting, config: { datasetId: "unapproved" } })])]);
  renderAt("/plugins?plugin=data-hub");
  await waitFor(() => expect(screen.queryByRole("link", { name: /^Place on a page for / })).toBeNull());
  expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
});

it("offers placement after a failed dataset read only when a feed has published", async () => {
  const waiting = { pendingCommit: null, pendingDigest: null, pendingPointCount: null };
  for (const [lastGoodAt, links] of [[null, 0], ["2026-12-03T12:00:00Z", 1]] as const) {
    mocks.datasetFailures = 1;
    serve([status(true, [connection({ ...waiting, lastGoodAt })])]);
    const view = renderAt("/plugins?plugin=data-hub");
    await screen.findByRole("button", { name: "Pause" });
    await waitFor(() => expect(mocks.datasetFailures).toBe(0));
    await waitFor(() => expect(screen.queryAllByRole("link", { name: /^Place on a page for / })).toHaveLength(links));
    view.unmount();
  }
});

it("offers approval, not placement, while the first feed waits", async () => {
  serve([status(true, [connection({})])]);
  renderAt("/plugins?plugin=data-hub");
  expect(await screen.findByRole("button", { name: "Approve" })).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Place on a page for / })).toBeNull();
});

it("links an approved plugin dataset to the page picker", async () => {
  serve([status(true, [connection({ lastGoodAt: "2026-12-03T12:00:00Z", authorizedConfigRevision: 1, pendingCommit: null })])]);
  renderAt("/plugins?plugin=data-hub");
  expect(await screen.findByRole("link", { name: /^Place on a page for / })).toHaveAttribute("href", "/content?figure=rates");
});

describe("charts for pages", () => {
  const embeds = [{ id: "price", title: "Price chart", entry: "embeds/price.html", datasets: ["electricity"], scripted: false },
    { id: "live", title: "Live chart", entry: "embeds/live.html", datasets: ["electricity"], scripted: true }];
  const row = { plugin: "data-hub", pluginName: "Data Hub", digest: "a".repeat(64), datasetKey: "electricity", problem: null };
  const withEmbeds = (enabled: boolean) => {
    const plugin = status(enabled, [connection({ lastGoodAt: "2026-12-03T12:00:00Z", authorizedConfigRevision: 1, pendingCommit: null })]);
    plugin.activeVersion.manifest.embeds = embeds;
    serve([plugin]);
    const served = mocks.postFunction.getMockImplementation()!;
    mocks.postFunction.mockImplementation(async (endpoint: string, token: string, body: { action: string }) => {
      if (body.action === "embeds") return { embeds: [{ ...row, ...embeds[0], datasetId: "rates" }, { ...row, ...embeds[1], datasetId: null, problem: "scripts" },
        { ...row, ...embeds[0], plugin: "another", title: "Another plugin's chart", datasetId: "rates" }] };
      if (body.action === "figure") return { figure: { datasetId: "rates" } };
      return served(endpoint, token, body);
    });
    return renderAt("/plugins?plugin=data-hub");
  };

  it("previews each chart and links it to the page picker, or says why it cannot be placed", async () => {
    withEmbeds(true);
    expect(await screen.findByText("Preview of Price chart")).toBeVisible();
    expect(screen.getByRole("link", { name: "Place on a page: Price chart" })).toHaveAttribute("href", "/content?figure=rates.data-hub.price");
    expect(screen.getByText("This chart runs scripts, so Boardwalk does not show it on pages.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Place on a page: Live chart" })).toBeNull();
    expect(screen.queryByText(/Another plugin's chart/)).toBeNull();
  });
  it("drops an old preview when the chart loses its feed or the next read fails", async () => {
    let datasetId: string | null = "rates";
    let fail = false;
    withEmbeds(true);
    const served = mocks.postFunction.getMockImplementation()!;
    mocks.postFunction.mockImplementation(async (endpoint: string, token: string, body: { action: string }) => {
      if (body.action === "embeds") return { embeds: [{ ...row, ...embeds[0], datasetId, problem: datasetId ? null : "feed" }] };
      if (body.action === "figure" && fail) throw new Error("The figure is offline.");
      const reply = await served(endpoint, token, body);
      return body.action === "status" ? structuredClone(reply) : reply;
    });
    const refresh = async () => fireEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText("Preview of Price chart")).toBeVisible();
    fail = true;
    await refresh();
    expect(await screen.findByText(/The figure is offline\./)).toBeVisible();
    expect(screen.queryByText("Preview of Price chart")).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Preview of Price chart")).toBeVisible();
    datasetId = null;
    await refresh();
    expect(await screen.findByText(/after a publisher approves the first feed/)).toBeVisible();
    expect(screen.queryByText("Preview of Price chart")).toBeNull();
  });
  it("offers no chart of a plugin that is off", async () => {
    withEmbeds(false);
    expect(await screen.findByText("Turn the plugin on to see its charts and place them.")).toBeVisible();
    expect(screen.queryByText(/^Preview of/)).toBeNull();
    expect(screen.queryByRole("link", { name: /^Place on a page: / })).toBeNull();
  });
});

describe("plugin updates", () => {
  it("checks once on open and on Check for updates, and installs a reviewed build by its digest", async () => {
    mocks.update = available;
    serve([status(true, [])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(await within(detail).findByRole("button", { name: "Review update" })).toBeEnabled();
    expect(within(detail).getByText("Update available", { exact: true })).toBeInTheDocument();
    expect(calls("checkUpdate")).toHaveLength(1);
    expect(calls("checkUpdate")[0][2]).toEqual({ action: "checkUpdate", pluginId: "data-hub" });

    fireEvent.click(within(detail).getByRole("button", { name: "Review update" }));
    const dialog = screen.getByRole("dialog", { name: "Update Data Hub to v1.3.0?" });
    expect(await within(dialog).findByText(/These are the files Boardwalk stored from that build/)).toBeInTheDocument();
    expect(calls("reviewUpdate")[0][2]).toEqual({ action: "reviewUpdate", pluginId: "data-hub", tag: "v1.3.0", commit: NEXT });
    expect(within(dialog).getByText("Reads approved Boardwalk datasets")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: /77777777/ })).toHaveAttribute("href", `https://github.com/owner/data-hub/commit/${NEXT}`);
    mocks.update = { state: "current", release: available.release, commit: NEXT };
    fireEvent.click(within(dialog).getByRole("button", { name: "Install update" }));
    await waitFor(() => expect(calls("applyUpdate")).toHaveLength(1));
    expect(calls("applyUpdate")[0][2]).toEqual({ action: "applyUpdate", pluginId: "data-hub", versionId: `data-hub-${NEXT}`, digest: "8".repeat(64), baseVersion: 4 });
    // The check runs again after the update, and the plugin's heading takes focus.
    expect(await within(detail).findByText("Up to date.")).toBeInTheDocument();
    expect(calls("checkUpdate")).toHaveLength(2);
    await waitFor(() => expect(within(detail).getByRole("heading", { name: "Data Hub", level: 2 })).toHaveFocus());

    // Actions on the plugin read its status again without another GitHub check; Check for updates does both.
    fireEvent.click(within(detail).getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(calls("checkUpdate")).toHaveLength(3));
  });

  it("shows the GitHub source of a prerelease with no passing build for reading only", async () => {
    mocks.update = { ...available, release: { ...available.release, prerelease: true } };
    mocks.updateReview = updateReview("github");
    serve([status(true, [])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    fireEvent.click(await within(detail).findByRole("button", { name: "Review update" }));
    const dialog = screen.getByRole("dialog", { name: "Update Data Hub to v1.3.0?" });
    expect(await within(dialog).findByText(/waits for its code review\.$/)).toBeInTheDocument();
    expect(within(dialog).getByText(/This is the source on GitHub, for reading only/)).toBeInTheDocument();
    expect(within(dialog).getByText("This release is a prerelease.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Install update" })).toBeNull();
    expect(calls("applyUpdate")).toHaveLength(0);
  });

  it("starts the exact release build and checks its review without leaving Boardwalk", async () => {
    const unbuilt = updateReview("github");
    mocks.update = available;
    mocks.updateReview = { ...unbuilt, review: { ...unbuilt.review, build: { state: "none", reason: null }, canStartBuild: true, run: null } };
    serve([status(true, [])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    fireEvent.click(await within(detail).findByRole("button", { name: "Review update" }));
    const dialog = screen.getByRole("dialog", { name: "Update Data Hub to v1.3.0?" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Start trusted build" }));
    expect(await within(dialog).findByText("Boardwalk requested the build from GitHub.")).toBeVisible();
    expect(calls("startUpdateBuild")[0][2]).toEqual({ action: "startUpdateBuild", pluginId: "data-hub", tag: "v1.3.0", commit: NEXT });
    expect(within(dialog).getByRole("button", { name: "Start trusted build" })).toBeDisabled();

    mocks.updateReview = unbuilt;
    fireEvent.click(within(dialog).getByRole("button", { name: "Check build status" }));
    expect(await within(dialog).findByText(/waits for its code review/)).toBeVisible();
    expect(calls("reviewUpdate")[1][2]).toEqual({ action: "reviewUpdate", pluginId: "data-hub", tag: "v1.3.0", commit: NEXT });
    expect(within(dialog).queryByRole("button", { name: "Install update" })).toBeNull();
  });

  it("stops a requested build, offers a new start, and names the files of a failed one", async () => {
    const unbuilt = updateReview("github");
    const withBuild = (review: object) => ({ ...unbuilt, review: { ...unbuilt.review, ...review } });
    mocks.update = available;
    mocks.updateReview = withBuild({ build: { state: "none", reason: null }, canStartBuild: true });
    serve([status(true, [])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    fireEvent.click(await within(detail).findByRole("button", { name: "Review update" }));
    const dialog = screen.getByRole("dialog", { name: "Update Data Hub to v1.3.0?" });
    const steps = () => within(within(dialog).getByRole("list", { name: "Trusted build" })).getAllByRole("listitem")
      .map((item) => item.lastElementChild!.textContent);
    const start = await within(dialog).findByRole("button", { name: "Start trusted build" });
    const stop = within(dialog).getByRole("button", { name: "Stop build" });
    expect(steps()).toEqual(["Not started", "Not started", "Not started", "Not started"]);
    expect(stop).toBeDisabled();
    fireEvent.click(start);
    await waitFor(() => expect(stop).toBeEnabled());
    expect(steps()).toEqual(["In progress", "Not started", "Not started", "Not started"]);

    fireEvent.click(stop);
    fireEvent.click(stop);
    expect(await within(dialog).findByText(/Boardwalk will not use the stopped one/)).toBeVisible();
    expect(calls("stopUpdateBuild").map((call) => call[2])).toEqual([{ action: "stopUpdateBuild", pluginId: "data-hub", commit: NEXT, buildRequest: BUILD_REQUEST }]);
    expect(steps()).toEqual(["Done", "Stopped", "Not started", "Not started"]);
    expect(start).toBeEnabled();
    expect(stop).toBeDisabled();

    mocks.updateReview = withBuild({ build: { state: "failed", reason: null }, canStartBuild: true, run: { state: "sent", url: null },
      problems: [{ path: "samples/rates.json", message: "data/value: must be <= 50" }] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Check build status" }));
    expect(await within(dialog).findByText("samples/rates.json")).toBeVisible();
    expect(steps()).toEqual(["Done", "Done", "Failed", "Not started"]);
  });

  it("keeps the page usable when GitHub cannot be checked, and never checks for staff who do not manage plugins", async () => {
    mocks.updateFailure = "This repository is not the one staff approved for the plugin.";
    serve([status(true, [])]);
    const view = renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(await within(detail).findByText("This repository is not the one staff approved for the plugin.")).toBeInTheDocument();
    expect(within(detail).getByRole("switch", { name: "Plugin enabled" })).toBeEnabled();
    expect(within(detail).queryByRole("button", { name: "Review update" })).toBeNull();
    view.unmount();

    mocks.admin = false;
    vi.clearAllMocks();
    serve([status(true, [])]);
    renderAt("/plugins?plugin=data-hub");
    const staff = await screen.findByRole("article", { name: "Data Hub" });
    fireEvent.click(within(staff).getByRole("button", { name: "Refresh status" }));
    await waitFor(() => expect(calls("status").length).toBeGreaterThan(1));
    expect(calls("checkUpdate")).toHaveLength(0);
    expect(within(staff).queryByText(/newest release|Checking GitHub/)).toBeNull();
  });
});

describe("the dataset window over a plugin", () => {
  const PLUGIN = "?plugin=data-hub";
  const WINDOW = `${PLUGIN}&panel=datasets&connectionKey=electricity`;
  type Dataset = Record<string, unknown> & { id: string; approvedReleaseId: string | null; archived: boolean };
  const dataset = (patch: object): Dataset => ({ id: "rates", title: "Utility rates", ownerUid: "staff", version: 1, state: "approved",
    archived: false, canEdit: true, canApprove: true, workingRelease: templateFeed.data, workingReleaseId: "r1", approvedReleaseId: "r1", ...patch });

  /** Keeps datasets as the server does, so the page can only show a new state that it read again. */
  function open(connections: PluginConnection[], search = PLUGIN, stored = [dataset({})]) {
    serve([status(true, connections)]);
    const plugins = mocks.postFunction.getMockImplementation()!;
    mocks.postFunction.mockImplementation(async (endpoint, token, body) => {
      if (endpoint !== "cmsDatasets") return body.action === "datasetSample"
        ? { sample: { title: "New rates", release: templateFeed.data } } : plugins(endpoint, token, body);
      const current = stored.find((item) => item.id === body.id);
      const put = (next: Dataset) => { stored = [next, ...stored.filter((item) => item.id !== next.id)]; return { dataset: next }; };
      if (body.action === "list") return { datasets: stored.filter((item) => !body.approvedOnly || (item.approvedReleaseId && !item.archived)), nextCursor: null };
      if (body.action === "get") return { dataset: current, useCount: 0, affectedUseCount: 0, uses: [] };
      if (body.action === "save") return put(dataset({ ...current, id: current?.id ?? "new-rates", title: body.title, workingRelease: body.release, state: "draft",
        approvedReleaseId: current?.approvedReleaseId ?? null }));
      if (body.action === "review") return put({ ...current!, state: "review" });
      if (body.action === "approve") return put({ ...current!, state: "approved", approvedReleaseId: "r1" });
      throw new Error(`Unexpected ${body.action}`);
    });
    const router = createMemoryRouter([{ path: "/plugins", element: <PluginsRoute /> }], { initialEntries: ["/plugins", `/plugins${search}`] });
    render(<ContentQuickActionsBoundary value={null}><RouterProvider router={router} /></ContentQuickActionsBoundary>);
    return router;
  }
  const search = (router: ReturnType<typeof open>) => router.state.location.pathname + router.state.location.search;
  const datasetCalls = (action: string) => mocks.postFunction.mock.calls.filter(([endpoint, , body]) => endpoint === "cmsDatasets" && body.action === action);

  /** Keeps the window's answer to one request back until `arrive`. */
  function hold(action: string, held?: object) {
    const answer = mocks.postFunction.getMockImplementation()!;
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => { arrive = resolve; });
    const asked = vi.fn();
    mocks.postFunction.mockImplementation(async (endpoint, token, body) => {
      if (body.action !== action || body.approvedOnly) return answer(endpoint, token, body);
      asked();
      await arrived;
      return held ?? answer(endpoint, token, body);
    });
    return { arrive: () => arrive(), asked: () => waitFor(() => expect(asked).toHaveBeenCalled()) };
  }

  it("makes, approves and connects a dataset from the example without leaving the plugin", async () => {
    const router = open([]);
    fireEvent.click(await screen.findByRole("link", { name: /^Create from example for / }));
    const dialog = await screen.findByRole("dialog", { name: "Edit dataset" });
    expect(await within(dialog).findByDisplayValue("New rates")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(search(router)).toBe(`/plugins${WINDOW}&dataset=new-rates`));
    // A draft with no approved release cannot be connected yet.
    expect(within(dialog).queryByRole("button", { name: "Choose this dataset" })).toBeNull();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Request review" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: /^Approve release/ }));
    const chooseThis = await within(dialog).findByRole("button", { name: "Choose this dataset" });
    await waitFor(() => expect(chooseThis).toBeEnabled());
    fireEvent.click(chooseThis);
    await waitFor(() => expect(search(router)).toBe(`/plugins${PLUGIN}`));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit dataset" })).toBeNull());
    // The new dataset is listed without a reload, already chosen.
    expect(await screen.findByRole("option", { name: "New rates" })).toBeInTheDocument();
    expect(screen.getByLabelText("Boardwalk dataset")).toHaveValue("new-rates");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Connect Electricity rates?" })).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(calls("connect")[0]?.[2]).toMatchObject({ pluginId: "data-hub", datasetKey: "electricity", datasetId: "new-rates" }));
    expect(datasetCalls("save")).toHaveLength(1);
  });

  it("opens the connected dataset from its address, and Back closes the window before it leaves the plugin", async () => {
    const router = open([connection({})]);
    const link = await screen.findByRole("link", { name: "Utility rates" });
    link.focus();
    fireEvent.click(link);
    expect(await screen.findByDisplayValue("Utility rates")).toBeInTheDocument();
    expect(search(router)).toBe(`/plugins${WINDOW}&dataset=rates`);
    fireEvent.click(screen.getByRole("button", { name: "Back to datasets" }));
    await screen.findByRole("dialog", { name: "Datasets" });
    await act(() => router.navigate(-1));
    expect(search(router)).toBe(`/plugins${PLUGIN}`);
    expect(screen.queryByRole("dialog", { name: "Datasets" })).toBeNull();
    expect(screen.getByRole("link", { name: "Utility rates" })).toHaveFocus();
  });

  it("opens on a reload, and chooses another dataset from the list", async () => {
    const router = open([connection({})], WINDOW, [dataset({}), dataset({ id: "outages", title: "Outage minutes" })]);
    const dialog = await screen.findByRole("dialog", { name: "Datasets" });
    const item = (await within(dialog).findByText("Outage minutes")).closest("li")!;
    fireEvent.click(within(item).getByRole("button", { name: "Choose" }));
    await waitFor(() => expect(search(router)).toBe(`/plugins${PLUGIN}`));
    expect(screen.getByLabelText("Boardwalk dataset")).toHaveValue("outages");
    expect(screen.getByRole("heading", { name: "Data Hub" })).toHaveFocus();
    // The connected dataset chosen after another one leaves no change to confirm.
    fireEvent.click(screen.getByRole("link", { name: /^Open datasets for / }));
    const again = await screen.findByRole("dialog", { name: "Datasets" });
    fireEvent.click(within((await within(again).findByText("Utility rates")).closest("li")!).getByRole("button", { name: "Choose" }));
    await waitFor(() => expect(search(router)).toBe(`/plugins${PLUGIN}`));
    expect(screen.getByLabelText("Boardwalk dataset")).toHaveValue("");
  });

  it("saves an example and closes when a person saves to leave", async () => {
    const router = open([]);
    fireEvent.click(await screen.findByRole("link", { name: /^Create from example for / }));
    await screen.findByDisplayValue("New rates");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save and leave" }));
    await waitFor(() => expect(search(router)).toBe(`/plugins${PLUGIN}`));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit dataset" })).toBeNull());
    expect(datasetCalls("save")).toHaveLength(1);
  });

  it("asks about an unsaved example from the moment it shows", async () => {
    const router = open([]);
    const { arrive } = hold("datasetSample");
    fireEvent.click(await screen.findByRole("link", { name: /^Create from example for / }));
    await screen.findByText("Loading dataset details…");
    // Clicks Close in the same step that ends the load, with no wait in which later React work could finish.
    const clicked = new Promise<void>((resolve) => {
      const watch = new MutationObserver(() => {
        if (screen.queryByText("Loading dataset details…")) return;
        watch.disconnect();
        screen.getByRole("button", { name: "Close" }).click();
        resolve();
      });
      watch.observe(document.body, { subtree: true, childList: true });
    });
    arrive();
    await waitFor(() => clicked);
    expect(await screen.findByRole("button", { name: "Save and leave" })).toBeInTheDocument();
    expect(search(router)).toContain("panel=datasets");
  });

  it.each([
    ["the dataset list", WINDOW, "list"],
    ["a dataset", `${WINDOW}&dataset=rates`, "get"],
    ["an example", `${WINDOW}&samplePlugin=data-hub&sampleDataset=electricity`, "datasetSample"],
  ].flatMap(([name, address, action]) => ["Back", "Close"].map((exit) => [exit, name, address, action])))("leaves at once by %s while %s loads", async (exit, _name, address, action) => {
    const router = open([connection({})]);
    const { arrive, asked } = hold(action);
    await screen.findByRole("link", { name: "Utility rates" });
    await act(() => router.navigate(`/plugins${address}`));
    await asked();
    if (exit === "Back") await act(() => router.navigate(-1));
    else fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(search(router)).toBe(`/plugins${PLUGIN}`));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => arrive());
    expect(search(router)).toBe(`/plugins${PLUGIN}`);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the page that Back opened when an earlier read answers late", async () => {
    const router = open([connection({})], WINDOW);
    const { arrive, asked } = hold("release", { release: templateFeed.data });
    await screen.findByRole("button", { name: "Edit dataset" });
    await act(() => router.navigate(`/plugins${WINDOW}&dataset=rates`));
    fireEvent.click(await screen.findByRole("button", { name: "Start next reporting release" }));
    await asked();
    await act(() => router.navigate(-1));
    expect(await screen.findByRole("dialog", { name: "Datasets" })).toBeInTheDocument();
    await act(async () => arrive());
    // The late release leaves no unsaved change behind, so the next Back asks nothing.
    await act(() => router.navigate(-1));
    expect(router.state.location.search).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks nothing about discarded changes while the next page loads", async () => {
    const router = open([connection({})], `${WINDOW}&dataset=rates`);
    fireEvent.change(await screen.findByDisplayValue("Utility rates"), { target: { value: "Changed rates" } });
    const { asked } = hold("list");
    fireEvent.click(screen.getByRole("button", { name: "Back to datasets" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard and leave" }));
    await asked();
    await act(() => router.navigate(-1));
    expect(screen.queryByRole("button", { name: "Save and leave" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Datasets" })).toBeNull();
  });

  it("asks before unsaved changes are lost, from Close and from Back", async () => {
    const router = open([connection({})]);
    fireEvent.click(await screen.findByRole("link", { name: "Utility rates" }));
    const title = await screen.findByDisplayValue("Utility rates");
    fireEvent.change(title, { target: { value: "Changed rates" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(title).toHaveValue("Changed rates");
    await act(() => router.navigate(-1));
    expect(search(router)).toBe(`/plugins${WINDOW}&dataset=rates`);
    fireEvent.click(await screen.findByRole("button", { name: "Save and leave" }));
    // The saved title shows on the plugin without a reload.
    expect(await screen.findByRole("link", { name: "Changed rates" })).toBeInTheDocument();
    expect(search(router)).toBe(`/plugins${PLUGIN}`);
    expect(datasetCalls("save")).toHaveLength(1);
  });
});
