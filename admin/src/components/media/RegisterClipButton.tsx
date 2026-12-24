import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { setMediaSourceCount } from "../../lib/media-session-cache";
import { mediaVideosPath } from "../../lib/routes";
import { registerVideoClip, type VideoIdentity } from "../../lib/video-production";
import { invalidateVideoSearchCorpus } from "../../lib/video-search-session-cache";
import { whenItsTurn } from "../../lib/wait-for-turn";
import { Button, InlineMessage } from "../ui/Primitives";
import { failureMessage } from "../../lib/upload-failure";

export function RegisterClipButton({
  identity,
  clipId,
  attemptId,
  getIdToken,
  disabled,
  onRegistered,
}: {
  identity: VideoIdentity;
  clipId: string;
  attemptId: string;
  getIdToken: () => Promise<string>;
  disabled: boolean;
  onRegistered?: () => void;
}) {
  const request = useRef<AbortController>();
  const [pending, setPending] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [asset, setAsset] = useState<{ id: string; name: string }>();
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  async function register() {
    if (disabled || request.current || asset) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      while (!controller.signal.aborted) {
        const result = await whenItsTurn(
          async () => registerVideoClip(await getIdToken(), identity, clipId, attemptId, controller.signal),
          { signal: controller.signal, onWait: () => setWaiting(true) },
        );
        if (controller.signal.aborted) return;
        setWaiting(false);
        if ("asset" in result) {
          setAsset(result.asset);
          invalidateVideoSearchCorpus(identity.sourceId);
          setMediaSourceCount(identity.sourceId, null);
          onRegistered?.();
          return;
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failureMessage(failure, "The clip could not be saved. Try again."));
    } finally {
      request.current = undefined;
      setPending(false);
      setWaiting(false);
    }
  }

  return (
    <>
      <Button
        aria-disabled={disabled || pending || Boolean(asset) || undefined}
        aria-busy={pending || undefined}
        onClick={() => void register()}
      >
        {waiting
          ? "Waiting for its turn"
          : pending
            ? "Saving clip"
            : asset
              ? "Saved to video library"
              : "Save clip to video library"}
      </Button>
      {waiting ? (
        <>
          <p role="status">
            Other videos are still being processed. This clip is saved by itself when a place is free. Keep this tab
            open.
          </p>
          <Button onClick={() => request.current?.abort()}>Stop waiting</Button>
        </>
      ) : null}
      {asset ? (
        <p role="status">
          Saved{" "}
          <Link to={`${mediaVideosPath(identity.sourceId)}?${new URLSearchParams({ asset: asset.id })}`}>
            {asset.name}
          </Link>{" "}
          to the video library.
        </p>
      ) : null}
      {error ? (
        <InlineMessage tone="error" title="Clip could not be saved">
          {error}
        </InlineMessage>
      ) : null}
    </>
  );
}
