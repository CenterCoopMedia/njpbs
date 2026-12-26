import { useEffect, useId, useRef, useState } from "react";
import { AsyncActionButton, Button } from "../ui/Primitives";
import { HttpError, RequestNotDispatchedError } from "../../lib/functions";
import {
  cancelVideoUpload,
  startVideoUpload,
  transferVideo,
  VideoPartRequestError,
  VideoUploadCompletedError,
  VideoUploadValidationError,
  type VideoUploadSession,
} from "../../lib/source-media-upload";
import {
  getVideoReplacement,
  requestVideoViewingCopy,
  rollbackVideoReplacement,
  type VideoReplacementStatus,
} from "../../lib/source-video-replacement";
import type { SourceMediaAssetSummary } from "../../lib/source-media";
import { invalidateVideoSearchCorpus } from "../../lib/video-search-session-cache";
import { videoVersionFailure } from "../../lib/video-version-text";
import { videoFilePeriods } from "../../lib/file-history";
import { focusAfterReply } from "../../lib/focus-after-reply";
import { whenItsTurn } from "../../lib/wait-for-turn";
import { FileHistoryList } from "./FileHistoryList";
import { VideoReplacementReview, type WaitingVideoVersion } from "./VideoReplacementReview";
import "./MediaReplaceButton.css";
import { cancelFailureMessage, failureMessage, uploadUnanswered } from "../../lib/upload-failure";

const ACCEPT = ".mp4,.m4v,.mov,.webm,.mpeg,.mpg,.mkv,.avi,.wmv,.mxf";
const restoreTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});
const processingState = (state?: string) => Boolean(state && ["processing", "ready", "promoting"].includes(state));
/** Changes when either the original file or its viewing copy changes. */
const videoVersion = (asset: SourceMediaAssetSummary) =>
  JSON.stringify([asset.fileVersion, asset.approvalVersions?.viewingCopy]);
const observedState = (asset: SourceMediaAssetSummary) =>
  JSON.stringify([videoVersion(asset), asset.replacement?.state, asset.replacement?.errorCode]);
const UPLOAD_GONE_MESSAGE =
  "The saved upload is no longer available. Choose Replace file to start again. The current file is unchanged.";
/** A failed file upload names the button that continues it. Another failed action keeps its own reason. */
function replacementFailure(cause: unknown, uploading: boolean, saved: boolean): string {
  // Before the upload started, these answers are about the video itself, and the server says what is wrong.
  if (uploading && saved && cause instanceof HttpError && [404, 410].includes(cause.status)) return UPLOAD_GONE_MESSAGE;
  const stopped =
    cause instanceof VideoPartRequestError ||
    (!(cause instanceof HttpError) && !(cause instanceof RequestNotDispatchedError) && uploadUnanswered(cause));
  if (uploading && stopped)
    return `The new video did not ${saved ? "finish uploading" : "start to upload"}. Choose Resume replacement, then select the same file.`;
  return failureMessage(cause, "The request failed. The current video is unchanged.");
}
interface SavedTransfer {
  requestId: string;
  expectedVersion: number;
  session?: VideoUploadSession;
}
function savedTransfer(key: string): SavedTransfer | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value && typeof value.requestId === "string" && Number.isSafeInteger(value.expectedVersion)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}
export function VideoReplaceButton({
  asset,
  userId,
  canReplace,
  disabled = false,
  originalUnavailable = false,
  getIdToken,
  onUpdated,
  onBusyChange,
}: {
  asset: SourceMediaAssetSummary;
  userId: string;
  canReplace: boolean;
  disabled?: boolean;
  /** The original is archived or still restoring, so nothing can be made from it yet. */
  originalUnavailable?: boolean;
  getIdToken: () => Promise<string>;
  onUpdated: (asset: SourceMediaAssetSummary) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const storageKey = `boardwalk-video-replacement:${userId}:${asset.id}`;
  const transfer = useRef<SavedTransfer | undefined>(savedTransfer(storageKey));
  const input = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null),
    descriptionId = useId();
  const heading = useRef<HTMLHeadingElement>(null),
    rollbackTrigger = useRef<HTMLButtonElement>(null),
    copyTrigger = useRef<HTMLButtonElement>(null),
    reviewTrigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null),
    restoreFocus = useRef(false),
    historyRequest = useRef(false);
  const historyId = useId();
  const controller = useRef<AbortController>();
  const confirmedVersion = useRef<number>();
  const alive = useRef(true),
    inFlight = useRef(false);
  const statusGeneration = useRef(0);
  const notifiedVersion = useRef(videoVersion(asset));
  const observedStatus = useRef(observedState(asset));
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const callbacks = useRef({ onUpdated, onBusyChange });
  callbacks.current = { onUpdated, onBusyChange };
  const [file, setFile] = useState<File | null>(null),
    [busy, setBusy] = useState(false);
  const [waitingForTurn, setWaitingForTurn] = useState(false);
  const [confirming, setConfirming] = useState<"rollback" | "viewing_copy" | null>(null),
    [error, setError] = useState("");
  const [statusError, setStatusError] = useState(""),
    [historyLoading, setHistoryLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [progress, setProgress] = useState(0),
    [message, setMessage] = useState("");
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [status, setStatus] = useState<VideoReplacementStatus>(),
    [historyOpen, setHistoryOpen] = useState(false);
  // Kept apart from the status, so a status check does not close the player that staff watch.
  const [reviewing, setReviewing] = useState<WaitingVideoVersion | null>(null);
  // Reopened viewers can still have their pre-upload descriptor.
  const [polling, setPolling] = useState(true);
  const [processing, setProcessing] = useState(processingState(asset.replacement?.state));
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
      callbacks.current.onBusyChange(false);
    };
  }, []);
  useEffect(() => {
    if (file || confirming) {
      restoreFocus.current = true;
      dialog.current?.showModal();
      cancel.current?.focus();
    } else {
      dialog.current?.close();
      if (restoreFocus.current) {
        restoreFocus.current = false;
        requestAnimationFrame(() => {
          if (!alive.current) return;
          const target =
            processing || (opener.current as HTMLButtonElement | null)?.disabled ? heading.current : opener.current;
          target?.focus();
        });
      }
    }
  }, [file, confirming]);
  async function refresh(
    failureMessage = "Replacement status could not be checked. Reload the video to check again. The current file stays available.",
  ) {
    if (inFlight.current) return;
    const generation = ++statusGeneration.current;
    const current = () => alive.current && generation === statusGeneration.current;
    try {
      const token = await getIdToken();
      if (!current()) return;
      const result = await getVideoReplacement(token, asset.id);
      if (!current()) return;
      setStatus(result);
      setStatusError("");
      setNow(Date.now());
      setProcessing(
        processingState(result.state) || (result.migrationPending && result.errorCode !== "publication_refresh_failed"),
      );
      if (
        result.state === "complete" &&
        videoVersion(result.asset) !== notifiedVersion.current &&
        !disabledRef.current
      ) {
        invalidateVideoSearchCorpus(asset.sourceId);
        notifiedVersion.current = videoVersion(result.asset);
        callbacks.current.onUpdated(result.asset);
      }
      setPolling(
        processingState(result.state) ||
          result.migrationPending ||
          result.transcriptPending ||
          (result.state === "complete" && videoVersion(result.asset) !== notifiedVersion.current),
      );
    } catch {
      if (current()) setStatusError(failureMessage);
    }
  }
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const identity = observedState(asset);
    if (observedStatus.current === identity) return;
    observedStatus.current = identity;
    statusGeneration.current++;
    notifiedVersion.current = videoVersion(asset);
    setStatus(undefined);
    setProcessing(processingState(asset.replacement?.state));
    setPolling(true);
    if (canReplace && asset.sourceId === "video-library") void refreshRef.current();
  }, [observedState(asset), canReplace, asset.sourceId]);
  useEffect(() => {
    const expiry = status?.previous ? Date.parse(status.previous.expiresAt) : 0;
    if (!expiry || expiry <= Date.now()) return;
    const timer = setTimeout(() => setNow(Date.now()), expiry - Date.now());
    return () => clearTimeout(timer);
  }, [status?.previous?.expiresAt]);
  useEffect(() => {
    if (!polling || !canReplace || asset.sourceId !== "video-library") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refreshRef.current();
      if (!stopped) timer = setTimeout(() => void poll(), 10_000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polling, canReplace, asset.sourceId, asset.id]);
  function store(value?: SavedTransfer) {
    transfer.current = value;
    try {
      if (value) localStorage.setItem(storageKey, JSON.stringify(value));
      else localStorage.removeItem(storageKey);
    } catch {
      setMessage("Keep this window open to retain this upload's progress.");
    }
  }
  function finishDialog() {
    setFile(null);
    setConfirming(null);
  }
  function cancelDialog() {
    if (waitingForTurn) controller.current?.abort();
    else if (!inFlight.current) finishDialog();
  }
  async function showHistory() {
    if (historyRequest.current) return;
    historyRequest.current = true;
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      await refresh("File history could not be loaded. Try again.");
    } finally {
      historyRequest.current = false;
      if (alive.current) setHistoryLoading(false);
    }
  }
  async function run() {
    if (inFlight.current || disabled || !canReplace || (!file && !confirming)) return;
    const expectedVersion = confirmedVersion.current;
    if (expectedVersion !== asset.version) {
      setError("The video changed. Review its details and confirm again.");
      finishDialog();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    callbacks.current.onBusyChange(true);
    setError("");
    setStatusError("");
    setRecoveryMessage("");
    statusGeneration.current += 1;
    setMessage(file ? "Starting replacement upload…" : "");
    controller.current = new AbortController();
    try {
      if (confirming) {
        const { signal } = controller.current;
        const result = await whenItsTurn(
          async () => {
            const token = await getIdToken();
            signal.throwIfAborted();
            return confirming === "rollback"
              ? rollbackVideoReplacement(token, asset.id, expectedVersion)
              : requestVideoViewingCopy(token, asset.id, expectedVersion, asset.viewingCopy?.state !== "ready");
          },
          { signal, onWait: () => setWaitingForTurn(true) },
        );
        if (alive.current) callbacks.current.onUpdated(result.asset);
      } else if (file) {
        const requireActiveSession = Boolean(transfer.current);
        const showWait = (reason: string) => {
          if (alive.current) setMessage(reason);
        };
        const saved = transfer.current ?? { requestId: crypto.randomUUID(), expectedVersion };
        store(saved);
        let session = saved.session;
        if (!session) {
          const started = await startVideoUpload(
            getIdToken,
            asset.sourceId,
            file,
            { name: asset.name },
            {
              requestId: saved.requestId,
              signal: controller.current.signal,
              onWait: showWait,
              replacement: { assetId: asset.id, expectedVersion: saved.expectedVersion, confirmed: true },
            },
          );
          session = started.upload;
          store({ ...saved, session });
        }
        await transferVideo({
          file,
          sourceId: asset.sourceId,
          session,
          getIdToken,
          signal: controller.current.signal,
          requireActiveSession,
          onWait: showWait,
          onProgress: (bytes) => {
            if (alive.current) setProgress(Math.floor((bytes / file.size) * 100));
          },
          onPhase: (phase) => {
            if (alive.current)
              setMessage(
                phase === "waiting"
                  ? "Waiting for its turn. Keep this tab open."
                  : phase === "finishing"
                    ? "Verifying replacement upload…"
                    : "Uploading replacement video…",
              );
          },
          onSession: (value) =>
            store({
              ...saved,
              session: {
                sessionId: value.sessionId,
                assetId: value.assetId,
                partSize: value.partSize,
                totalParts: value.totalParts,
                expiresAt: value.expiresAt,
                version: value.version,
              },
            }),
        });
        store();
      }
      if (!alive.current) return;
      finishDialog();
      setStatus(undefined);
      // A first viewing copy replaces nothing. The video itself shows that it is being made.
      setProcessing(confirming !== "viewing_copy" || asset.viewingCopy?.state === "ready");
      setPolling(true);
      setMessage("");
    } catch (cause) {
      if (!alive.current) return;
      if (cause instanceof VideoUploadCompletedError) {
        store();
        finishDialog();
        setError("");
        setMessage("");
        setRecoveryMessage(cause.message);
        setStatus(undefined);
        setProcessing(processingState(cause.asset.replacement?.state));
        setPolling(true);
        invalidateVideoSearchCorpus(asset.sourceId);
        callbacks.current.onUpdated(cause.asset);
        return;
      }
      setMessage("");
      if (cause instanceof HttpError && cause.data.upload && transfer.current) {
        const upload = cause.data.upload as VideoUploadSession;
        if (typeof upload.sessionId === "string" && upload.assetId === asset.id)
          store({ ...transfer.current, session: upload });
      }
      if (confirming && controller.current.signal.aborted) {
        finishDialog();
        return;
      }
      setError(
        controller.current.signal.aborted
          ? "Upload paused. Choose the same file to resume, or cancel the saved replacement."
          : replacementFailure(cause, Boolean(file), Boolean(transfer.current?.session)),
      );
      if (
        file &&
        cause instanceof HttpError &&
        ([404, 410].includes(cause.status) || (!transfer.current?.session && [400, 403, 409].includes(cause.status)))
      )
        store();
      if (cause instanceof HttpError && cause.data.code === "replacement_unavailable") store();
      if (cause instanceof VideoUploadValidationError && !transfer.current?.session) store();
      finishDialog();
    } finally {
      inFlight.current = false;
      if (alive.current) {
        setBusy(false);
        setWaitingForTurn(false);
        callbacks.current.onBusyChange(false);
      }
    }
  }
  async function cancelSaved() {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    // The button that has the focus leaves the page now.
    heading.current?.focus();
    setBusy(true);
    callbacks.current.onBusyChange(true);
    statusGeneration.current += 1;
    try {
      const saved = transfer.current;
      if (!saved?.session) {
        setError("Choose Resume replacement and select the original file again. Then you can cancel this upload.");
        return;
      }
      await cancelVideoUpload(getIdToken, asset.sourceId, saved.session);
      store();
      setError("");
      setMessage("Replacement upload canceled. The current file is unchanged.");
    } catch (cause) {
      if (cause instanceof HttpError && cause.status === 409 && cause.data.code === "upload_completed") {
        store();
        setMessage("");
        setError(
          "The saved replacement upload already finished and cannot be canceled. Open file history to check its status.",
        );
      } else if (cause instanceof HttpError && [404, 410].includes(cause.status)) {
        store();
        setError("");
        setMessage(UPLOAD_GONE_MESSAGE);
      } else setError(cancelFailureMessage(cause, "Cancel saved replacement"));
    } finally {
      inFlight.current = false;
      if (alive.current) {
        setBusy(false);
        callbacks.current.onBusyChange(false);
      }
    }
  }
  if (!canReplace || asset.sourceId !== "video-library") return null;
  const pending = processing;
  const copyState = asset.viewingCopy?.state;
  const migrationFailed = (status ? status.errorCode : asset.replacement?.errorCode) === "publication_refresh_failed";
  const errorCode = status ? status.errorCode : asset.replacement?.errorCode;
  const waiting = !pending && (status ? status.state : asset.replacement?.state) === "review";
  const changeDisabled = disabled || busy || pending || waiting || migrationFailed;
  const copyOnly = (status?.scope ?? asset.replacement?.scope) === "viewing_copy";
  const previousIsCopy = status?.previous?.scope === "viewing_copy";
  const previousName = previousIsCopy ? "viewing copy" : "file";
  const watchFirst =
    confirming === "rollback" ? "" : " If the video is on the site, you watch the new one before readers get it.";
  const failed = !pending && !busy && !error && (status?.state ?? asset.replacement?.state) === "failed";
  const expired = Boolean(status?.previous && Date.parse(status.previous.expiresAt) <= now);
  const statusMessage =
    error || busy || migrationFailed
      ? ""
      : pending
        ? errorCode === "viewing_copy_in_use"
          ? "The new viewing copy is ready. It goes into use after the transcript or clip work on this video finishes."
          : copyOnly
            ? "Preparing the viewing copy. The current viewing copy stays available."
            : "Preparing the new file. The current one stays available."
        : waiting
          ? `The new ${copyOnly ? "viewing copy" : "file"} is ready to watch.`
          : failed
            ? ""
            : status?.state === "complete"
              ? status.lastAction === "rollback"
                ? `Previous ${copyOnly ? "viewing copy" : "video file"} restored.`
                : copyOnly
                  ? "New viewing copy in use."
                  : "Video file replaced."
              : message;
  const fileHistory = status ? videoFilePeriods(status, asset) : { periods: [], older: false };
  // The previous file is the one that was in use before the current one. A previous viewing copy has
  // no row of its own, so its note is on the copy that took its place.
  const restorable = previousIsCopy
    ? fileHistory.periods.find(({ kind }) => kind === "viewing_copy")
    : fileHistory.periods.filter(({ kind }) => kind === "file")[1];
  const restoreNote =
    status?.previous && !expired && !pending && !waiting
      ? `${previousIsCopy ? "The copy before it can" : "Can"} be restored until ${restoreTime.format(new Date(status.previous.expiresAt))}`
      : null;
  return (
    <section
      className="media-replace-control video-replace-control"
      aria-label="Video file versions"
      data-viewer-keys="off"
    >
      <h3 ref={heading} tabIndex={-1}>
        File versions
      </h3>
      <Button ref={trigger} disabled={changeDisabled} onClick={() => input.current?.click()}>
        {transfer.current ? "Resume replacement" : "Replace file"}
      </Button>
      <input
        ref={input}
        hidden
        type="file"
        accept={ACCEPT}
        aria-label={`Choose a replacement video for ${asset.name}`}
        disabled={changeDisabled}
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          event.target.value = "";
          setError("");
          if (chosen) {
            confirmedVersion.current = asset.version;
            opener.current = trigger.current;
            setProgress(0);
            setFile(chosen);
          }
        }}
      />
      {transfer.current && !busy ? (
        <Button disabled={disabled || pending} onClick={() => void cancelSaved()}>
          Cancel saved replacement
        </Button>
      ) : null}
      <Button
        ref={copyTrigger}
        disabled={changeDisabled || copyState === "processing"}
        onClick={() => {
          if (originalUnavailable) {
            setError("A new viewing copy needs the original file. Restore the original, then try again.");
            return;
          }
          setError("");
          confirmedVersion.current = asset.version;
          opener.current = copyTrigger.current;
          setConfirming("viewing_copy");
        }}
      >
        Make a new viewing copy
      </Button>
      <dialog
        ref={dialog}
        tabIndex={-1}
        className="media-replace-dialog"
        aria-label={
          confirming === "rollback"
            ? "Confirm video rollback"
            : confirming
              ? `Confirm a new viewing copy of ${asset.name}`
              : `Confirm replacement of ${asset.name}`
        }
        aria-describedby={descriptionId}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && inFlight.current && !waitingForTurn) event.preventDefault();
        }}
        onCancel={(event) => {
          event.preventDefault();
          cancelDialog();
        }}
        onClose={() => {
          if (inFlight.current) dialog.current?.showModal();
          else finishDialog();
        }}
      >
        <h2>
          {confirming === "rollback"
            ? `Restore previous ${previousName}`
            : confirming
              ? "Make a new viewing copy"
              : "Replace file"}
        </h2>
        <p>
          {confirming === "rollback"
            ? `Restore the previous ${previousIsCopy ? "viewing copy" : "video file"}?`
            : confirming
              ? `Make a new viewing copy of “${asset.name}” from its original file?`
              : `Replace the file for “${asset.name}” with “${file?.name}”?`}
        </p>
        <p id={descriptionId}>
          {confirming === "viewing_copy" || (confirming === "rollback" && previousIsCopy)
            ? copyState === "ready"
              ? "The original file, transcript, clips and placements stay the same. The current viewing copy stays in use until the other one is ready. You can then restore the copy it replaced for 14 days." +
                watchFirst
              : "The original file, transcript, clips and placements stay the same. You can watch the video and make clips from it when the copy is ready."
            : `The video keeps its ID, metadata and placements. The current video stays live while the replacement processes.${watchFirst} One previous file is available for rollback for 14 days; replacing again removes that older rollback option. ${confirming === "rollback" ? "The previous file has its own transcript. Corrections to the current transcript do not move to it." : "If this video has a transcript, the new file gets a new one. Corrections to the current transcript do not move to it."}`}
        </p>
        <div className="media-form-actions">
          {/* This button keeps the focus until the reply. A disabled one loses it. */}
          <AsyncActionButton
            variant="primary"
            disabled={disabled}
            label={
              confirming === "rollback"
                ? "Confirm rollback"
                : confirming
                  ? "Confirm new viewing copy"
                  : "Confirm replacement"
            }
            pending={busy}
            pendingLabel={waitingForTurn ? "Waiting for its turn" : "Sending…"}
            onClick={() => void run()}
          />
          <Button ref={cancel} disabled={busy && !waitingForTurn} onClick={cancelDialog}>
            Cancel
          </Button>
        </div>
        {busy && file ? (
          <>
            <progress max={100} value={progress} aria-label="Replacement upload progress" />
            <p role="status">{message}</p>
            <Button onClick={() => controller.current?.abort()}>Pause upload</Button>
          </>
        ) : null}
        {busy && confirming ? (
          <p role="status">
            {confirming === "rollback"
              ? `Restoring the previous ${previousName}…`
              : waitingForTurn
                ? "Other videos are still being processed. This copy starts by itself when a place is free. Keep this tab open."
                : "Requesting a new viewing copy…"}
          </p>
        ) : null}
      </dialog>
      {reviewing ? (
        <VideoReplacementReview
          asset={asset}
          candidate={reviewing}
          getIdToken={getIdToken}
          onBusyChange={(value) => callbacks.current.onBusyChange(value)}
          onClose={() => {
            setReviewing(null);
            requestAnimationFrame(() => reviewTrigger.current?.focus());
          }}
          onChosen={(action, updated) => {
            setReviewing(null);
            setMessage(
              action === "discard"
                ? `The new ${reviewing.copyOnly ? "viewing copy" : "file"} was discarded. The current one stays in use.`
                : "",
            );
            setStatus(undefined);
            setProcessing(action === "use");
            setPolling(true);
            callbacks.current.onUpdated(updated);
            focusAfterReply(() => heading.current);
          }}
        />
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {recoveryMessage ? <p role="status">{recoveryMessage}</p> : null}
      {statusError ? <p role="alert">{statusError}</p> : null}
      {migrationFailed ? (
        <p role="alert">
          Some published players could not be updated. Existing viewing copies stay available. Restore the previous{" "}
          {previousName}, or ask an administrator to repair the published content. Processing retries automatically.
        </p>
      ) : null}
      {status?.errorCode === "promotion_retry" ? (
        <p role="alert">
          The new viewing copy could not be published yet. The current video stays live. Processing will retry
          automatically.
        </p>
      ) : null}
      {status?.errorCode === "transcription_waiting" ? (
        <p role="status">The video is ready. Its transcript is waiting to be processed.</p>
      ) : null}
      {failed ? <p role="alert">{videoVersionFailure(copyOnly, errorCode)}</p> : null}
      <div className="video-replace-status">
        <p role="status">
          {statusMessage ||
            (copyState === "processing"
              ? "The viewing copy is being made."
              : restoreNote
                ? `You can restore the previous ${previousName}.`
                : copyState === "ready"
                  ? "Replace the original file, or make a new viewing copy from it."
                  : "This video has no viewing copy. You can make one from the original file.")}
        </p>
        {waiting ? (
          <Button
            ref={reviewTrigger}
            disabled={disabled || busy || !status?.candidate}
            onClick={() => {
              setError("");
              if (status?.candidate) setReviewing({ ...status.candidate, copyOnly });
            }}
          >
            Watch and choose
          </Button>
        ) : null}
        {restoreNote ? (
          <Button
            ref={rollbackTrigger}
            disabled={disabled || busy}
            onClick={() => {
              confirmedVersion.current = asset.version;
              opener.current = rollbackTrigger.current;
              setConfirming("rollback");
            }}
          >
            Restore previous {previousName}
          </Button>
        ) : null}
      </div>
      <Button
        disabled={busy || historyLoading}
        aria-busy={historyLoading}
        aria-expanded={historyOpen}
        aria-controls={historyId}
        onClick={() => void showHistory()}
      >
        View file history
      </Button>
      {historyOpen ? (
        <div id={historyId} className="video-replace-history">
          {historyLoading ? <p role="status">Loading file history…</p> : null}
          {status ? (
            <>
              <FileHistoryList
                periods={fileHistory.periods}
                icon="video"
                extra={(period) => (restoreNote && period === restorable ? { note: restoreNote } : null)}
              />
              {fileHistory.older ? <p>Older files are not listed.</p> : null}
              {restoreNote && !restorable ? <p>{restoreNote}</p> : null}
              {status.previousExpired || expired ? (
                <p>The 14 days to restore the previous {copyOnly ? "viewing copy" : "file"} have ended.</p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
