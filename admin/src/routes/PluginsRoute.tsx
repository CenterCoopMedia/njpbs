import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router";
import { useAuth } from "../context/AuthContext";
import { canApproveDatasets, canManageSettings } from "../lib/access";
import { datasetChanges, measured, observed } from "../lib/dataset-changes";
import { datasetApi, type DatasetSummary } from "../lib/datasets";
import { pluginNoticeUrl } from "../lib/functions";
import {
  awaitsApproval,
  hasNoConnection,
  needsReconnect,
  connectionState,
  HOLD_KIND_HELP,
  PERMISSION_WORDS,
  pluginApi,
  pluginState,
  type PluginApi,
  type PluginBuildState,
  type PluginConnection,
  type PluginEmbedOption,
  type PluginFileProblem,
  type PluginIntakeRun,
  type PluginInstallReview,
  type PluginPreview,
  type PluginRelease,
  type PluginRequest,
  type PluginSelection,
  type PluginStatus,
  type PluginUpdateCheck,
  type PluginUpdateReview,
} from "../lib/plugins";
import {
  githubTagLink,
  parseGitHubPluginLink,
  type PluginPermission,
} from "../../../packages/content-core/src/plugins";
import { ACCESS_TIER_TEXT } from "../lib/access-tier-text";
import { formatDatasetDate } from "../../../packages/content-core/src/data-figure-render";
import type { DatasetPoint, DatasetUnit } from "../../../packages/content-core/src/datasets";
import { AP_MONTHS } from "../../../packages/content-core/src/editorial-date-format";
import { ACCESS_TIERS, type AccessTier } from "../../../packages/content-core/src/rbac";
import { PLUGIN_AUTHOR_PROVIDERS, type PluginAuthorProvider } from "../../../packages/content-core/src/plugin-review";
import { isTableFigure, type DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { PluginEmbedPreview } from "../components/PluginEmbedPreview";
import { contentPagesPath, figureChoiceFor, guidePath, pluginDatasetPath, pluginsPath } from "../lib/routes";
import {
  Button,
  buttonClassName,
  EmptyState,
  InlineMessage,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  TextInput,
  type StatusTone,
} from "../components/ui/Primitives";
import ConnectedDatasetLibrary from "../components/DatasetLibraryDialog";
import { Icon, type IconName } from "../components/ui/Icon";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { QuickEditLeaveGuard } from "./QuickEditLeaveGuard";
import { useShell } from "./ShellContext";
import { RequireCapability } from "./RequireCapability";
import "./PluginsRoute.css";

// The plugin library (docs/cms/plugins.md, build-order item 5): a card for each install, and a
// detail view with what the plugin is, what it can do, the pinned version and its data connections.

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : "Plugins are unavailable. Try again.");
/** "Dec. 3, 10:10 AM" in the reader's own time zone, with the year when it is not this year. */
function dateLabel(value: string | null | undefined): string {
  if (!value) return "None yet";
  const at = new Date(value);
  const year = at.getFullYear() === new Date().getFullYear() ? "" : `, ${at.getFullYear()}`;
  const time = `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")} ${at.getHours() < 12 ? "AM" : "PM"}`;
  return `${AP_MONTHS[at.getMonth()]} ${at.getDate()}${year}, ${time}`;
}
/** Who sees a plugin's screens, from the install record's lowest access level; a record without a known level says so. */
const audienceLabel = (tier: AccessTier | undefined) =>
  !tier || !Object.hasOwn(ACCESS_TIER_TEXT, tier)
    ? "None yet"
    : tier === "owner"
      ? "Owners only"
      : `${ACCESS_TIER_TEXT[tier].name}s and above`;
const AUTHOR_PROVIDER_LABELS: Record<PluginAuthorProvider, string> = {
  claude: "Claude",
  openai: "OpenAI (Codex or ChatGPT)",
  unknown: "Another tool, a person or not known",
};
const iconData = (icon: { contentType: string; data: string }) => `data:${icon.contentType};base64,${icon.data}`;

type OverviewState = ReturnType<typeof pluginState> | "Not connected" | "Paused" | "Waiting for first feed";
// `staffDetail` replaces `detail` for staff who cannot take the step it names.
const PLUGIN_STATES: Record<OverviewState, { tone: StatusTone; icon: IconName; detail: string; staffDetail?: string }> =
  {
    Off: {
      tone: "cancelled",
      icon: "close",
      detail: "Turn the plugin on before you connect its datasets.",
      staffDetail: "An admin turns plugins on. Use Ask an admin to request it.",
    },
    Held: {
      tone: "failed",
      icon: "info",
      // The plugin's page names each held or waiting connection instead (StatusText).
      detail: "Boardwalk is holding a feed.",
    },
    "Needs approval": { tone: "pending", icon: "eye", detail: "Select Approve on the waiting feed to publish it." },
    "Not connected": {
      tone: "neutral",
      icon: "info",
      detail: "A publisher must connect a dataset below.",
    },
    Paused: { tone: "cancelled", icon: "pause", detail: "Resume a connection when its feeds can publish again." },
    "Waiting for first feed": {
      tone: "neutral",
      icon: "download",
      detail: "Ask the plugin owner to send the first feed. When it arrives, select Approve here to publish it.",
    },
    On: {
      tone: "success",
      icon: "check",
      detail: "Feeds publish automatically after a publisher approves the first feed, unless each feed needs approval.",
    },
  };

function overviewState(status: PluginStatus): OverviewState {
  const state = pluginState(status);
  if (state !== "On") return state;
  if (hasNoConnection(status)) return "Not connected";
  if (status.connections.length === 0) return state;
  if (status.connections.every((connection) => connection.paused)) return "Paused";
  if (status.connections.some((connection) => !connection.paused && !connection.lastGoodAt))
    return "Waiting for first feed";
  return state;
}

/** Held comes first in the plugin's state, so an approval that waits on another connection needs its own mention. */
const heldWithApproval = (status: PluginStatus) =>
  pluginState(status) === "Held" && status.connections.some(awaitsApproval);

const connectionRowId = (datasetKey: string) => `plugin-connection-${datasetKey}`;

/** Links to connection rows on this page. The address stays the same, so Back still leaves the plugin. */
function ConnectionLinks({ status, connections }: { status: PluginStatus; connections: PluginConnection[] }) {
  return connections.map(({ datasetKey }, index) => (
    <Fragment key={datasetKey}>
      {index === 0 ? "" : index === connections.length - 1 ? " and " : ", "}
      <a
        href={`#${connectionRowId(datasetKey)}`}
        onClick={(event) => {
          event.preventDefault();
          document.getElementById(connectionRowId(datasetKey))?.focus();
        }}
      >
        {status.activeVersion.manifest.datasets.find((dataset) => dataset.key === datasetKey)?.title ?? datasetKey}
      </a>
    </Fragment>
  ));
}

/** The sentence beside the plugin's state. A hold and a waiting approval link to their connections. */
function StatusText({ status, state, admin }: { status: PluginStatus; state: OverviewState; admin: boolean }) {
  const waiting = status.connections.filter(awaitsApproval);
  if (state === "Needs approval")
    return (
      <>
        Select Approve to publish the waiting {waiting.length === 1 ? "feed" : "feeds"} for{" "}
        <ConnectionLinks status={status} connections={waiting} />.
      </>
    );
  if (state !== "Held") return (!admin && PLUGIN_STATES[state].staffDetail) || PLUGIN_STATES[state].detail;
  const held = status.connections.filter((connection) => connectionState(connection) === "Held");
  return (
    <>
      Boardwalk is holding {held.length === 1 ? "a feed" : "feeds"} for{" "}
      <ConnectionLinks status={status} connections={held} />.
      {waiting.length ? (
        <>
          {" "}
          {waiting.length === 1 ? "A feed needs" : "Feeds need"} approval for{" "}
          <ConnectionLinks status={status} connections={waiting} />.
        </>
      ) : null}
    </>
  );
}

function latestDate(dates: Array<string | null>): string {
  return dates.reduce<string>((latest, at) => (at && at > latest ? at : latest), "");
}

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

function PluginTile({
  id,
  name,
  iconUrl,
  size,
}: {
  id: string;
  name: string;
  iconUrl: string | null | undefined;
  size: "card" | "detail";
}) {
  if (iconUrl) return <img className={`plugins-tile plugins-tile-${size}`} src={iconUrl} alt="" />;
  return (
    <span
      className={`plugins-tile plugins-tile-${size} plugins-monogram plugins-monogram-${monogramTone(id)}`}
      aria-hidden="true"
    >
      {monogram(name)}
    </span>
  );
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
        (icon) => setByDigest((current) => ({ ...current, [icon?.digest ?? digest]: icon ? iconData(icon) : null })),
        () => setByDigest((current) => ({ ...current, [digest]: null })),
      );
    }
  }, [api, plugins]);
  return (status: PluginStatus) => (status.activeVersion.iconDigest ? byDigest[status.activeVersion.iconDigest] : null);
}

// ---- Confirmation and install dialogs ----

/** One confirmation at a time: what it asks, and the call it runs. */
interface Confirmation {
  title: string;
  body: string[];
  /** Shown between the text and the buttons. */
  content?: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  reviseLabel?: string;
  run: () => Promise<void>;
}

/** When a dialog's step changes, its focused button is gone; the new step's heading takes focus and is read out. */
function useStepFocus(step: unknown) {
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus();
  }, [step]);
  return heading;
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
  useEffect(() => {
    setError("");
  }, [confirmation]);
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
  return (
    <dialog
      ref={dialog}
      className="plugins-dialog"
      aria-labelledby="plugins-confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      {confirmation ? (
        <>
          <h2 id="plugins-confirm-title">{confirmation.title}</h2>
          {confirmation.body.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {confirmation.content}
          {error ? (
            <InlineMessage tone="error" title="Not saved">
              {error}
            </InlineMessage>
          ) : null}
          <div className="plugins-actions">
            <Button disabled={busy} onClick={onClose}>
              {error && confirmation.reviseLabel ? confirmation.reviseLabel : "Cancel"}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
              {busy ? confirmation.busyLabel : confirmation.confirmLabel}
            </Button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}

const DATASET_KIND_WORDS: Record<string, string> = {
  "dataset-release": "Sends updates to a Boardwalk dataset",
};

/** What the commit holds, as install will keep it: branding, permissions, datasets and digests. */
function PreviewFacts({ preview }: { preview: PluginPreview }) {
  const { manifest } = preview;
  return (
    <>
      <div className="plugins-preview-head">
        <PluginTile
          id={preview.pluginId}
          name={manifest.name}
          iconUrl={preview.icon ? iconData(preview.icon) : null}
          size="card"
        />
        <div>
          <strong>{manifest.name}</strong>
          <p className="plugins-muted">
            {manifest.publisher ?? preview.repository} · Version {manifest.version}
          </p>
        </div>
      </div>
      <p>{manifest.description}</p>
      <dl className="plugins-facts">
        <div>
          <dt>Repository</dt>
          <dd>{preview.repository}</dd>
        </div>
        <div>
          <dt>Commit</dt>
          <dd className="plugins-code">
            {/* The short commit fits a phone; the link and its title carry the full one. */}
            <a
              href={`https://github.com/${preview.repository}/commit/${preview.commit}`}
              target="_blank"
              rel="noreferrer"
              title={preview.commit}
            >
              {preview.commit.slice(0, 8)}
              <Icon name="external-link" />
              <span className="sr-only"> (full commit {preview.commit}, opens GitHub)</span>
            </a>
          </dd>
        </div>
        <div>
          <dt>Plugin id</dt>
          <dd className="plugins-code">{preview.pluginId}</dd>
        </div>
      </dl>
      <section className="plugins-preview-section" aria-labelledby="plugins-preview-permissions">
        <h3 id="plugins-preview-permissions">What it can do</h3>
        {manifest.permissions.length ? (
          <ul className="plugins-permissions">
            {manifest.permissions.map((permission) => (
              <li key={permission}>{PERMISSION_WORDS[permission]}</li>
            ))}
          </ul>
        ) : (
          <p className="plugins-muted">This plugin asks for no permissions.</p>
        )}
      </section>
      <section className="plugins-preview-section" aria-labelledby="plugins-preview-datasets">
        <h3 id="plugins-preview-datasets">Datasets</h3>
        {manifest.datasets.length ? (
          <ul className="plugins-permissions">
            {manifest.datasets.map((dataset) => (
              <li key={dataset.key}>
                <strong>{dataset.title}</strong>{" "}
                <span className="plugins-muted">{DATASET_KIND_WORDS[dataset.kind] ?? dataset.kind}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="plugins-muted">This plugin has no datasets.</p>
        )}
      </section>
      <details className="plugins-disclosure">
        <summary>
          <Icon name="chevron-down" />
          File digests ({Object.keys(preview.schemaDigests).length + 1 + (preview.icon ? 1 : 0)})
        </summary>
        <dl className="plugins-facts plugins-facts-stacked">
          <div>
            <dt>Manifest</dt>
            <dd className="plugins-code">{preview.manifestDigest}</dd>
          </div>
          {Object.entries(preview.schemaDigests).map(([key, digest]) => (
            <div key={key}>
              <dt>Schema, {key}</dt>
              <dd className="plugins-code">{digest}</dd>
            </div>
          ))}
          {preview.icon ? (
            <div>
              <dt>Icon</dt>
              <dd className="plugins-code">{preview.icon.digest}</dd>
            </div>
          ) : null}
        </dl>
      </details>
    </>
  );
}

const releaseDate = (value: string) => new Date(value).toLocaleDateString();
/** A release as the choice lists it: its name and tag, a prerelease said in words, and its date. */
function releaseLabel(release: PluginRelease) {
  const name = release.name && release.name !== release.tag ? `${release.tag} (${release.name})` : release.tag;
  return `${name}${release.prerelease ? ", prerelease" : ""}, published ${releaseDate(release.publishedAt)}`;
}

/** What the review read, in plain words: a release, a tag that is not a release, or the default branch head. */
function SelectionText({ selection }: { selection: PluginSelection }) {
  if (selection.kind === "branch") {
    return (
      <p>
        This repository has no published release. Boardwalk will use the newest copy from the default branch (
        {selection.branch}).
      </p>
    );
  }
  if (selection.kind === "tag") return <p>Boardwalk will use the copy named by the tag {selection.tag}.</p>;
  return (
    <p>
      {selection.release?.prerelease ? "This release is a prerelease. " : ""}Boardwalk keeps the copy you review here.
    </p>
  );
}

function FileProblems({ problems }: { problems: PluginFileProblem[] }) {
  return (
    <ul className="plugins-permissions">
      {problems.map(({ path, repair }) => (
        <li key={`${path}:${repair}`}>
          <code>{path}</code>
          <p>{repair}</p>
        </li>
      ))}
    </ul>
  );
}

function InstallDialog({
  open,
  onClose,
  reviewInstall,
  install,
}: {
  open: boolean;
  onClose: () => void;
  reviewInstall: (link: string) => Promise<PluginInstallReview>;
  install: (input: {
    repository: string;
    repositoryId: number;
    commit: string;
    screenAudience: AccessTier;
    authorProvider: PluginAuthorProvider;
  }) => Promise<void>;
}) {
  const dialog = useModal(open);
  const [link, setLink] = useState("");
  const [review, setReview] = useState<PluginInstallReview | null>(null);
  const preview = review?.preview;
  const heading = preview ? "Install this plugin?" : review ? "Check the plugin files" : "Install a plugin";
  const reviewHeading = useStepFocus(heading);
  // The release in the choice. Install waits until the review on screen is the review of this choice.
  const [chosen, setChosen] = useState("");
  const [reading, setReading] = useState(false);
  // Each read of another release takes a ticket; an answer for an older ticket is dropped unseen.
  const ticket = useRef(0);
  const [audience, setAudience] = useState<AccessTier>("admin");
  const [author, setAuthor] = useState<PluginAuthorProvider>("unknown");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) {
      ticket.current += 1;
      setReview(null);
      setReading(false);
      setError("");
      setAudience("admin");
      setAuthor("unknown");
    }
  }, [open]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = link.trim();
    try {
      parseGitHubPluginLink(value);
    } catch (cause) {
      return setError(errorText(cause));
    }
    setError("");
    setBusy(true);
    const mine = ++ticket.current;
    try {
      const result = await reviewInstall(value);
      if (ticket.current !== mine) return;
      setReview(result);
      setChosen(result.selection.tag ?? "");
    } catch (cause) {
      if (ticket.current === mine) setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  async function choose(tag: string) {
    if (!review) return;
    setChosen(tag);
    setError("");
    const mine = ++ticket.current;
    if (tag === review.selection.tag) {
      setReading(false);
      return;
    }
    setReading(true);
    try {
      const result = await reviewInstall(githubTagLink(review.repository, tag));
      if (ticket.current !== mine) return;
      if (result.selection.tag !== tag)
        throw new Error("Boardwalk read a different release. Choose the release again.");
      setReview(result);
    } catch (cause) {
      if (ticket.current === mine) setError(errorText(cause));
    } finally {
      if (ticket.current === mine) setReading(false);
    }
  }
  async function confirm() {
    if (!review?.preview || reading || chosen !== (review.selection.tag ?? "")) return;
    // The commit the review on screen resolved; install never resolves the release again.
    const { preview, selection } = review;
    setBusy(true);
    setError("");
    try {
      await install({
        repository: preview.repository,
        repositoryId: preview.repositoryId,
        commit: selection.commit,
        screenAudience: audience,
        authorProvider: author,
      });
      setLink("");
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const hasScreens = preview?.manifest.permissions.includes("screens") ?? false;
  // A choice whose review has not arrived, or failed, never installs what is on screen.
  const current = Boolean(review) && !reading && chosen === (review?.selection.tag ?? "");
  const choices = review
    ? [
        ...(review.selection.kind === "tag" && review.selection.tag
          ? [{ value: review.selection.tag, label: `Tag ${review.selection.tag}, not a release` }]
          : []),
        ...review.releases.map((release) => ({ value: release.tag, label: releaseLabel(release) })),
      ]
    : [];
  return (
    <dialog
      ref={dialog}
      className="plugins-dialog"
      aria-labelledby="plugins-install-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="plugins-install-title" ref={reviewHeading} tabIndex={-1}>
        {heading}
      </h2>
      {review ? (
        <>
          {choices.length ? (
            <label>
              Release to review
              <Select value={chosen} onChange={(event) => void choose(event.target.value)} disabled={busy}>
                {choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          {/* One line is always kept for this status, so nothing below moves while another release is read. */}
          <p className="plugins-install-status plugins-muted" role="status">
            {reading ? "Reading the selected release" : ""}
          </p>
          <SelectionText selection={review.selection} />
          {review.sourceProblems.length ? (
            <section aria-label="Files to fix before install">
              <p>Ask the repository owner to make these repairs and send you the updated GitHub link.</p>
              <FileProblems problems={review.sourceProblems} />
            </section>
          ) : null}
          {review.buildProblems.length ? (
            <section aria-labelledby="plugins-build-files">
              <h3 id="plugins-build-files">Files to check before the trusted build</h3>
              <FileProblems problems={review.buildProblems} />
            </section>
          ) : null}
          {preview ? (
            <>
              <PreviewFacts preview={preview} />
              <label>
                Who sees its screens
                <Select
                  value={audience}
                  onChange={(event) => setAudience(event.target.value as AccessTier)}
                  disabled={busy}
                >
                  {ACCESS_TIERS.map((tier) => (
                    <option key={tier} value={tier}>
                      {audienceLabel(tier)}
                    </option>
                  ))}
                </Select>
                <span className="plugins-muted">
                  {hasScreens
                    ? "Staff below this access level do not see the plugin's screens."
                    : "This version has no screens. The choice applies when a later version adds them."}
                </span>
              </label>
              <label>
                Who wrote its code
                <Select
                  value={author}
                  onChange={(event) => setAuthor(event.target.value as PluginAuthorProvider)}
                  disabled={busy}
                >
                  {PLUGIN_AUTHOR_PROVIDERS.map((provider) => (
                    <option key={provider} value={provider}>
                      {AUTHOR_PROVIDER_LABELS[provider]}
                    </option>
                  ))}
                </Select>
                <span className="plugins-muted">
                  Code reviews of later versions use an AI from another company. When the author is not known, two
                  reviews run.
                </span>
              </label>
              <p>
                Boardwalk keeps this manifest, these schemas and this icon. The plugin stays off until an admin turns it
                on, so installing changes nothing on the site.
              </p>
              <p>
                Screens from this plugin can read the approved data in its own datasets. They cannot read drafts. A
                screen can send what it reads to an outside address. It cannot read staff names, emails, sign-ins or
                other Boardwalk content.
              </p>
              {preview.installed ? (
                <InlineMessage tone="warning" title="Already installed">
                  A plugin with the id {preview.pluginId} is installed.{" "}
                  <Link to={`${pluginsPath()}?plugin=${encodeURIComponent(preview.pluginId)}`} onClick={onClose}>
                    Open it to check for updates
                  </Link>
                  .
                </InlineMessage>
              ) : null}
            </>
          ) : null}
          {error ? (
            <InlineMessage tone="error" title={current && preview ? "Not installed" : "Release not read"}>
              {error}
            </InlineMessage>
          ) : null}
          <div className="plugins-actions">
            <Button
              disabled={busy}
              onClick={() => {
                ticket.current += 1;
                setReview(null);
                setReading(false);
                setError("");
              }}
            >
              Back
            </Button>
            {preview ? (
              <Button variant="primary" disabled={busy || !current || preview.installed} onClick={() => void confirm()}>
                {busy ? "Installing" : "Install"}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <form className="plugins-install" onSubmit={(event) => void submit(event)} noValidate aria-busy={busy}>
          <p>
            Boardwalk checks the files in the newest GitHub release or the release or tag you link to. You can review
            the plugin before you install it.
          </p>
          <label>
            GitHub link
            <TextInput
              value={link}
              onChange={(event) => {
                setLink(event.target.value);
                setError("");
              }}
              placeholder="https://github.com/owner/name"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              aria-invalid={Boolean(error)}
              aria-describedby="plugins-install-link-help plugins-install-link-status"
            />
          </label>
          <p id="plugins-install-link-help" className="plugins-muted">
            Use a repository, release or tag link. Boardwalk needs a public repository it can read without signing in to
            GitHub.
          </p>
          <p
            className={`plugins-link-status ${error ? "plugins-source-error" : "plugins-muted"}`}
            id="plugins-install-link-status"
            role="status"
            tabIndex={error ? 0 : undefined}
          >
            {error || (busy ? "Reading the plugin from GitHub" : "")}
          </p>
          <div className="plugins-actions">
            <Button disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            {/* One label in both states, so the buttons never move. */}
            <Button type="submit" variant="primary" disabled={busy}>
              Review install
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

// ---- Updates ----

/** The release the update check announced, for one plugin. */
interface UpdateTarget {
  pluginId: string;
  name: string;
  release: PluginRelease;
  commit: string;
}

/** Why a release with no applicable build waits, in plain words. */
const BUILD_WAIT_WORDS: Record<Exclude<PluginBuildState["state"], "ready" | "active">, string> = {
  none: "Boardwalk has no build of this release yet.",
  failed: "The build of this release failed Boardwalk's checks.",
  reviewing: "The build of this release passed Boardwalk's checks and waits for its code review.",
  rejected: "The code review of this release found a blocking problem.",
  stale: "This release was built against another version, so it needs a new build.",
};

const INTAKE_RUN_WORDS: Record<PluginIntakeRun["state"], string> = {
  requested: "Boardwalk requested the build from GitHub.",
  running: "GitHub is building this release.",
  sent: "GitHub sent the build to Boardwalk.",
  failed: "GitHub could not finish this build.",
  refused: "GitHub refused the build request.",
  stopped: "You can start this build again. Boardwalk will not use the stopped one.",
  unknown: "Boardwalk could not confirm the build. Check its status again.",
  notFound: "Boardwalk found no recent run for this request. You can start the build again.",
};

const BUILD_ACTION_WORDS = {
  start: "Starting the trusted build",
  stop: "Stopping the build",
  check: "Checking the trusted build",
};

type BuildAction = keyof typeof BUILD_ACTION_WORDS;

const BUILD_STEPS = ["Ask GitHub to build", "Build on GitHub", "Check the files", "Review the code"];
const BUILD_STEP_WORDS = {
  done: "Done",
  now: "In progress",
  failed: "Failed",
  stopped: "Stopped",
  waiting: "Not started",
};

/** The step a build stands at, and how it stands there. Steps before it are done, steps after it wait. */
function buildPosition(build: PluginBuildState, run: PluginIntakeRun | null): [number, keyof typeof BUILD_STEP_WORDS] {
  if (build.state === "reviewing") return [3, "now"];
  if (build.state === "rejected") return [3, "failed"];
  // A failed build without a newer request, or whose own request arrived.
  if (build.state === "failed" && (!run || run.state === "sent")) return [2, "failed"];
  if (!run) return [0, "waiting"];
  const positions: Record<PluginIntakeRun["state"], [number, keyof typeof BUILD_STEP_WORDS]> = {
    requested: [0, "now"],
    unknown: [0, "now"],
    notFound: [0, "now"],
    refused: [0, "failed"],
    running: [1, "now"],
    failed: [1, "failed"],
    stopped: [1, "stopped"],
    sent: [2, "now"],
  };
  return positions[run.state];
}

function BuildSteps({ build, run }: { build: PluginBuildState; run: PluginIntakeRun | null }) {
  const [at, standing] = buildPosition(build, run);
  return (
    <ol className="plugins-build-steps" aria-labelledby="plugins-intake-status">
      {BUILD_STEPS.map((title, index) => {
        const state = index < at ? "done" : index === at ? standing : "waiting";
        return (
          <li key={title} data-state={state} aria-current={state === "now" ? "step" : undefined}>
            <span className="plugins-build-mark" aria-hidden="true">
              {state === "done" ? (
                <Icon name="check" />
              ) : state === "failed" || state === "stopped" ? (
                <Icon name="close" />
              ) : (
                index + 1
              )}
            </span>
            <span>{title}</span>
            <span className="plugins-muted">{BUILD_STEP_WORDS[state]}</span>
          </li>
        );
      })}
    </ol>
  );
}

const longest = (words: Record<string, string>) =>
  Object.values(words).reduce((most, text) => (text.length > most.length ? text : most), "");

/** The steps of the trusted build, with the controls to start, stop and check it. */
function TrustedBuild({
  review,
  busy,
  action,
  onAction,
}: {
  review: PluginUpdateReview["review"];
  busy: boolean;
  action: BuildAction | null;
  onAction: (action: BuildAction) => void;
}) {
  const { build, run, canStartBuild, canStopBuild } = review;
  // A newer request hides the problems of the build before it.
  const problems = buildPosition(build, run)[0] === 2 ? review.problems : [];
  const idle = canStartBuild
    ? "Boardwalk will build the exact release shown here."
    : build.state === "none"
      ? "Ask the Boardwalk release owner to set up trusted builds."
      : "";
  const words = problems.length
    ? "Fix the files below in the plugin, then publish a new release."
    : run
      ? INTAKE_RUN_WORDS[run.state]
      : idle;
  return (
    <section className="plugins-build" aria-labelledby="plugins-intake-status">
      <h3 id="plugins-intake-status">Trusted build</h3>
      <BuildSteps build={build} run={run} />
      <p className="plugins-steady-text" data-longest={longest(INTAKE_RUN_WORDS)} role="status">
        <span>{action ? BUILD_ACTION_WORDS[action] : words}</span>
      </p>
      <div className="plugins-build-controls">
        <Button disabled={busy || !canStartBuild} onClick={() => onAction("start")}>
          Start trusted build
        </Button>
        <Button disabled={busy || !canStopBuild} onClick={() => onAction("stop")}>
          Stop build
        </Button>
        <Button disabled={busy} onClick={() => onAction("check")}>
          Check build status
        </Button>
      </div>
      <p className="plugins-build-link">
        {run?.url ? (
          <a href={run.url} target="_blank" rel="noreferrer">
            View the GitHub build
          </a>
        ) : null}
      </p>
      {problems.length ? (
        <>
          <h4>Files to fix in the plugin</h4>
          <FileProblems problems={problems.map(({ path, message }) => ({ path, repair: message }))} />
        </>
      ) : null}
    </section>
  );
}

/**
 * The review of the one release the check announced. A build that passed Boardwalk's checks and
 * review shows the files Boardwalk stored and can be installed by its digest; otherwise the GitHub
 * source shows for reading only, and the update waits for a build that passes.
 */
function UpdateDialog({
  target,
  onClose,
  reviewUpdate,
  startUpdateBuild,
  stopUpdateBuild,
  applyUpdate,
}: {
  target: UpdateTarget | null;
  onClose: (active?: boolean) => void;
  reviewUpdate: (input: { pluginId: string; tag: string; commit: string }) => Promise<PluginUpdateReview>;
  startUpdateBuild: (input: { pluginId: string; tag: string; commit: string }) => Promise<PluginIntakeRun>;
  stopUpdateBuild: (input: { pluginId: string; commit: string; buildRequest: string }) => Promise<PluginIntakeRun>;
  applyUpdate: (input: { pluginId: string; versionId: string; digest: string; baseVersion: number }) => Promise<void>;
}) {
  const dialog = useModal(Boolean(target));
  const [result, setResult] = useState<{ target: UpdateTarget; review: PluginUpdateReview } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [buildAction, setBuildAction] = useState<BuildAction | null>(null);
  useEffect(() => {
    setResult(null);
    setError("");
    if (!target) return undefined;
    let active = true;
    reviewUpdate({ pluginId: target.pluginId, tag: target.release.tag, commit: target.commit }).then(
      (review) => {
        if (active) setResult({ target, review });
      },
      (cause) => {
        if (active) setError(errorText(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [target, reviewUpdate]);
  // Only the review of this target, at the commit the check announced, can be installed.
  const shown = result?.target === target ? (result?.review ?? null) : null;
  const review = shown && shown.update.commit === target?.commit ? shown.review : null;
  const activeVersion = review?.build.state === "active";
  const reviewHeading = useStepFocus(review?.build.state === "ready" || activeVersion ? "complete" : Boolean(review));
  const ready =
    review?.source === "build" && review.build.state === "ready" && !review.build.reason && Boolean(review.digest);
  async function runBuildAction(action: BuildAction) {
    if (!target || !shown) return;
    setBusy(true);
    setBuildAction(action);
    setError("");
    const input = { pluginId: target.pluginId, tag: target.release.tag, commit: target.commit };
    try {
      if (action !== "check") {
        const run = await (action === "start"
          ? startUpdateBuild(input)
          : stopUpdateBuild({
              pluginId: input.pluginId,
              commit: input.commit,
              buildRequest: shown.review.run?.request ?? "",
            }));
        const ended = run.state === "refused" || run.state === "stopped";
        const next = { ...shown.review, run, canStartBuild: ended, canStopBuild: !ended };
        setResult({ target, review: { ...shown, review: next } });
      } else {
        setResult({ target, review: await reviewUpdate(input) });
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setBuildAction(null);
    }
  }
  async function confirm() {
    if (!target || !review || !ready || !review.digest) return;
    setBusy(true);
    setError("");
    try {
      await applyUpdate({
        pluginId: target.pluginId,
        versionId: review.versionId,
        digest: review.digest,
        baseVersion: review.baseVersion,
      });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="plugins-dialog"
      aria-labelledby="plugins-update-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose(activeVersion);
      }}
    >
      {target ? (
        <>
          <h2 id="plugins-update-title" ref={reviewHeading} tabIndex={-1}>
            Update {target.name} to {target.release.tag}?
          </h2>
          {target.release.prerelease ? <p>This release is a prerelease.</p> : null}
          <p className="plugins-install-status plugins-muted" role="status">
            {!review && !error ? "Reading this release" : ""}
          </p>
          {review ? (
            <>
              {review.build.state === "active" ? (
                <p role="status">This release is active.</p>
              ) : review.source === "build" ? (
                <p>
                  Boardwalk built this release, checked it and passed its code review. These are the files Boardwalk
                  stored from that build.
                </p>
              ) : (
                <InlineMessage tone="warning" title="Not ready to install">
                  <span className="plugins-steady-text" data-longest={longest(BUILD_WAIT_WORDS)}>
                    <span>
                      {BUILD_WAIT_WORDS[review.build.state as keyof typeof BUILD_WAIT_WORDS] ?? BUILD_WAIT_WORDS.none}
                    </span>
                  </span>
                  This is the source on GitHub, for reading only. Its build must pass Boardwalk&apos;s checks and code
                  review before the update can be installed.
                </InlineMessage>
              )}
              <PreviewFacts preview={review.preview} />
              {review.build.state !== "ready" && !activeVersion ? (
                <TrustedBuild
                  review={review}
                  busy={busy}
                  action={buildAction}
                  onAction={(next) => void runBuildAction(next)}
                />
              ) : null}
              {review.accessIncrease.length ? (
                <InlineMessage tone="warning" title="More access">
                  Review the new access before you install this update.
                  <ul className="plugins-permissions">
                    {review.accessIncrease.map((item) => (
                      <li key={item}>{accessIncreaseLabel(item)}</li>
                    ))}
                  </ul>
                </InlineMessage>
              ) : null}
              {review.source === "build" && review.build.reason ? (
                <InlineMessage tone="warning" title="Cannot install yet">
                  {review.build.reason}
                </InlineMessage>
              ) : null}
              {ready ? (
                <p>
                  Installing makes this the active version now. You can return to the current version from the
                  plugin&apos;s page.
                </p>
              ) : null}
            </>
          ) : null}
          {error ? (
            <InlineMessage tone="error" title={review ? "Action did not finish" : "Release not read"}>
              {error}
            </InlineMessage>
          ) : null}
          <div className="plugins-actions">
            <Button disabled={busy} onClick={() => onClose(activeVersion)}>
              {ready ? "Cancel" : "Close"}
            </Button>
            {ready ? (
              <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
                {busy ? "Installing update" : "Install update"}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </dialog>
  );
}

function accessIncreaseLabel(item: string) {
  const prefix = "permission ";
  if (!item.startsWith(prefix)) return item;
  const permission = item.slice(prefix.length) as PluginPermission;
  return Object.hasOwn(PERMISSION_WORDS, permission) ? PERMISSION_WORDS[permission] : item;
}

type UpdateCheckState =
  { status: "checking" } | { status: "done"; update: PluginUpdateCheck } | { status: "error"; message: string };

/**
 * The open plugin's update check: once when it opens and on each Check for updates, apart from the
 * status read so a slow or failed GitHub read never holds the page. Settings managers only.
 */
function useUpdateCheck(api: PluginApi, pluginId: string | null, wanted: boolean, attempt: number): UpdateCheckState {
  const [state, setState] = useState<{ pluginId: string; attempt: number; value: UpdateCheckState } | null>(null);
  useEffect(() => {
    if (!pluginId || !wanted) return undefined;
    let active = true;
    api.checkUpdate(pluginId).then(
      (update) => {
        if (active) setState({ pluginId, attempt, value: { status: "done", update } });
      },
      (cause) => {
        if (active) setState({ pluginId, attempt, value: { status: "error", message: errorText(cause) } });
      },
    );
    return () => {
      active = false;
    };
  }, [api, pluginId, wanted, attempt]);
  // Only this plugin's answer to this check shows; until it arrives the slot says it is checking.
  return state && state.pluginId === pluginId && state.attempt === attempt ? state.value : { status: "checking" };
}

/** The update status in the Software card. Its space is always kept, so the controls around it never move. */
function UpdateSlot({
  check,
  review,
}: {
  check: UpdateCheckState;
  review: (release: PluginRelease, commit: string) => void;
}) {
  let text = "Checking GitHub for a newer release";
  if (check.status === "error") text = check.message;
  else if (check.status === "done") {
    const { update } = check;
    text =
      update.state === "available"
        ? "Review the release before you install it."
        : update.state === "current"
          ? "Up to date."
          : update.state === "not-ahead"
            ? "Boardwalk found no newer release for this version."
            : "This repository has no published release to update to.";
  }
  const update = check.status === "done" && check.update.state === "available" ? check.update : null;
  const available = update?.release && update.commit ? { release: update.release, commit: update.commit } : null;
  return (
    <div className="plugins-update">
      <span className={available ? undefined : "plugins-update-hidden"} aria-hidden={!available}>
        <StatusBadge tone="neutral" icon="arrow-up">
          Update available
        </StatusBadge>
      </span>
      <p
        className={check.status === "error" ? "plugins-source-error" : "plugins-muted"}
        role="status"
        tabIndex={check.status === "error" ? 0 : undefined}
      >
        {available ? <span className="sr-only">Update available for {available.release.tag}. </span> : null}
        {text}
      </p>
      <Button
        className={available ? undefined : "plugins-update-hidden"}
        aria-hidden={!available}
        disabled={!available}
        onClick={available ? () => review(available.release, available.commit) : undefined}
      >
        Review update
      </Button>
    </div>
  );
}

/** A staff member asks an admin to install a plugin, or to turn one on. */
function AskDialog({
  subject,
  onClose,
  ask,
}: {
  subject: { id: string | null; name: string } | null;
  onClose: () => void;
  ask: (input: { subject: string | null; note: string }) => Promise<void>;
}) {
  const dialog = useModal(Boolean(subject));
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const sentHeading = useStepFocus(sent);
  useEffect(() => {
    setNote("");
    setError("");
    setSent(false);
  }, [subject]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!subject) return;
    if (!note.trim()) return setError("Say what you need.");
    setBusy(true);
    setError("");
    try {
      await ask({ subject: subject.id, note: note.trim() });
      // The answer shows here, in the dialog, so nothing on the page moves.
      setSent(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="plugins-dialog"
      aria-labelledby="plugins-ask-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      {subject && sent ? (
        <>
          <h2 id="plugins-ask-title" ref={sentHeading} tabIndex={-1}>
            Request sent
          </h2>
          <p role="status">Admins see your request on the Plugins page.</p>
          <div className="plugins-actions">
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </>
      ) : subject ? (
        <form className="plugins-install" onSubmit={(event) => void submit(event)} noValidate>
          <h2 id="plugins-ask-title">
            {subject.id ? `Ask an admin about ${subject.name}` : "Ask an admin for a plugin"}
          </h2>
          <p>
            Admins see your request on the Plugins page. A new request from you about the same{" "}
            {subject.id ? "plugin" : "thing"} replaces this one.
          </p>
          <label>
            What do you need?
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              rows={4}
              placeholder={
                subject.id
                  ? "For example: please turn it on so we can connect the rates dataset."
                  : "For example: the repository of a plugin we want, and what it is for."
              }
            />
          </label>
          {error ? (
            <InlineMessage tone="error" title="Not sent">
              {error}
            </InlineMessage>
          ) : null}
          <div className="plugins-actions">
            <Button disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Sending" : "Send request"}
            </Button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}

/**
 * Requests from staff, for admins, at the end of the library so nothing above them moves when they
 * load. The box is as high as its list, so the parts below it (the children) wait for the first
 * answer. One read returns them all; a refresh replaces the list, and a failed read shows here with
 * a retry.
 */
function PluginRequests({
  api,
  admin,
  revision,
  children,
}: {
  api: PluginApi;
  admin: boolean;
  revision: number;
  children: ReactNode;
}) {
  const [settled, setSettled] = useState(!admin);
  const [list, setList] = useState<{ requests: PluginRequest[]; more: boolean } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [cleared, setCleared] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    // Only admins read the requests.
    if (!admin) return undefined;
    let active = true;
    setLoadError(false);
    api.requests().then(
      (result) => {
        if (!active) return;
        // A read that began before a clear can show that row again; its Clear then answers that it was
        // already cleared, and the next read drops it (coordinator ruling on #1213: accepted).
        setList(result);
        setCleared({});
        setSettled(true);
      },
      () => {
        if (!active) return;
        setLoadError(true);
        setSettled(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, admin, revision, attempt]);
  async function dismiss({ id, requestedAt }: PluginRequest) {
    setBusy(id);
    setError("");
    try {
      await api.dismissRequest({ requestId: id, requestedAt });
      setCleared((current) => ({ ...current, [id]: true }));
      // At the cap, the list is read again so the oldest hidden requests come in as rows are cleared.
      if (list?.more) setAttempt((value) => value + 1);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy("");
    }
  }
  // A failed read shows even when an earlier read's rows stay on screen, so a missed request is never silent.
  const failure = loadError ? (
    <InlineMessage tone="error" title="Requests unavailable">
      Boardwalk could not read the requests from staff.{" "}
      <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
    </InlineMessage>
  ) : null;
  if (!admin) return children;
  return (
    <>
      <Panel className="plugins-requests" aria-labelledby="plugins-requests-title">
        <h3 id="plugins-requests-title">Requests from staff</h3>
        {list?.more ? (
          <p className="plugins-muted">
            There are more than {list.requests.length} requests. The oldest show as you clear handled ones.
          </p>
        ) : null}
        {!failure && !list?.requests.length ? (
          <p className="plugins-muted">{list ? "None yet" : "Loading requests"}</p>
        ) : null}
        <ul>
          {list?.requests.map((request) => (
            <li key={request.id} className={cleared[request.id] ? "plugins-request-cleared" : undefined}>
              <div>
                <strong>{request.pluginName ?? "A new plugin"}</strong>
                <span className="plugins-muted">
                  {request.requestedByName ?? "A staff member"} · {dateLabel(request.requestedAt)}
                </span>
                <p>{request.note}</p>
              </div>
              {/* A cleared row stays in place with a badge, so the rows below it never move. */}
              {cleared[request.id] ? (
                <StatusBadge tone="neutral">Cleared</StatusBadge>
              ) : (
                <Button variant="ghost" disabled={busy === request.id} onClick={() => void dismiss(request)}>
                  Clear
                </Button>
              )}
            </li>
          ))}
        </ul>
        {error ? (
          <InlineMessage tone="error" title="Not cleared">
            {error}
          </InlineMessage>
        ) : null}
        {failure}
      </Panel>
      {settled ? children : null}
    </>
  );
}

// ---- Datasets a connection can use ----

interface DatasetsState {
  status: "loading" | "ready" | "error";
  items: DatasetSummary[];
  retry: () => void;
}

/** Every approved dataset, page by page, with a retry when a page fails. */
function useApprovedDatasets(getIdToken: () => Promise<string>, wanted: boolean): DatasetsState {
  const api = useMemo(() => datasetApi(getIdToken), [getIdToken]);
  const [state, setState] = useState<{ status: DatasetsState["status"]; items: DatasetSummary[] }>({
    status: "loading",
    items: [],
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted) return undefined;
    let active = true;
    // A second read keeps the names and the choice on screen while it runs.
    setState((current) => (current.items.length ? current : { status: "loading", items: [] }));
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
    return () => {
      active = false;
    };
  }, [api, wanted, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { ...state, retry };
}

function DatasetSelect({
  datasets,
  value,
  onChange,
  disabled = false,
}: {
  datasets: DatasetsState;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  if (datasets.status === "error")
    return (
      <InlineMessage tone="error" title="Datasets unavailable">
        Boardwalk could not list the approved datasets. <Button onClick={datasets.retry}>Try again</Button>
      </InlineMessage>
    );
  const canChoose = datasets.status === "ready" && datasets.items.length > 0;
  const firstOption =
    datasets.status === "loading" ? "Loading datasets" : canChoose ? "Choose a dataset" : "No approved datasets";
  return (
    <label>
      Boardwalk dataset
      <Select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled || !canChoose}>
        <option value="">{firstOption}</option>
        {datasets.items.map((dataset) => (
          <option key={dataset.id} value={dataset.id}>
            {dataset.title}
          </option>
        ))}
      </Select>
    </label>
  );
}

function PluginGuideLink() {
  return (
    <Link className="plugins-guide-link" to={guidePath("plugins")}>
      Read the plugin guide
    </Link>
  );
}

// ---- Detail view ----

/** Everything that the waiting feed would publish beside what is public now. The history is newest first. */
function FeedFigures({ connection }: { connection: PluginConnection }) {
  const waiting = connection.pendingRelease;
  if (!waiting) {
    return <p>Boardwalk cannot show this feed's numbers. Ask the plugin's owner for them before you approve.</p>;
  }
  const current = connection.currentRelease;
  const published = new Map(current?.points.map((point) => [point.period, point]));
  const pending = new Map(waiting.points.map((point) => [point.period, point]));
  const periods = [...new Set([...pending.keys(), ...published.keys()])].sort((left, right) =>
    right.localeCompare(left),
  );
  const shown = (point: DatasetPoint | undefined, unit: DatasetUnit, absent: string) =>
    point ? observed(point, unit) : absent;
  const rows = periods.map((period) => {
    const value = shown(pending.get(period), waiting.unit, "Not in this feed");
    const before = current ? shown(published.get(period), current.unit, "Not published") : "";
    return { period, value, before, changed: Boolean(current) && value !== before };
  });
  const changed = rows.filter((row) => row.changed).length;
  // The history has its own table.
  const changes = datasetChanges(current ? { ...current, points: [] } : null, { ...waiting, points: [] });
  return (
    <div className="plugins-feed">
      <dl className="plugins-facts">
        <dt>Main number</dt>
        <dd>
          <strong>{measured(waiting.value, waiting.unit, waiting.marginOfError)}</strong>
          {current ? ` (published now: ${measured(current.value, current.unit, current.marginOfError)})` : ""}
        </dd>
        <dt>Period</dt>
        <dd>{waiting.period.label}</dd>
        <dt>Source</dt>
        <dd>
          <a href={waiting.source.url} target="_blank" rel="noreferrer">
            {waiting.source.publisher}: {waiting.source.title}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </dd>
        <dt>Released</dt>
        <dd>{formatDatasetDate(waiting.releasedOn)}</dd>
      </dl>
      {changes.length ? (
        <table className="plugins-feed-table">
          <caption>{current ? "Changes from the published release" : "What this feed publishes"}</caption>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">Waiting feed</th>
              {current ? <th scope="col">Published now</th> : null}
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr key={change.field}>
                <th scope="row">{change.field}</th>
                <td>{change.after || "Not in this feed"}</td>
                {current ? <td>{change.before || "Not published"}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {changed ? (
        <p>
          {changed === 1 ? "1 observation in the history differs" : `${changed} observations in the history differ`}{" "}
          from the published release.
        </p>
      ) : current && !changes.length ? (
        <p>This feed has the same numbers and text as the published release.</p>
      ) : null}
      <table className="plugins-feed-table">
        <caption>History</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Waiting feed</th>
            {current ? <th scope="col">Published now</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.period}>
              <th scope="row">{formatDatasetDate(row.period)}</th>
              <td>{row.changed ? <strong>{row.value}</strong> : row.value}</td>
              {current ? <td>{row.before}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface DetailProps {
  api: PluginApi;
  askAdmin: (subject: { id: string | null; name: string }) => void;
  status: PluginStatus;
  iconUrl: string | null | undefined;
  admin: boolean;
  canAct: boolean;
  datasets: DatasetsState;
  ask: (confirmation: Confirmation) => void;
  refresh: () => void;
  /** True while the plugin's own status is being read. */
  refreshing: boolean;
}

/** The steps that bring the first feed, with this environment's address and this repository's pages on GitHub. */
function FirstFeedSteps({ repository }: { repository: string }) {
  const [copied, setCopied] = useState("");
  const address = pluginNoticeUrl();
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied("Address copied.");
    } catch {
      setCopied("The address was not copied. Select it and copy it.");
    }
  }
  return (
    <details className="plugins-disclosure">
      <summary>
        <Icon name="chevron-down" />
        Send the first feed
      </summary>
      <div className="plugins-first-feed">
        <p>The plugin's owner does steps 1 and 2 on GitHub.</p>
        <ol>
          <li>
            Open the{" "}
            <a href={`https://github.com/${repository}/settings/variables/actions`} target="_blank" rel="noreferrer">
              repository's variables<span className="sr-only"> (opens in a new tab)</span>
            </a>
            . Add the variable <span className="plugins-code">NUDGE_URL</span> with this address:
            <span className="plugins-first-feed-address">
              <span className="plugins-code">{address}</span>
              <Button aria-label="Copy the NUDGE_URL address" onClick={() => void copy()}>
                Copy
              </Button>
            </span>
            <span role="status">{copied}</span>
          </li>
          <li>
            Open the{" "}
            <a href={`https://github.com/${repository}/actions/workflows/data.yml`} target="_blank" rel="noreferrer">
              data workflow<span className="sr-only"> (opens in a new tab)</span>
            </a>{" "}
            and select Run workflow.
          </li>
          <li>When the run is done, reload this page. A feed that arrived shows Approve here.</li>
        </ol>
      </div>
    </details>
  );
}

function ConnectionRow({
  api,
  status,
  datasetKey,
  title,
  dataFigure,
  removed,
  connection,
  canAct,
  datasets,
  ask,
  refresh,
  refreshing,
}: Omit<DetailProps, "admin" | "iconUrl" | "askAdmin"> & {
  datasetKey: string;
  title: string;
  dataFigure?: boolean;
  removed: boolean;
  connection: PluginConnection | undefined;
}) {
  const pluginId = status.plugin.id;
  const { principal } = useShell();
  const [searchParams] = useSearchParams();
  const datasetWindow = searchParams.get("panel") === "datasets" && searchParams.get("connectionKey") === datasetKey;
  const windowWasOpen = useRef(false);
  const rereadDatasets = datasets.retry;
  // The window closes from its own buttons, Escape or the browser's Back, so the page reads the new state here.
  useEffect(() => {
    if (datasetWindow) windowWasOpen.current = true;
    else if (windowWasOpen.current) {
      windowWasOpen.current = false;
      refresh();
      rereadDatasets();
    }
  }, [datasetWindow, refresh, rereadDatasets]);
  const [datasetId, setDatasetId] = useState("");
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const declineReason = useRef("");
  const datasetTitle = (id: string | undefined) =>
    datasets.items.find((dataset) => dataset.id === id)?.title ?? id ?? "Unknown dataset";
  const state = connection ? connectionState(connection) : "Not connected";
  const baseVersion = connection?.version ?? 0;
  const reconnect = Boolean(connection && needsReconnect(status, connection));
  const connectAgain = () =>
    ask({
      title: `Reconnect ${title}?`,
      body: [
        `Feeds for ${title} will go to the same Boardwalk dataset, ${datasetTitle(connection?.config?.datasetId)}, in the plugin's new data format.`,
        "The next feed waits for a publisher to approve it. The published numbers stay as they are until then.",
      ],
      confirmLabel: "Reconnect",
      busyLabel: "Reconnecting",
      run: async () => {
        await api.connect({ pluginId, datasetKey, datasetId: connection?.config?.datasetId ?? "", baseVersion });
        refresh();
      },
    });
  const connect = () =>
    ask({
      title: `${connection ? "Change the dataset for" : "Connect"} ${title}?`,
      body: [
        `Feeds for ${title} will go to the Boardwalk dataset ${datasetTitle(datasetId)}.`,
        `The next feed waits for a publisher to approve it. ${laterFeeds}`,
      ],
      confirmLabel: connection ? "Confirm dataset" : "Connect",
      busyLabel: "Saving",
      reviseLabel: "Change dataset",
      run: async () => {
        await api.connect({ pluginId, datasetKey, datasetId, baseVersion });
        setChanging(false);
        setDatasetId("");
        refresh();
      },
    });
  // A feed can also wait behind a dataset refresh. The next one then publishes without a decision.
  const nextFeed =
    connection?.reviewFeeds || connection?.authorizedConfigRevision !== connection?.configRevision
      ? "The next feed waits for approval."
      : "The next feed publishes on its own.";
  const laterFeeds = connection?.reviewFeeds
    ? "The next feed waits for approval too."
    : "Later feeds publish on their own until someone pauses the connection.";
  // Pause and the review setting take effect at once and ask nothing, so a failure shows beside the connection.
  async function save(change: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await change();
      refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const canConnect = canAct && status.plugin.enabled && !removed;
  function choose(id: string) {
    // The connected dataset needs no change, so choosing it clears an earlier choice that was not confirmed.
    const connected = id === connection?.config?.datasetId;
    setDatasetId(connected ? "" : id);
    if (connection && !connected) setChanging(true);
  }
  // A figure needs an approved release: a published feed is one, and staff can approve one before any feed.
  // While the approved datasets load, the link shows. Staff connect approved datasets, so it nearly always stays,
  // and a later start would push the buttons beside it. A first feed that waits comes before placing.
  const connectedId = connection?.config?.datasetId;
  const approved =
    Boolean(connection?.lastGoodAt) ||
    datasets.status === "loading" ||
    datasets.items.some((dataset) => dataset.id === connectedId);
  const firstFeedWaits = Boolean(connection && !connection.lastGoodAt && awaitsApproval(connection));
  const figureDatasetId = dataFigure && approved && !firstFeedWaits ? connectedId : undefined;
  return (
    <li className="plugins-connection" id={connectionRowId(datasetKey)} tabIndex={-1}>
      <div className="plugins-connection-head">
        <div className="plugins-connection-route">
          <div>
            <span className="plugins-muted">Plugin source</span>
            <strong>{title}</strong>
          </div>
          <Icon name="arrow-right" />
          <div>
            <span className="plugins-muted">Boardwalk dataset</span>
            {connection?.config?.datasetId ? (
              <Link to={pluginDatasetPath(pluginId, datasetKey, { dataset: connection.config.datasetId })}>
                {datasetTitle(connection.config.datasetId)}
              </Link>
            ) : (
              <strong>None yet</strong>
            )}
          </div>
        </div>
        {canConnect && connection && !changing ? (
          <Button onClick={() => setChanging(true)}>Change dataset</Button>
        ) : null}
      </div>
      {connection?.paused && overviewState(status) !== "Paused" ? <p className="plugins-muted">Paused</p> : null}
      {removed ? (
        <p className="plugins-muted">
          This version no longer offers this dataset.
          {state === "Paused" ? "" : " Pause the connection to free its place."}
        </p>
      ) : null}
      {connection ? (
        <div className="plugins-connection-row">
          <dl className="plugins-facts plugins-connection-facts">
            <div>
              <dt>Latest feed</dt>
              <dd>
                {dateLabel(connection.pendingGeneratedAt ?? connection.lastSourceSuccessAt)}
                {connection.pendingCommit ? (
                  <details className="plugins-disclosure">
                    <summary>
                      <Icon name="chevron-down" />
                      Feed details
                    </summary>
                    {connection.pendingPointCount !== null ? (
                      <p>
                        {connection.pendingPointCount} data point{connection.pendingPointCount === 1 ? "" : "s"}
                      </p>
                    ) : null}
                    <span className="plugins-code">{connection.pendingCommit}</span>
                  </details>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Last checked</dt>
              <dd>{dateLabel(connection.lastCheckAt)}</dd>
            </div>
            <div>
              <dt>Last published</dt>
              <dd>{dateLabel(connection.lastGoodAt)}</dd>
            </div>
          </dl>
          {canAct ? (
            <div className="plugins-actions">
              {reconnect && canConnect ? (
                <Button variant="primary" onClick={connectAgain}>
                  Reconnect
                </Button>
              ) : null}
              {figureDatasetId ? (
                <Link
                  className={buttonClassName("secondary")}
                  to={contentPagesPath(figureDatasetId)}
                  aria-label={`Place on a page for ${title}`}
                >
                  Place on a page
                </Link>
              ) : null}
              {awaitsApproval(connection) && !removed ? (
                <>
                  <Button
                    variant="primary"
                    disabled={connection.pendingRelease === undefined}
                    onClick={() =>
                      ask({
                        title: `Approve the waiting feed for ${title}?`,
                        body: [`It publishes to ${datasetTitle(connection.config?.datasetId)} now. ${laterFeeds}`],
                        content: <FeedFigures connection={connection} />,
                        confirmLabel: "Approve and publish",
                        busyLabel: "Publishing",
                        run: async () => {
                          await api.connection({
                            action: "approve",
                            pluginId,
                            datasetKey,
                            baseVersion,
                            pendingDigest: connection.pendingDigest ?? "",
                          });
                          refresh();
                        },
                      })
                    }
                  >
                    <Icon name="check" />
                    Approve
                  </Button>
                  {!refreshing && connection.pendingRelease === undefined ? (
                    <p>Refresh the plugin to review the waiting feed before approval.</p>
                  ) : null}
                </>
              ) : null}
              {connection.pendingDigest && !removed ? (
                <Button
                  onClick={() => {
                    declineReason.current = "";
                    ask({
                      title: `Decline the waiting feed for ${title}?`,
                      body: [`The published numbers stay as they are. ${nextFeed}`],
                      content: (
                        <label className="plugins-decline">
                          Reason
                          <Textarea
                            rows={2}
                            maxLength={500}
                            onChange={(event) => {
                              declineReason.current = event.target.value.trim();
                            }}
                          />
                        </label>
                      ),
                      confirmLabel: "Decline feed",
                      busyLabel: "Declining",
                      run: async () => {
                        const reason = declineReason.current;
                        if (!reason) throw new Error("Say why you decline this feed.");
                        const pendingDigest = connection.pendingDigest ?? "";
                        await api.decline({ pluginId, datasetKey, baseVersion, pendingDigest, reason });
                        refresh();
                      },
                    });
                  }}
                >
                  <Icon name="close" />
                  Decline
                </Button>
              ) : null}
              {connection.paused ? (
                !removed ? (
                  <Button
                    onClick={() =>
                      ask({
                        title: `Resume ${title}?`,
                        body: [
                          "New feeds can publish again. A feed sent while it was paused waits for the next check.",
                        ],
                        confirmLabel: "Resume",
                        busyLabel: "Resuming",
                        run: async () => {
                          await api.connection({ action: "resume", pluginId, datasetKey, baseVersion });
                          refresh();
                        },
                      })
                    }
                  >
                    <Icon name="play" />
                    Resume
                  </Button>
                ) : null
              ) : (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void save(() => api.connection({ action: "pause", pluginId, datasetKey, baseVersion }))
                  }
                >
                  <Icon name="pause" />
                  Pause
                </Button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {connection && canAct && !removed ? (
        <label className="plugins-review-feeds">
          <input
            type="checkbox"
            checked={connection.reviewFeeds}
            disabled={busy || refreshing || Boolean(connection.reviewFeeds && connection.pendingCommit)}
            onChange={(event) => {
              const reviewFeeds = event.target.checked;
              void save(() => api.reviewFeeds({ pluginId, datasetKey, baseVersion, reviewFeeds }));
            }}
          />
          Approve each feed before it publishes
        </label>
      ) : null}
      {connection?.declined && !connection.pendingCommit ? (
        <p className="plugins-muted">
          Feed declined {dateLabel(connection.declined.at)} by {connection.declined.byName}:{" "}
          {connection.declined.reason}
        </p>
      ) : null}
      {connection?.lastHoldReason && state === "Held" ? (
        <InlineMessage tone="warning" title="Held">
          {connection.lastHoldReason}
          {connection.holdKind && !reconnect ? ` ${HOLD_KIND_HELP[connection.holdKind]}` : ""}
        </InlineMessage>
      ) : null}
      {connection?.feedFailure ? (
        <InlineMessage tone="warning" title="Last feed failed">
          {connection.feedFailure.reason} It stays until that feed or a newer one passes.
        </InlineMessage>
      ) : null}
      {connection && state === "No feed yet" && !connection.declined ? (
        <p className="plugins-muted">No feed has arrived yet. {connection.lastHoldReason}</p>
      ) : null}
      {connection &&
      canConnect &&
      !connection.lastGoodAt &&
      !connection.declined &&
      ["No feed yet", "Last feed failed"].includes(state) ? (
        <FirstFeedSteps repository={status.plugin.repository} />
      ) : null}
      {error ? (
        <InlineMessage tone="error" title="Not saved">
          {error}
        </InlineMessage>
      ) : null}
      {canAct && !removed && (!connection || changing) ? (
        <div className="plugins-connect">
          <p>
            Choose an approved Boardwalk dataset that will show {title}.{" "}
            {dataFigure
              ? "If you need one, select Create from example. Boardwalk fills in a new dataset with the plugin's example data for you to check."
              : "If you need one, select Open datasets, then New dataset."}{" "}
            Save the draft, then approve the release. Select Choose this dataset, then{" "}
            {connection ? "Change dataset" : "Connect"}.
          </p>
          {dataFigure ? (
            <Link
              className={buttonClassName("secondary")}
              to={pluginDatasetPath(pluginId, datasetKey, { example: true })}
              aria-label={`Create from example for ${title}`}
            >
              Create from example
            </Link>
          ) : null}
          <Link
            className={buttonClassName("secondary")}
            to={pluginDatasetPath(pluginId, datasetKey)}
            aria-label={`Open datasets for ${title}`}
          >
            Open datasets
          </Link>
          <DatasetSelect datasets={datasets} value={datasetId} onChange={setDatasetId} disabled={!canConnect} />
          <Button
            variant="primary"
            disabled={!canConnect || !datasets.items.some((dataset) => dataset.id === datasetId)}
            onClick={connect}
          >
            {connection ? "Change dataset" : "Connect"}
          </Button>
          {changing ? (
            <Button
              onClick={() => {
                setChanging(false);
                setDatasetId("");
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>
      ) : null}
      {datasetWindow
        ? // On the body, so this page's heading and paragraph styles do not change the shared window.
          createPortal(
            <>
              <QuickEditLeaveGuard />
              <ConnectedDatasetLibrary principal={principal} onSelect={canConnect ? choose : undefined} />
            </>,
            document.body,
          )
        : null}
    </li>
  );
}

const EMBED_PROBLEMS: Record<NonNullable<PluginEmbedOption["problem"]>, string> = {
  build: "This chart can go on a page after Boardwalk builds and reviews a new version of the plugin.",
  scripts: "This chart runs scripts, so Boardwalk does not show it on pages.",
  datasets: "Boardwalk shows only charts that use one dataset. Ask the plugin's owner to change this one.",
  feed: "This chart can go on a page after a publisher approves the first feed for its data.",
};

function PluginEmbedRow({
  embed,
  canPlace,
  status,
}: {
  embed: PluginEmbedOption;
  canPlace: boolean;
  status: PluginStatus;
}) {
  const { getIdToken } = useAuth();
  const { datasetId } = embed;
  const [projection, setProjection] = useState<DatasetPublicProjection | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  // A new status can carry an approved release.
  useEffect(() => {
    setError("");
    if (!datasetId) return setProjection(null);
    let current = true;
    datasetApi(getIdToken)
      .figure({ id: datasetId, version: { mode: "latestApproved" } })
      .then(
        (figure) => {
          if (!current) return;
          // A plugin draws one measure. No preview is right for a table.
          setProjection(isTableFigure(figure) ? null : figure);
        },
        (cause) => {
          if (!current) return;
          setProjection(null);
          setError(errorText(cause));
        },
      );
    return () => {
      current = false;
    };
  }, [getIdToken, datasetId, attempt, status]);
  return (
    <li className="plugins-connection">
      <div className="plugins-connection-head">
        <strong>{embed.title}</strong>
        {datasetId && canPlace ? (
          <Link
            className={buttonClassName("secondary")}
            to={contentPagesPath(figureChoiceFor(datasetId, embed))}
            aria-label={`Place on a page: ${embed.title}`}
          >
            Place on a page
          </Link>
        ) : null}
      </div>
      {embed.problem ? <p className="plugins-muted">{EMBED_PROBLEMS[embed.problem]}</p> : null}
      {projection ? (
        <PluginEmbedPreview embed={embed} projection={projection} />
      ) : error ? (
        <InlineMessage tone="error" title="No preview">
          {error} <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
        </InlineMessage>
      ) : null}
    </li>
  );
}

/** The charts that the active version draws, each with approved values. */
function PluginEmbeds({ api, status, canPlace }: { api: PluginApi; status: PluginStatus; canPlace: boolean }) {
  const [embeds, setEmbeds] = useState<PluginEmbedOption[] | null>(null);
  const [error, setError] = useState("");
  const pluginId = status.plugin.id;
  // A new status can carry an approval or another version, so the list is read again.
  useEffect(() => {
    let current = true;
    setError("");
    api.embeds().then(
      (list) => current && setEmbeds(list.filter((embed) => embed.plugin === pluginId)),
      (cause) => current && setError(errorText(cause)),
    );
    return () => {
      current = false;
    };
  }, [api, pluginId, status]);
  if (error)
    return (
      <InlineMessage tone="error" title="Charts not loaded">
        {error} Reload the page to try again.
      </InlineMessage>
    );
  if (!embeds) return <LoadingIndicator label="Loading charts" />;
  return (
    <ul className="plugins-connections">
      {embeds.map((embed) => (
        <PluginEmbedRow key={`${embed.id}:${embed.digest}`} embed={embed} canPlace={canPlace} status={status} />
      ))}
    </ul>
  );
}

const PAGE_CHARTS_CHANGE = "Charts on pages change to Boardwalk's own chart; the pages stay up.";

function PluginDetail({
  api,
  askAdmin,
  status,
  iconUrl,
  admin,
  canAct,
  datasets,
  ask,
  refresh,
  headingRef,
  refreshing,
  checkForUpdates,
  update,
  reviewUpdate,
  onRemoved,
}: DetailProps & {
  headingRef: RefObject<HTMLHeadingElement>;
  /** Reads the status again and, for settings managers, checks GitHub for a newer release. */
  checkForUpdates: () => void;
  /** The update check, for settings managers; null for staff who do not manage plugins. */
  update: UpdateCheckState | null;
  reviewUpdate: (release: PluginRelease, commit: string) => void;
  /** Returns to the library after an admin removes the plugin. */
  onRemoved: (pluginId: string) => void;
}) {
  const { plugin, activeVersion, connections, previousVersion } = status;
  const [about, setAbout] = useState(false);
  const manifest = activeVersion.manifest;
  const pageCharts = activeVersion.drawsCharts ? [PAGE_CHARTS_CHANGE] : [];
  const state = overviewState(status);
  const offered = manifest.datasets.filter((dataset) => dataset.kind === "dataset-release");
  const offeredKeys = new Set(offered.map((dataset) => dataset.key));
  // Removed connections still count toward the limit until a publisher pauses them.
  const removed = connections.filter((connection) => !offeredKeys.has(connection.datasetKey));
  function togglePlugin() {
    const enabled = !plugin.enabled;
    const action = enabled ? "Turn on" : "Turn off";
    ask({
      title: `${action} ${plugin.name}?`,
      body: enabled
        ? [
            "Boardwalk starts taking feeds for its connected datasets. The first feed of each connection still waits for a publisher's approval.",
          ]
        : [
            "Boardwalk stops taking its feeds at once. Its published data stays on the site.",
            ...pageCharts,
            "Turning it on again does not replay feeds sent while it was off.",
          ],
      confirmLabel: action,
      busyLabel: enabled ? "Turning on" : "Turning off",
      run: async () => {
        await api.setEnabled({ pluginId: plugin.id, enabled, baseVersion: plugin.version });
        refresh();
      },
    });
  }
  function returnToPrevious() {
    if (!previousVersion) return;
    const { version, accessIncrease, losesCharts } = previousVersion;
    ask({
      title: `Return ${plugin.name} to version ${version}?`,
      body: [
        `Version ${version} was active before version ${manifest.version}. Boardwalk uses it again at once. Its data connections and published data stay.`,
        ...(losesCharts ? [`Version ${version} does not have every chart of this version. ${PAGE_CHARTS_CHANGE}`] : []),
      ],
      content: accessIncrease.length ? (
        <InlineMessage tone="warning" title="More access">
          Version {version} has access that this version does not have.
          <ul className="plugins-permissions">
            {accessIncrease.map((item) => (
              <li key={item}>{accessIncreaseLabel(item)}</li>
            ))}
          </ul>
        </InlineMessage>
      ) : undefined,
      confirmLabel: `Return to version ${version}`,
      busyLabel: "Returning",
      run: async () => {
        await api.rollback({ pluginId: plugin.id, baseVersion: plugin.version });
        checkForUpdates();
      },
    });
  }
  function removePlugin() {
    ask({
      title: `Remove ${plugin.name}?`,
      body: [
        "Boardwalk stops taking its feeds at once and removes its data connections. Its published data stays on the site.",
        ...pageCharts,
        "Boardwalk keeps a record of the install and its connections. The plugin id becomes free, so an admin can install it again, from this repository or another one.",
      ],
      confirmLabel: "Remove plugin",
      busyLabel: "Removing",
      run: async () => {
        await api.remove({ pluginId: plugin.id, baseVersion: plugin.version });
        onRemoved(plugin.id);
      },
    });
  }
  return (
    <article className="plugins-detail" aria-labelledby="plugin-detail-title">
      <div className="plugins-detail-links">
        <Link className="plugins-back" to={pluginsPath()}>
          <Icon name="arrow-left" />
          All plugins
        </Link>
        <PluginGuideLink />
      </div>
      <Panel className="plugins-detail-head">
        <PluginTile id={plugin.id} name={plugin.name} iconUrl={iconUrl} size="detail" />
        <div className="plugins-detail-title">
          <h2 id="plugin-detail-title" ref={headingRef} tabIndex={-1}>
            {plugin.name}
          </h2>
          <p className="plugins-detail-summary">{manifest.description}</p>
          <a href={`https://github.com/${plugin.repository}`} target="_blank" rel="noreferrer">
            {plugin.repository}
            <Icon name="external-link" />
            <span className="sr-only"> (opens GitHub)</span>
          </a>
          <p className="plugins-contact">
            {manifest.publisher ? `Plugin owner: ${manifest.publisher}. ` : ""}Contact on GitHub:{" "}
            {manifest.maintainers.map((login, index) => (
              <Fragment key={login}>
                {index ? ", " : ""}
                <a href={`https://github.com/${login}`} target="_blank" rel="noreferrer">
                  {login}
                  <span className="sr-only"> (opens GitHub)</span>
                </a>
              </Fragment>
            ))}
          </p>
        </div>
        <div className="plugins-detail-switch">
          {admin ? (
            <Button role="switch" aria-checked={plugin.enabled} aria-label="Plugin enabled" onClick={togglePlugin}>
              <span className="plugins-switch-track" aria-hidden="true" />
              {plugin.enabled ? "On" : "Off"}
            </Button>
          ) : (
            <Button onClick={() => askAdmin({ id: plugin.id, name: plugin.name })}>Ask an admin</Button>
          )}
        </div>
      </Panel>
      <div className="plugins-status-strip" role="status">
        <Icon name={PLUGIN_STATES[state].icon} />
        {/* A new state brings a new sentence, so the old one is replaced, not moved to make room for its label. */}
        <p key={state}>
          {state !== "On" && (state !== "Off" || !admin) ? <strong>{state}. </strong> : null}
          <StatusText status={status} state={state} admin={admin} />
        </p>
      </div>
      <div className="plugins-detail-body">
        <div className="plugins-detail-main">
          <Panel className="plugins-section">
            <h3>Data connections</h3>
            {offered.length + removed.length === 0 ? (
              <p className="plugins-muted">This plugin has no datasets to connect.</p>
            ) : (
              <ul className="plugins-connections">
                {offered.map((dataset) => (
                  <ConnectionRow
                    key={dataset.key}
                    api={api}
                    status={status}
                    datasetKey={dataset.key}
                    title={dataset.title}
                    dataFigure={dataset.kind === "dataset-release"}
                    removed={false}
                    connection={connections.find((connection) => connection.datasetKey === dataset.key)}
                    canAct={canAct}
                    datasets={datasets}
                    ask={ask}
                    refresh={refresh}
                    refreshing={refreshing}
                  />
                ))}
                {removed.map((connection) => (
                  <ConnectionRow
                    key={connection.datasetKey}
                    api={api}
                    status={status}
                    datasetKey={connection.datasetKey}
                    title={connection.datasetKey}
                    removed
                    connection={connection}
                    canAct={canAct}
                    datasets={datasets}
                    ask={ask}
                    refresh={refresh}
                    refreshing={refreshing}
                  />
                ))}
              </ul>
            )}
          </Panel>
          {manifest.embeds?.length ? (
            <Panel className="plugins-section">
              <h3>Charts for pages</h3>
              {plugin.enabled ? (
                <PluginEmbeds api={api} status={status} canPlace={canAct} />
              ) : (
                <p className="plugins-muted">Turn the plugin on to see its charts and place them.</p>
              )}
            </Panel>
          ) : null}
          <PluginActivity status={status} />
        </div>
        <aside className={`plugins-detail-side${about ? " plugins-about-open" : ""}`}>
          {/* One column keeps these panels closed under this button; two columns show them and hide it. */}
          <Button className="plugins-about-toggle" aria-expanded={about} onClick={() => setAbout((value) => !value)}>
            About this plugin
            <span>
              {update?.status === "done" && update.update.state === "available" ? "1 update available" : null}
              <Icon name="chevron-down" />
            </span>
          </Button>
          <Panel className="plugins-section">
            <h3>Publishing</h3>
            <p>
              A publisher approves the first feed. Later feeds publish automatically, unless a publisher pauses the
              connection or chooses to approve each feed.
            </p>
          </Panel>
          <Panel className="plugins-section">
            <h3>Access</h3>
            <p>The verified GitHub workflow in this repository sends its feeds.</p>
            {manifest.permissions.length ? (
              <ul className="plugins-permissions">
                {manifest.permissions.map((permission) => (
                  <li key={permission}>{PERMISSION_WORDS[permission]}</li>
                ))}
              </ul>
            ) : null}
            {manifest.permissions.includes("screens") ? (
              <>
                <p>Screens seen by {audienceLabel(plugin.screenAudience)}.</p>
                {activeVersion.built === false && manifest.screens?.length ? (
                  <InlineMessage tone="info" title="Screens do not open yet">
                    Boardwalk opens screens only from a version that it built and reviewed, and a first install has not
                    been through that step. They open after the plugin's owner publishes a new version and an admin
                    installs the update.
                  </InlineMessage>
                ) : null}
              </>
            ) : null}
          </Panel>
          {/* Above Software: opening its technical details then moves nothing below it. */}
          {admin ? (
            <Panel className="plugins-section">
              <h3>Remove</h3>
              <p>Removing a plugin frees its id for a new install, for example from another repository.</p>
              <Button onClick={removePlugin}>
                <Icon name="trash" />
                Remove plugin
              </Button>
            </Panel>
          ) : null}
          <Panel className="plugins-section">
            <h3>Software</h3>
            <p>Version {manifest.version}</p>
            {update ? <UpdateSlot check={update} review={reviewUpdate} /> : null}
            <Button
              className="plugins-refresh"
              variant="ghost"
              disabled={refreshing}
              aria-busy={refreshing}
              onClick={checkForUpdates}
            >
              <Icon name="refresh" />
              {admin ? "Check for updates" : "Refresh status"}
            </Button>
            {/* Always here, so nothing moves when an update brings a version to return to. */}
            {admin ? (
              <>
                <p className="plugins-muted">Boardwalk keeps the version that was active before the last change.</p>
                <Button disabled={!previousVersion} onClick={returnToPrevious}>
                  Return to the previous version
                </Button>
              </>
            ) : null}
            <details className="plugins-disclosure">
              <summary>
                <Icon name="chevron-down" />
                Technical details
              </summary>
              <dl className="plugins-facts plugins-facts-stacked">
                <div>
                  <dt>Commit</dt>
                  <dd className="plugins-code">
                    <a
                      href={`https://github.com/${plugin.repository}/commit/${activeVersion.commit}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {activeVersion.commit}
                      <Icon name="external-link" />
                      <span className="sr-only"> (opens GitHub)</span>
                    </a>
                  </dd>
                </div>
                <div>
                  <dt>Manifest digest</dt>
                  <dd className="plugins-code">{activeVersion.manifestDigest}</dd>
                </div>
                {Object.entries(activeVersion.schemaDigests).map(([key, digest]) => (
                  <div key={key}>
                    <dt>Schema digest for {key}</dt>
                    <dd className="plugins-code">{digest}</dd>
                  </div>
                ))}
                {activeVersion.iconDigest ? (
                  <div>
                    <dt>Icon digest</dt>
                    <dd className="plugins-code">{activeVersion.iconDigest}</dd>
                  </div>
                ) : null}
              </dl>
            </details>
          </Panel>
        </aside>
      </div>
    </article>
  );
}

// ---- Library ----

const PLUGIN_STEPS: { icon: "download" | "check" | "link" | "eye"; title: string; text: string }[] = [
  { icon: "download", title: "Install", text: "An admin pastes the GitHub link, reviews the plugin and installs it." },
  { icon: "check", title: "Turn on", text: "A plugin starts off. An admin turns it on when it is ready to send data." },
  { icon: "link", title: "Connect", text: "A publisher points each plugin dataset at a Boardwalk dataset." },
  {
    icon: "eye",
    title: "Approve",
    text: "The first feed waits for a publisher's approval. Later feeds publish on their own, unless someone pauses them or chooses to approve each feed.",
  },
];

function HowPluginsWork({ admin }: { admin: boolean }) {
  return (
    <details className="plugins-steps plugins-disclosure">
      <summary>
        <Icon name="chevron-down" />
        How plugins work
      </summary>
      <ol>
        {PLUGIN_STEPS.map((step) => (
          <li key={step.title}>
            <span className="plugins-step-icon" aria-hidden="true">
              <Icon name={step.icon} />
            </span>
            <span>
              <strong>{step.title}</strong>
              <span className="plugins-muted">{step.text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p>
        <a
          href="https://github.com/CenterCoopMedia/boardwalk-plugin-template"
          target="_blank"
          rel="noreferrer"
          aria-label="Boardwalk data plugin template on GitHub (opens in a new tab)"
        >
          Boardwalk data plugin template on GitHub
        </a>
      </p>
      {!admin ? <p className="plugins-muted">Only admins install plugins and turn them on or off.</p> : null}
    </details>
  );
}

/** A failed plugin read and its retry, or nothing. */
function readFailure(error: string, retry: () => void) {
  return error ? (
    <InlineMessage tone="error" title="Plugins unavailable">
      {error} <Button onClick={retry}>Try again</Button>
    </InlineMessage>
  ) : null;
}

/** Admins install; other staff ask an admin. */
function LibraryAction({ admin, install, ask }: { admin: boolean; install: () => void; ask: () => void }) {
  return admin ? (
    <Button variant="primary" onClick={install}>
      <Icon name="plus" />
      Install a plugin
    </Button>
  ) : (
    <Button onClick={ask}>Ask an admin for a plugin</Button>
  );
}

function PluginActivity({ status }: { status: PluginStatus }) {
  const events = status.activity?.length
    ? status.activity
    : [{ id: "installed", label: "Installed", at: status.plugin.installedAt }];
  const [all, setAll] = useState(false);
  return (
    <Panel className={`plugins-section plugins-activity-panel${all ? " plugins-activity-all" : ""}`}>
      <div className="plugins-activity-head">
        <h3>Recent activity</h3>
        {/* One column shows the newest row until staff ask for the rest, so late rows move nothing below. */}
        {events.length > 1 ? (
          <Button variant="ghost" aria-expanded={all} onClick={() => setAll((value) => !value)}>
            {all ? "Show the newest" : `Show all ${events.length}`}
          </Button>
        ) : null}
      </div>
      {events.length ? (
        <ol className="plugins-activity">
          {events.map((event) => (
            <li key={event.id}>
              <span>{event.label}</span>
              <time dateTime={event.at}>{dateLabel(event.at)}</time>
            </li>
          ))}
        </ol>
      ) : (
        <p className="plugins-muted">None yet</p>
      )}
    </Panel>
  );
}

function PluginCard({
  status,
  iconUrl,
  datasets,
}: {
  status: PluginStatus;
  iconUrl: string | null | undefined;
  datasets: DatasetSummary[];
}) {
  const { plugin, activeVersion, connections } = status;
  const state = overviewState(status);
  const lastPublished = latestDate(connections.map((connection) => connection.lastGoodAt));
  const names = connections.map(
    (connection) =>
      datasets.find((dataset) => dataset.id === connection.config?.datasetId)?.title ??
      activeVersion.manifest.datasets.find((dataset) => dataset.key === connection.datasetKey)?.title ??
      connection.datasetKey,
  );
  return (
    <li>
      <Link
        className="plugins-card"
        data-plugin-id={plugin.id}
        to={`${pluginsPath()}?plugin=${encodeURIComponent(plugin.id)}`}
      >
        <span className="plugins-card-identity">
          <PluginTile id={plugin.id} name={plugin.name} iconUrl={iconUrl} size="card" />
          <span className="plugins-card-text">
            <span className="plugins-card-name">{plugin.name}</span>
            <span className="plugins-card-summary plugins-muted">
              {activeVersion.manifest.summary ?? activeVersion.manifest.description}
            </span>
          </span>
        </span>
        <span className="plugins-card-field">
          <span className="plugins-card-label">State</span>
          <StatusBadge tone={PLUGIN_STATES[state].tone} presentation="inline">
            {state}
          </StatusBadge>
          {heldWithApproval(status) ? (
            <StatusBadge tone={PLUGIN_STATES["Needs approval"].tone} presentation="inline">
              Needs approval
            </StatusBadge>
          ) : null}
        </span>
        <span className="plugins-card-field">
          <span className="plugins-card-label">Connections</span>
          <strong>{connections.length}</strong>
          <span className="plugins-card-summary plugins-muted">{names.join(", ") || "None yet"}</span>
        </span>
        <span className="plugins-card-field">
          <span className="plugins-card-label">Last published</span>
          <span>{dateLabel(lastPublished)}</span>
        </span>
      </Link>
    </li>
  );
}

/** The page body. The route passes the signed-in account's token; the gallery passes a fixture. */
export function PluginsSurface({ getIdToken }: { getIdToken: () => Promise<string> }) {
  const { principal } = useShell();
  const api = useMemo(() => pluginApi(getIdToken), [getIdToken]);
  const admin = canManageSettings(principal);
  const canAct = canApproveDatasets(principal);
  const [searchParams, setSearchParams] = useSearchParams();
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
  const [asking, setAsking] = useState<{ id: string | null; name: string } | null>(null);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  // The GitHub update check runs on open and on Check for updates only, not after every action on the plugin.
  const [updateAttempt, setUpdateAttempt] = useState(0);
  const updateCheck = useUpdateCheck(api, selectedId, admin, updateAttempt);
  const checkForUpdates = useCallback(() => {
    refreshDetail();
    setUpdateAttempt((value) => value + 1);
  }, [refreshDetail]);
  const [updating, setUpdating] = useState<UpdateTarget | null>(null);
  const focusAfterUpdate = useRef(false);

  useEffect(() => {
    let active = true;
    setError("");
    api.list(null).then(
      (page) => {
        if (!active) return;
        setPlugins(page.plugins);
        setNextCursor(page.nextCursor);
      },
      (cause) => {
        if (active) setError(errorText(cause));
      },
    );
    return () => {
      active = false;
    };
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
    if (!selectedId) {
      setDetail(null);
      return undefined;
    }
    let active = true;
    setRefreshing(true);
    api
      .status(selectedId)
      .then(
        (status) => {
          if (!active) return;
          setDetail(status);
          setPlugins(
            (current) => current?.map((item) => (item.plugin.id === status.plugin.id ? status : item)) ?? current,
          );
        },
        (cause) => {
          if (active) setError(errorText(cause));
        },
      )
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [api, selectedId, detailRevision]);
  // The loaded entry shows at once while the fresh read runs, so opening a plugin never flashes a loading state.
  const selected =
    (detail?.plugin.id === selectedId ? detail : plugins?.find((item) => item.plugin.id === selectedId)) ?? null;
  const iconFor = usePluginIcons(
    api,
    useMemo(() => [...(plugins ?? []), ...(detail ? [detail] : [])], [plugins, detail]),
  );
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
      const card = [...(libraryRef.current?.querySelectorAll<HTMLElement>("[data-plugin-id]") ?? [])].find(
        (item) => item.dataset.pluginId === left,
      );
      // A refresh reloads only the first page, so the card may be gone; the library heading takes focus then.
      (card ?? libraryHeadingRef.current)?.focus();
    }
  }, [selectedId, selectedReady, plugins]);
  const datasets = useApprovedDatasets(getIdToken, canAct);
  const lastFeed = latestDate(
    plugins?.flatMap((item) => item.connections.map((connection) => connection.lastSourceSuccessAt)) ?? [],
  );

  async function install(input: {
    repository: string;
    repositoryId: number;
    commit: string;
    screenAudience: AccessTier;
    authorProvider: PluginAuthorProvider;
  }) {
    const plugin = await api.install(input);
    setSearchParams({ plugin: plugin.id });
    refresh();
  }
  async function askAdmin(input: { subject: string | null; note: string }) {
    await api.ask(input);
  }
  function closeUpdate(active?: boolean) {
    if (active) {
      checkForUpdates();
      focusAfterUpdate.current = true;
    }
    setUpdating(null);
  }
  async function applyUpdate(input: { pluginId: string; versionId: string; digest: string; baseVersion: number }) {
    await api.applyUpdate(input);
    checkForUpdates();
    focusAfterUpdate.current = true;
  }
  // The Review update button is gone once the check runs again, so the plugin's heading takes focus
  // after the dialog has closed (a modal dialog keeps focus inside it until then).
  useEffect(() => {
    if (updating || !focusAfterUpdate.current) return;
    focusAfterUpdate.current = false;
    headingRef.current?.focus();
  }, [updating]);

  // A failed read shows where the loading indicator was, or after what is already on screen, so
  // nothing on the page moves down when it appears.
  const failure = readFailure(error, () => {
    setError("");
    refresh();
    refreshDetail();
  });

  return (
    <div className="plugins-page">
      {selectedId ? (
        selected ? (
          <>
            <PluginDetail
              api={api}
              askAdmin={setAsking}
              status={selected}
              iconUrl={iconFor(selected)}
              admin={admin}
              canAct={canAct}
              datasets={datasets}
              ask={setConfirmation}
              refresh={refreshDetail}
              headingRef={headingRef}
              refreshing={refreshing}
              checkForUpdates={checkForUpdates}
              update={admin ? updateCheck : null}
              reviewUpdate={(release, commit) =>
                setUpdating({ pluginId: selected.plugin.id, name: selected.plugin.name, release, commit })
              }
              onRemoved={(pluginId) => {
                setDetail(null);
                setPlugins((current) => current?.filter((item) => item.plugin.id !== pluginId) ?? current);
                setSearchParams({});
                refresh();
              }}
            />
            {failure}
          </>
        ) : (
          (failure ?? <LoadingIndicator label="Loading the plugin" />)
        )
      ) : (
        <section className="plugins-library" aria-labelledby="plugins-library-title" ref={libraryRef}>
          <div className="plugins-library-head">
            <div>
              <h2 className="sr-only" id="plugins-library-title" ref={libraryHeadingRef} tabIndex={-1}>
                Plugins
              </h2>
              <p className="plugins-summary">
                {plugins
                  ? `${plugins.length}${nextCursor ? "+" : ""} installed · ${plugins.filter((item) => item.plugin.enabled).length} on · Last feed ${dateLabel(lastFeed)}`
                  : "Loading plugin totals"}
              </p>
              <PluginGuideLink />
            </div>
            <LibraryAction
              admin={admin}
              install={() => setInstalling(true)}
              ask={() => setAsking({ id: null, name: "" })}
            />
          </div>
          {plugins ? null : (failure ?? <LoadingIndicator label="Loading plugins" />)}
          {plugins && plugins.length === 0 ? (
            <EmptyState
              title="No plugins installed"
              description={
                admin
                  ? "Install a plugin from its GitHub repository."
                  : "An admin installs plugins. Use Ask an admin for a plugin to request one."
              }
            />
          ) : null}
          {plugins?.length ? (
            <div className="plugins-table">
              <div className="plugins-table-head" aria-hidden="true">
                <span>Plugin</span>
                <span>State</span>
                <span>Connections</span>
                <span>Last published</span>
              </div>
              <ul className="plugins-grid" aria-label="Installed plugins">
                {plugins.map((status) => (
                  <PluginCard
                    key={status.plugin.id}
                    status={status}
                    iconUrl={iconFor(status)}
                    datasets={datasets.items}
                  />
                ))}
              </ul>
            </div>
          ) : null}
          {nextCursor ? (
            <Button disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? "Loading more plugins" : "Show more plugins"}
            </Button>
          ) : null}
          {plugins ? failure : null}
          {plugins ? (
            <PluginRequests api={api} admin={admin} revision={revision}>
              <HowPluginsWork admin={admin} />
            </PluginRequests>
          ) : null}
        </section>
      )}
      <InstallDialog
        open={installing}
        onClose={() => setInstalling(false)}
        reviewInstall={api.reviewInstall}
        install={install}
      />
      <UpdateDialog
        target={updating}
        onClose={closeUpdate}
        reviewUpdate={api.reviewUpdate}
        startUpdateBuild={api.startUpdateBuild}
        stopUpdateBuild={api.stopUpdateBuild}
        applyUpdate={applyUpdate}
      />
      <AskDialog subject={asking} onClose={() => setAsking(null)} ask={askAdmin} />
      <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
    </div>
  );
}

export function PluginsRoute() {
  const { getIdToken } = useAuth();
  return (
    <RequireCapability allowed={canApproveDatasets} notice="Plugins are not available for your account.">
      <PluginsSurface getIdToken={getIdToken} />
    </RequireCapability>
  );
}
