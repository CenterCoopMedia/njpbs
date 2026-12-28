import { focusMediaDialogNavigation, mediaDialogNavigation } from "./MediaViewerNavigation";
import { AudioPlayback, AudioDownload, type AudioToken } from "./AudioMedia";
import { MediaDialogNotice } from "../../context/MediaDialogContext";
import { Menu } from "../ui/Menu";
import { MediaPreviewHeaderActions, type MediaPreviewHeaderActionsProps } from "./MediaPreviewHeaderActions";
import { mediaPermalink } from "../../lib/media-permalink";
import { mediaImagesPath, mediaVoiceoversPath } from "../../lib/routes";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { ComponentEditorDialog } from "../ComponentEditorDialog";
import { Icon } from "../ui/Icon";
import { ImageViewingSurface } from "./ImageViewingSurface";
import { InlineMessage } from "../ui/Primitives";
import { UnsavedChangesPrompt } from "../ui/UnsavedChangesPrompt";
import { useHistoryLayer } from "../../lib/history-layers";
import { formatMediaBytes } from "../../lib/media-display";
import {
  closesSheet,
  stepPosition,
  stepTarget,
  viewerKeyAction,
  type StepContext,
  type StepDirection,
} from "../../lib/media-step";
import type { MediaAssetSummary, MediaFocalPoint } from "../../lib/functions";
import {
  downloadMediaAsset,
  hasImageWebCopy,
  STORAGE_ERROR_MESSAGE,
  type ImageDownloadVariant,
  type ReportDownloadFailure,
} from "../../lib/media-download";
import { MediaInspector, type MediaInspectorProps } from "./MediaInspector";
import "./ImageViewer.css";
import "./MediaViewerFrame.css";

export interface ImageViewerProps extends Omit<
  MediaInspectorProps,
  "asset" | "docked" | "onClose" | "onOpenFullSize" | "onDirtyChange" | "onSavingChange" | "favoriteControl"
> {
  favorite?: MediaPreviewHeaderActionsProps["favorite"];
  asset: MediaAssetSummary;
  steppingOrder: readonly MediaAssetSummary[];
  /** The library list around steppingOrder, for "3 of 470 images" (#1490). */
  stepContext?: StepContext;
  onStep: (asset: MediaAssetSummary) => void;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  reloadBusy?: boolean;
  reloadError?: string;
  navigationPrompt?: ReactNode;
  /** Back closes the viewer. Off for a viewer opened from a shared link: Back leaves the page. */
  historyLayer?: boolean;
  /** Takes a storage error that arrives after this view has closed or stepped to another item. */
  onDownloadFailure?: ReportDownloadFailure;
}

export interface ImageViewerBodyProps extends Omit<
  ImageViewerProps,
  | "steppingOrder"
  | "stepContext"
  | "onStep"
  | "onClose"
  | "onDirtyChange"
  | "onSavingChange"
  | "favoriteControl"
  | "historyLayer"
  | "onDownloadFailure"
> {
  comparisonAssets?: readonly MediaAssetSummary[];
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  closePrompt?: ReactNode;
  navigationPrompt?: ReactNode;
  reloadError?: string;
  /** Set by the Details sheet at narrow widths; the viewer frame asks it before closing on Escape. */
  sheetEscape?: MutableRefObject<(() => boolean) | null>;
}

function NonImagePreview({ asset, getIdToken }: { asset: MediaAssetSummary; getIdToken?: AudioToken }) {
  if (asset.kind === "audio") return <AudioPlayback asset={asset} getIdToken={getIdToken} />;
  return (
    <div className="image-viewer-document">
      <span aria-hidden="true" className="image-viewer-document-mark">
        <Icon name="file" />
        <strong>PDF</strong>
      </span>
      <p>A preview is not available for this PDF.</p>
      <a href={asset.url} rel="noreferrer" target="_blank">
        Open original <Icon name="external-link" />
      </a>
    </div>
  );
}

interface ImageDownloadProps {
  asset: MediaAssetSummary;
  getIdToken?: AudioToken;
  onDownloadFailure?: ReportDownloadFailure;
}

function LibraryFileDownload({ asset, getIdToken, onDownloadFailure }: ImageDownloadProps) {
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function download(variant?: ImageDownloadVariant) {
    if (state === "busy") return;
    setState("busy");
    try {
      await downloadMediaAsset(
        asset,
        getIdToken,
        variant,
        () => mounted.current,
        () => {
          if (mounted.current) setState("error");
          else onDownloadFailure?.({ name: asset.name, message: STORAGE_ERROR_MESSAGE });
        },
      );
      if (mounted.current) setState("idle");
    } catch {
      if (mounted.current) setState("error");
    }
  }
  return (
    <>
      <Menu
        label="Download"
        directName="Download"
        icon="download"
        variant="primary"
        disabled={state === "busy"}
        items={
          hasImageWebCopy(asset)
            ? [
                {
                  key: "original",
                  label: `Original (${asset.originalFormat ? `${asset.originalFormat}, ` : ""}full quality)`,
                  onSelect: () => void download("original"),
                },
                {
                  key: "web",
                  label: `Web copy (${asset.mimeType === "image/webp" ? "WebP" : asset.mimeType.split("/")[1].toUpperCase()})`,
                  description: formatMediaBytes(asset.sizeBytes),
                  onSelect: () => void download("web"),
                },
              ]
            : [
                {
                  key: "original",
                  label: "Original",
                  description: formatMediaBytes(asset.sizeBytes),
                  onSelect: () => void download(),
                },
              ]
        }
      >
        Download
      </Menu>
      {state === "error" ? (
        <InlineMessage tone="error" title="The file could not be downloaded">
          Try again.
        </InlineMessage>
      ) : null}
    </>
  );
}

export function ImageDownload({ asset, getIdToken, onDownloadFailure }: ImageDownloadProps) {
  if (asset.source === "voiceover") return <AudioDownload asset={asset} getIdToken={getIdToken} />;
  return (
    <LibraryFileDownload key={asset.id} asset={asset} getIdToken={getIdToken} onDownloadFailure={onDownloadFailure} />
  );
}

export function ImageViewerBody({
  asset,
  getIdToken,
  closePrompt,
  navigationPrompt,
  reloadError,
  reloadBusy = false,
  comparisonAssets,
  onDirtyChange,
  onSavingChange,
  sheetEscape,
  ...inspectorProps
}: ImageViewerBodyProps) {
  // The focal point draft lives here: the stage sets it and Details saves it with the other fields.
  const [focalPoint, setFocalPoint] = useState<MediaFocalPoint | null>(asset.focalPoint ?? null);
  useEffect(() => {
    setFocalPoint(asset.focalPoint ?? null);
    // A new asset or a saved version replaces the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.etag]);
  const focalEditable = inspectorProps.canEdit && asset.kind === "image" && !reloadBusy;
  // Like the Details fields, the point holds still while a save runs, so a move made then is not
  // replaced by the saved value when the response arrives.
  const [saving, setSaving] = useState(false);
  const reportSaving = useCallback(
    (next: boolean) => {
      setSaving(next);
      onSavingChange(next);
    },
    [onSavingChange],
  );
  const inspector = (
    <MediaInspector
      {...inspectorProps}
      focalDraft={
        focalEditable ? { value: focalPoint, onReset: () => setFocalPoint(asset.focalPoint ?? null) } : undefined
      }
      asset={asset}
      getIdToken={getIdToken}
      docked
      locked={reloadBusy}
      onDirtyChange={onDirtyChange}
      onSavingChange={reportSaving}
    />
  );
  if (asset.kind === "image")
    return (
      <>
        {closePrompt}
        <MediaDialogNotice>
          {navigationPrompt}
          {reloadError ? (
            <InlineMessage tone="error" title="Reload failed">
              {reloadError}
            </InlineMessage>
          ) : null}
        </MediaDialogNotice>
        <ImageViewingSurface
          asset={asset}
          inspector={inspector}
          comparisonAssets={comparisonAssets}
          sheetEscape={sheetEscape}
          focal={focalEditable ? { value: focalPoint, onChange: setFocalPoint, disabled: saving } : undefined}
        />
      </>
    );
  return (
    <>
      <div className="component-editor-dialog-content image-viewer-content">
        {closePrompt}
        {reloadError ? (
          <InlineMessage tone="error" title="Reload failed">
            {reloadError}
          </InlineMessage>
        ) : null}
        <NonImagePreview asset={asset} getIdToken={getIdToken} />
      </div>
      <aside className="component-editor-dialog-settings image-viewer-settings" role="none">
        {navigationPrompt}
        {inspector}
      </aside>
    </>
  );
}

export function imageViewerFacts(asset: MediaAssetSummary): string {
  const created = asset.createdAt ? new Date(asset.createdAt) : null;
  return [
    asset.mimeType
      .split("/")
      .pop()
      ?.replace(/\+xml$/i, "")
      .toUpperCase() || asset.mimeType,
    asset.width && asset.height ? `${asset.width} × ${asset.height}` : null,
    formatMediaBytes(asset.sizeBytes),
    created && Number.isFinite(created.getTime())
      ? created.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ImageViewerHeaderActions({
  asset,
  getIdToken,
  favorite,
  onDownloadFailure,
}: ImageDownloadProps & { favorite?: MediaPreviewHeaderActionsProps["favorite"] }) {
  return (
    <MediaPreviewHeaderActions
      downloads={<ImageDownload asset={asset} getIdToken={getIdToken} onDownloadFailure={onDownloadFailure} />}
      favorite={favorite}
      copyLink={mediaPermalink(asset.kind === "audio" ? mediaVoiceoversPath() : mediaImagesPath(), asset.id)}
    />
  );
}

export function ImageViewer({
  asset,
  onClose,
  onDirtyChange,
  onSavingChange,
  onStep,
  steppingOrder,
  stepContext,
  reloadBusy = false,
  reloadError,
  navigationPrompt,
  favorite,
  historyLayer = false,
  onDownloadFailure,
  ...bodyProps
}: ImageViewerProps) {
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"close" | StepDirection>();
  const [footerTarget, setFooterTarget] = useState<HTMLDivElement | null>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const previousButton = useRef<HTMLButtonElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const promptOpener = useRef<HTMLElement | null>(null);
  const sheetEscape = useRef<(() => boolean) | null>(null);
  const pendingStepFocus = useRef<StepDirection>();
  const orderIds = useMemo(() => steppingOrder.map((item) => item.id), [steppingOrder]);
  const previousId = stepTarget(orderIds, asset.id, "previous");
  const nextId = stepTarget(orderIds, asset.id, "next");
  const position = stepPosition(orderIds, asset.id, stepContext);
  const facts = imageViewerFacts(asset);

  // Before paint, so the page already knows about work by the time a person can see it and click.
  useLayoutEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useLayoutEffect(() => {
    onSavingChange(busy);
    return () => onSavingChange(false);
  }, [busy, onSavingChange]);
  useEffect(() => {
    if (!dirty) setConfirmAction(undefined);
  }, [dirty]);
  useEffect(() => {
    if (navigationPrompt) setConfirmAction(undefined);
  }, [navigationPrompt]);
  useEffect(() => {
    if (confirmAction) keepEditing.current?.focus();
  }, [confirmAction]);
  useEffect(() => {
    const direction = pendingStepFocus.current;
    if (!direction) return;
    pendingStepFocus.current = undefined;
    const frame = requestAnimationFrame(() => {
      focusMediaDialogNavigation(direction, previousButton.current, nextButton.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [asset.id, nextId, previousId]);

  function finish(action: "close" | StepDirection) {
    setConfirmAction(undefined);
    if (action === "close") {
      onClose();
      return;
    }
    const targetId = stepTarget(orderIds, asset.id, action);
    const target = steppingOrder.find((item) => item.id === targetId);
    if (!target) return;
    pendingStepFocus.current = action;
    onStep(target);
  }

  /** True when the action ran; false when it waits (busy, or unsaved changes asked about). */
  function request(action: "close" | StepDirection, opener?: HTMLElement): boolean {
    if (busy || reloadBusy || navigationPrompt) return false;
    if (dirty) {
      promptOpener.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setConfirmAction(action);
      return false;
    }
    finish(action);
    return true;
  }
  // Back asks the same as Close: unsaved details keep the viewer open with the prompt.
  useHistoryLayer("photo-viewer", historyLayer, () => request("close"));

  function keepCurrentItem() {
    const opener = promptOpener.current;
    setConfirmAction(undefined);
    requestAnimationFrame(() => {
      if (opener?.isConnected && (!(opener instanceof HTMLButtonElement) || !opener.disabled)) {
        opener.focus();
      }
    });
  }

  const closePrompt =
    confirmAction && !navigationPrompt ? (
      <UnsavedChangesPrompt
        title={`Unsaved ${asset.kind} changes`}
        question={
          confirmAction === "close"
            ? "Close without saving your changes?"
            : `Open the ${confirmAction} item without saving your changes?`
        }
        disabled={busy || reloadBusy}
        keepRef={keepEditing}
        onKeep={keepCurrentItem}
        onDiscard={() => finish(confirmAction)}
      />
    ) : null;

  const navigation = mediaDialogNavigation({
    position,
    previousRef: previousButton,
    nextRef: nextButton,
    previousAvailable: Boolean(previousId),
    nextAvailable: Boolean(nextId),
    blocked: busy || reloadBusy || Boolean(navigationPrompt),
    request: (direction, opener) => request(direction, opener),
  });

  return (
    <ComponentEditorDialog
      open
      layout="video"
      title={asset.name}
      onClose={() => request("close")}
      closeDisabled={busy || reloadBusy || Boolean(navigationPrompt)}
      footerNote="Details save to the library record, not the file."
      closeLabel="Close"
      closeVariant="secondary"
      headerNavigation={navigation}
      variant="media"
      headerFacts={facts}
      headerActions={
        <ImageViewerHeaderActions
          getIdToken={bodyProps.getIdToken}
          key={asset.id}
          asset={asset}
          favorite={favorite}
          onDownloadFailure={onDownloadFailure}
        />
      }
      footerActions={<div className="media-viewer-footer-slot" ref={setFooterTarget} />}
      onFrameCancel={() => sheetEscape.current?.() ?? false}
      onFrameKeyDown={(event) => {
        if (navigationPrompt) return;
        const keyOwner = event.target instanceof Element ? event.target.closest('dialog, [role="dialog"]') : null;
        if (keyOwner !== event.currentTarget) return;
        // Escape closes an open narrow-width Details sheet before the viewer.
        if (closesSheet(event, sheetEscape.current)) return;
        const action = viewerKeyAction(
          {
            key: event.key,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            isComposing: event.nativeEvent.isComposing,
            defaultPrevented: event.defaultPrevented,
            target: event.target,
          },
          { previous: Boolean(previousId), next: Boolean(nextId) },
        );
        if (action !== "previous" && action !== "next" && action !== "close") return;
        event.preventDefault();
        event.stopPropagation();
        request(action, event.target instanceof HTMLElement ? event.target : event.currentTarget);
      }}
      body={
        <ImageViewerBody
          key={asset.id}
          {...bodyProps}
          asset={asset}
          comparisonAssets={steppingOrder}
          footerTarget={footerTarget}
          onDirtyChange={setDirty}
          onSavingChange={setBusy}
          closePrompt={<MediaDialogNotice>{closePrompt}</MediaDialogNotice>}
          navigationPrompt={navigationPrompt}
          reloadBusy={reloadBusy}
          reloadError={reloadError}
          sheetEscape={sheetEscape}
        />
      }
    />
  );
}
