import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button, InlineMessage, Select, Textarea, TextInput } from "./ui/Primitives";
import { Icon } from "./ui/Icon";
import { SUCCESS_NOTICE_TIMEOUT_MS } from "./ui/SuccessNoticeRegion";
import { VideoRightsFields } from "./media/VideoRightsFields";
import { MediaUploadTagInput } from "./media/MediaTagInput";
import { uploadMediaTagsText } from "../lib/media-tags";
import { UploadTray, type UploadTrayRow } from "./media/UploadTray";
import { useRecordVideoUpload } from "./media/VideoUploadResults";
import type { VideoUploadResult } from "../lib/source-media-upload";
import {
  clearRejectedUploads,
  registerVideoUpload,
  routeChosenFiles,
  uploadRouterSnapshot,
} from "../lib/upload-router";
import { UNSUPPORTED_UPLOAD_MESSAGE, universalUploadAccept } from "../lib/upload-destination";
import { useVideoUploadCollections } from "../lib/use-video-upload-collections";
import { formatVideoBytes } from "../lib/media-format";
import {
  draftFor,
  MAX_ACTIVE_TRANSFERS,
  MAX_TRANSFERS,
  metadataFor,
  videoTransferQueue,
  type Transfer,
  type VideoTransferView,
} from "../lib/video-transfer-store";
import "./VideoUploadPanel.css";

export function VideoUploadPanel({
  sourceId,
  userId,
  getIdToken,
  onUploaded,
  onActiveChange,
  onDefaultsDirtyChange,
  onMoreWork,
  onTransferStarted,
  onTransferStopped,
  onCanceled,
  onAdmissionFailed,
  onOwnershipUnavailable,
  onIntakeChange,
  onOpenSheet,
  onTrayEmptyFocus,
  openSheetBlockedReason,
  presentation = "inline",
  rejectedFiles,
  trayTarget,
}: {
  sourceId: string;
  userId: string;
  getIdToken: () => Promise<string>;
  onUploaded: (asset: VideoUploadResult) => void;
  onActiveChange?: (active: boolean) => void;
  onDefaultsDirtyChange?: (dirty: boolean) => void;
  /** True when another transfer is active or about to start. Called immediately before a result. */
  onMoreWork?: (more: boolean) => void;
  /** Staff approved a start, so a route-owned sheet can yield the library. */
  onTransferStarted?: () => void;
  /** A transfer failed and stayed resumable, or stopped, after onMoreWork. */
  onTransferStopped?: (note?: string) => void;
  /** A final canceled row needs a visible result outside a closed sheet. */
  onCanceled?: (message: string) => void;
  /** The batch did not fit, so the routed session should end and the message should remain. */
  onAdmissionFailed?: (message: string) => void;
  /** This browser cannot own the queue, so a routed file needs a visible recovery path. */
  onOwnershipUnavailable?: () => void;
  /** Coarse route signal. Transfer progress stays inside this owner. */
  onIntakeChange?: (available: boolean) => void;
  onOpenSheet?: () => void;
  onTrayEmptyFocus?: () => void;
  openSheetBlockedReason?: string;
  presentation?: "inline" | "sheet";
  rejectedFiles?: readonly string[];
  trayTarget?: Element | null;
}) {
  const recordUpload = useRecordVideoUpload();
  const queue = videoTransferQueue(userId, sourceId);
  const view = useRef<VideoTransferView>(null!);
  view.current = {
    getIdToken,
    presentation,
    recordUpload,
    onUploaded,
    onMoreWork,
    onTransferStarted,
    onTransferStopped,
    onCanceled,
    onAdmissionFailed,
    onOwnershipUnavailable,
    onRowsChanging: (previous, next) => {
      if (previous.length > 0 && next.length === 0 && document.activeElement) {
        if (trayTargetRef.current?.contains(document.activeElement)) trayFocusLost.current = true;
        else if (document.activeElement.closest(".video-upload-panel li")) sheetRowFocusLost.current = true;
      }
    },
  };
  const {
    transfers,
    states,
    active,
    cancelingIds,
    notice,
    completionEvent,
    isClearing,
    ownsQueue,
    ownershipUnavailable,
    assignment,
  } = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const trayTargetRef = useRef(trayTarget);
  trayTargetRef.current = trayTarget;
  const [noticeHeld, setNoticeHeld] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const reselect = useRef<string>();
  const [dragging, setDragging] = useState(false);
  const [trayCollapsed, setTrayCollapsed] = useState(false);
  const onIntakeChangeRef = useRef(onIntakeChange);
  onIntakeChangeRef.current = onIntakeChange;
  const onTrayEmptyFocusRef = useRef(onTrayEmptyFocus);
  onTrayEmptyFocusRef.current = onTrayEmptyFocus;
  const hadTrayRows = useRef(transfers.length > 0);
  const trayFocusLost = useRef(false);
  const sheetRowFocusLost = useRef(false);
  useLayoutEffect(() => {
    const hadRows = hadTrayRows.current;
    hadTrayRows.current = transfers.length > 0;
    if (!hadRows || transfers.length > 0) return;
    if (trayFocusLost.current) {
      trayFocusLost.current = false;
      onTrayEmptyFocusRef.current?.();
    } else if (sheetRowFocusLost.current) {
      sheetRowFocusLost.current = false;
      uploadButton.current?.focus();
    }
  }, [transfers.length]);
  // Closing the panel leaves running transfers to the shell upload tray.
  useEffect(() => queue.attach(view), [queue]);
  const hasPreparedFile = transfers.some(
    (row) => !row.session && row.startRequested === false && queue.hasFile(row.id),
  );
  const canChooseCollection =
    ownsQueue &&
    sourceId === "video-library" &&
    transfers.some((row) => !row.session && row.startRequested === false && !row.queued);
  const collectionPicker = useVideoUploadCollections(canChooseCollection, userId, getIdToken);
  const hasBatchDefaults =
    assignment.name !== "" ||
    assignment.description !== "" ||
    uploadMediaTagsText(assignment.tags) !== "" ||
    assignment.metadataUpdateRequested;
  const hasTransfers = active.length > 0 || hasPreparedFile;
  useEffect(() => {
    onActiveChange?.(hasTransfers);
  }, [hasTransfers, onActiveChange]);
  useEffect(() => {
    onDefaultsDirtyChange?.(hasBatchDefaults);
  }, [hasBatchDefaults, onDefaultsDirtyChange]);
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);
  useEffect(() => () => onDefaultsDirtyChange?.(false), [onDefaultsDirtyChange]);
  const hasLocalWork = hasTransfers || hasBatchDefaults;
  useEffect(() => {
    if (!hasLocalWork) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [hasLocalWork]);

  function resume(row: Transfer) {
    if (queue.resume(row) === "select-file") {
      reselect.current = row.id;
      input.current?.click();
    }
  }
  function choose(selected: FileList | readonly File[] | null) {
    if (!ownsQueue || isClearing || !selected?.length) return;
    const retryId = reselect.current;
    reselect.current = undefined;
    if (retryId) queue.resumeWithFile(retryId, selected[0]);
    else queue.addFiles(Array.from(selected));
  }
  // The tab can accept videos only after it owns the transfer lock. Files chosen earlier wait.
  useEffect(() => {
    if (!ownsQueue) return;
    let initialBatch = uploadRouterSnapshot().video.length > 0;
    return registerVideoUpload((picked) => {
      reselect.current = undefined;
      try {
        queue.addRoutedFiles(picked, initialBatch);
      } finally {
        initialBatch = false;
      }
    });
  }, [ownsQueue, queue]);
  const acceptsFiles = ownsQueue && !isClearing && transfers.length < MAX_TRANSFERS;
  useEffect(() => {
    onIntakeChangeRef.current?.(acceptsFiles);
  }, [acceptsFiles]);
  useEffect(() => () => onIntakeChangeRef.current?.(false), []);
  useEffect(() => {
    if (!queue.isCompletionNotice(notice) || noticeHeld) return;
    const timer = window.setTimeout(() => queue.expireNotice(notice), SUCCESS_NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [queue, notice, noticeHeld, completionEvent]);
  const trayRows: readonly UploadTrayRow[] = transfers.map((row) => {
    const state = states[row.id];
    const running = active.includes(row.id);
    const cancelingRow = cancelingIds.includes(row.id);
    const legacyRow = !row.session && row.startRequested === undefined;
    const phase = state?.phase ?? (row.session ? "paused" : "ready");
    const prepared = !row.session && row.startRequested === false && !row.queued;
    const queued = !row.session && row.startRequested === false && Boolean(row.queued);
    const titleMissing = prepared && !metadataFor(queue.withAssignment(row)).name;
    const reviewsInSheet = Boolean(prepared && onOpenSheet);
    const reviewBlocked = reviewsInSheet && Boolean(openSheetBlockedReason);
    const progress = Math.min(100, Math.floor(((state?.bytes ?? 0) / row.size) * 100));
    const actionDisabled = !ownsQueue || isClearing || cancelingRow;
    let actions: Partial<UploadTrayRow>;
    if (legacyRow) {
      actions = {
        onClear: () => queue.startCancel(row),
        clearDisabled: actionDisabled,
        clearLabel: `Remove saved transfer ${row.name}`,
        clearText: "Remove",
      };
    } else if (running) {
      actions = {
        onPause: () => queue.pause(row.id),
        pauseDisabled: actionDisabled,
        onCancel: () => queue.startCancel(row),
        cancelDisabled: actionDisabled,
      };
    } else if (phase === "error" && prepared && onOpenSheet) {
      actions = {
        onResume: onOpenSheet,
        resumeDisabled: actionDisabled || reviewBlocked,
        resumeLabel: `Review details for ${row.name}`,
        resumeText: "Review details",
        onCancel: () => queue.startCancel(row),
        cancelDisabled: actionDisabled,
      };
    } else if (phase === "error") {
      actions = {
        onRetry: () => resume(row),
        retryDisabled: actionDisabled || active.length >= MAX_ACTIVE_TRANSFERS,
        onCancel: () => queue.startCancel(row),
        cancelDisabled: actionDisabled,
      };
    } else if (queued) {
      actions = {
        onCancel: () => queue.startCancel(row),
        cancelDisabled: actionDisabled,
      };
    } else {
      actions = {
        onResume: prepared && onOpenSheet ? onOpenSheet : () => resume(row),
        resumeDisabled: reviewsInSheet
          ? actionDisabled || reviewBlocked
          : actionDisabled || (!prepared && active.length >= MAX_ACTIVE_TRANSFERS) || titleMissing,
        ...(prepared
          ? onOpenSheet
            ? { resumeLabel: `Review details for ${row.name}`, resumeText: "Review details" }
            : { resumeLabel: `Start upload ${row.name}`, resumeText: "Start upload" }
          : {}),
        onCancel: () => queue.startCancel(row),
        cancelDisabled: actionDisabled,
      };
    }
    return {
      id: row.id,
      name: row.name,
      status:
        cancelingRow || running
          ? "uploading"
          : phase === "error"
            ? "failed"
            : phase === "paused"
              ? "paused"
              : prepared
                ? "ready"
                : "waiting",
      ...(phase === "uploading" || phase === "paused" ? { progress } : {}),
      ...(state?.error
        ? { message: state.error }
        : legacyRow
          ? { message: "Saved by an older version. Clear this browser record, then add the file again." }
          : cancelingRow
            ? { message: "Canceling upload." }
            : phase === "finishing"
              ? { message: "Bytes uploaded. Verifying the upload." }
              : queued
                ? { message: "Approved and waiting for an upload slot." }
                : {}),
      ...actions,
    };
  });
  const activeIndex = transfers.findIndex((row) => active.includes(row.id));
  const failedCount = trayRows.filter((row) => row.status === "failed").length;
  const pausedCount = trayRows.filter((row) => row.status === "paused").length;
  const readyCount = trayRows.filter((row) => row.status === "ready").length;
  const queuedCount = transfers.filter((row) => row.queued).length;
  const traySummary =
    activeIndex >= 0
      ? `Uploading ${activeIndex + 1} of ${transfers.length}`
      : failedCount > 0
        ? `${failedCount} of ${transfers.length} needs attention`
        : pausedCount > 0
          ? `${pausedCount} of ${transfers.length} paused`
          : readyCount > 0
            ? `${readyCount} ${readyCount === 1 ? "video" : "videos"} ready to start`
            : queuedCount > 0
              ? `${queuedCount} ${queuedCount === 1 ? "video" : "videos"} queued`
              : `${transfers.length} video transfers`;
  const preparedRows = transfers.filter(
    (row) => !row.session && row.startRequested === false && !row.queued && queue.hasFile(row.id),
  );
  const startAllDisabled = preparedRows.some((row) => !metadataFor(queue.withAssignment(row)).name);
  return (
    <section
      className="video-upload-panel"
      aria-label="Video transfers"
      data-presentation={presentation}
      data-dragging={dragging || undefined}
      data-disabled={!acceptsFiles || undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types || event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = acceptsFiles ? "copy" : "none";
          if (acceptsFiles) setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types && !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        if (!acceptsFiles) return;
        reselect.current = undefined;
        routeChosenFiles(event.dataTransfer.files);
      }}
    >
      <header>
        <h3>{presentation === "sheet" ? "Transfer queue" : "Upload"}</h3>
        <div className="video-upload-header-actions">
          <Button
            variant="danger-quiet"
            disabled={!ownsQueue || isClearing || transfers.length === 0}
            onClick={() => queue.clearQueue()}
          >
            {isClearing ? "Clearing queue…" : "Clear queue"}
          </Button>
          <Button
            ref={uploadButton}
            disabled={!ownsQueue || isClearing || transfers.length >= MAX_TRANSFERS}
            aria-label="Upload media"
            title="Upload images, PDFs, WAV audio, or videos"
            onClick={() => {
              reselect.current = undefined;
              input.current?.click();
            }}
          >
            <Icon name="upload" />
          </Button>
        </div>
      </header>
      <input
        ref={input}
        type="file"
        disabled={!ownsQueue || isClearing}
        accept={universalUploadAccept()}
        multiple
        hidden
        onChange={(event) => {
          if (reselect.current) choose(event.target.files);
          else routeChosenFiles(event.target.files ?? []);
          event.target.value = "";
        }}
      />
      <p>
        {presentation === "sheet"
          ? "Choose images, PDFs, WAV audio, or videos. Each file goes to the matching library."
          : "Drop images, PDFs, WAV audio, or videos. Each file goes to the matching library."}{" "}
        After reopening Boardwalk, select the original video to resume a transfer.
      </p>
      {presentation === "sheet" && rejectedFiles?.length ? (
        <InlineMessage tone="error" title="Some files were not added">
          <ul>
            {rejectedFiles.map((name, index) => (
              <li key={`${name}-${index}`}>
                <strong>{name}</strong>: {UNSUPPORTED_UPLOAD_MESSAGE}
              </li>
            ))}
          </ul>
          <Button onClick={clearRejectedUploads}>Dismiss</Button>
        </InlineMessage>
      ) : null}
      <fieldset className="video-upload-metadata" disabled={!ownsQueue || isClearing}>
        <legend>Batch assignment</legend>
        <p>Applies to new videos and videos waiting to start without their own values.</p>
        <label>
          Batch title default
          <TextInput
            maxLength={500}
            value={assignment.name}
            onChange={(event) => queue.updateAssignment({ ...assignment, name: event.target.value })}
          />
        </label>
        <label>
          Batch description default
          <Textarea
            maxLength={2_000}
            rows={2}
            value={assignment.description}
            onChange={(event) => queue.updateAssignment({ ...assignment, description: event.target.value })}
          />
        </label>
        <MediaUploadTagInput
          surface="video"
          label="Batch tags default"
          value={assignment.tags}
          disabled={!ownsQueue || isClearing}
          onUpdate={(patch) => {
            const current = queue.currentAssignment();
            queue.updateAssignment({ ...current, tags: { ...current.tags, ...patch } });
          }}
        />
        <label>
          <input
            type="checkbox"
            checked={assignment.metadataUpdateRequested}
            onChange={(event) =>
              queue.updateAssignment({ ...assignment, metadataUpdateRequested: event.target.checked })
            }
          />{" "}
          Request metadata update for the batch
        </label>
      </fieldset>
      {canChooseCollection && collectionPicker.loading ? (
        <p className="sr-only" role="status">
          Loading collections
        </p>
      ) : null}
      {canChooseCollection && collectionPicker.error ? (
        <InlineMessage tone="warning" title="Some collections could not be loaded">
          <Button disabled={collectionPicker.loading} onClick={collectionPicker.loadMore}>
            Retry loading collections
          </Button>
        </InlineMessage>
      ) : null}
      {notice ? (
        <p role="status" onMouseEnter={() => setNoticeHeld(true)} onMouseLeave={() => setNoticeHeld(false)}>
          {notice}
        </p>
      ) : null}
      <ul>
        {transfers.map((row) => {
          const state = states[row.id];
          const running = active.includes(row.id);
          const cancelingRow = cancelingIds.includes(row.id);
          const legacyRow = !row.session && row.startRequested === undefined;
          const phase = state?.phase ?? (row.session ? "paused" : "ready");
          const prepared = !row.session && row.startRequested === false && !row.queued;
          const queued = !row.session && row.startRequested === false && Boolean(row.queued);
          const draft = draftFor(row);
          const metadataDisabled = !ownsQueue || isClearing || cancelingRow || running || !prepared;
          const percent = Math.min(100, Math.floor(((state?.bytes ?? 0) / row.size) * 100));
          return (
            <li key={row.id}>
              <div className="video-upload-name">
                <Icon name="file" />
                <strong>{row.name}</strong>
              </div>
              {!legacyRow && !row.session ? (
                <fieldset className="video-upload-metadata" disabled={metadataDisabled}>
                  <legend>Details before upload: {row.name}</legend>
                  <label>
                    Title
                    <TextInput
                      required
                      maxLength={500}
                      placeholder={assignment.name || undefined}
                      value={draft.name}
                      onChange={(event) =>
                        queue.updateDraft(row.id, {
                          name: event.target.value,
                          nameOverridden: Boolean(event.target.value.trim()),
                        })
                      }
                    />
                  </label>
                  <label>
                    Description
                    <Textarea
                      maxLength={2_000}
                      rows={2}
                      placeholder={assignment.description || undefined}
                      value={draft.description}
                      onChange={(event) =>
                        queue.updateDraft(row.id, {
                          description: event.target.value,
                          descriptionOverridden: Boolean(event.target.value.trim()),
                        })
                      }
                    />
                  </label>
                  {sourceId === "video-library" ? (
                    <label>
                      Collection
                      <Select
                        value={draft.collection?.id ?? ""}
                        onChange={(event) => {
                          const selected = collectionPicker.collections.find(
                            (collection) => collection.id === event.target.value,
                          );
                          queue.updateDraft(row.id, {
                            collection: selected ? { id: selected.id, name: selected.name } : undefined,
                          });
                        }}
                      >
                        <option value="">{collectionPicker.loading ? "Loading collections" : "No collection"}</option>
                        {draft.collection &&
                        !collectionPicker.collections.some((collection) => collection.id === draft.collection?.id) ? (
                          <option value={draft.collection.id}>{draft.collection.name}</option>
                        ) : null}
                        {(["private", "all_staff"] as const).map((scope) => {
                          const options = collectionPicker.collections.filter(
                            (collection) => collection.scope === scope,
                          );
                          return options.length ? (
                            <optgroup
                              key={scope}
                              label={scope === "private" ? "Private collections" : "Shared with all staff"}
                            >
                              {options.map((collection) => (
                                <option key={collection.id} value={collection.id}>
                                  {collection.name}
                                </option>
                              ))}
                            </optgroup>
                          ) : null;
                        })}
                      </Select>
                    </label>
                  ) : null}
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.metadataUpdateRequested}
                      onChange={(event) =>
                        queue.updateDraft(row.id, {
                          metadataUpdateRequested: event.target.checked,
                          metadataRequestOverridden: true,
                        })
                      }
                    />{" "}
                    Request metadata update
                  </label>
                  <VideoRightsFields
                    values={draft}
                    disabled={metadataDisabled}
                    onChange={(values) => queue.updateDraft(row.id, values)}
                  />
                  <MediaUploadTagInput
                    surface="video"
                    value={draft.tags}
                    disabled={metadataDisabled}
                    onUpdate={(patch) =>
                      queue.updateDraft(row.id, (current) => {
                        const tags = { ...current.tags, ...patch };
                        return { tags, tagsOverridden: Boolean(uploadMediaTagsText(tags).trim()) };
                      })
                    }
                  />
                  {prepared ? (
                    <p>
                      Review these details, then start the upload. You can keep using the video library while the
                      transfer runs.
                    </p>
                  ) : queued ? (
                    <p>These details are approved. The upload will start when a transfer slot is available.</p>
                  ) : (
                    <p>
                      These details were set when the upload started. Edit them from the video library after processing.
                    </p>
                  )}
                </fieldset>
              ) : null}
              {row.session && draft.collection ? <p>Collection destination · {draft.collection.name}</p> : null}
              <progress value={state?.bytes ?? 0} max={row.size} aria-label={`Upload progress for ${row.name}`} />
              <span role="status">
                {cancelingRow
                  ? "Canceling upload"
                  : phase === "checking"
                    ? "Checking file"
                    : phase === "finishing"
                      ? "Bytes uploaded. Verifying the upload"
                      : phase === "paused"
                        ? "Paused"
                        : phase === "ready"
                          ? queued
                            ? "Queued to upload"
                            : prepared
                              ? "Ready to start"
                              : "Ready to resume"
                          : phase === "error"
                            ? "Transfer interrupted"
                            : `${percent}%`}{" "}
                · {formatVideoBytes(state?.bytes ?? 0)} of {formatVideoBytes(row.size)}
              </span>
              {legacyRow ? (
                <p className="video-upload-legacy-note">
                  Saved by an older version without a recoverable session. Check the library, then remove this browser
                  record and add the file again if needed. Server cancellation cannot be confirmed.
                </p>
              ) : null}
              {state?.error ? (
                <InlineMessage tone="error" title="Upload needs attention">
                  {state.error}
                </InlineMessage>
              ) : null}
              <div className="video-upload-actions">
                {legacyRow ? null : running ? (
                  <Button
                    disabled={!ownsQueue || isClearing || cancelingRow}
                    aria-label={`Pause ${row.name}`}
                    title="Pause upload"
                    onClick={() => queue.pause(row.id)}
                  >
                    <Icon name="pause" />
                  </Button>
                ) : prepared ? (
                  <Button
                    variant="primary"
                    disabled={!ownsQueue || isClearing || cancelingRow || !metadataFor(queue.withAssignment(row)).name}
                    aria-label={`Start upload ${row.name}`}
                    onClick={() => resume(row)}
                  >
                    Start upload
                  </Button>
                ) : queued ? (
                  <Button disabled aria-label={`${row.name} queued for upload`}>
                    Queued
                  </Button>
                ) : (
                  <Button
                    disabled={!ownsQueue || isClearing || cancelingRow || active.length >= MAX_ACTIVE_TRANSFERS}
                    aria-label={`Resume ${row.name}`}
                    title="Resume upload"
                    onClick={() => resume(row)}
                  >
                    <Icon name="play" />
                  </Button>
                )}
                {legacyRow ? (
                  <Button
                    variant="danger-quiet"
                    disabled={!ownsQueue || isClearing || cancelingRow}
                    aria-label={`Remove saved transfer ${row.name}`}
                    onClick={() => queue.startCancel(row)}
                  >
                    Remove saved transfer
                  </Button>
                ) : (
                  <Button
                    disabled={!ownsQueue || isClearing || cancelingRow}
                    aria-label={`Cancel ${row.name}`}
                    title="Cancel upload"
                    onClick={() => queue.startCancel(row)}
                  >
                    <Icon name="close" />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {canChooseCollection && collectionPicker.hasMore && !collectionPicker.error ? (
        <div className="video-upload-actions">
          <Button disabled={collectionPicker.loading} onClick={collectionPicker.loadMore}>
            Load more collections
          </Button>
        </div>
      ) : null}
      {preparedRows.length > 1 ? (
        <div className="video-upload-actions">
          <Button
            variant="primary"
            disabled={!ownsQueue || isClearing || startAllDisabled}
            onClick={() => queue.startPreparedBatch()}
          >
            Start all uploads
          </Button>
        </div>
      ) : null}
      {trayTarget && onOpenSheet && trayRows.length > 0
        ? createPortal(
            <UploadTray
              announcement={notice || traySummary}
              collapsed={trayCollapsed}
              onCollapsedChange={setTrayCollapsed}
              onOpen={onOpenSheet}
              openLockedReason={openSheetBlockedReason}
              rows={trayRows}
              summary={traySummary}
            />,
            trayTarget,
          )
        : null}
      {!ownsQueue ? (
        <p role="status">
          {ownershipUnavailable
            ? "Uploads are unavailable in this browser. You can still view and download videos."
            : "Video transfers are open in another Boardwalk tab. Clear queue, Resume, Cancel, and Upload media are disabled here. Controls activate here automatically when that tab closes, or when it finishes its transfers and leaves Videos."}
        </p>
      ) : null}
    </section>
  );
}
