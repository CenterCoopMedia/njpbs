import { useEffect, useRef, useState } from "react";
import type { Principal } from "../../../packages/content-core/src/rbac";
import { Icon } from "../components/ui/Icon";
import { AsyncActionButton, Button, InlineMessage } from "../components/ui/Primitives";
import {
  openMediaCollectionSubclip,
  type MediaCollectionSubclip,
  type MediaCollectionSubclipRef,
} from "../lib/media-collections";
import type { SourceMediaAssetSummary } from "../lib/source-media";
import { formatMediaDuration } from "../lib/media-format";
import type { ReportDownloadFailure } from "../lib/media-download";

import { VideoPoster, VideoPreview } from "./SourceMediaLibrary";
import { failureMessage } from "../lib/upload-failure";

const replacedMessage = "This clip belongs to a previous video file.";
const unavailableRangeMessage = "This range is unavailable in the current viewing copy.";

export function MediaCollectionSubclips({
  items,
  collectionId,
  principal,
  getIdToken,
  disabled,
  canRemove,
  onRemove,
  onDirtyChange,
  onSavingChange,
  onViewerOpenChange,
  navigationBlocked,
  onKeepNavigation,
  onDiscardNavigation,
  onDownloadFailure,
}: {
  items: readonly MediaCollectionSubclip[];
  collectionId: string;
  principal: Principal;
  getIdToken: () => Promise<string>;
  disabled: boolean;
  canRemove: boolean;
  onRemove: (ref: MediaCollectionSubclipRef) => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onViewerOpenChange: (open: boolean) => void;
  navigationBlocked: boolean;
  onKeepNavigation: () => void;
  onDiscardNavigation: () => void;
  onDownloadFailure: ReportDownloadFailure;
}) {
  const [opened, setOpened] = useState<Awaited<ReturnType<typeof openMediaCollectionSubclip>>>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState("");
  const active = useRef<AbortController>();
  useEffect(() => () => active.current?.abort(), []);
  const viewerOpen = Boolean(opened);
  useEffect(() => {
    if (!viewerOpen) return;
    onViewerOpenChange(true);
    return () => onViewerOpenChange(false);
  }, [onViewerOpenChange, viewerOpen]);

  async function open(item: MediaCollectionSubclip) {
    if (active.current || disabled || !item.available || item.subclip.state !== "current") return;
    const controller = new AbortController();
    active.current = controller;
    setPending(item.ref.id);
    setError("");
    try {
      const token = await getIdToken();
      if (controller.signal.aborted) return;
      const result = await openMediaCollectionSubclip(token, collectionId, item.ref.id, controller.signal);
      if (controller.signal.aborted) return;
      setOpened(result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failureMessage(failure, "This collection clip could not be opened."));
    } finally {
      if (!controller.signal.aborted) setPending(undefined);
      active.current = undefined;
    }
  }

  function updateAsset(asset: SourceMediaAssetSummary) {
    if (!opened) return;
    if (asset.fileVersion !== opened.subclip.fileVersion) {
      setError(replacedMessage);
      setOpened(undefined);
    } else if (
      asset.viewingCopy?.state !== "ready" ||
      Math.floor((asset.viewingCopy.durationSeconds ?? 0) * 1000) < opened.subclip.outMs
    ) {
      setError(unavailableRangeMessage);
      setOpened(undefined);
    } else {
      setOpened({ ...opened, asset });
    }
  }

  return (
    <section className="layout-section media-collection-subclips" aria-label="Collection clips">
      <div className="media-collection-items-heading">
        <h3>Clips</h3>
        <span>{items.length}</span>
      </div>
      {error ? (
        <InlineMessage tone="error" title="Clip needs attention">
          {error}
        </InlineMessage>
      ) : null}
      <ul className="media-grid">
        {items.map((item) => {
          const clip = item.available ? item.subclip : null;
          return (
            <li key={item.ref.id} className="media-grid-cell">
              <article className="media-tile" data-surface="video">
                <div className="media-tile-caption">
                  <h4 className="media-tile-name">{clip?.name ?? "Unavailable clip"}</h4>
                  <p className="media-tile-meta">
                    {!clip
                      ? "The source video for this clip is no longer available."
                      : clip.state === "replaced"
                        ? replacedMessage
                        : clip.state === "unavailable"
                          ? unavailableRangeMessage
                          : `${formatMediaDuration(clip.inMs / 1000)} to ${formatMediaDuration(clip.outMs / 1000)}`}
                  </p>
                  <div className="media-collection-clip-actions">
                    {clip?.state === "current" ? (
                      <AsyncActionButton
                        label="Open"
                        aria-label={`Open clip ${clip.name}`}
                        pending={pending === item.ref.id}
                        pendingLabel="Opening"
                        disabled={disabled || Boolean(pending)}
                        onClick={() => void open(item)}
                      />
                    ) : null}
                    {canRemove ? (
                      <Button
                        variant="ghost"
                        disabled={disabled || Boolean(pending)}
                        aria-label={`Remove ${clip?.name ?? "unavailable clip"} from collection`}
                        onClick={() => onRemove(item.ref)}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>
                </div>
                <div className="media-tile-thumb">
                  {item.available && item.asset && item.subclip.state === "current" ? (
                    <VideoPoster asset={item.asset} getIdToken={getIdToken} />
                  ) : (
                    <span className="source-video-card-preview">
                      <Icon name="video" />
                    </span>
                  )}
                </div>
              </article>
            </li>
          );
        })}
      </ul>
      {opened ? (
        <VideoPreview
          principal={principal}
          asset={opened.asset}
          getIdToken={getIdToken}
          initialClipRange={opened.subclip}
          initialSeek={opened.subclip.inMs / 1000}
          onClose={() => setOpened(undefined)}
          canEditMetadata={false}
          canRequestProduction={opened.canRequestProduction}
          canDelete={false}
          onDeleted={() => setOpened(undefined)}
          onUpdated={updateAsset}
          onDirtyChange={onDirtyChange}
          onSavingChange={onSavingChange}
          navigationBlocked={navigationBlocked}
          onKeepNavigation={onKeepNavigation}
          onDiscardNavigation={onDiscardNavigation}
          onDownloadFailure={onDownloadFailure}
        />
      ) : null}
    </section>
  );
}
