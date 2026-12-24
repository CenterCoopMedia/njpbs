import { useEffect, useId, useRef, useState } from "react";
import { AsyncActionButton, Button } from "../ui/Primitives";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { createSourceMediaRead, type SourceMediaAssetSummary } from "../../lib/source-media";
import { chooseVideoReplacement, type VideoReplacementCandidate } from "../../lib/source-video-replacement";
import { failureMessage } from "../../lib/upload-failure";

export type WaitingVideoVersion = VideoReplacementCandidate & { copyOnly: boolean };

/**
 * Staff watch the new file of a video that is on the site, then use it or discard it. The file can only go
 * into use after it played here. Mount it to open it.
 */
export function VideoReplacementReview({
  asset,
  candidate,
  getIdToken,
  onBusyChange,
  onChosen,
  onClose,
}: {
  asset: SourceMediaAssetSummary;
  candidate: WaitingVideoVersion;
  getIdToken: () => Promise<string>;
  onBusyChange: (busy: boolean) => void;
  onChosen: (action: "use" | "discard", asset: SourceMediaAssetSummary) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const later = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const [url, setUrl] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [playbackError, setPlaybackError] = useState("");
  const [watched, setWatched] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { copyOnly } = candidate;
  const version = copyOnly ? "viewing copy" : "file";

  useEffect(() => {
    alive.current = true;
    // The current video is behind this window, where staff cannot stop its sound.
    for (const other of document.querySelectorAll("video")) other.pause();
    dialog.current?.showModal();
    later.current?.focus();
    return () => {
      alive.current = false;
    };
  }, []);
  const getToken = useRef(getIdToken);
  getToken.current = getIdToken;
  useEffect(() => {
    let current = true;
    setUrl("");
    setPlaybackError("");
    void (async () => {
      try {
        const token = await getToken.current();
        const access = await createSourceMediaRead(token, asset.sourceId, asset.id, "preview", candidate.id);
        if (current) setUrl(access.url);
      } catch (cause) {
        if (current) setPlaybackError(failureMessage(cause, `The new ${version} could not be opened.`));
      }
    })();
    return () => {
      current = false;
    };
  }, [asset.sourceId, asset.id, candidate.id, attempt, version]);
  useEffect(() => {
    if (discarding) keep.current?.focus();
  }, [discarding]);

  async function choose(action: "use" | "discard") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    onBusyChange(true);
    try {
      const result = await chooseVideoReplacement(await getIdToken(), asset.id, candidate.id, action);
      if (alive.current) onChosen(action, result.asset);
    } catch (cause) {
      if (alive.current) setError(failureMessage(cause, "The request failed. Try again."));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      className="media-replace-dialog video-replacement-review"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && inFlight.current) event.preventDefault();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!inFlight.current) onClose();
      }}
      onClose={() => {
        // A browser can close the dialog after a second Escape. The answer of a sent choice still comes here.
        if (inFlight.current) dialog.current?.showModal();
        else onClose();
      }}
    >
      <h2 id={titleId}>Watch the new {version}</h2>
      <div className="media-replace-dialog-body">
        <p>
          Readers still get the current video.
          {copyOnly ? null : ` The new file is “${candidate.originalName}”.`}
        </p>
        <div className="video-replacement-review-player">
          {playbackError ? (
            <>
              <p role="alert">{playbackError}</p>
              <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
            </>
          ) : url ? (
            <video
              src={url}
              controls
              controlsList="nodownload"
              onContextMenu={(event) => event.preventDefault()}
              playsInline
              preload="metadata"
              aria-label={`New ${version} of ${asset.name}`}
              onPlaying={() => setWatched(true)}
              onError={() => setPlaybackError(`The new ${version} did not play. Try again, or discard it.`)}
            />
          ) : (
            <LoadingIndicator label={`Opening the new ${version}`} />
          )}
        </div>
        <p id={descriptionId}>
          {discarding
            ? `Discard the new ${version}? The current video stays, and you cannot choose this ${version} later.`
            : `Play the video to turn on “Use this ${version}”. Readers get it a few minutes after you choose it, and you can restore the previous one for 14 days.`}
        </p>
      </div>
      <div className="media-form-actions">
        {/* A sent choice keeps the focus until the reply. A disabled button loses it. */}
        {discarding ? (
          <>
            <AsyncActionButton
              variant="danger"
              label={`Discard new ${version}`}
              pending={busy}
              pendingLabel="Sending…"
              onClick={() => void choose("discard")}
            />
            <Button ref={keep} disabled={busy} onClick={() => setDiscarding(false)}>
              Go back
            </Button>
          </>
        ) : (
          <>
            <AsyncActionButton
              variant="primary"
              disabled={!watched}
              aria-describedby={descriptionId}
              label={`Use this ${version}`}
              pending={busy}
              pendingLabel="Sending…"
              onClick={() => void choose("use")}
            />
            <Button disabled={busy} onClick={() => setDiscarding(true)}>
              Discard
            </Button>
            <Button ref={later} disabled={busy} onClick={onClose}>
              Decide later
            </Button>
          </>
        )}
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </dialog>
  );
}
