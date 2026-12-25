import { ControlSizingProvider } from "../../context/ControlSizingContext";
import { useControlPresentation } from "../../context/ControlPresentationContext";
import { MediaDialogContext } from "../../context/MediaDialogContext";
import { AudioPlayback, type AudioToken } from "./AudioMedia";
import { MediaApprovals } from "./MediaApprovals";
import { MediaFeedbackSections } from "./MediaFeedbackSections";
import { ViewerTabs } from "./ViewerTabs";
import { LinkedCommentContext } from "../../lib/linked-comment";
import { commentsTabLabel } from "../../lib/media-comment-threads";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useContext,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { AssetImage } from "../ui/AssetImage";
import { InfoTooltip } from "../ui/InfoTooltip";
import { Inspector, InspectorSection } from "../ui/Inspector";
import { DangerZone } from "../ui/ActionGroup";
import { DeleteMediaDialog, type MediaUsageSummary } from "./DeleteMediaDialog";
import { ImageFileHistorySection } from "./ImageFileHistorySection";
import { MediaUsageSection } from "./MediaUsageSection";
import { deleteFailureMessage, deleteKindFor, logDeleteUsageError } from "../../lib/media-delete";
import { shootLocationProblem } from "../../lib/shoot-location";
import { ShootLocationField } from "./ShootLocationField";
import { mediaLabels } from "../../lib/media-labels";
import "./MediaViewerFrame.css";
import type { Token } from "../ui/TokenInput";
import { MediaTagInput } from "./MediaTagInput";
import { LoadSavedVersion } from "../LoadSavedVersion";
import { Icon } from "../ui/Icon";
import { AsyncActionButton, Button, InlineMessage, Textarea, TextInput } from "../ui/Primitives";
import { formatMediaBytes } from "../../lib/media-display";
import { formatMediaDuration } from "../../lib/media-format";
import {
  HttpError,
  type DeleteMediaResponse,
  type EarlierMediaFile,
  type MediaAssetSummary,
  type MediaCategoryDefinition,
  type MediaFocalPoint,
  type UpdateMediaMetadata,
  type UpdateMediaMetadataResponse,
} from "../../lib/functions";
import { sameStoredFocalPoint } from "../../lib/media-focal-point";
import { mediaPreviewImage } from "../../lib/media-image";
import { useMediaFeedback } from "../../lib/use-media-feedback";
import { normalizeMediaTags } from "../../lib/media-upload";
import { tagMatchKey, tagsToTokens, tokensToTags } from "../../lib/media-tags";
import { mediaCategoryLabel } from "../../lib/use-media-categories";
import { mediaOriginLabel } from "../../lib/media-origin";
import { focusIsLost } from "../../lib/focus-lost";
import { failureMessage } from "../../lib/upload-failure";

const DELETE_HELP = {
  audio: "Only unused uploaded audio can be deleted. You can restore it from the Audio recycle bin.",
  document:
    "Only unused documents can be deleted. A deleted document cannot be restored; the original file is kept for audit.",
  image: "Only unused images can be deleted. You can restore an image from the recycle bin for 30 days.",
};

const MEDIA_FILENAME_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "image/avif": ["avif"],
  "application/pdf": ["pdf"],
  "audio/wav": ["wav"],
};

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});

const CATEGORY_HELP =
  "The primary category is required and cannot be removed. Other categories improve search and filtering.";

function validateMediaFilename(value: string, mimeType: string): string | null {
  const filename = value.trim();
  if (!filename) return "Enter a filename.";
  if (filename.length > 255) return "Use a filename of 255 characters or fewer.";
  const invalid = [...filename].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return character === "/" || character === "\\" || codePoint <= 31 || (codePoint >= 127 && codePoint <= 159);
  });
  if (invalid) return "Filename contains invalid characters.";
  const extensions = MEDIA_FILENAME_EXTENSIONS[mimeType];
  if (!extensions) return "This file type does not support filename changes.";
  const separator = filename.lastIndexOf(".");
  const extension = separator > 0 ? filename.slice(separator + 1).toLocaleLowerCase("en-US") : "";
  if (extensions.includes(extension)) return null;
  const allowed = extensions.map((candidate) => `.${candidate}`).join(" or ");
  return `Use ${allowed} for this ${mimeType} file.`;
}

function displayDate(value: string | null): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not recorded" : DATE_FORMATTER.format(date);
}

function MediaCategoryChips({
  categoryIds,
  categories,
}: {
  categoryIds: readonly string[];
  categories: readonly MediaCategoryDefinition[];
}) {
  return (
    <span className="media-category-chips">
      {categoryIds.map((category) => (
        <span className="media-category-chip" key={category}>
          {mediaCategoryLabel(categories, category)}
        </span>
      ))}
    </span>
  );
}

function ReadOnlyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="media-inspector-readonly-field">
      <span>{label}</span>
      <p>{value || "Not recorded"}</p>
    </div>
  );
}

/** The details preview uses list thumbnails. Open original keeps the full file available. */
function MediaPreview({ asset }: { asset: MediaAssetSummary }) {
  if (asset.kind === "image") {
    return (
      <AssetImage
        {...mediaPreviewImage(asset, 320)}
        alt=""
        decoding="async"
        fallback={
          <span aria-hidden="true" className="media-document-preview">
            <Icon name="image" />
            <span>Preview unavailable</span>
          </span>
        }
      />
    );
  }
  return (
    <span aria-hidden="true" className="media-document-preview">
      <Icon name="file" />
      <span>PDF</span>
    </span>
  );
}

interface MediaInspectorBaseProps {
  getIdToken?: AudioToken;
  asset: MediaAssetSummary;
  /** Full-viewer action slot; phones keep Save beside the inspector's fields. */
  footerTarget?: HTMLElement | null;
  categories: readonly MediaCategoryDefinition[];
  canEdit: boolean;
  /** After the delete dialog's delete; the response carries the binned etag for Undo. */
  onDeleted: (asset: MediaAssetSummary, response: DeleteMediaResponse) => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onReload: () => void;
  /** Holds the form while a conflict reload replaces the asset. */
  locked?: boolean;
  onSaveReceipt?: (receipt: MediaInspectorSaveReceipt) => void;
  onSaved: (asset: MediaAssetSummary) => void;
  saveMetadata: (asset: MediaAssetSummary, metadata: UpdateMediaMetadata) => Promise<UpdateMediaMetadataResponse>;
  deleteMedia: (asset: MediaAssetSummary) => Promise<DeleteMediaResponse>;
  /** Reads what uses the asset for the delete dialog. Omitted, the dialog names no content. */
  loadDeleteUsage?: (asset: MediaAssetSummary, signal: AbortSignal) => Promise<MediaUsageSummary>;
  favoriteControl?: ReactNode;
  replaceControl?: ReactNode;
  /** Puts an earlier file of the image back into use. */
  onUseEarlierFile?: (file: EarlierMediaFile) => Promise<void>;
  pageTags?: readonly string[];
  recentTags?: readonly string[];
  onTagsSaved?: (tags: readonly string[]) => void;
  /** The photo viewer's focal point draft (#1490); it saves with these details. */
  focalDraft?: { value: MediaFocalPoint | null; onReset: () => void };
}

export interface MediaInspectorSaveReceipt {
  previous: UpdateMediaMetadata;
  asset: MediaAssetSummary;
}

export type MediaInspectorProps = MediaInspectorBaseProps &
  (
    | {
        docked?: false;
        onClose: () => void;
        /** Opens the full-size viewer from the standalone preview. */
        onOpenFullSize?: () => void;
      }
    | {
        docked: true;
        onClose?: never;
        onOpenFullSize?: never;
      }
  );

export function MediaInspector(props: MediaInspectorProps) {
  return (
    <ControlSizingProvider size="standard">
      <MediaInspectorContent {...props} />
    </ControlSizingProvider>
  );
}

function MediaInspectorContent({
  asset,
  getIdToken,
  categories,
  canEdit,
  docked = false,
  onClose,
  onDeleted,
  onDirtyChange,
  onReload,
  onSaveReceipt,
  onSaved,
  onSavingChange,
  locked = false,
  saveMetadata,
  deleteMedia,
  favoriteControl,
  replaceControl,
  onUseEarlierFile,
  footerTarget,
  pageTags = [],
  recentTags = [],
  onTagsSaved,
  loadDeleteUsage,
  onOpenFullSize,
  focalDraft,
}: MediaInspectorProps) {
  const focalChanged = !!focalDraft && !sameStoredFocalPoint(focalDraft.value, asset.focalPoint);
  const approvalVersions = asset.approvalVersions;
  const feedback = useMediaFeedback(
    { backend: "r2", id: asset.id },
    getIdToken,
    approvalVersions?.original,
    approvalVersions?.original,
  );
  const [commentDirty, setCommentDirty] = useState(false);
  const commentText = useRef<readonly string[]>([]);
  const rememberComment = useCallback((changed: boolean, text: readonly string[]) => {
    setCommentDirty(changed);
    commentText.current = text;
  }, []);
  const feedbackDirty = feedback.reviewDirty || commentDirty;
  const maySave = canEdit || feedback.enabled;
  // Beside the image, the column shows one part at a time. Each part stays mounted, so no edit is lost.
  const inParts = docked && feedback.enabled;
  const partsId = useId();
  const linkedComment = useContext(LinkedCommentContext);
  const [view, setView] = useState<"details" | "comments" | "review">(linkedComment ? "comments" : "details");
  useEffect(() => {
    if (linkedComment) setView("comments");
  }, [linkedComment]);
  const formId = useId();
  const descriptionId = useId();
  const [name, setName] = useState(asset.name);
  const [originalName, setOriginalName] = useState(asset.originalName);
  const [description, setDescription] = useState(asset.description ?? "");
  const [altText, setAltText] = useState(asset.altText ?? "");
  const altHelp =
    asset.kind === "image"
      ? "Pages and Posts keep their own alt text. To change it there, edit the Page or Post."
      : "Editors confirm alt text in context.";
  const [license, setLicense] = useState(asset.license ?? "");
  const [credit, setCredit] = useState(asset.credit ?? "");
  const [steward, setSteward] = useState(asset.steward ?? "");
  const stewardChanged = steward.trim() !== (asset.steward ?? "");
  const [shootLocation, setShootLocation] = useState(asset.shootLocation ?? "");
  const shootLocationChanged = shootLocation.trim() !== (asset.shootLocation ?? "");
  const [tags, setTags] = useState<Token[]>(() => tagsToTokens(asset.tags));
  const [tagDraft, setTagDraft] = useState("");
  const [assignedCategories, setAssignedCategories] = useState(asset.categories);
  const [saving, setSaving] = useState(false);
  const fieldsLocked = saving || locked || feedback.pending;
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reviewOnlySaved, setReviewOnlySaved] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteConflict, setDeleteConflict] = useState(false);
  const localSaveEtag = useRef<string | null>(null);
  const committedTags = useRef<string[]>([]);
  useEffect(() => {
    setName(asset.name);
    setOriginalName(asset.originalName);
    setDescription(asset.description ?? "");
    setAltText(asset.altText ?? "");
    setLicense(asset.license ?? "");
    setCredit(asset.credit ?? "");
    setSteward(asset.steward ?? "");
    setShootLocation(asset.shootLocation ?? "");
    setTags(tagsToTokens(asset.tags));
    setTagDraft("");
    setAssignedCategories(asset.categories);
    setError(null);
    setConflict(false);
    setSaved(localSaveEtag.current === asset.etag);
    setConfirmingDelete(false);
    setDeleteError(null);
    setDeleteConflict(false);
    committedTags.current = [];
    localSaveEtag.current = null;
    // The ETag is the versioned identity for all editable asset metadata.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.etag]);

  const currentTags = tokensToTags(tags);
  const dirty =
    name !== asset.name ||
    (asset.source === "upload" && originalName !== asset.originalName) ||
    description !== (asset.description ?? "") ||
    altText !== (asset.altText ?? "") ||
    license !== (asset.license ?? "") ||
    credit !== (asset.credit ?? "") ||
    stewardChanged ||
    shootLocationChanged ||
    tagDraft.trim() !== "" ||
    JSON.stringify(currentTags) !== JSON.stringify(asset.tags) ||
    JSON.stringify(assignedCategories) !== JSON.stringify(asset.categories) ||
    focalChanged;

  // Before paint, so the page already knows about work by the time a person can see it and click.
  useLayoutEffect(() => {
    onDirtyChange(dirty || feedbackDirty);
    return () => onDirtyChange(false);
  }, [dirty, feedbackDirty, onDirtyChange]);

  useLayoutEffect(() => {
    onSavingChange(saving || deleting || feedback.pending);
    return () => onSavingChange(false);
  }, [deleting, feedback.pending, saving, onSavingChange]);

  function reset() {
    feedback.resetReview();
    focalDraft?.onReset();
    setName(asset.name);
    setOriginalName(asset.originalName);
    setDescription(asset.description ?? "");
    setAltText(asset.altText ?? "");
    setLicense(asset.license ?? "");
    setCredit(asset.credit ?? "");
    setSteward(asset.steward ?? "");
    setShootLocation(asset.shootLocation ?? "");
    setTags(tagsToTokens(asset.tags));
    setTagDraft("");
    setAssignedCategories(asset.categories);
    setError(null);
    setConflict(false);
    setSaved(false);
    committedTags.current = [];
  }

  function previousMetadata(restoreOriginalName: boolean, restoreFocalPoint: boolean): UpdateMediaMetadata {
    return {
      ...(stewardChanged ? { steward: asset.steward ?? null } : {}),
      ...(shootLocationChanged ? { shootLocation: asset.shootLocation ?? null } : {}),
      ...(restoreFocalPoint ? { focalPoint: asset.focalPoint ?? null } : {}),
      ...(restoreOriginalName ? { originalName: asset.originalName } : {}),
      name: asset.name,
      description: asset.description,
      altText: asset.altText,
      ...(asset.altTextGenerated === true && asset.altText?.trim() ? { altTextGenerated: true as const } : {}),
      license: asset.license,
      credit: asset.credit,
      tags: [...asset.tags],
      categories: [...asset.categories],
    };
  }

  // A second press can arrive before the saving state renders, while the review saves first, so a
  // ref holds the submit until it settles: one press sends one save.
  const submitting = useRef(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !maySave || saving || feedback.pending) return;
    submitting.current = true;
    try {
      await submit();
    } finally {
      submitting.current = false;
    }
  }
  function failDetails(message: string) {
    setError(message);
    setView("details");
  }
  async function submit() {
    if (!dirty || !canEdit) {
      if (!(await feedback.saveReview())) return setView("review");
      setReviewOnlySaved(true);
      setSaved(true);
      return;
    }
    setReviewOnlySaved(false);
    const nextName = name.trim();
    const nextOriginalName = originalName.trim();
    const nextLicense = license.trim();
    const tagResult = normalizeMediaTags(currentTags);
    if (tagDraft.trim()) {
      failDetails("Press Enter or comma to add the tag before saving.");
      return;
    }
    if (!nextName) {
      failDetails("Enter a media name.");
      return;
    }
    if (asset.source === "upload" && nextOriginalName !== asset.originalName) {
      const filenameError = validateMediaFilename(nextOriginalName, asset.mimeType);
      if (filenameError) {
        failDetails(filenameError);
        return;
      }
    }
    if (tagResult.error) {
      failDetails(tagResult.error);
      return;
    }
    const locationProblem = shootLocationProblem(shootLocation);
    if (locationProblem) {
      failDetails(locationProblem);
      return;
    }
    if (
      assignedCategories.length < 1 ||
      assignedCategories.length > 8 ||
      !assignedCategories.includes(asset.category)
    ) {
      failDetails("Choose up to eight categories and keep the primary category assigned.");
      return;
    }

    const reviewChanged = feedback.reviewDirty;
    if (!(await feedback.saveReview())) return setView("review");

    const metadata: UpdateMediaMetadata = {
      ...(asset.source === "upload" && nextOriginalName !== asset.originalName
        ? { originalName: nextOriginalName }
        : {}),
      name: nextName,
      description: description.trim() || null,
      altText: altText.trim() || null,
      license: nextLicense || null,
      credit: credit.trim() || null,
      tags: tagResult.tags,
      categories: [asset.category, ...assignedCategories.filter((category) => category !== asset.category)],
      // Sent only when they changed, so an older server never sees the fields otherwise.
      ...(stewardChanged ? { steward: steward.trim() || null } : {}),
      ...(shootLocationChanged ? { shootLocation: shootLocation.trim() || null } : {}),
      ...(focalChanged ? { focalPoint: focalDraft.value } : {}),
    };

    const restoreOriginalName = metadata.originalName !== undefined;
    const canRestore =
      (!restoreOriginalName || !validateMediaFilename(asset.originalName, asset.mimeType)) &&
      (asset.altTextGenerated !== true || Boolean(asset.altText?.trim()));
    const previous = previousMetadata(restoreOriginalName, metadata.focalPoint !== undefined);
    setSaving(true);
    setError(null);
    setConflict(false);
    setSaved(false);
    try {
      const response = await saveMetadata(asset, metadata);
      setName(response.asset.name);
      setOriginalName(response.asset.originalName);
      setDescription(response.asset.description ?? "");
      setAltText(response.asset.altText ?? "");
      setLicense(response.asset.license ?? "");
      setCredit(response.asset.credit ?? "");
      setSteward(response.asset.steward ?? "");
      setShootLocation(response.asset.shootLocation ?? "");
      setTags(tagsToTokens(response.asset.tags));
      setTagDraft("");
      setAssignedCategories(response.asset.categories);
      localSaveEtag.current = response.asset.etag;
      const savedTags = new Set(response.asset.tags.map((tag) => tagMatchKey(tag, "case-insensitive")));
      onTagsSaved?.(committedTags.current.filter((tag) => savedTags.has(tagMatchKey(tag, "case-insensitive"))));
      committedTags.current = [];
      onSaved(response.asset);
      if (
        canRestore &&
        response.changed &&
        response.asset.id === asset.id &&
        typeof response.asset.etag === "string" &&
        response.asset.etag.length > 0 &&
        response.asset.etag !== asset.etag
      ) {
        onSaveReceipt?.({ previous, asset: response.asset });
      }
      setSaved(true);
    } catch (saveError) {
      const isConflict = saveError instanceof HttpError && saveError.status === 412;
      setConflict(isConflict);
      const message = isConflict
        ? "This asset changed. Reload it before saving."
        : failureMessage(saveError, "Media details could not be saved. Your edits are still here.");
      setError(reviewChanged ? `Your review was saved. ${message}` : message);
    } finally {
      setSaving(false);
    }
  }

  /** The delete dialog's send. A conflict also offers Reload asset here once the dialog closes. */
  async function removeFromLibrary(): Promise<void> {
    if (!canEdit || dirty || feedbackDirty || fieldsLocked)
      throw new Error("Save or discard your edits before deleting.");
    setDeleting(true);
    setDeleteError(null);
    setDeleteConflict(false);
    let response: DeleteMediaResponse;
    try {
      response = await deleteMedia(asset);
    } catch (deleteFailure) {
      if (deleteFailure instanceof HttpError && deleteFailure.status === 412) {
        setDeleteConflict(true);
        setDeleteError(`This ${asset.kind === "audio" ? "audio file" : "asset"} changed. Reload it before deleting.`);
      }
      const kind = deleteKindFor(asset);
      throw new Error(deleteFailureMessage(deleteFailure, kind === "audio" ? "audio file" : kind));
    } finally {
      setDeleting(false);
    }
    onDeleted(asset, response);
  }

  const mediaDialog = useContext(MediaDialogContext);
  const framedActions = mediaDialog.actionsInHeader && Boolean(footerTarget);
  const inlineActions = framedActions && mediaDialog.compactActions;
  const pinFormActions = inlineActions && (dirty || feedback.reviewDirty);
  const actionsTarget = inlineActions ? null : footerTarget;
  const headerSave = framedActions && !inlineActions;
  const cancelControl = useRef<HTMLButtonElement>(null);
  const saveControl = useRef<HTMLDivElement | null>(null);
  const revealFocusedMetadataField = useCallback(() => {
    if (!pinFormActions) return;
    const field = document.activeElement;
    const footer = saveControl.current?.closest<HTMLElement>(".ui-inspector-footer");
    const inspector = saveControl.current?.closest(".ui-inspector");
    if (!(field instanceof HTMLElement) || !inspector?.contains(field) || !footer || footer.contains(field)) return;
    // A button under the pointer must not move between press and release, or the click misses it.
    if (field.matches("button") && !field.matches(":focus-visible")) return;
    if (field.getBoundingClientRect().bottom > footer.getBoundingClientRect().top) {
      field.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }, [pinFormActions]);
  useLayoutEffect(() => {
    if (!pinFormActions) return;
    const inspector = saveControl.current?.closest(".ui-inspector");
    revealFocusedMetadataField();
    inspector?.addEventListener("focusin", revealFocusedMetadataField);
    return () => inspector?.removeEventListener("focusin", revealFocusedMetadataField);
  }, [pinFormActions, revealFocusedMetadataField]);
  useEffect(() => {
    if (!framedActions) return;
    let frame: number | undefined;
    const reveal = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const save = saveControl.current?.querySelector<HTMLButtonElement>('button[type="submit"]');
        for (const control of [cancelControl.current, save]) {
          if (control && control === document.activeElement) {
            control.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }
        revealFocusedMetadataField();
      });
    };
    const body = saveControl.current?.closest("dialog")?.querySelector(".component-editor-dialog-body");
    const observer = body && typeof ResizeObserver === "function" ? new ResizeObserver(reveal) : null;
    if (body) observer?.observe(body);
    reveal();
    window.addEventListener("resize", reveal);
    return () => {
      window.removeEventListener("resize", reveal);
      observer?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [mediaDialog.compactActions, framedActions, revealFocusedMetadataField]);
  const restoreSaveFocus = useRef(false);
  const setSaveControl = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      restoreSaveFocus.current = saveControl.current?.querySelector('button[type="submit"]') === document.activeElement;
      saveControl.current = null;
      return;
    }
    saveControl.current = element;
    if (restoreSaveFocus.current) {
      restoreSaveFocus.current = false;
      queueMicrotask(() => {
        if (saveControl.current === element && element.isConnected && focusIsLost()) {
          // The phone form footer may be below the current body scroll position.
          // Native focus reveals the moved control inside that scroll owner.
          element.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
        }
      });
    }
  }, []);
  // The reload replaces this whole panel, so the question also covers a comment and a review.
  const reloadAsset = (
    <LoadSavedVersion
      unsaved={dirty || feedbackDirty}
      draft={() => ({
        details: { name, originalName, description, altText, license, credit, steward, shootLocation },
        tags: [...currentTags, tagDraft],
        notes: feedback.review.draft.notes,
        comment: commentText.current,
      })}
      saved={{ details: asset, tags: asset.tags, notes: feedback.review.saved.notes }}
      onLoad={onReload}
    >
      Reload asset
    </LoadSavedVersion>
  );
  const iconSave = useControlPresentation() === "icons" && headerSave;
  const cancelAction = (
    <Button
      ref={cancelControl}
      aria-label="Cancel changes"
      disabled={!(dirty || feedback.reviewDirty) || fieldsLocked}
      onClick={reset}
      title={!(dirty || feedback.reviewDirty) ? "No changes to cancel." : undefined}
    >
      {docked ? (
        <>
          <Icon className="button-compact-icon" name="undo" />
          <span className={inlineActions ? undefined : "button-compact-label"}>Cancel changes</span>
        </>
      ) : (
        "Cancel"
      )}
    </Button>
  );
  const showFramedCancel = framedActions && maySave && (dirty || feedback.reviewDirty);
  const formActions = maySave ? (
    <div className="media-form-actions" ref={setSaveControl}>
      {!framedActions ? cancelAction : null}
      <AsyncActionButton
        size={framedActions ? "standard" : undefined}
        disabled={!(dirty || feedback.reviewDirty) || locked || feedback.comments.mutation !== null}
        form={formId}
        aria-label={
          headerSave || !docked ? (saving || feedback.review.saving ? "Saving details…" : "Save details") : undefined
        }
        icon={headerSave ? "save" : docked ? "check" : undefined}
        className={iconSave ? "media-details-save-icon" : undefined}
        label={headerSave ? "Save" : docked ? "Save details" : "Save"}
        pending={saving || feedback.review.saving}
        pendingAnnouncement="Saving media details."
        pendingLabel={headerSave ? "Saving…" : docked ? "Saving details…" : "Saving…"}
        title={!(dirty || feedback.reviewDirty) ? "No changes to save." : undefined}
        type="submit"
        variant={headerSave ? "ghost" : "primary"}
      />
    </div>
  ) : null;
  const previewActions = docked && (favoriteControl || replaceControl);
  // The review shows its own notice, so the footer speaks for it only while another part is on screen.
  const reviewNotice = reviewOnlySaved && inParts && view !== "review";
  const showSavedNotice = saved && (!reviewOnlySaved || reviewNotice);
  const footer =
    actionsTarget && canEdit && !error && !showSavedNotice && !previewActions && !showFramedCancel ? undefined : (
      <div className="media-image-inspector-footer" data-viewer-keys="off" data-pinned={pinFormActions || undefined}>
        {error ? (
          <InlineMessage tone="error" title="Media details were not saved">
            <span>{error}</span>
            {conflict ? reloadAsset : null}
          </InlineMessage>
        ) : null}
        {showSavedNotice ? (
          <InlineMessage tone="success" title={reviewNotice ? "Your review saved" : "Media details saved"}>
            {reviewNotice ? "Only you can see your review." : `The current version is ${asset.version}.`}
          </InlineMessage>
        ) : null}
        {previewActions ? (
          <div className="media-image-inspector-preview-actions">
            {favoriteControl}
            {replaceControl}
          </div>
        ) : null}
        {maySave && !actionsTarget ? formActions : null}
        {showFramedCancel ? cancelAction : null}
        {!canEdit ? (
          <InlineMessage title="Read-only media access">
            Your role can use this asset but cannot edit its shared details.
          </InlineMessage>
        ) : null}
      </div>
    );

  const feedbackSections = (
    <MediaFeedbackSections
      context={inParts ? { view, id: partsId } : undefined}
      feedback={feedback}
      locked={locked || saving || deleting}
      onCommentDirtyChange={rememberComment}
      reviewSaveMode="combined"
    />
  );
  const inspectorLayout = docked ? { docked: true as const } : { onClose: onClose! };

  return (
    <>
      {actionsTarget && formActions ? createPortal(formActions, actionsTarget) : null}
      <Inspector
        {...inspectorLayout}
        className={`media-image-inspector${asset.kind === "audio" ? " media-audio-inspector" : ""}`}
        dirty={dirty || feedbackDirty}
        footer={footer}
        fitViewport
        heading={asset.name}
        label="Asset details"
        open
        storageKey="images"
      >
        {inParts ? (
          <ViewerTabs
            className="media-inspector-tabs"
            label="Asset context"
            value={view}
            items={[
              { value: "details", label: "Details", panelId: `${partsId}-details` },
              {
                value: "comments",
                label: commentsTabLabel(feedback.comments.comments, Boolean(feedback.comments.nextCursor)),
                panelId: `${partsId}-comments`,
              },
              { value: "review", label: "Your review", panelId: `${partsId}-review` },
            ]}
            onChange={setView}
          />
        ) : null}
        <form
          className="media-image-inspector-form"
          id={formId}
          // The browser focuses a missing field only while its part is on screen.
          onInvalidCapture={() => flushSync(() => setView("details"))}
          onSubmit={save}
        >
          <div
            {...(inParts
              ? { "aria-label": "Details", hidden: view !== "details", id: `${partsId}-details`, role: "tabpanel" }
              : {})}
            className="media-inspector-part"
          >
            {!docked ? (
              <InspectorSection id="preview" title="Preview">
                {asset.kind === "audio" ? (
                  <AudioPlayback asset={asset} getIdToken={getIdToken} />
                ) : (
                  <a
                    aria-describedby={descriptionId}
                    className="media-image-inspector-preview"
                    href={asset.url}
                    onClick={
                      onOpenFullSize
                        ? (event) => {
                            event.preventDefault();
                            onOpenFullSize();
                          }
                        : undefined
                    }
                    rel={onOpenFullSize ? undefined : "noreferrer"}
                    target={onOpenFullSize ? undefined : "_blank"}
                  >
                    <MediaPreview asset={asset} />
                    {onOpenFullSize ? (
                      <span>
                        Open full size <Icon name="maximize" />
                      </span>
                    ) : (
                      <span>
                        {asset.originalAvailable ? "Open web copy" : "Open original"} <Icon name="external-link" />
                      </span>
                    )}
                  </a>
                )}
                <p className="media-file-summary" id={descriptionId}>
                  {asset.mimeType} · {formatMediaBytes(asset.sizeBytes)}
                  {asset.width && asset.height ? ` · ${asset.width} × ${asset.height}` : ""}
                </p>
                {favoriteControl || replaceControl ? (
                  <div className="media-image-inspector-preview-actions">
                    {favoriteControl}
                    {replaceControl}
                  </div>
                ) : null}
              </InspectorSection>
            ) : null}

            {asset.voiceover ? (
              <InspectorSection id="voiceover" title="Voiceover">
                <ReadOnlyField label="Performer" value={asset.voiceover.performer_name} />
                <ReadOnlyField label="Style" value={asset.voiceover.style} />
                <ReadOnlyField label="Family" value={asset.voiceover.family} />
                <ReadOnlyField label="Take" value={String(asset.voiceover.take)} />
                <ReadOnlyField
                  label="Duration"
                  value={
                    asset.voiceover.duration_seconds
                      ? formatMediaDuration(asset.voiceover.duration_seconds)
                      : "Not recorded"
                  }
                />
                <ReadOnlyField label="Text" value={asset.voiceover.display_text ?? asset.voiceover.text} />
                <ReadOnlyField label="Flags" value={asset.voiceover.flags.join(", ")} />
              </InspectorSection>
            ) : null}

            <InspectorSection id="details" title={mediaLabels.basicsSection}>
              {canEdit ? (
                <>
                  <label className="media-inspector-field">
                    {mediaLabels.title}
                    <TextInput
                      disabled={fieldsLocked}
                      maxLength={180}
                      onChange={(event) => setName(event.target.value)}
                      required
                      value={name}
                    />
                  </label>
                  {asset.source === "upload" ? (
                    <div className="media-inspector-field">
                      <div className="editor-field-label-row">
                        <label htmlFor={`${descriptionId}-filename-input`}>Filename</label>
                        <InfoTooltip
                          label="Filename"
                          content="This changes library metadata only. The stored file and URL stay the same."
                        />
                      </div>
                      <TextInput
                        aria-describedby={`${descriptionId}-filename`}
                        aria-label="Filename"
                        disabled={fieldsLocked}
                        id={`${descriptionId}-filename-input`}
                        maxLength={255}
                        onChange={(event) => setOriginalName(event.target.value)}
                        required
                        value={originalName}
                      />
                      <span className="media-inspector-field-help" id={`${descriptionId}-filename`}>
                        This changes library metadata only. The stored file and URL stay the same.
                      </span>
                    </div>
                  ) : null}
                  <label className="media-inspector-field">
                    Description
                    <Textarea
                      disabled={fieldsLocked}
                      maxLength={2_000}
                      onChange={(event) => setDescription(event.target.value)}
                      rows={3}
                      value={description}
                    />
                  </label>
                  {asset.kind !== "audio" ? (
                    <div className="media-inspector-field">
                      <div className="editor-field-label-row">
                        <label htmlFor={`${descriptionId}-alt-input`}>{mediaLabels.altText}</label>
                        <InfoTooltip label="About alt text" content={altHelp} />
                      </div>
                      <Textarea
                        aria-describedby={`${descriptionId}-alt`}
                        aria-label={mediaLabels.altText}
                        disabled={fieldsLocked}
                        id={`${descriptionId}-alt-input`}
                        maxLength={500}
                        onChange={(event) => setAltText(event.target.value)}
                        rows={3}
                        value={altText}
                      />
                      <span className="media-inspector-field-help" id={`${descriptionId}-alt`}>
                        {altHelp}
                      </span>
                    </div>
                  ) : null}
                  {asset.kind === "image" ? (
                    <div className="media-inspector-field">
                      <label htmlFor={`${descriptionId}-shot`}>{mediaLabels.shootLocation}</label>
                      <ShootLocationField
                        disabled={fieldsLocked}
                        id={`${descriptionId}-shot`}
                        onChange={setShootLocation}
                        value={shootLocation}
                      />
                    </div>
                  ) : null}
                  <label className="media-inspector-field">
                    {mediaLabels.steward}
                    <TextInput
                      disabled={fieldsLocked}
                      maxLength={120}
                      onChange={(event) => setSteward(event.target.value)}
                      placeholder="Person or team"
                      value={steward}
                    />
                  </label>
                </>
              ) : (
                <>
                  <ReadOnlyField label={mediaLabels.title} value={name} />
                  {asset.source === "upload" ? <ReadOnlyField label="Filename" value={originalName} /> : null}
                  <ReadOnlyField label="Description" value={description} />
                  {asset.kind !== "audio" ? <ReadOnlyField label={mediaLabels.altText} value={altText} /> : null}
                  {asset.kind === "image" ? (
                    <ReadOnlyField label={mediaLabels.shootLocation} value={asset.shootLocation ?? ""} />
                  ) : null}
                  <ReadOnlyField label={mediaLabels.steward} value={asset.steward ?? "Unassigned"} />
                </>
              )}
              {asset.metadataUpdateRequested ? (
                <InlineMessage tone="info" title="Metadata update requested">
                  Request recorded for the metadata pass.
                </InlineMessage>
              ) : null}
              {asset.altTextGenerated && altText === (asset.altText ?? "") ? (
                <InlineMessage tone="info" title="Generated alt text">
                  The alt-text sweep wrote this text. Check it and edit it if needed.
                </InlineMessage>
              ) : null}
            </InspectorSection>

            <InspectorSection count={license.trim() || undefined} id="rights" title="Rights">
              {canEdit ? (
                <>
                  <label className="media-inspector-field">
                    License
                    <TextInput
                      disabled={fieldsLocked}
                      maxLength={120}
                      onChange={(event) => setLicense(event.target.value)}
                      value={license}
                    />
                  </label>
                  <label className="media-inspector-field">
                    Credit
                    <TextInput
                      disabled={fieldsLocked}
                      maxLength={300}
                      onChange={(event) => setCredit(event.target.value)}
                      value={credit}
                    />
                  </label>
                </>
              ) : (
                <>
                  <ReadOnlyField label="License" value={license} />
                  <ReadOnlyField label="Credit" value={credit} />
                </>
              )}
              {license.trim() ? null : (
                <InlineMessage tone="warning" title="No license entered">
                  This file has no license. Add one so the rights are on record.
                </InlineMessage>
              )}
            </InspectorSection>

            <InspectorSection count={tags.length} id="tags" title="Tags">
              {canEdit ? (
                <MediaTagInput
                  surface="images"
                  disabled={fieldsLocked}
                  draft={tagDraft}
                  onChange={setTags}
                  onCommit={(values) => {
                    committedTags.current.push(...values);
                  }}
                  onDraftChange={setTagDraft}
                  placeholder="Add tag…"
                  localTags={[...asset.tags, ...pageTags, ...recentTags]}
                  tokens={tags}
                />
              ) : (
                <ReadOnlyField label="Tags" value={currentTags.join(", ")} />
              )}
            </InspectorSection>

            <InspectorSection count={assignedCategories.length} id="categories" title="Categories">
              {canEdit ? (
                <fieldset aria-label="Category assignments" className="media-category-assignments">
                  <legend>
                    <span>Category assignments</span>
                    <InfoTooltip label="Category assignments" content={CATEGORY_HELP} />
                  </legend>
                  <div>
                    {categories
                      .filter((category) => category.active || assignedCategories.includes(category.id))
                      .map((category) => {
                        const primary = category.id === asset.category;
                        const checked = assignedCategories.includes(category.id);
                        return (
                          <label key={category.id}>
                            <input
                              aria-label={`${category.label}${primary ? " (primary)" : ""}${!category.active ? " (archived)" : ""}`}
                              aria-describedby={
                                category.description ? `${descriptionId}-${category.id}-description` : undefined
                              }
                              checked={checked}
                              disabled={fieldsLocked || primary || (!category.active && !checked)}
                              onChange={() => {
                                setAssignedCategories((current) => {
                                  if (current.includes(category.id)) return current.filter((id) => id !== category.id);
                                  if (current.length >= 8) {
                                    setError("Choose no more than eight categories.");
                                    return current;
                                  }
                                  setError(null);
                                  return [...current, category.id];
                                });
                              }}
                              type="checkbox"
                            />
                            <span>
                              {category.label}
                              {primary ? " (primary)" : ""}
                              {!category.active ? " (archived)" : ""}
                              {category.description ? (
                                <small id={`${descriptionId}-${category.id}-description`}>{category.description}</small>
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                </fieldset>
              ) : (
                <div className="media-inspector-readonly-field">
                  <div className="editor-field-label-row">
                    <span>Category assignments</span>
                    <InfoTooltip label="Category assignments" content={CATEGORY_HELP} />
                  </div>
                  <p>
                    {categories
                      .filter((category) => assignedCategories.includes(category.id))
                      .map(
                        (category) =>
                          `${category.label}${category.id === asset.category ? " (primary)" : ""}${!category.active ? " (archived)" : ""}`,
                      )
                      .join(", ")}
                  </p>
                </div>
              )}
            </InspectorSection>

            {approvalVersions && getIdToken ? (
              <InspectorSection id="media-approvals" title="Approvals" defaultOpen={false} mountWhenOpen>
                <MediaApprovals
                  key={JSON.stringify([asset.id, approvalVersions.original, approvalVersions.viewingCopy])}
                  mediaRef={{ backend: "r2", id: asset.id }}
                  versions={approvalVersions}
                  getIdToken={getIdToken}
                  locked={locked || saving || deleting}
                />
              </InspectorSection>
            ) : null}
            {/* The server refuses this read for accounts that only browse. */}
            {canEdit && loadDeleteUsage ? (
              <MediaUsageSection
                // A replaced file changes what each row says, so the list is read again.
                key={`usage-${asset.id}-${approvalVersions?.original ?? ""}`}
                noun={asset.kind === "audio" ? "audio file" : asset.kind}
                load={(signal) => loadDeleteUsage(asset, signal)}
              />
            ) : null}
            {canEdit && getIdToken && asset.kind === "image" && asset.fileReplacedAt ? (
              <ImageFileHistorySection
                key={`earlier-${asset.id}`}
                asset={asset}
                getIdToken={getIdToken}
                onUse={onUseEarlierFile}
                onReload={onReload}
                loadUsage={loadDeleteUsage ? (signal) => loadDeleteUsage(asset, signal) : undefined}
                disabled={dirty || feedbackDirty || fieldsLocked || deleting}
              />
            ) : null}
            {inParts ? null : feedbackSections}

            <InspectorSection defaultOpen={false} id="file" title="File information">
              <dl className="media-image-inspector-facts">
                <div>
                  <dt>Type</dt>
                  <dd>{asset.mimeType}</dd>
                </div>
                <div>
                  <dt>Origin</dt>
                  <dd>{mediaOriginLabel(asset.source)}</dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>{formatMediaBytes(asset.sizeBytes)}</dd>
                </div>
                <div>
                  <dt>Dimensions</dt>
                  <dd>{asset.width && asset.height ? `${asset.width} × ${asset.height}` : "Not recorded"}</dd>
                </div>
                {asset.thumbnailFailed ? (
                  <div>
                    <dt>Thumbnail</dt>
                    <dd>Thumbnail failed. The original file still works.</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Version</dt>
                  <dd>{asset.version}</dd>
                </div>
                {asset.fileReplacedAt ? (
                  <div>
                    <dt>File replaced</dt>
                    <dd>{displayDate(asset.fileReplacedAt)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Updated</dt>
                  <dd>{displayDate(asset.updatedAt)}</dd>
                </div>
                <div>
                  <dt>Categories</dt>
                  <dd>
                    <MediaCategoryChips categoryIds={asset.categories} categories={categories} />
                  </dd>
                </div>
                {asset.source !== "upload" ? (
                  <div>
                    <dt>Original filename</dt>
                    <dd>{asset.originalName}</dd>
                  </div>
                ) : null}
              </dl>
            </InspectorSection>

            {canEdit && asset.source === "upload" ? (
              <DangerZone heading={mediaLabels.deleteAction}>
                <p className="media-inspector-field-help">{DELETE_HELP[deleteKindFor(asset)]}</p>
                {deleteError ? (
                  <InlineMessage tone="error" title="Media was not deleted">
                    <span>{deleteError}</span>
                    {deleteConflict ? reloadAsset : null}
                  </InlineMessage>
                ) : null}
                <Button
                  disabled={dirty || feedbackDirty || fieldsLocked || deleteConflict}
                  onClick={() => setConfirmingDelete(true)}
                  variant="danger"
                >
                  {mediaLabels.deleteMenuAction}
                </Button>
                {confirmingDelete ? (
                  <DeleteMediaDialog
                    kind={deleteKindFor(asset)}
                    name={asset.name}
                    loadUsage={loadDeleteUsage ? (signal) => loadDeleteUsage(asset, signal) : undefined}
                    onUsageError={logDeleteUsageError}
                    onClose={() => setConfirmingDelete(false)}
                    onDelete={removeFromLibrary}
                  />
                ) : null}
              </DangerZone>
            ) : null}
          </div>
          {inParts ? feedbackSections : null}
        </form>
      </Inspector>
    </>
  );
}
