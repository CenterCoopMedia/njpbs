import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { Link, useSearchParams } from "react-router";
import { useAuth } from "../context/AuthContext";
import { canApproveDatasets, canManageSettings } from "../lib/access";
import { datasetApi, type DatasetSummary } from "../lib/datasets";
import {
  awaitsApproval, connectionState, HOLD_KIND_HELP, PERMISSION_WORDS, pluginApi, pluginState,
  type PluginApi, type PluginConnection, type PluginStatus,
} from "../lib/plugins";
import { pluginsPath } from "../lib/routes";
import { Button, EmptyState, InlineMessage, Panel, Select, StatusBadge, TextInput, type StatusTone } from "../components/ui/Primitives";
import { Icon } from "../components/ui/Icon";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { useShell } from "./ShellContext";
import { RequireCapability } from "./RequireCapability";
import "./PluginsRoute.css";

// The plugin library (docs/cms/plugins.md, build-order item 5): a card for each install, and a
// detail view with what the plugin is, what it can do, the pinned version and its data connections.

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "Plugins are unavailable. Try again.";
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString() : "Not yet";
const shortCommit = (commit: string) => commit.slice(0, 7);

const PLUGIN_TONES: Record<ReturnType<typeof pluginState>, StatusTone> = {
  Off: "cancelled", Held: "failed", "Needs approval": "pending", On: "success",
};
const CONNECTION_TONES: Record<string, StatusTone> = {
  Paused: "cancelled", Held: "failed", "Waiting for approval": "pending", "Last feed failed": "failed",
  Publishing: "success", "No feed yet": "neutral", "Not connected": "draft",
};

// ---- Icon tile ----

/** Six tile colors; a plugin without an icon always gets the same one, from its id. */
const MONOGRAM_TONES = 6;
function monogramTone(id: string): number {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % MONOGRAM_TONES;
}
function monogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase();
}

function PluginTile({ status, iconUrl, size }: { status: PluginStatus; iconUrl: string | null | undefined; size: "card" | "detail" }) {
  if (iconUrl) return <img className={`plugins-tile plugins-tile-${size}`} src={iconUrl} alt="" />;
  return <span className={`plugins-tile plugins-tile-${size} plugins-monogram plugins-monogram-${monogramTone(status.plugin.id)}`} aria-hidden="true">
    {monogram(status.plugin.name)}
  </span>;
}

/** The icon a plugin's active version pins, cached by its digest; a version with no icon, or an unreadable one, shows a monogram. */
function usePluginIcons(api: PluginApi, plugins: PluginStatus[]) {
  const [byDigest, setByDigest] = useState<Record<string, string | null>>({});
  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const status of plugins) {
      const digest = status.activeVersion.iconDigest;
      if (!digest || requested.current.has(digest)) continue;
      requested.current.add(digest);
      api.icon(status.plugin.id).then(
        // The icon action returns the active version's icon; one that changed since the list was read is kept under its own digest.
        (icon) => setByDigest((current) => ({ ...current, [icon?.digest ?? digest]: icon ? `data:${icon.contentType};base64,${icon.data}` : null })),
        () => setByDigest((current) => ({ ...current, [digest]: null })),
      );
    }
  }, [api, plugins]);
  return (status: PluginStatus) => status.activeVersion.iconDigest ? byDigest[status.activeVersion.iconDigest] : null;
}

// ---- Confirmation and install dialogs ----

/** One confirmation at a time: what it asks, and the call it runs. */
interface Confirmation {
  title: string;
  body: string[];
  confirmLabel: string;
  busyLabel: string;
  run: () => Promise<void>;
}

function useModal(open: boolean) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  return dialog;
}

function ConfirmDialog({ confirmation, onClose }: { confirmation: Confirmation | null; onClose: () => void }) {
  const dialog = useModal(Boolean(confirmation));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setError(""); }, [confirmation]);
  async function confirm() {
    if (!confirmation) return;
    setBusy(true);
    setError("");
    try {
      await confirmation.run();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="plugins-dialog" aria-labelledby="plugins-confirm-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    {confirmation ? <>
      <h2 id="plugins-confirm-title">{confirmation.title}</h2>
      {confirmation.body.map((line) => <p key={line}>{line}</p>)}
      {error ? <InlineMessage tone="error" title="Not saved">{error}</InlineMessage> : null}
      <div className="plugins-actions">
        <Button disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void confirm()}>{busy ? confirmation.busyLabel : confirmation.confirmLabel}</Button>
      </div>
    </> : null}
  </dialog>;
}

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT = /^[a-f0-9]{40}$/;

function InstallDialog({ open, onClose, install }: {
  open: boolean;
  onClose: () => void;
  install: (input: { repository: string; commit: string }) => Promise<void>;
}) {
  const dialog = useModal(open);
  const [repository, setRepository] = useState("");
  const [commit, setCommit] = useState("");
  const [review, setReview] = useState<{ repository: string; commit: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) { setReview(null); setError(""); }
  }, [open]);
  function submit(event: FormEvent) {
    event.preventDefault();
    const name = repository.trim();
    const sha = commit.trim().toLowerCase();
    if (!REPOSITORY.test(name)) return setError("Use a GitHub repository as owner/name.");
    if (!COMMIT.test(sha)) return setError("Use a full 40-character commit SHA.");
    setError("");
    setReview({ repository: name, commit: sha });
  }
  async function confirm() {
    if (!review) return;
    setBusy(true);
    setError("");
    try {
      await install(review);
      setRepository("");
      setCommit("");
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="plugins-dialog" aria-labelledby="plugins-install-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2 id="plugins-install-title">{review ? "Install this plugin?" : "Install a plugin"}</h2>
    {/* Confirm the pinned source here. Manifest preview requires the API action tracked in #1158. */}
    {review ? <>
      <dl className="plugins-facts">
        <div><dt>Repository</dt><dd>{review.repository}</dd></div>
        <div><dt>Commit</dt><dd className="plugins-code">{review.commit}</dd></div>
      </dl>
      <p>Boardwalk keeps the plugin's manifest, schemas and icon from this commit. The plugin stays off until an admin turns it on, so installing changes nothing on the site.</p>
      <p>Screens from this plugin can read the approved data in its own datasets. They cannot read drafts. A screen can send what it reads to an outside address. It cannot read staff names, emails, sign-ins or other Boardwalk content.</p>
      {error ? <InlineMessage tone="error" title="Not installed">{error}</InlineMessage> : null}
      <div className="plugins-actions">
        <Button disabled={busy} onClick={() => setReview(null)}>Back</Button>
        <Button variant="primary" disabled={busy} onClick={() => void confirm()}>{busy ? "Installing" : "Install"}</Button>
      </div>
    </> : <form className="plugins-install" onSubmit={submit} noValidate>
      <p>Boardwalk reads the plugin from one commit of its GitHub repository and keeps that copy.</p>
      <label>Repository
        <TextInput value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="owner/name"
          autoComplete="off" spellCheck={false} />
      </label>
      <label>Commit
        <TextInput value={commit} onChange={(event) => setCommit(event.target.value)} placeholder="40-character commit SHA"
          autoComplete="off" spellCheck={false} className="plugins-code" />
      </label>
      {error ? <InlineMessage tone="error" title="Check the plugin">{error}</InlineMessage> : null}
      <div className="plugins-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary">Review install</Button>
      </div>
    </form>}
  </dialog>;
}

// ---- Datasets a connection can use ----

interface DatasetsState { status: "loading" | "ready" | "error"; items: DatasetSummary[]; retry: () => void }

/** Every approved dataset, page by page, with a retry when a page fails. */
function useApprovedDatasets(getIdToken: () => Promise<string>, wanted: boolean): DatasetsState {
  const api = useMemo(() => datasetApi(getIdToken), [getIdToken]);
  const [state, setState] = useState<{ status: DatasetsState["status"]; items: DatasetSummary[] }>({ status: "loading", items: [] });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted) return undefined;
    let active = true;
    setState({ status: "loading", items: [] });
    void (async () => {
      const items: DatasetSummary[] = [];
      let cursor: string | undefined;
      try {
        do {
          const page = await api.list(cursor, true);
          items.push(...page.datasets);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        if (active) setState({ status: "ready", items });
      } catch {
        if (active) setState({ status: "error", items: [] });
      }
    })();
    return () => { active = false; };
  }, [api, wanted, attempt]);
  return { ...state, retry: () => setAttempt((value) => value + 1) };
}

function DatasetSelect({ datasets, value, onChange, label = "Boardwalk dataset" }: {
  datasets: DatasetsState;
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  if (datasets.status === "error") return <InlineMessage tone="error" title="Datasets unavailable">
    Boardwalk could not list the approved datasets. <Button onClick={datasets.retry}>Try again</Button>
  </InlineMessage>;
  return <label>{label}
    <Select value={value} onChange={(event) => onChange(event.target.value)} disabled={datasets.status !== "ready"}>
      <option value="">{datasets.status === "ready" ? "Choose a dataset" : "Loading datasets"}</option>
      {datasets.items.map((dataset) => <option key={dataset.id} value={dataset.id}>{dataset.title}</option>)}
    </Select>
  </label>;
}

// ---- Detail view ----

interface DetailProps {
  api: PluginApi;
  status: PluginStatus;
  iconUrl: string | null | undefined;
  admin: boolean;
  canAct: boolean;
  datasets: DatasetsState;
  ask: (confirmation: Confirmation) => void;
  refresh: () => void;
}

function ConnectionRow({ api, status, datasetKey, title, removed, connection, admin, canAct, datasets, ask, refresh }: Omit<DetailProps, "iconUrl"> & {
  datasetKey: string;
  title: string;
  removed: boolean;
  connection: PluginConnection | undefined;
}) {
  const pluginId = status.plugin.id;
  const [datasetId, setDatasetId] = useState("");
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const datasetTitle = (id: string | undefined) => datasets.items.find((dataset) => dataset.id === id)?.title ?? id ?? "Unknown dataset";
  const state = connection ? connectionState(connection) : "Not connected";
  const baseVersion = connection?.version ?? 0;
  const connect = () => ask({
    title: `${connection ? "Change the dataset for" : "Connect"} ${title}?`,
    body: [`Feeds for ${title} will go to the Boardwalk dataset ${datasetTitle(datasetId)}.`,
      "The next feed waits for a publisher to approve it. Later feeds publish on their own until someone pauses the connection."],
    confirmLabel: connection ? "Change dataset" : "Connect", busyLabel: "Saving",
    run: async () => {
      await api.connect({ pluginId, datasetKey, datasetId, baseVersion });
      setChanging(false);
      setDatasetId("");
      refresh();
    },
  });
  // Pause takes effect at once and asks nothing, so its failure shows here, beside the connection.
  async function pause() {
    setBusy(true);
    setError("");
    try {
      await api.connection({ action: "pause", pluginId, datasetKey, baseVersion });
      refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const canConnect = canAct && status.plugin.enabled && !removed;
  return <li className="plugins-connection">
    <div className="plugins-connection-head">
      <div>
        <strong>{title}</strong>
        {removed ? <p className="plugins-muted">
          This version no longer offers this dataset.{state === "Paused" ? "" : " Pause the connection to free its place."}
        </p> : null}
      </div>
      <StatusBadge tone={CONNECTION_TONES[state]}>{state}</StatusBadge>
    </div>
    {connection ? <dl className="plugins-facts">
      <div><dt>Boardwalk dataset</dt><dd>{datasetTitle(connection.config?.datasetId)}</dd></div>
      <div><dt>Last published</dt><dd>{dateLabel(connection.lastGoodAt)}</dd></div>
      <div><dt>Last checked</dt><dd>{dateLabel(connection.lastCheckAt)}</dd></div>
      {connection.pendingCommit ? <div><dt>Waiting feed</dt><dd>
        {[connection.pendingGeneratedAt ? `Made ${dateLabel(connection.pendingGeneratedAt)}` : null,
          connection.pendingPointCount !== null ? `${connection.pendingPointCount} data point${connection.pendingPointCount === 1 ? "" : "s"}` : null]
          .filter(Boolean).join(" · ") || "Ready for approval"}
        <details className="plugins-disclosure">
          <summary><Icon name="chevron-down" />Feed commit</summary>
          <span className="plugins-code">{connection.pendingCommit}</span>
        </details>
      </dd></div> : null}
    </dl> : null}
    {connection?.lastHoldReason && state === "Held" ? <InlineMessage tone="warning" title="Held">
      {connection.lastHoldReason}{connection.holdKind ? ` ${HOLD_KIND_HELP[connection.holdKind]}` : ""}
    </InlineMessage> : null}
    {connection?.feedFailure ? <InlineMessage tone="warning" title="Last feed failed">
      {connection.feedFailure.reason} It stays until that feed or a newer one passes.
    </InlineMessage> : null}
    {error ? <InlineMessage tone="error" title="Not paused">{error}</InlineMessage> : null}
    {!connection && canAct && !status.plugin.enabled ? <p className="plugins-muted">{admin
      ? "Turn the plugin on before you connect its datasets." : "An admin turns this plugin on before its datasets can be connected."}</p> : null}
    {canConnect && (!connection || changing) ? <div className="plugins-connect">
      <DatasetSelect datasets={datasets} value={datasetId} onChange={setDatasetId} />
      <Button variant="primary" disabled={!datasetId} onClick={connect}>{connection ? "Change dataset" : "Connect"}</Button>
      {changing ? <Button onClick={() => { setChanging(false); setDatasetId(""); }}>Cancel</Button> : null}
    </div> : null}
    {canAct && connection ? <div className="plugins-actions">
      {awaitsApproval(connection) && !removed ? <Button variant="primary" onClick={() => ask({
        title: `Approve the waiting feed for ${title}?`,
        body: [`It publishes to ${datasetTitle(connection.config?.datasetId)} now. Later feeds publish on their own until someone pauses the connection.`],
        confirmLabel: "Approve and publish", busyLabel: "Publishing",
        run: async () => { await api.connection({ action: "approve", pluginId, datasetKey, baseVersion }); refresh(); },
      })}><Icon name="check" />Approve</Button> : null}
      {connection.paused
        ? !removed ? <Button onClick={() => ask({ title: `Resume ${title}?`, body: ["New feeds can publish again. A feed sent while it was paused waits for the next check."],
          confirmLabel: "Resume", busyLabel: "Resuming",
          run: async () => { await api.connection({ action: "resume", pluginId, datasetKey, baseVersion }); refresh(); } })}>
          <Icon name="play" />Resume</Button> : null
        : <Button disabled={busy} onClick={() => void pause()}><Icon name="pause" />{busy ? "Pausing" : "Pause"}</Button>}
      {canConnect && !changing ? <Button variant="ghost" onClick={() => setChanging(true)}>Change dataset</Button> : null}
    </div> : null}
  </li>;
}

function PluginDetail({ api, status, iconUrl, admin, canAct, datasets, ask, refresh, headingRef, refreshing }: DetailProps & {
  headingRef: RefObject<HTMLHeadingElement>;
  refreshing: boolean;
}) {
  const { plugin, activeVersion, connections } = status;
  const manifest = activeVersion.manifest;
  const state = pluginState(status);
  const offered = manifest.datasets.filter((dataset) => dataset.kind === "dataset-release");
  const offeredKeys = new Set(offered.map((dataset) => dataset.key));
  // A connection whose key a newer version dropped still counts toward the connection limit; it stays listed so staff can pause it.
  const removed = connections.filter((connection) => !offeredKeys.has(connection.datasetKey));
  return <article className="plugins-detail" aria-labelledby="plugin-detail-title">
    <Link className="plugins-back" to={pluginsPath()}><Icon name="arrow-left" />All plugins</Link>
    <Panel className="plugins-detail-head">
      <PluginTile status={status} iconUrl={iconUrl} size="detail" />
      <div className="plugins-detail-title">
        <h2 id="plugin-detail-title" ref={headingRef} tabIndex={-1}>{plugin.name}</h2>
        <p className="plugins-muted">{manifest.publisher ?? plugin.repository}</p>
        <StatusBadge tone={PLUGIN_TONES[state]}>{state}</StatusBadge>
      </div>
      <div className="plugins-detail-switch">
        {/* Feeds arrive on their own schedule; this reads the plugin's current status again. */}
        {/* One label in both states, so the controls beside it never move. */}
        <Button variant="ghost" disabled={refreshing} aria-busy={refreshing} onClick={refresh}><Icon name="refresh" />Check for updates</Button>
      {admin ? <>
        {plugin.enabled
          ? <Button variant="danger-quiet" onClick={() => ask({
            title: `Turn off ${plugin.name}?`,
            body: ["Boardwalk stops taking its feeds at once. Its published data stays on the site.", "Turning it on again does not replay feeds sent while it was off."],
            confirmLabel: "Turn off", busyLabel: "Turning off",
            run: async () => { await api.setEnabled({ pluginId: plugin.id, enabled: false, baseVersion: plugin.version }); refresh(); },
          })}>Turn off</Button>
          : <Button variant="primary" onClick={() => ask({
            title: `Turn on ${plugin.name}?`,
            body: ["Boardwalk starts taking feeds for its connected datasets. The first feed of each connection still waits for a publisher's approval."],
            confirmLabel: "Turn on", busyLabel: "Turning on",
            run: async () => { await api.setEnabled({ pluginId: plugin.id, enabled: true, baseVersion: plugin.version }); refresh(); },
          })}>Turn on</Button>}
      </> : null}
      </div>
    </Panel>
    <div className="plugins-detail-body">
      <div className="plugins-detail-main">
        <Panel className="plugins-section">
          <h3>About</h3>
          <p>{manifest.description}</p>
          {manifest.features?.length ? <ul className="plugins-features">
            {manifest.features.map((feature) => <li key={feature}><Icon name="check" />{feature}</li>)}
          </ul> : null}
        </Panel>
        <Panel className="plugins-section">
          <h3>Data connections</h3>
          {offered.length + removed.length === 0 ? <p className="plugins-muted">This plugin has no datasets to connect.</p> : <ul className="plugins-connections">
            {offered.map((dataset) => <ConnectionRow key={dataset.key} api={api} status={status} datasetKey={dataset.key} title={dataset.title} removed={false}
              connection={connections.find((connection) => connection.datasetKey === dataset.key)}
              admin={admin} canAct={canAct} datasets={datasets} ask={ask} refresh={refresh} />)}
            {removed.map((connection) => <ConnectionRow key={connection.datasetKey} api={api} status={status} datasetKey={connection.datasetKey}
              title={connection.datasetKey} removed connection={connection}
              admin={admin} canAct={canAct} datasets={datasets} ask={ask} refresh={refresh} />)}
          </ul>}
        </Panel>
      </div>
      <aside className="plugins-detail-side">
        <Panel className="plugins-section">
          <h3>What it can do</h3>
          <ul className="plugins-permissions">
            {manifest.permissions.map((permission) => <li key={permission}>{PERMISSION_WORDS[permission] ?? permission}</li>)}
          </ul>
        </Panel>
        <Panel className="plugins-section">
          <h3>Version</h3>
          <dl className="plugins-facts plugins-facts-stacked">
            <div><dt>Version</dt><dd>{manifest.version}</dd></div>
            <div><dt>Commit</dt><dd className="plugins-code">
              <a href={`https://github.com/${plugin.repository}/commit/${activeVersion.commit}`} target="_blank" rel="noreferrer">
                {activeVersion.commit}<Icon name="external-link" /><span className="sr-only"> (opens GitHub)</span>
              </a>
            </dd></div>
            <div><dt>Repository</dt><dd>{plugin.repository}</dd></div>
            <div><dt>Installed</dt><dd>{dateLabel(plugin.installedAt)}</dd></div>
          </dl>
          <details className="plugins-disclosure">
            <summary><Icon name="chevron-down" />Pinned file digests ({Object.keys(activeVersion.schemaDigests).length + 1 + (activeVersion.iconDigest ? 1 : 0)})</summary>
            <dl className="plugins-facts plugins-facts-stacked">
              <div><dt>Manifest</dt><dd className="plugins-code">{activeVersion.manifestDigest}</dd></div>
              {Object.entries(activeVersion.schemaDigests).map(([key, digest]) =>
                <div key={key}><dt>Schema, {key}</dt><dd className="plugins-code">{digest}</dd></div>)}
              {activeVersion.iconDigest ? <div><dt>Icon</dt><dd className="plugins-code">{activeVersion.iconDigest}</dd></div> : null}
            </dl>
          </details>
        </Panel>
      </aside>
    </div>
  </article>;
}

// ---- Library ----

const PLUGIN_STEPS: { icon: "download" | "check" | "link" | "eye"; title: string; text: string }[] = [
  { icon: "download", title: "Install", text: "An admin installs a plugin from one commit of its GitHub repository. Boardwalk keeps that copy." },
  { icon: "check", title: "Turn on", text: "A plugin starts off. An admin turns it on when it is ready to send data." },
  { icon: "link", title: "Connect", text: "A publisher points each plugin dataset at a Boardwalk dataset." },
  { icon: "eye", title: "Approve", text: "The first feed waits for a publisher's approval. Later feeds publish on their own until someone pauses them." },
];

function HowPluginsWork({ admin }: { admin: boolean }) {
  return <Panel className="plugins-steps" aria-labelledby="plugins-steps-title">
    <h3 id="plugins-steps-title">How plugins work</h3>
    <ol>
      {PLUGIN_STEPS.map((step) => <li key={step.title}>
        <span className="plugins-step-icon" aria-hidden="true"><Icon name={step.icon} /></span>
        <span><strong>{step.title}</strong><span className="plugins-muted">{step.text}</span></span>
      </li>)}
    </ol>
    <p><a href="https://github.com/CenterCoopMedia/boardwalk-plugin-template" target="_blank" rel="noreferrer"
      aria-label="Boardwalk data plugin template on GitHub (opens in a new tab)">
      Boardwalk data plugin template on GitHub
    </a></p>
    {!admin ? <p className="plugins-muted">Only admins install plugins and turn them on or off.</p> : null}
  </Panel>;
}

function PluginCard({ status, iconUrl }: { status: PluginStatus; iconUrl: string | null | undefined }) {
  const { plugin, activeVersion } = status;
  const state = pluginState(status);
  return <li>
    <Link className="plugins-card" data-plugin-id={plugin.id} to={`${pluginsPath()}?plugin=${encodeURIComponent(plugin.id)}`}>
      <PluginTile status={status} iconUrl={iconUrl} size="card" />
      <span className="plugins-card-text">
        <span className="plugins-card-name">{plugin.name}</span>
        <span className="plugins-muted">{activeVersion.manifest.publisher ?? plugin.repository}</span>
        <span className="plugins-card-summary">{activeVersion.manifest.summary ?? activeVersion.manifest.description}</span>
      </span>
      <span className="plugins-card-foot">
        <StatusBadge tone={PLUGIN_TONES[state]}>{state}</StatusBadge>
        <span className="plugins-muted">Version {activeVersion.manifest.version} · {shortCommit(activeVersion.commit)}</span>
      </span>
    </Link>
  </li>;
}

/** The page body. The route passes the signed-in account's token; the gallery passes a fixture. */
export function PluginsSurface({ getIdToken }: { getIdToken: () => Promise<string> }) {
  const { principal } = useShell();
  const api = useMemo(() => pluginApi(getIdToken), [getIdToken]);
  const admin = canManageSettings(principal);
  const canAct = canApproveDatasets(principal);
  const [searchParams] = useSearchParams();
  const selectedId = searchParams.get("plugin");
  const [plugins, setPlugins] = useState<PluginStatus[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  // The open plugin is read on its own each time it opens or is checked, so a feed that arrived
  // after the list was read shows up.
  const [detail, setDetail] = useState<PluginStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [detailRevision, setDetailRevision] = useState(0);
  // While a plugin is open only its own status is read again, and its entry in the loaded pages is
  // replaced in place, so the pages and the card that takes focus on return never change under it.
  const refreshDetail = useCallback(() => setDetailRevision((value) => value + 1), []);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const libraryRef = useRef<HTMLElement | null>(null);
  const libraryHeadingRef = useRef<HTMLHeadingElement>(null);
  const lastOpened = useRef<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [installing, setInstalling] = useState(false);
  const [notice, setNotice] = useState("");
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    setError("");
    api.list(null).then((page) => {
      if (!active) return;
      setPlugins(page.plugins);
      setNextCursor(page.nextCursor);
    }, (cause) => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [api, revision]);
  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api.list(nextCursor);
      setPlugins((current) => [...(current ?? []), ...page.plugins]);
      setNextCursor(page.nextCursor);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoadingMore(false);
    }
  }
  useEffect(() => {
    if (!selectedId) { setDetail(null); return undefined; }
    let active = true;
    setRefreshing(true);
    api.status(selectedId).then((status) => {
      if (!active) return;
      setDetail(status);
      setPlugins((current) => current?.map((item) => item.plugin.id === status.plugin.id ? status : item) ?? current);
    }, (cause) => { if (active) setError(errorText(cause)); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [api, selectedId, detailRevision]);
  // The loaded entry shows at once while the fresh read runs, so opening a plugin never flashes a loading state.
  const selected = (detail?.plugin.id === selectedId ? detail : plugins?.find((item) => item.plugin.id === selectedId)) ?? null;
  const iconFor = usePluginIcons(api, useMemo(() => [...(plugins ?? []), ...(detail ? [detail] : [])], [plugins, detail]));
  // Opening a plugin and going back change only the query, so the shell does not move focus: the
  // detail heading takes it on open, and the card of the plugin left takes it on return.
  const selectedReady = Boolean(selected);
  useEffect(() => {
    if (selectedId && selectedReady && lastOpened.current !== selectedId) {
      lastOpened.current = selectedId;
      headingRef.current?.focus();
    } else if (!selectedId && lastOpened.current && plugins) {
      const left = lastOpened.current;
      lastOpened.current = null;
      const card = [...(libraryRef.current?.querySelectorAll<HTMLElement>("[data-plugin-id]") ?? [])].find((item) => item.dataset.pluginId === left);
      // A refresh reloads only the first page, so the card may be gone; the library heading takes focus then.
      (card ?? libraryHeadingRef.current)?.focus();
    }
  }, [selectedId, selectedReady, plugins]);
  const datasets = useApprovedDatasets(getIdToken, Boolean(selected) && canAct);

  async function install(input: { repository: string; commit: string }) {
    const plugin = await api.install(input);
    setNotice(`${plugin.name} is installed and off. Open it to turn it on.`);
    refresh();
  }

  return <div className="plugins-page">
    {notice ? <InlineMessage tone="success" title="Plugin installed">{notice}</InlineMessage> : null}
    {error ? <InlineMessage tone="error" title="Plugins unavailable">{error} <Button onClick={() => { setError(""); refresh(); refreshDetail(); }}>Try again</Button></InlineMessage> : null}
    {selectedId ? selected
      ? <PluginDetail api={api} status={selected} iconUrl={iconFor(selected)} admin={admin} canAct={canAct}
        datasets={datasets} ask={setConfirmation} refresh={refreshDetail}
        headingRef={headingRef} refreshing={refreshing} />
      : !error ? <LoadingIndicator label="Loading the plugin" /> : null
      : <section className="plugins-library" aria-labelledby="plugins-library-title" ref={libraryRef}>
        <div className="plugins-library-head">
          <div>
            <h2 id="plugins-library-title" ref={libraryHeadingRef} tabIndex={-1}>Plugin library</h2>
            <p className="plugins-muted">Plugins bring data into Boardwalk from their own repositories. Each one starts off until an admin turns it on.</p>
          </div>
          {admin ? <Button variant="primary" onClick={() => setInstalling(true)}><Icon name="plus" />Install a plugin</Button> : null}
        </div>
        {!plugins && !error ? <LoadingIndicator label="Loading plugins" /> : null}
        {plugins && plugins.length === 0 ? <EmptyState title="No plugins installed"
          description={admin ? "Install a plugin from its GitHub repository." : "An admin installs plugins. Ask an admin to install one."} /> : null}
        {plugins?.length ? <ul className="plugins-grid">
          {plugins.map((status) => <PluginCard key={status.plugin.id} status={status} iconUrl={iconFor(status)} />)}
        </ul> : null}
        {/* With few plugins the page would be mostly empty; it explains the steps instead. */}
        {plugins && plugins.length < 4 && !nextCursor ? <HowPluginsWork admin={admin} /> : null}
        {nextCursor ? <Button disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading more plugins" : "Show more plugins"}</Button> : null}
      </section>}
    <InstallDialog open={installing} onClose={() => setInstalling(false)} install={install} />
    <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
  </div>;
}

export function PluginsRoute() {
  const { getIdToken } = useAuth();
  return <RequireCapability allowed={canApproveDatasets} notice="Plugins are not available for your account.">
    <PluginsSurface getIdToken={getIdToken} />
  </RequireCapability>;
}
