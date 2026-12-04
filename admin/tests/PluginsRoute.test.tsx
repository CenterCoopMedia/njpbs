import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginsRoute } from "../src/routes/PluginsRoute";
import type { PluginConnection, PluginStatus } from "../src/lib/plugins";

const mocks = vi.hoisted(() => ({ postFunction: vi.fn(), admin: true, failPause: false, datasetFailures: 0, installed: false, requestFailures: 0 }));

vi.mock("../src/lib/functions", () => ({ postFunction: mocks.postFunction }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: async () => "staff-token" }) }));
vi.mock("../src/routes/ShellContext", () => ({ useShell: () => ({ principal: { id: "staff" } }) }));
vi.mock("../src/routes/RequireCapability", () => ({
  RequireCapability: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../src/lib/access", () => ({ canApproveDatasets: () => true, canManageSettings: () => mocks.admin }));

const COMMIT = "a".repeat(40);
const connection = (patch: Partial<PluginConnection>): PluginConnection => ({
  pluginId: "data-hub", datasetKey: "electricity", config: { datasetId: "rates" }, version: 3, configRevision: 1,
  authorizedConfigRevision: null, paused: false, lastCheckAt: "2026-12-03T12:00:00Z", lastSourceSuccessAt: "2026-12-03T12:00:00Z",
  lastGoodAt: null, lastHoldReason: null, holdKind: null, feedFailure: null, pendingCommit: "b".repeat(40),
  pendingGeneratedAt: "2026-12-03T11:00:00Z", pendingPointCount: 12, ...patch,
});
const status = (enabled: boolean, connections: PluginConnection[]): PluginStatus => ({
  plugin: { id: "data-hub", name: "Data Hub", repository: "owner/data-hub", enabled, version: 4, activeVersionId: `data-hub-${COMMIT}`,
    screenAudience: "editor", installedAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z" },
  activeVersion: { id: `data-hub-${COMMIT}`, commit: COMMIT, manifestDigest: "c".repeat(64), iconDigest: null,
    schemaDigests: { electricity: "d".repeat(64) },
    manifest: { name: "Data Hub", version: "1.2.0", description: "New Jersey figures with sources.", summary: "Figures for New Jersey stories.",
      publisher: "NJ Spotlight News", features: ["Monthly electricity prices", "Sources on every figure"], permissions: ["datasets:connect"],
      datasets: [{ key: "electricity", title: "Electricity rates", kind: "dataset-release", schema: "schemas/electricity.json" }] } },
  connections,
});

/** Answers each cmsPlugins and cmsDatasets call; datasets come in two pages. */
function serve(plugins: PluginStatus[], detail: PluginStatus | undefined = plugins[0]) {
  mocks.postFunction.mockImplementation(async (endpoint: string, _token: string, body: { action: string; cursor?: string; after?: unknown }) => {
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
      return { preview: { pluginId: "data-hub", repository: "owner/data-hub", commit: COMMIT, installed: mocks.installed,
        manifest: { ...manifest, permissions: ["datasets:connect", "screens"] }, manifestDigest, schemaDigests, icon: null } };
    }
    if (body.action === "install") return { plugin: { ...status(false, []).plugin } };
    if (body.action === "requests") {
      if (mocks.requestFailures > 0) { mocks.requestFailures -= 1; throw new Error("offline"); }
      return body.after
        ? { next: null, requests: [{ id: "+new:staff-2", subject: null, pluginName: null, note: "A tide gauge plugin.", requestedByName: null,
          requestedAt: "2026-12-02T09:00:00Z" }] }
        : { next: { at: "2026-12-03T09:00:00Z", id: "data-hub:staff-1" }, requests: [{ id: "data-hub:staff-1", subject: "data-hub",
          pluginName: "Data Hub", note: "Please turn it on for the rates story.", requestedByName: "Pat Publisher", requestedAt: "2026-12-03T09:00:00Z" }] };
    }
    if (body.action === "dismissRequest") return { dismissed: "data-hub:staff-1" };
    if (body.action === "request") return { request: { id: "+new:staff", subject: null, pluginName: null, note: "x", requestedByName: null,
      requestedAt: "2026-12-03T09:00:00Z" } };
    if (body.action === "enable") return { plugin: { ...status(true, []).plugin } };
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
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

describe("plugin library", () => {
  it("lists each plugin as a card with its branding and status, and installs one off after showing the full commit", async () => {
    serve([status(false, [])]);
    renderAt();
    const card = await screen.findByRole("link", { name: /Data Hub/ });
    expect(card).toHaveAttribute("href", "/plugins?plugin=data-hub");
    expect(within(card).getByText("NJ Spotlight News")).toBeInTheDocument();
    expect(within(card).getByText("Figures for New Jersey stories.")).toBeInTheDocument();
    expect(within(card).getByText("Off")).toBeInTheDocument();
    expect(within(card).getByText("DH")).toBeInTheDocument();
    // One plugin leaves room for the steps that explain plugins.
    const steps = screen.getByRole("region", { name: "How plugins work" });
    expect(within(steps).getByRole("link", { name: "Boardwalk data plugin template on GitHub (opens in a new tab)" }))
      .toHaveAttribute("href", "https://github.com/CenterCoopMedia/boardwalk-plugin-template");

    fireEvent.click(screen.getByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("Repository"), { target: { value: "owner/data-hub" } });
    fireEvent.change(within(dialog).getByLabelText("Commit"), { target: { value: COMMIT.slice(0, 7) } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    expect(within(dialog).getByText("Use a full 40-character commit SHA.")).toBeInTheDocument();
    expect(calls("preview")).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText("Commit"), { target: { value: COMMIT } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    // The preview reads the commit first; every permission shows in plain words before install.
    expect(await within(dialog).findByRole("heading", { name: "Install this plugin?" })).toBeInTheDocument();
    expect(calls("preview")[0][2]).toEqual({ action: "preview", repository: "owner/data-hub", commit: COMMIT });
    expect(within(dialog).getByText(COMMIT)).toBeInTheDocument();
    expect(within(dialog).getByText("Sends data updates to the datasets it is connected to")).toBeInTheDocument();
    expect(within(dialog).getByText("Adds its own staff screens")).toBeInTheDocument();
    expect(within(dialog).getByText("Electricity rates")).toBeInTheDocument();
    expect(within(dialog).getByText("c".repeat(64))).toBeInTheDocument();
    expect(within(dialog).getByText(/stays off until an admin turns it on/)).toBeInTheDocument();
    expect(calls("install")).toHaveLength(0);
    const audience = within(dialog).getByLabelText(/Who sees its screens/);
    expect(audience).toHaveValue("admin");
    fireEvent.change(audience, { target: { value: "publisher" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await screen.findByText("Data Hub is installed and off. Open it to turn it on.")).toBeInTheDocument();
    expect(calls("install")[0][2]).toEqual({ action: "install", repository: "owner/data-hub", commit: COMMIT, screenAudience: "publisher", baseVersion: 0 });
  });

  it("opens a detail view with the description, features and version, and asks an admin before turning it on", async () => {
    serve([status(false, [])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByText("New Jersey figures with sources.")).toBeInTheDocument();
    expect(within(detail).getByText("Monthly electricity prices")).toBeInTheDocument();
    expect(within(detail).getByText("Sends data updates to the datasets it is connected to")).toBeInTheDocument();
    expect(within(detail).getByText("1.2.0")).toBeInTheDocument();
    expect(within(detail).getByText("Editors and above")).toBeInTheDocument();
    expect(within(detail).getByText("Turn the plugin on before you connect its datasets.")).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole("button", { name: "Turn on" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Turn on Data Hub?" })).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(calls("enable")).toHaveLength(1));
    expect(calls("enable")[0][2]).toEqual({ action: "enable", pluginId: "data-hub", baseVersion: 4 });
  });

  it("lets a publisher approve, pause a held connection and change a connection's dataset at its version", async () => {
    mocks.admin = false;
    mocks.failPause = true;
    const dropped = connection({ datasetKey: "gas", pendingCommit: null, lastHoldReason: "The source is not answering.", holdKind: "source", version: 7 });
    serve([status(true, [connection({}), dropped])]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).queryByRole("button", { name: /Turn (on|off)/ })).toBeNull();
    const rates = within(detail).getByText("Electricity rates").closest("li")!;
    expect(within(rates).getByText("Waiting for approval")).toBeInTheDocument();
    expect(within(rates).getByText(/12 data points/)).toBeInTheDocument();
    expect(within(rates).getByText("Feed commit").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(within(rates).getByRole("button", { name: "Approve" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Approve the waiting feed for Electricity rates?" }))
      .getByRole("button", { name: "Approve and publish" }));
    await waitFor(() => expect(calls("approve")).toHaveLength(1));
    expect(calls("approve")[0][2]).toEqual({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", baseVersion: 3 });

    // A dataset a newer version dropped stays listed, held, with its pause.
    const gas = within(detail).getByText("gas").closest("li")!;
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
    fireEvent.click(within(screen.getByRole("dialog", { name: "Change the dataset for Electricity rates?" })).getByRole("button", { name: "Change dataset" }));
    await waitFor(() => expect(calls("connect")).toHaveLength(1));
    expect(calls("connect")[0][2]).toEqual({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: "outages", baseVersion: 3 });

    mocks.failPause = false;
    serve([], status(true, [connection({}), { ...dropped, paused: true }]));
    fireEvent.click(within(gas).getByRole("button", { name: "Pause" }));
    expect(await within(gas).findByText("Paused")).toBeInTheDocument();
    expect(within(gas).queryByText(/Pause the connection to free its place/)).toBeNull();
    expect(within(gas).queryByText(/The source is not answering/)).toBeNull();
    expect(within(detail).getByText("Needs approval")).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole("link", { name: "All plugins" }));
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
    await screen.findByRole("button", { name: "Turn on" });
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
    fireEvent.change(within(dialog).getByLabelText("Repository"), { target: { value: "owner/data-hub" } });
    fireEvent.change(within(dialog).getByLabelText("Commit"), { target: { value: COMMIT } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    expect(await within(dialog).findByText(/A plugin with the id data-hub is installed/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Install" })).toBeDisabled();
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
    expect(await within(dialog).findByText("Admins see your request on the Plugins page.")).toBeInTheDocument();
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
    expect(calls("dismissRequest")[0][2]).toEqual({ action: "dismissRequest", requestId: "data-hub:staff-1" });
    expect(within(requests).getByText("Please turn it on for the rates story.")).toBeInTheDocument();
    // Older requests load below, after the last one shown.
    fireEvent.click(within(requests).getByRole("button", { name: "Show older requests" }));
    expect(await within(requests).findByText("A tide gauge plugin.")).toBeInTheDocument();
    expect(calls("requests")[1][2]).toEqual({ action: "requests", after: { at: "2026-12-03T09:00:00Z", id: "data-hub:staff-1" } });
    expect(within(requests).queryByRole("button", { name: "Show older requests" })).toBeNull();
  });

  it("drops an older page that answers after the request list was read again", async () => {
    serve([status(false, [])]);
    let answerOlder: (value: unknown) => void = () => undefined;
    const base = mocks.postFunction.getMockImplementation()!;
    mocks.postFunction.mockImplementation((endpoint: string, token: string, body: { action: string; after?: unknown }, ...rest: unknown[]) =>
      endpoint === "cmsPlugins" && body.action === "requests" && body.after
        ? new Promise((resolve) => { answerOlder = resolve; }) : base(endpoint, token, body, ...rest));
    renderAt();
    const requests = await screen.findByRole("region", { name: "Requests from staff" });
    fireEvent.click(within(requests).getByRole("button", { name: "Show older requests" }));
    // An install reads the list again while the older page is still on its way.
    fireEvent.click(screen.getByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("Repository"), { target: { value: "owner/data-hub" } });
    fireEvent.change(within(dialog).getByLabelText("Commit"), { target: { value: COMMIT } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install" }));
    await waitFor(() => expect(calls("requests").filter(([, , body]) => !body.after)).toHaveLength(2));
    answerOlder({ next: null, requests: [{ id: "+new:stale", subject: null, pluginName: null, note: "Stale older page.", requestedByName: null,
      requestedAt: "2026-12-01T09:00:00Z" }] });
    await waitFor(() => expect(within(requests).getByRole("button", { name: "Show older requests" })).toBeEnabled());
    expect(within(requests).queryByText("Stale older page.")).toBeNull();
  });

  it("waits for a request list read in progress before it reads an older page", async () => {
    serve([status(false, [])]);
    let answerFirst: (value: unknown) => void = () => undefined;
    let hold = false;
    const base = mocks.postFunction.getMockImplementation()!;
    mocks.postFunction.mockImplementation((endpoint: string, token: string, body: { action: string; after?: unknown }, ...rest: unknown[]) =>
      endpoint === "cmsPlugins" && body.action === "requests" && !body.after && hold
        ? new Promise((resolve) => { answerFirst = resolve; }) : base(endpoint, token, body, ...rest));
    renderAt();
    const requests = await screen.findByRole("region", { name: "Requests from staff" });
    hold = true;
    fireEvent.click(screen.getByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("Repository"), { target: { value: "owner/data-hub" } });
    fireEvent.change(within(dialog).getByLabelText("Commit"), { target: { value: COMMIT } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install" }));
    // While the new first page is on its way, the old cursor cannot be used.
    await waitFor(() => expect(within(requests).getByRole("button", { name: "Show older requests" })).toBeDisabled());
    fireEvent.click(within(requests).getByRole("button", { name: "Show older requests" }));
    expect(calls("requests").filter(([, , body]) => body.after)).toHaveLength(0);
    answerFirst({ next: { at: "2026-12-03T10:00:00Z", id: "data-hub:staff-9" }, requests: [{ id: "data-hub:staff-9", subject: "data-hub",
      pluginName: "Data Hub", note: "A newer request.", requestedByName: null, requestedAt: "2026-12-03T10:00:00Z" }] });
    expect(await within(requests).findByText("A newer request.")).toBeInTheDocument();
    fireEvent.click(within(requests).getByRole("button", { name: "Show older requests" }));
    await waitFor(() => expect(calls("requests").filter(([, , body]) => body.after)).toHaveLength(1));
    expect(calls("requests").filter(([, , body]) => body.after)[0][2].after).toEqual({ at: "2026-12-03T10:00:00Z", id: "data-hub:staff-9" });
  });

  it("says when the staff requests could not be read and reads them again on request", async () => {
    mocks.requestFailures = 1;
    serve([status(false, [])]);
    renderAt();
    const failure = await screen.findByText("Boardwalk could not read the requests from staff.", { exact: false });
    expect(screen.getByRole("link", { name: /Data Hub/ })).toBeInTheDocument();
    fireEvent.click(within(failure.closest(".inline-message, [role=alert]") as HTMLElement).getByRole("button", { name: "Try again" }));
    const requests = await screen.findByRole("region", { name: "Requests from staff" });

    // A later read that fails keeps the rows it had and still says so, with a retry.
    mocks.requestFailures = 1;
    fireEvent.click(screen.getByRole("button", { name: "Install a plugin" }));
    const dialog = screen.getByRole("dialog", { name: "Install a plugin" });
    fireEvent.change(within(dialog).getByLabelText("Repository"), { target: { value: "owner/data-hub" } });
    fireEvent.change(within(dialog).getByLabelText("Commit"), { target: { value: COMMIT } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Review install" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Install" }));
    expect(await within(requests).findByText("Boardwalk could not read the requests from staff.", { exact: false })).toBeInTheDocument();
    expect(within(requests).getByText("Please turn it on for the rates story.")).toBeInTheDocument();
    expect(within(requests).queryByRole("button", { name: "Show older requests" })).toBeNull();
    fireEvent.click(within(requests).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(requests).queryByText("Boardwalk could not read the requests from staff.", { exact: false })).toBeNull());
    expect(within(requests).getByRole("button", { name: "Show older requests" })).toBeEnabled();
  });

  it("shows a plain value for a plugin record with no screen audience", async () => {
    const record = status(false, []);
    delete (record.plugin as Partial<typeof record.plugin>).screenAudience;
    serve([record]);
    renderAt("/plugins?plugin=data-hub");
    const detail = await screen.findByRole("article", { name: "Data Hub" });
    expect(within(detail).getByText("Not chosen")).toBeInTheDocument();
  });
});
