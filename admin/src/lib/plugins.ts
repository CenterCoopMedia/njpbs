import { postFunction } from "./functions";
import type { AccessTier } from "../../../packages/content-core/src/rbac";
import type { DatasetRelease } from "../../../packages/content-core/src/datasets";
import type { PluginEmbed, PluginPermission, PluginScreen } from "../../../packages/content-core/src/plugins";
import type { PluginAuthorProvider } from "../../../packages/content-core/src/plugin-review";

// The plugin page's calls to cmsPlugins (docs/cms/plugins.md). The server checks every role:
// listing, connecting and approving need datasets.approve; install, the off switch and the update
// check, review and apply need settings.manage.

export interface PluginRecord {
  id: string;
  name: string;
  repository: string;
  enabled: boolean;
  version: number;
  activeVersionId: string;
  /** The lowest access level that sees the plugin's screens. */
  screenAudience: AccessTier;
  installedAt: string;
  updatedAt: string;
}

export interface PluginManifestDataset {
  key: string;
  title: string;
  kind: string;
  schema: string;
}

export interface PluginManifest {
  name: string;
  description: string;
  version: string;
  permissions: PluginPermission[];
  datasets: PluginManifestDataset[];
  /** GitHub logins, at least one (functions/lib/plugins.js). */
  maintainers: string[];
  /** Optional branding, pinned with the code (docs/plugins/author-guide.md, section 4). */
  summary?: string;
  publisher?: string;
  features?: string[];
  icon?: string;
  /** Older versions have no list. */
  screens?: PluginScreen[];
  embeds?: PluginEmbed[];
}

export interface PluginActiveVersion {
  id: string;
  commit: string;
  manifestDigest: string;
  iconDigest: string | null;
  /** Whether this version went through the host build, which its screens need. */
  built?: boolean;
  /** Whether it has a chart that Boardwalk can show on pages. */
  drawsCharts?: boolean;
  schemaDigests: Record<string, string>;
  manifest: PluginManifest;
}

export interface PluginIcon {
  contentType: "image/png";
  size: number;
  digest: string;
  data: string;
}

/** What install would keep from one commit, read and checked with nothing saved. */
export interface PluginPreview {
  pluginId: string;
  repository: string;
  /** GitHub's id for the repository the preview read; install refuses a different one. */
  repositoryId: number;
  commit: string;
  /** A plugin with this id is already installed; install would refuse it. */
  installed: boolean;
  manifest: PluginManifest;
  manifestDigest: string;
  schemaDigests: Record<string, string>;
  icon: PluginIcon | null;
}

/** A published GitHub release of a plugin repository; drafts never show. */
export interface PluginRelease {
  tag: string;
  name: string | null;
  publishedAt: string;
  prerelease: boolean;
}

/**
 * What the install review read: a release (the newest, or the one chosen), a tag that is not a
 * release, or, for a repository with no release, the head of its default branch. `commit` is the
 * one commit the server resolved it to; install pins exactly that.
 */
export interface PluginSelection {
  kind: "release" | "tag" | "branch";
  tag: string | null;
  branch: string | null;
  release: PluginRelease | null;
  commit: string;
}

export interface PluginFileProblem {
  path: string;
  repair: string;
}

export interface PluginInstallReview {
  repository: string;
  preview: PluginPreview | null;
  sourceProblems: PluginFileProblem[];
  buildProblems: PluginFileProblem[];
  selection: PluginSelection;
  releases: PluginRelease[];
}

/** The newest release against the active version. Only `available` offers an update. */
export interface PluginUpdateCheck {
  state: "available" | "current" | "not-ahead" | "no-release";
  release: PluginRelease | null;
  commit: string | null;
}

/** Where intake stands with the release's commit; only `ready` with no reason can be applied. */
export interface PluginBuildState {
  state: "none" | "failed" | "reviewing" | "rejected" | "stale" | "ready" | "active";
  reason: string | null;
}

export interface PluginIntakeRun {
  state: "requested" | "running" | "sent" | "failed" | "refused" | "stopped" | "unknown" | "notFound";
  url: string | null;
  /** Names the one build a stop may end. */
  request: string;
}

export interface PluginUpdateReview {
  update: PluginUpdateCheck & { versionId: string };
  review: {
    /** `build`: the archive Boardwalk checked and stored. `github`: the source at the commit, for reading only. */
    source: "build" | "github";
    build: PluginBuildState;
    run: PluginIntakeRun | null;
    canStartBuild: boolean;
    canStopBuild: boolean;
    /** What Boardwalk's file checks found in the last build, when it failed them. */
    problems: { path: string; message: string }[];
    versionId: string;
    digest: string | null;
    baseVersion: number;
    accessIncrease: string[];
    preview: PluginPreview;
  };
}

/** One "Ask an admin" row. `subject` is the plugin, or null for a plugin not yet installed. */
export interface PluginRequest {
  id: string;
  subject: string | null;
  pluginName: string | null;
  note: string;
  requestedByName: string | null;
  requestedAt: string;
}

/** Every open request up to the server's cap; `more` says the oldest were left out. */
export interface PluginRequestList {
  requests: PluginRequest[];
  more: boolean;
}

export interface PluginConnection {
  pluginId: string;
  datasetKey: string;
  /** `schemaDigest` names the data format that the connection was made with. */
  config: { datasetId: string; schemaDigest?: string } | null;
  version: number;
  configRevision: number | null;
  authorizedConfigRevision: number | null;
  paused: boolean | null;
  lastCheckAt: string | null;
  lastSourceSuccessAt: string | null;
  lastGoodAt: string | null;
  lastHoldReason: string | null;
  holdKind: "source" | "binding" | "dataset" | null;
  feedFailure: { reason: string; commit: string; at: string } | null;
  pendingCommit: string | null;
  /** The waiting feed's fingerprint; approval names it, so a newer feed is never approved unseen. */
  pendingDigest: string | null;
  /** When the plugin made the waiting feed, and how many data points it carries. */
  pendingGeneratedAt: string | null;
  pendingPointCount: number | null;
  /** Every feed waits for approval, not only the first. */
  reviewFeeds: boolean;
  /** The last feed that staff declined. Only a feed the plugin made later can wait or publish. */
  declined: { reason: string; at: string; byName: string } | null;
  /** Sent only with one plugin's own status while a feed waits; currentRelease is null before the first release. */
  pendingRelease?: PluginFeedFigures;
  currentRelease?: PluginFeedFigures | null;
}

/** The parts of a release that a publisher compares before approval. */
export type PluginFeedFigures = Pick<
  DatasetRelease,
  "label" | "unit" | "value" | "period" | "points" | "source" | "releasedOn"
>;

export interface PluginStatus {
  plugin: PluginRecord;
  activeVersion: PluginActiveVersion;
  /** The version that was active before this one. Sent only with one plugin's own status; null when there is none. */
  previousVersion?: {
    version: string;
    /** Access that a return adds, in the words of an update review. */
    accessIncrease: string[];
    /** A chart that pages can show now is not one this version can draw. */
    losesCharts: boolean;
  } | null;
  connections: PluginConnection[];
  activity?: Array<{ id: string; label: string; at: string }>;
}

/** An enabled plugin whose reviewed build has screens this person may open. */
export interface PluginScreenHost {
  id: string;
  name: string;
  version: string;
  hostApi: string;
  /** The archive digest: it names the exact files the frame loads. */
  digest: string;
  permissions: PluginPermission[];
  screens: PluginScreen[];
  datasets: Array<{ key: string; title: string; datasetId: string | null }>;
}

/** A chart that an enabled plugin draws for pages. */
export interface PluginEmbedOption {
  plugin: string;
  pluginName: string;
  id: string;
  title: string;
  /** The page in the build, and the archive digest that names the build. */
  entry: string;
  digest: string | null;
  datasetKey: string;
  /** The Boardwalk dataset approved for the chart's data. */
  datasetId: string | null;
  /** Why it cannot go on a page: no reviewed build, scripts, not one dataset, or no approved feed. */
  problem: "build" | "scripts" | "datasets" | "feed" | null;
}

/** A plugin's own example of one dataset, to fill in a new Boardwalk dataset that staff check and save. */
export interface PluginDatasetSample {
  title: string;
  release: DatasetRelease;
}

export type ConnectionAction = "approve" | "pause" | "resume";
type ConnectionTarget = { pluginId: string; datasetKey: string; baseVersion: number };

export interface PluginApi {
  list(cursor: string | null): Promise<{ plugins: PluginStatus[]; nextCursor: string | null }>;
  icon(pluginId: string): Promise<PluginIcon | null>;
  screens(): Promise<PluginScreenHost[]>;
  embeds(): Promise<PluginEmbedOption[]>;
  status(pluginId: string): Promise<PluginStatus>;
  datasetSample(input: { pluginId: string; datasetKey: string }): Promise<PluginDatasetSample>;
  preview(input: { repository: string; commit: string }): Promise<PluginPreview>;
  reviewInstall(link: string): Promise<PluginInstallReview>;
  install(input: {
    repository: string;
    repositoryId: number;
    commit: string;
    screenAudience: AccessTier;
    authorProvider: PluginAuthorProvider;
  }): Promise<PluginRecord>;
  checkUpdate(pluginId: string): Promise<PluginUpdateCheck>;
  reviewUpdate(input: { pluginId: string; tag: string; commit: string }): Promise<PluginUpdateReview>;
  startUpdateBuild(input: { pluginId: string; tag: string; commit: string }): Promise<PluginIntakeRun>;
  stopUpdateBuild(input: { pluginId: string; commit: string; buildRequest: string }): Promise<PluginIntakeRun>;
  applyUpdate(input: {
    pluginId: string;
    versionId: string;
    digest: string;
    baseVersion: number;
  }): Promise<PluginRecord>;
  ask(input: { subject: string | null; note: string }): Promise<PluginRequest>;
  requests(): Promise<PluginRequestList>;
  dismissRequest(request: { requestId: string; requestedAt: string }): Promise<void>;
  setEnabled(input: { pluginId: string; enabled: boolean; baseVersion: number }): Promise<PluginRecord>;
  /** Makes the version that was active before the current one active again. */
  rollback(input: { pluginId: string; baseVersion: number }): Promise<PluginRecord>;
  remove(input: { pluginId: string; baseVersion: number }): Promise<void>;
  connect(input: {
    pluginId: string;
    datasetKey: string;
    datasetId: string;
    baseVersion: number;
  }): Promise<PluginConnection>;
  connection(input: {
    action: ConnectionAction;
    pluginId: string;
    datasetKey: string;
    baseVersion: number;
    pendingDigest?: string;
  }): Promise<PluginConnection>;
  decline(input: ConnectionTarget & { pendingDigest: string; reason: string }): Promise<PluginConnection>;
  reviewFeeds(input: ConnectionTarget & { reviewFeeds: boolean }): Promise<PluginConnection>;
}

export function pluginApi(getToken: () => Promise<string>): PluginApi {
  async function request<T>(body: Record<string, unknown>, write = false) {
    return postFunction<T>(
      "cmsPlugins",
      await getToken(),
      body,
      {},
      { operation: write ? "content-write" : "content-list" },
    );
  }
  return {
    list: (cursor) => request<{ plugins: PluginStatus[]; nextCursor: string | null }>({ action: "list", cursor }),
    icon: (pluginId) =>
      request<{ icon: PluginIcon | null }>({ action: "icon", pluginId }).then((result) => result.icon),
    screens: () => request<{ plugins: PluginScreenHost[] }>({ action: "screens" }).then((result) => result.plugins),
    embeds: () => request<{ embeds: PluginEmbedOption[] }>({ action: "embeds" }).then((result) => result.embeds),
    status: (pluginId) => request<PluginStatus>({ action: "status", pluginId }),
    datasetSample: (input) =>
      request<{ sample: PluginDatasetSample }>({ action: "datasetSample", ...input }).then((result) => result.sample),
    preview: (input) =>
      request<{ preview: PluginPreview }>({ action: "preview", ...input }).then((result) => result.preview),
    reviewInstall: (link) => request<PluginInstallReview>({ action: "checkInstall", link }),
    install: (input) =>
      request<{ plugin: PluginRecord }>({ action: "install", ...input, baseVersion: 0 }, true).then(
        (result) => result.plugin,
      ),
    checkUpdate: (pluginId) =>
      request<{ update: PluginUpdateCheck }>({ action: "checkUpdate", pluginId }).then((result) => result.update),
    reviewUpdate: (input) => request<PluginUpdateReview>({ action: "reviewUpdate", ...input }),
    startUpdateBuild: (input) =>
      request<{ run: PluginIntakeRun }>({ action: "startUpdateBuild", ...input }, true).then((result) => result.run),
    stopUpdateBuild: (input) =>
      request<{ run: PluginIntakeRun }>({ action: "stopUpdateBuild", ...input }, true).then((result) => result.run),
    applyUpdate: (input) =>
      request<{ plugin: PluginRecord }>({ action: "applyUpdate", ...input }, true).then((result) => result.plugin),
    ask: (input) =>
      request<{ request: PluginRequest }>({ action: "request", ...input }, true).then((result) => result.request),
    requests: () => request<PluginRequestList>({ action: "requests" }),
    dismissRequest: (input) =>
      request<{ dismissed: string }>({ action: "dismissRequest", ...input }, true).then(() => undefined),
    setEnabled: ({ pluginId, enabled, baseVersion }) =>
      request<{ plugin: PluginRecord }>({ action: enabled ? "enable" : "disable", pluginId, baseVersion }, true).then(
        (result) => result.plugin,
      ),
    rollback: (input) =>
      request<{ plugin: PluginRecord }>({ action: "rollback", ...input }, true).then((result) => result.plugin),
    remove: (input) => request<{ removed: unknown }>({ action: "remove", ...input }, true).then(() => undefined),
    connect: (input) =>
      request<{ connection: PluginConnection }>({ action: "connect", ...input }, true).then(
        (result) => result.connection,
      ),
    connection: (input) => request<{ connection: PluginConnection }>(input, true).then((result) => result.connection),
    decline: (input) =>
      request<{ connection: PluginConnection }>({ action: "decline", ...input }, true).then(
        (result) => result.connection,
      ),
    reviewFeeds: (input) =>
      request<{ connection: PluginConnection }>({ action: "reviewFeeds", ...input }, true).then(
        (result) => result.connection,
      ),
  };
}

/** A connection whose pending feed waits for one staff approval, as the server decides it. */
export function awaitsApproval(connection: PluginConnection): boolean {
  return (
    Boolean(connection.pendingCommit) &&
    !connection.paused &&
    !connection.lastHoldReason &&
    (connection.reviewFeeds || connection.authorizedConfigRevision !== connection.configRevision)
  );
}

/** Whether an update changed the data format, so the held connection must connect to its dataset again. */
export function needsReconnect(status: PluginStatus, connection: PluginConnection): boolean {
  const format = status.activeVersion.schemaDigests[connection.datasetKey];
  return (
    connectionState(connection) === "Held" &&
    connection.holdKind === "binding" &&
    Boolean(format && connection.config?.schemaDigest) &&
    connection.config?.schemaDigest !== format
  );
}

/** Whether the plugin is on and can publish datasets, but no one has connected one. */
export function hasNoConnection({ activeVersion, connections }: PluginStatus): boolean {
  const { datasets, permissions } = activeVersion.manifest;
  return (
    connections.length === 0 &&
    permissions.includes("datasets:connect") &&
    datasets.some((dataset) => dataset.kind === "dataset-release")
  );
}

/** What each manifest permission lets the plugin do, in plain words for the install dialog and detail view. */
export const PERMISSION_WORDS: Record<PluginPermission, string> = {
  "datasets:read": "Reads approved Boardwalk datasets",
  "datasets:draft": "Drafts dataset changes for staff to review",
  "datasets:connect": "Sends data updates to the datasets it is connected to",
  "content:read": "Reads stories and programs already public on njpbs.org, never drafts or staff data",
  screens: "Adds its own staff screens",
  embeds: "Provides embeds for posts and pages",
  "embeds:scripted": "Runs scripts inside its embeds",
};

/** The library card's status: on or off, and whether a connection needs a person. */
export function pluginState(status: PluginStatus): "Off" | "Held" | "Needs approval" | "On" {
  if (!status.plugin.enabled) return "Off";
  if (status.connections.some((connection) => connectionState(connection) === "Held")) return "Held";
  if (status.connections.some(awaitsApproval)) return "Needs approval";
  return "On";
}

/** Whether no feed has ever arrived. A failed look for one, a source hold, then holds nothing back. */
const awaitsFirstFeed = (connection: PluginConnection) =>
  !connection.lastGoodAt &&
  !connection.lastSourceSuccessAt &&
  !connection.pendingDigest &&
  !connection.feedFailure &&
  (!connection.lastHoldReason || connection.holdKind === "source");

/** The plain-words state of one connection, never told by color alone. */
export function connectionState(connection: PluginConnection): string {
  if (connection.paused) return "Paused";
  if (awaitsFirstFeed(connection)) return "No feed yet";
  if (connection.lastHoldReason) return "Held";
  if (awaitsApproval(connection)) return "Waiting for approval";
  if (connection.feedFailure) return "Last feed failed";
  if (connection.lastGoodAt) return "Publishing";
  return "No feed yet";
}

/** What clears a hold, by the server's hold kind (functions/lib/plugin-connections.js). */
export const HOLD_KIND_HELP: Record<NonNullable<PluginConnection["holdKind"]>, string> = {
  source: "It clears when Boardwalk next reads a feed from the plugin.",
  binding: "It clears when a feed matches the plugin's schema and permissions again.",
  dataset: "It clears when the Boardwalk dataset is out of draft and refresh, and a feed passes.",
};
