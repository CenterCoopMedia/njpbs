import { useCallback, useId, useState } from "react";
import { editorFieldsForBlock } from "../../../packages/content-core/src/editor-admin";
import { VIDEO_BLOCK_LIMITS, VIDEO_BLOCK_SOURCE_ID } from "../../../packages/content-core/src/video-block";
import { editorFieldValidationMessage } from "../lib/field-validation";
import type { AdminBlock } from "../lib/block-factory";
import { createSourceMediaRead } from "../lib/source-media";
import { MediaChooserDialog } from "./media/MediaChooserDialog";
import { useOptionalShell } from "../routes/ShellContext";
import { useVideoRightsWarnings, videoRightsWarning, VIDEO_MISSING_WARNING } from "../lib/video-rights";
import { FieldRenderer } from "./FieldRenderer";
import { Button } from "./ui/Primitives";
import "./VideoBlockEditor.css";
import { useVideoRightsReview } from "./useVideoRightsReview";
import { EditorReadOnlyBoundary } from "./EditorReadOnlyBoundary";

export { videoRightsWarning };

/** The block data after staff choose a library video: the block keeps its own title, else takes the name. */
export function chosenVideoData(data: Record<string, unknown>, asset: { id: string; name: string }) {
  // A source name may be longer than a block title allows, so the default is cut to fit.
  const title =
    typeof data.title === "string" && data.title.trim()
      ? data.title
      : asset.name.trim().slice(0, VIDEO_BLOCK_LIMITS.title);
  // The server writes `public` when it publishes; a new choice drops it.
  const rest = { ...data };
  delete rest.public;
  return { ...rest, sourceId: VIDEO_BLOCK_SOURCE_ID, assetId: asset.id, title };
}

export function VideoBlockEditor({
  block,
  readOnly = false,
  hasError = false,
  allowCaptionName = false,
  onChange,
  onMediaPickerDirtyChange,
  onChooseVideo,
  choices = 0,
}: {
  block: AdminBlock;
  readOnly?: boolean;
  hasError?: boolean;
  allowCaptionName?: boolean;
  onChange: (value: Record<string, unknown>) => void;
  onMediaPickerDirtyChange?: (dirty: boolean) => void;
  /** Opens the caller's chooser instead of this block's own (lead media chooses images and videos). */
  onChooseVideo?: () => void;
  /** Counts choices made in the caller's chooser, so a repeat choice reads rights again too. */
  choices?: number;
}) {
  const shell = useOptionalShell();
  const getIdToken = shell?.getIdToken;
  const unavailableReasonId = useId();
  const unavailableReason = readOnly
    ? "Editing is unavailable in this read-only view."
    : !getIdToken
      ? "Sign in to choose a library video."
      : "";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [preview, setPreview] = useState<{ assetId: string; url: string; poster?: string } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const assetId = typeof block.data.assetId === "string" ? block.data.assetId : "";
  const rights = useVideoRightsReview(assetId, onMediaPickerDirtyChange);
  const previewTitle =
    String(block.data.title ?? "").trim() ||
    (allowCaptionName ? String(block.data.caption ?? "").trim() : "") ||
    "Video";
  // The library's current rights, read when the block opens and on every pick, even of the
  // same video, since its rights may have changed (#2759).
  const [picks, setPicks] = useState(0);
  const warning = useVideoRightsWarnings(assetId ? [assetId] : [], picks + choices)[0]?.message ?? null;
  const fields = editorFieldsForBlock("video")
    .filter((field) => field.key !== "assetId")
    .map((field) =>
      allowCaptionName && field.key === "title"
        ? { ...field, required: false, help: "Provide a title or caption to name this video for screen readers." }
        : field,
    );

  const loadPreview = useCallback(async () => {
    if (!getIdToken || !assetId) return;
    setPreviewError("");
    try {
      const token = await getIdToken();
      const [video, poster] = await Promise.all([
        createSourceMediaRead(token, VIDEO_BLOCK_SOURCE_ID, assetId, "preview"),
        createSourceMediaRead(token, VIDEO_BLOCK_SOURCE_ID, assetId, "poster").catch(() => null),
      ]);
      setPreview({ assetId, url: video.url, ...(poster ? { poster: poster.url } : {}) });
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "The preview could not be loaded.");
    }
  }, [assetId, getIdToken]);

  const rightsAction =
    assetId && warning !== VIDEO_MISSING_WARNING ? <Button onClick={rights.open}>Review rights</Button> : null;
  return (
    <section className="inline-block-surface video-block-editor" aria-label="Video editor" tabIndex={-1}>
      <div className="video-editor-actions">
        <Button
          disabled={readOnly || !getIdToken}
          aria-describedby={unavailableReason ? unavailableReasonId : undefined}
          onClick={() => (onChooseVideo ? onChooseVideo() : setPickerOpen(true))}
        >
          {assetId ? "Choose a different video" : "Choose a video"}
        </Button>
        {/* The preview URL expires after five minutes, so staff can always load a fresh one. */}
        {assetId && getIdToken ? (
          <Button onClick={() => void loadPreview()}>
            {preview?.assetId === assetId ? "Reload preview" : "Preview video"}
          </Button>
        ) : null}
      </div>
      {unavailableReason ? (
        <p id={unavailableReasonId} className="video-editor-note">
          {unavailableReason}
        </p>
      ) : null}
      {warning || rightsAction ? (
        <div className={warning ? "video-editor-warning" : "video-editor-rights"} role={warning ? "status" : undefined}>
          {warning ? <p>{warning}</p> : null}
          {rightsAction}
        </div>
      ) : null}
      {rights.dialog}
      {previewError ? <p role="alert">{previewError}</p> : null}
      {preview && preview.assetId === assetId ? (
        <video
          className="video-editor-preview"
          controls
          preload="metadata"
          playsInline
          src={preview.url}
          poster={preview.poster}
          aria-label={`Preview: ${previewTitle}`}
        />
      ) : null}
      {assetId ? (
        <EditorReadOnlyBoundary readOnly={readOnly} className="video-editor-fields">
          <legend className="sr-only">Video details</legend>
          {fields.map((field) => (
            <div key={field.key} data-field-name={field.key}>
              <FieldRenderer
                field={field}
                fieldId={`video-${block.id}-${field.key}`}
                value={block.data[field.key] ?? ""}
                error={
                  hasError
                    ? (editorFieldValidationMessage(field, block.data[field.key], { siblings: block.data, fields }) ??
                      undefined)
                    : undefined
                }
                onChange={(value) => {
                  const next: Record<string, unknown> = { ...block.data, [field.key]: value };
                  if (field.key === "caption" && value === "") delete next.caption;
                  onChange(next);
                }}
              />
            </div>
          ))}
          <p className="video-editor-note">
            When you publish, Boardwalk copies this video's viewing copy and poster to the public media site. Pages with
            a video load no analytics.
          </p>
        </EditorReadOnlyBoundary>
      ) : hasError ? (
        <p role="alert">Choose a video to complete this block.</p>
      ) : null}
      <MediaChooserDialog
        open={pickerOpen && !onChooseVideo}
        title="Choose a video"
        confirmLabel="Use this video"
        types={["video"]}
        onClose={() => setPickerOpen(false)}
        onChoose={({ asset }) => {
          if (readOnly) return;
          setPreview(null);
          setPicks((previous) => previous + 1);
          onChange(chosenVideoData(block.data, asset));
        }}
      />
    </section>
  );
}
