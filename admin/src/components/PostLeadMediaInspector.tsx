import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { MediaAssetSummary } from "../lib/functions";
import { leadCropSource, libraryPlacement } from "../lib/media-focal-point";
import { readPostLeadMedia } from "../../../packages/content-core/src/post-lead-media";
import { isLeadImagePlacement } from "../../../packages/content-core/src/lead-image-placement";
import { useHistoryLayer } from "../lib/history-layers";
import { mediaImageSources } from "../lib/media-image";
import { REVEAL_EVENT } from "../lib/reveal-control";
import { ComponentEditorDialog } from "./ComponentEditorDialog";
import type { MediaChooserLoader } from "./media/MediaChooserDialog";
import { useResolvedMediaAsset } from "./useResolvedMediaAsset";
import { ActionControl } from "./ui/ActionControl";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Primitives";
import { UnsavedChangesPrompt } from "./ui/UnsavedChangesPrompt";
import "./PostLeadMediaInspector.css";

export type LeadEditorPart = "all" | "source" | "image-details";
export interface LeadEditorRender {
  part: LeadEditorPart;
  record: Record<string, unknown>;
  onChange: (value: unknown) => void;
  imagePicker: { open: boolean; onOpenChange: (open: boolean) => void };
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const NO_ALT = "No alt text";
const same = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/** The stored lead as the editor reads it: a legacy hero image becomes an image lead with its alt text. */
function editableLead(record: Record<string, unknown>): Record<string, unknown> | null {
  const legacy = readPostLeadMedia(record);
  const raw =
    record.leadMedia === undefined && legacy?.kind === "image"
      ? {
          ...legacy,
          data: {
            ...legacy.data,
            alt: text(record.heroImageAlt),
            ...(record.heroImageDecorative === true ? { altDecorative: true } : {}),
          },
        }
      : (record.leadMedia ?? legacy);
  return object(raw) && object(raw.data) ? raw : null;
}

/** The sidebar's words for the stored lead: what it is, and where its alt text and crop come from. */
function describeLead(
  record: Record<string, unknown>,
  storedData: Record<string, unknown>,
  image: (MediaAssetSummary & { name: string }) | null | undefined,
  libraryAlt: string,
) {
  const lead = readPostLeadMedia(record);
  const kind =
    lead?.kind === "image"
      ? "Library image"
      : lead?.kind === "library-video"
        ? "Library video"
        : lead?.kind === "embed"
          ? "Embedded video"
          : "Linked video";
  const hasSource =
    lead && (lead.kind === "image" || lead.kind === "library-video" ? !!lead.data.assetId : !!lead.data.url.trim());
  const title = !hasSource
    ? lead?.kind === "image"
      ? "No image selected"
      : "No video selected"
    : lead?.kind === "image"
      ? image?.name || "Image selected"
      : lead
        ? lead.data.title.trim() || lead.data.caption?.trim() || "Video selected"
        : "";
  const state = lead ? `${kind} · ${title}` : record.leadMedia == null ? "No lead media" : "Lead media needs review";
  const alt = text(storedData.alt).trim();
  const altState =
    storedData.altDecorative === true
      ? "Decorative image, no alt text"
      : !alt
        ? NO_ALT
        : libraryAlt && alt === libraryAlt
          ? "Alt text from the library"
          : "Alt text for this post";
  const placement = isLeadImagePlacement(storedData.placement) ? storedData.placement : undefined;
  const source = leadCropSource(placement, image);
  const cropState =
    source === "fit"
      ? "Whole image on a background"
      : source === "custom"
        ? "Custom crop for this post"
        : "Crop from the library focal point";
  return { state, altState, cropState };
}

/** The crop dialog edits a copy of the lead; Apply writes it in one change, Cancel asks before discarding. */
function useCropDraft(
  stored: Record<string, unknown> | null,
  /** The library image; null while it is loading or could not be read. */
  library: MediaAssetSummary | null,
  /** Null while the library asset is loading or could not be read. */
  libraryAlt: string | null,
  onChange: ((value: unknown) => void) | undefined,
  opener: RefObject<HTMLButtonElement>,
  onDirtyChange: ((dirty: boolean) => void) | undefined,
) {
  const [cropOpen, setCropOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [baseline, setBaseline] = useState<Record<string, unknown> | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const storedData = object(stored?.data) ? stored.data : {};
  const freshDraft = () => {
    const data = { ...storedData };
    // Each post starts from the library alt text unless this post has its own or is decorative.
    if (!text(data.alt).trim() && data.altDecorative !== true && libraryAlt) data.alt = libraryAlt;
    return { ...stored, data };
  };
  // The dialog opens on the crop; a validation link opens it on the field it is about.
  const [focusField, setFocusField] = useState<"crop" | "alt">("crop");
  const openCrop = (focus: "crop" | "alt" = "crop") => {
    setFocusField(focus);
    const next = freshDraft();
    setDraft(next);
    setBaseline(next);
    setConfirmDiscard(false);
    setCropOpen(true);
  };
  const closeCrop = () => {
    setCropOpen(false);
    setDraft(null);
    setBaseline(null);
    setConfirmDiscard(false);
    opener.current?.focus();
  };
  const dirty = cropOpen && !same(draft, baseline);
  // Unapplied crop edits are unsaved work: the workspace holds Save and warns before leaving.
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current === dirty) return;
    reported.current = dirty;
    reportDirty.current?.(dirty);
  }, [dirty]);
  useEffect(
    () => () => {
      if (reported.current) reportDirty.current?.(false);
    },
    [],
  );
  const cancelCrop = () => {
    if (dirty) setConfirmDiscard(true);
    else closeCrop();
    return !dirty;
  };
  const apply = () => {
    if (!cropOpen || !draft) return;
    if (!same(draft, stored)) onChange?.(draft);
    closeCrop();
  };
  // Reset waits for the library image: until it is read, neither its alt text nor its focal point
  // is known, and guessing would overwrite this post's own values.
  const canReset = !!library && libraryAlt !== null;
  const resetToLibrary = () => {
    if (!draft || !library || libraryAlt === null) return;
    const data = { ...(object(draft.data) ? draft.data : {}) };
    const placement = libraryPlacement(library);
    if (placement) data.placement = placement;
    else delete data.placement;
    delete data.altDecorative;
    data.alt = libraryAlt;
    setDraft({ ...draft, data });
  };
  return {
    cropOpen,
    setCropOpen,
    draft,
    setDraft,
    confirmDiscard,
    setConfirmDiscard,
    openCrop,
    focusField,
    closeCrop,
    cancelCrop,
    apply,
    resetToLibrary,
    canReset,
  };
}

function LeadSummaryRow({
  image,
  icon,
  headingId,
  stateId,
  state,
  facts,
}: {
  image: Parameters<typeof mediaImageSources>[0] | null | undefined;
  icon: "image" | "video";
  headingId: string;
  stateId: string;
  state: string;
  facts: [alt: string, crop: string] | null;
}) {
  return (
    <div className="post-lead-media-summary__row">
      <span className="editor-image-role-preview" aria-hidden="true">
        {image ? (
          <img {...mediaImageSources(image, 120)} alt="" loading="lazy" decoding="async" />
        ) : (
          <Icon name={icon} />
        )}
      </span>
      <span className="post-lead-media-summary__text">
        <strong id={headingId}>Lead media</strong>
        <small id={stateId} title={state}>
          {state}
        </small>
        {facts ? (
          <span className="post-lead-media-summary__facts">
            {facts.map((fact) => (
              <span key={fact} data-tone={fact === NO_ALT ? "warning" : undefined}>
                <Icon name={fact === NO_ALT ? "info" : "check"} />
                {fact}
              </span>
            ))}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function LeadCropDialog({
  crop,
  record,
  fieldId,
  onChange,
  children,
}: {
  crop: ReturnType<typeof useCropDraft>;
  record: Record<string, unknown>;
  fieldId?: string;
  onChange?: (value: unknown) => void;
  children: (editor: LeadEditorRender) => ReactNode;
}) {
  return (
    <ComponentEditorDialog
      open={crop.cropOpen}
      onClose={crop.cancelCrop}
      title="Crop and alt text for this post"
      focusTargetId={fieldId ? `${fieldId}-${crop.focusField}` : undefined}
      className="post-lead-dialog post-lead-dialog--crop"
      footerNote={null}
      closeLabel="Cancel"
      closeDisabled={crop.confirmDiscard}
      footerActions={
        crop.confirmDiscard ? (
          <UnsavedChangesPrompt
            question="Discard your crop and alt text changes for this post?"
            onKeep={() => crop.setConfirmDiscard(false)}
            onDiscard={crop.closeCrop}
          />
        ) : (
          <>
            <Button
              variant="ghost"
              className="post-lead-dialog__reset"
              disabled={!crop.canReset}
              title={crop.canReset ? undefined : "Available once the library image loads"}
              onClick={crop.resetToLibrary}
              aria-label="Reset to library"
            >
              {/* One inline label: the button's flex gap would otherwise double the space. */}
              <span>
                Reset<span className="post-lead-dialog__reset-more"> to library</span>
              </span>
            </Button>
            <Button variant="primary" onClick={crop.apply}>
              Apply
            </Button>
          </>
        )
      }
    >
      {children({
        part: "image-details",
        record: crop.draft ? { ...record, leadMedia: crop.draft } : record,
        onChange: (value) => {
          if (crop.cropOpen && object(value)) crop.setDraft(value);
          else onChange?.(value);
        },
        imagePicker: { open: false, onOpenChange: () => {} },
      })}
    </ComponentEditorDialog>
  );
}

/**
 * The post sidebar shows a short lead-media summary (#1490, F-36): the thumbnail, where the alt
 * text and crop come from, Change, and "Crop and alt text…", which edits this post's crop, alt text
 * and caption in a wide dialog and applies them in one change.
 */
export function PostLeadMediaInspector({
  record,
  loadMedia,
  mediaPickerUnavailable,
  error,
  onRemove,
  onChange,
  fieldId,
  onDirtyChange,
  children,
}: {
  record: Record<string, unknown>;
  loadMedia?: MediaChooserLoader;
  mediaPickerUnavailable?: boolean;
  error?: string;
  /** Present only while the lead can be edited. */
  onRemove?: () => void;
  onChange?: (value: unknown) => void;
  /** The editor's field id: each dialog opens on its first field (type choice, alt text). */
  fieldId?: string;
  /** Reports unapplied crop and alt text edits as unsaved media work. */
  onDirtyChange?: (dirty: boolean) => void;
  children: (editor: LeadEditorRender) => ReactNode;
}) {
  const lead = readPostLeadMedia(record);
  const stored = editableLead(record);
  const storedData = object(stored?.data) ? stored.data : {};
  const imageId = lead?.kind === "image" ? lead.data.assetId : (lead?.posterAssetId ?? "");
  const image = useResolvedMediaAsset(imageId, loadMedia);
  const editable = !!onRemove && !!onChange;
  const stateId = useId();
  const headingId = useId();
  const changeButton = useRef<HTMLButtonElement>(null);
  const cropButton = useRef<HTMLButtonElement>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Choosing an image or a library video from the empty state finishes in one action and returns
  // to the sidebar. The chooser opens after the dialog so the dialog's own focus step does not take
  // the search field.
  const [pickFlow, setPickFlow] = useState<"none" | "requested" | "open">("none");
  const libraryAlt = lead?.kind !== "image" ? "" : image ? text(image.altText).trim() : null;
  const hasImage = stored?.kind === "image" && !!text(storedData.assetId);
  const hasLibraryMedia = (stored?.kind === "image" || stored?.kind === "library-video") && !!text(storedData.assetId);
  const crop = useCropDraft(
    stored,
    lead?.kind === "image" ? image : null,
    libraryAlt,
    onChange,
    cropButton,
    onDirtyChange,
  );
  const { cropOpen, openCrop, closeCrop, cancelCrop } = crop;

  const closeSource = () => {
    setPickFlow("none");
    setPickerOpen(false);
    setSourceOpen(false);
    changeButton.current?.focus();
  };
  const openSource = (pick: boolean) => {
    setPickFlow(pick ? "requested" : "none");
    setSourceOpen(true);
  };

  // A validation link that targets a control in a closed dialog opens that dialog first.
  const section = useRef<HTMLElement>(null);
  const reveal = useRef<(event: Event) => void>(() => {});
  reveal.current = (event) => {
    const crop = event.target instanceof Element && event.target.classList.contains("post-lead-dialog--crop");
    flushSync(() => (crop ? openCrop("alt") : openSource(false)));
  };
  useEffect(() => {
    const element = section.current;
    const listener = (event: Event) => reveal.current(event);
    element?.addEventListener(REVEAL_EVENT, listener);
    return () => element?.removeEventListener(REVEAL_EVENT, listener);
  }, []);
  useHistoryLayer("lead-media", sourceOpen, () => {
    closeSource();
    return true;
  });
  useHistoryLayer("lead-media-crop", cropOpen, cancelCrop);

  const { setCropOpen } = crop;
  useEffect(() => {
    if (!editable) {
      setPickerOpen(false);
      setCropOpen(false);
    }
  }, [editable, setCropOpen]);
  useEffect(() => {
    if (!sourceOpen) return;
    if (pickFlow === "requested") {
      setPickerOpen(true);
      setPickFlow("open");
    } else if (pickFlow === "open" && hasLibraryMedia) closeSource();
    else if (pickFlow === "open" && !pickerOpen) {
      // A canceled picker leaves the dialog on its type choice, so a video can be chosen instead.
      setPickFlow("none");
      section.current?.querySelector<HTMLElement>(".post-lead-dialog--source select")?.focus();
    }
  }, [hasLibraryMedia, pickFlow, pickerOpen, sourceOpen]);
  // A lead that stops being an image (Change, Remove, undo) has no crop to edit.
  useEffect(() => {
    if (cropOpen && !hasImage) closeCrop();
    // closeCrop changes every render; the effect runs only when the image goes away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cropOpen, hasImage]);

  const { state, altState, cropState } = describeLead(record, storedData, image, libraryAlt ?? "");
  const canPick = !!loadMedia && !mediaPickerUnavailable;
  const empty = !lead && record.leadMedia == null;

  return (
    <section
      ref={section}
      className="post-lead-media-summary"
      data-lead-media-summary=""
      aria-labelledby={headingId}
      aria-describedby={stateId}
    >
      <LeadSummaryRow
        image={image}
        icon={lead && lead.kind !== "image" ? "video" : "image"}
        headingId={headingId}
        stateId={stateId}
        state={state}
        facts={hasImage ? [altState, cropState] : null}
      />
      {error ? <p className="error-text post-lead-media-summary__error">{error}</p> : null}
      <div className="post-lead-media-summary__actions">
        <Button
          ref={changeButton}
          size="compact"
          aria-describedby={stateId}
          onClick={() => openSource(editable && empty && canPick)}
        >
          {!editable ? "View lead media" : empty ? "Choose lead media" : "Change"}
        </Button>
        {editable && hasImage ? (
          <Button ref={cropButton} size="compact" onClick={() => openCrop()}>
            Crop and alt text…
          </Button>
        ) : null}
        {editable && (lead || record.leadMedia != null) ? (
          <ActionControl
            action="remove-item"
            label="Remove"
            accessibleName="Remove lead media"
            onClick={() => {
              onRemove?.();
              closeSource();
            }}
          />
        ) : null}
      </div>
      <ComponentEditorDialog
        open={sourceOpen}
        onClose={closeSource}
        title="Lead media"
        focusTargetId={fieldId}
        className="post-lead-dialog post-lead-dialog--source"
        footerNote={editable ? undefined : null}
      >
        {children({
          // A locked post shows every saved detail, disabled, so alt text and crop stay inspectable.
          part: editable ? "source" : "all",
          record,
          onChange: (value) => onChange?.(value),
          imagePicker: { open: pickerOpen, onOpenChange: setPickerOpen },
        })}
      </ComponentEditorDialog>
      {editable ? (
        <LeadCropDialog crop={crop} record={record} fieldId={fieldId} onChange={onChange}>
          {children}
        </LeadCropDialog>
      ) : null}
    </section>
  );
}
