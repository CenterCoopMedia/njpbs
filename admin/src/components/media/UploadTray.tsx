import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "../ui/floating";
import { Icon, type IconName } from "../ui/Icon";
import { Button } from "../ui/Primitives";
import { Tooltip } from "../ui/Tooltip";
import "./UploadTrayDock.css";
import "./UploadTray.css";

export type UploadTrayRowStatus =
  | "ready"
  | "waiting"
  | "uploading"
  | "paused"
  | "succeeded"
  /** In the library, but not in the collection chosen for it. */
  | "unplaced"
  | "failed"
  | "cancelled";

export interface UploadTrayRow {
  id: string;
  name: string;
  status: UploadTrayRowStatus;
  /** Percentage from 0 through 100. Omit for indeterminate progress. */
  progress?: number;
  message?: string;
  /** The tray announces each new message of this row once, whether or not the rows show. */
  announceMessage?: boolean;
  onStop?: () => void;
  stopDisabled?: boolean;
  onPause?: () => void;
  pauseDisabled?: boolean;
  onResume?: () => void;
  resumeDisabled?: boolean;
  resumeLabel?: string;
  resumeText?: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  /** The file needs its details changed first, so the action opens them. */
  retryDetails?: boolean;
  onCancel?: () => void;
  cancelDisabled?: boolean;
  onClear?: () => void;
  clearDisabled?: boolean;
  clearLabel?: string;
  /** Shows the action as text, for one that deletes the file. Without it, the action is an icon. */
  clearText?: string;
  onViewAsset?: () => void;
  /** The file was not uploaded because its copy may be in the recycle bin. */
  onOpenRecycleBin?: () => void;
  onRecycle?: () => void;
  recycleDisabled?: boolean;
}

export interface UploadTrayProps {
  announcement?: string;
  /** A row needs staff, so the collapsed tray stands out. */
  attention?: boolean;
  collapsed: boolean;
  label?: string;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Opens the route-owned upload sheet from the forced compact pill. */
  onOpen: () => void;
  note?: string;
  onRetryAll?: () => void;
  openLockedReason?: string;
  rows: readonly UploadTrayRow[];
  summary: string;
}

const STATUS_LABELS: Record<UploadTrayRowStatus, string> = {
  ready: "Ready to start",
  waiting: "Waiting",
  uploading: "Uploading",
  paused: "Paused",
  succeeded: "Uploaded",
  unplaced: "Not added to the collection",
  failed: "Not uploaded",
  cancelled: "Canceled",
};

const STATUS_ICONS: Record<UploadTrayRowStatus, IconName> = {
  ready: "upload",
  waiting: "upload",
  uploading: "upload",
  paused: "pause",
  succeeded: "check",
  unplaced: "info",
  failed: "info",
  cancelled: "info",
};

function safeProgress(value: number | undefined): number | undefined {
  return value === undefined || !Number.isFinite(value) ? undefined : Math.min(100, Math.max(0, value));
}

function TrayIconAction({
  disabled,
  icon,
  label,
  onClick,
}: {
  disabled?: boolean;
  icon: IconName;
  label: string;
  onClick: () => void;
}) {
  const button = (
    <Button aria-label={label} className="action-control-icon" disabled={disabled} variant="ghost" onClick={onClick}>
      <Icon name={icon} />
    </Button>
  );
  return disabled ? button : <Tooltip content={label}>{button}</Tooltip>;
}

function UploadTrayRowView({
  index,
  onAction,
  row,
}: {
  index: number;
  onAction: (index: number) => void;
  row: UploadTrayRow;
}) {
  const progress = safeProgress(row.progress);
  const showProgress = row.status === "uploading" || row.status === "paused";
  const run = (action: () => void) => {
    onAction(index);
    action();
  };
  return (
    <li className="media-upload-tray-row" data-status={row.status} data-upload-row-index={index}>
      <Icon name={STATUS_ICONS[row.status]} />
      <div className="media-upload-tray-row-body">
        <strong>{row.name}</strong>
        {showProgress ? <progress aria-label={`${row.name} upload progress`} max={100} value={progress} /> : null}
        <p>
          {row.message ??
            (row.status === "uploading" && progress !== undefined
              ? `Uploading ${progress}%`
              : STATUS_LABELS[row.status])}
        </p>
      </div>
      {row.onStop ||
      row.onPause ||
      row.onResume ||
      row.onRetry ||
      row.onCancel ||
      row.onClear ||
      row.onViewAsset ||
      row.onOpenRecycleBin ||
      row.onRecycle ? (
        <div className="media-upload-tray-actions">
          {row.onStop ? (
            <Button aria-label={`Stop ${row.name}`} disabled={row.stopDisabled} onClick={() => run(row.onStop!)}>
              Stop
            </Button>
          ) : null}
          {row.onPause ? (
            <Button aria-label={`Pause ${row.name}`} disabled={row.pauseDisabled} onClick={() => run(row.onPause!)}>
              Pause
            </Button>
          ) : null}
          {row.onResume ? (
            <Button
              aria-label={row.resumeLabel ?? `Resume ${row.name}`}
              disabled={row.resumeDisabled}
              onClick={() => run(row.onResume!)}
            >
              {row.resumeText ?? "Resume"}
            </Button>
          ) : null}
          {row.onRetry ? (
            <Button
              aria-label={`${row.retryDetails ? "Review details" : "Try again"} for ${row.name}`}
              disabled={row.retryDisabled}
              onClick={() => run(row.onRetry!)}
            >
              {row.retryDetails ? "Review details" : "Try again"}
            </Button>
          ) : null}
          {row.onCancel ? (
            <Button aria-label={`Cancel ${row.name}`} disabled={row.cancelDisabled} onClick={() => run(row.onCancel!)}>
              Cancel
            </Button>
          ) : null}
          {row.onOpenRecycleBin ? (
            <Button aria-label={`Open recycle bin for ${row.name}`} onClick={() => run(row.onOpenRecycleBin!)}>
              Open recycle bin
            </Button>
          ) : null}
          {row.onViewAsset ? (
            <TrayIconAction icon="eye" label={`Open ${row.name}`} onClick={() => run(row.onViewAsset!)} />
          ) : null}
          {row.onRecycle ? (
            <TrayIconAction
              disabled={row.recycleDisabled}
              icon="trash"
              label={`Move ${row.name} to the recycle bin`}
              onClick={() => run(row.onRecycle!)}
            />
          ) : null}
          {row.onClear && row.clearText ? (
            <Button
              aria-label={row.clearLabel}
              disabled={row.clearDisabled}
              variant="ghost"
              onClick={() => run(row.onClear!)}
            >
              {row.clearText}
            </Button>
          ) : row.onClear ? (
            <TrayIconAction
              disabled={row.clearDisabled}
              icon="close"
              label={row.clearLabel ?? `Clear ${row.name}`}
              onClick={() => run(row.onClear!)}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function UploadTrayRows({
  label,
  note,
  onRetryAll,
  rows,
}: {
  label?: string;
  /** A sentence about all of the rows, shown below them. */
  note?: string;
  /** Sends every file that failed on its way again. The caller gives it for two or more files. */
  onRetryAll?: () => void;
  rows: readonly UploadTrayRow[];
}) {
  // An action can remove its own button or row. Focus then goes to the nearest row's first action.
  const list = useRef<HTMLOListElement>(null);
  const acted = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (acted.current === null) return;
    const index = acted.current;
    acted.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const first = (at: number) =>
      list.current?.querySelector<HTMLElement>(`[data-upload-row-index="${at}"] button:not([disabled])`);
    for (let at = index; at < rows.length; at += 1) if (first(at)) return first(at)!.focus();
    for (let at = Math.min(index, rows.length) - 1; at >= 0; at -= 1) if (first(at)) return first(at)!.focus();
    list.current?.closest<HTMLElement>(".media-upload-tray")?.focus();
  });
  return (
    <>
      {onRetryAll ? (
        <div className="media-upload-tray-retry-all">
          <Button
            onClick={() => {
              acted.current = 0;
              onRetryAll();
            }}
          >
            Try all again
          </Button>
        </div>
      ) : null}
      <ol aria-label={label} className="media-upload-tray-rows" ref={list}>
        {rows.map((row, index) => (
          <UploadTrayRowView index={index} key={row.id} onAction={(at) => (acted.current = at)} row={row} />
        ))}
      </ol>
      {note ? <p className="media-upload-tray-note">{note}</p> : null}
    </>
  );
}

const KEPT_ANNOUNCEMENTS = 10;

/**
 * Row results for the tray's one log region. Each row's message is added once when it first
 * appears or changes, so collapsed rows, the closed drawer or a second copy of the rows neither
 * drop nor repeat a result, and several results that arrive together are all read.
 */
function useRowAnnouncements(rows: readonly UploadTrayRow[]) {
  const announced = useRef(new Map<string, string>());
  const nextKey = useRef(0);
  const [entries, setEntries] = useState<{ key: number; text: string }[]>([]);
  useEffect(() => {
    const added: { key: number; text: string }[] = [];
    const current = new Set<string>();
    for (const row of rows) {
      if (!row.announceMessage || !row.message) continue;
      current.add(row.id);
      if (announced.current.get(row.id) === row.message) continue;
      announced.current.set(row.id, row.message);
      added.push({ key: nextKey.current++, text: `${row.name}. ${row.message}` });
    }
    for (const id of announced.current.keys()) if (!current.has(id)) announced.current.delete(id);
    // Older entries leave the log; every entry added in this update stays to be read.
    if (added.length)
      setEntries((previous) => [...previous, ...added].slice(-Math.max(KEPT_ANNOUNCEMENTS, added.length)));
  }, [rows]);
  return entries;
}

/** Controlled upload progress and receipt presentation. It performs no upload work. */
export function UploadTray({
  announcement = "",
  attention = false,
  collapsed,
  label = "Upload progress",
  onCollapsedChange,
  onOpen,
  note,
  onRetryAll,
  openLockedReason,
  rows,
  summary,
}: UploadTrayProps) {
  const compact = useMediaQuery("(max-width: 61.99rem)");
  const openNoteId = useId();
  const showPill = compact || collapsed;
  const trayRef = useRef<HTMLElement>(null);
  const rowAnnouncements = useRowAnnouncements(rows);
  const pendingFocus = useRef<"collapse" | "pill" | null>(null);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    const tray = trayRef.current;
    if (!pending || !tray) return;

    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) {
      pendingFocus.current = null;
      return;
    }

    const target = tray.querySelector<HTMLElement>(`[data-upload-tray-focus="${pending}"]`);
    pendingFocus.current = null;
    target?.focus();
  });

  return (
    <>
      <div
        className="media-upload-tray-dock"
        onDragOver={(event) => {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "none";
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <section
          aria-label={label}
          className="media-upload-tray"
          data-attention={attention || undefined}
          data-collapsed={showPill || undefined}
          ref={trayRef}
          tabIndex={-1}
        >
          <p aria-atomic="true" className="sr-only" role="status">
            {announcement}
          </p>
          {showPill ? (
            compact ? (
              <Button
                aria-describedby={openLockedReason ? openNoteId : undefined}
                aria-disabled={openLockedReason ? "true" : undefined}
                aria-label={`Open upload details, ${summary}`}
                className="media-upload-tray-pill"
                onClick={() => {
                  if (!openLockedReason) onOpen();
                }}
              >
                <span className="media-upload-tray-pill-text">{summary}</span>
                {openLockedReason ? (
                  <span className="sr-only" id={openNoteId}>
                    {openLockedReason}
                  </span>
                ) : null}
              </Button>
            ) : !compact && onCollapsedChange ? (
              <Button
                aria-expanded="false"
                className="media-upload-tray-pill"
                data-upload-tray-focus="pill"
                onClick={() => {
                  pendingFocus.current = "collapse";
                  onCollapsedChange(false);
                }}
              >
                <span className="media-upload-tray-pill-text">{summary}</span>
              </Button>
            ) : (
              <p className="media-upload-tray-pill">{summary}</p>
            )
          ) : (
            <>
              <header className="media-upload-tray-header">
                <h2>Uploads</h2>
                <span>{summary}</span>
                {onCollapsedChange ? (
                  <Button
                    aria-expanded="true"
                    aria-label="Collapse upload tray"
                    data-upload-tray-focus="collapse"
                    variant="ghost"
                    onClick={() => {
                      pendingFocus.current = "pill";
                      onCollapsedChange(true);
                    }}
                  >
                    <Icon name="chevron-down" />
                  </Button>
                ) : null}
              </header>
              <UploadTrayRows note={note} onRetryAll={onRetryAll} rows={rows} />
            </>
          )}
        </section>
      </div>
      {/* After the dock, not inside it: a modal drawer that makes the dock inert keeps an [aria-live] sibling, and
          the dock's "+" sibling rules (UploadTrayDock.css) still see the dock right after the notice. */}
      <div aria-label="Upload results" aria-live="polite" className="sr-only" role="log">
        {rowAnnouncements.map((entry) => (
          <p key={entry.key}>{entry.text}</p>
        ))}
      </div>
    </>
  );
}
