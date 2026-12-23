import { InfoTooltip } from "./ui/InfoTooltip";
import { mediaDisplayUrl, mediaImageSources } from "../lib/media-image";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMediaCategories } from "../lib/use-media-categories";
import { AsyncActionButton, Button, InlineMessage, TextInput } from "./ui/Primitives";
import {
  AUTHOR_PHOTO_ACCEPT,
  AUTHOR_PHOTO_BASIS_LABELS,
  AUTHOR_PHOTO_MIN_DIMENSION,
  authorPhotoMegabytes,
  authorPhotoRightsBasisForLicense,
  checkAuthorPhotoFile,
} from "../lib/author-photo";
import { FocalPointControl } from "./FocalPointControl";
import { AUTHOR_PROFILE_LIMITS, photoFormValueFromAsset, type AuthorPhotoFormValue } from "../lib/author-profile-form";
import {
  AUTHOR_PHOTO_RIGHTS_BASES,
  checkAuthorPhotoAsset,
  missingAuthorPhotoDetail,
  type AuthorPhotoRightsBasis,
} from "../../../packages/content-core/src/author-profiles";
import type { MediaAssetSummary, MediaCategoryDefinition } from "../lib/functions";
import { MediaChooserDialog, type MediaChooserLoader } from "./media/MediaChooserDialog";
import { AUTHOR_PROFILE_RELEASE_COPY, authorPhotoActionCopy } from "../lib/author-profile-release";

// The photograph half of an author profile: choose a file, place the square crop,
// and save.
//
// Three decisions shape this surface.
//
// The rights choice and the credit are optional details. They never hold back an
// upload or a save. The profile shows a reminder until they are filled in, and
// the person can add or correct them on the saved photo at any time.
//
// New bytes make a new immutable asset. Choosing an existing image, or uploading
// bytes the library already owns, reuses that asset instead of duplicating or
// replacing its binary. Removal withdraws the use rather than deleting the file,
// which is what keeps the tombstone fence meaningful.
//
// And the crop never re-encodes. Placing the focus stores two numbers and draws
// the same immutable library asset at every avatar size.

export interface AuthorPhotoFieldProps {
  value: AuthorPhotoFormValue | null;
  onChange: (value: AuthorPhotoFormValue | null) => void;
  /** Sends one file to the media library. Supplied by the route that has a token. */
  onUpload: (
    file: File,
    options: { rightsBasis: AuthorPhotoRightsBasis | null; credit: string },
  ) => Promise<MediaAssetSummary>;
  /**
   * Completes the profile attachment after the file reaches the media library.
   * When omitted, the caller keeps the ordinary two-step form behavior.
   */
  onUploaded?: (value: AuthorPhotoFormValue) => Promise<void>;
  /** Lists profile-photo assets the signed-in caller may attach. */
  loadMedia?: MediaChooserLoader;
  mediaCategories?: readonly MediaCategoryDefinition[];
  disabled?: boolean;
  /**
   * True while a save or lifecycle response will replace the profile form, or
   * a save conflict is open. An upload that finishes then is held and added
   * afterward, because the response would otherwise replace it and a conflict
   * must be settled before anything else is saved.
   */
  locked?: boolean;
  /** Called with true while a photo uploads or a finished photo waits for the save to end. */
  onHeldChange?: (held: boolean) => void;
  idPrefix: string;
  error?: string;
  /** Whose photograph this is, so the copy reads right on the admin surface. */
  subject: "self" | "other";
  subjectName?: string;
  /** Whether the stored profile has a published CMS snapshot. */
  profileIsPublished?: boolean;
}

/** The optional rights choice. A photo can be used and saved without it. */
function PhotoRightsChoice({
  value,
  onChange,
  name,
  disabled,
}: {
  value: AuthorPhotoRightsBasis | null;
  onChange: (value: AuthorPhotoRightsBasis) => void;
  name: string;
  disabled: boolean;
}) {
  return (
    <fieldset className="author-photo-rights" disabled={disabled}>
      <legend>How may NJ PBS use this photo? (optional)</legend>
      {AUTHOR_PHOTO_RIGHTS_BASES.map((option) => (
        <div className="author-photo-rights-option" key={option}>
          <input
            checked={value === option}
            id={`${name}-${option}`}
            name={name}
            onChange={() => onChange(option)}
            type="radio"
            value={option}
          />
          <div className="editor-field-label-row">
            <label htmlFor={`${name}-${option}`}>{AUTHOR_PHOTO_BASIS_LABELS[option].label}</label>
            <InfoTooltip
              label={AUTHOR_PHOTO_BASIS_LABELS[option].label}
              content={AUTHOR_PHOTO_BASIS_LABELS[option].description}
            />
          </div>
        </div>
      ))}
    </fieldset>
  );
}

const PHOTO_DETAIL_REMINDERS = {
  rights: "The photo rights are not filled in. You can add them at any time.",
  credit: "The photographer's credit is not filled in. You can add it at any time.",
} as const;

function describeSize(value: AuthorPhotoFormValue): string | null {
  if (!value.width || !value.height) return null;
  return `${value.width} by ${value.height} pixels`;
}

const ARCHIVED_PHOTO_MESSAGE =
  "This profile is archived, so the photo was not added. It is in the media library. Restore the profile, then choose it again.";

export function AuthorPhotoField({
  value,
  onChange,
  onUpload,
  onUploaded,
  loadMedia,
  mediaCategories,
  disabled = false,
  locked = false,
  onHeldChange,
  idPrefix,
  error,
  subject,
  subjectName,
  profileIsPublished = false,
}: AuthorPhotoFieldProps) {
  const groupId = useId();
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<MediaAssetSummary | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { state: categoryRegistry } = useMediaCategories(pickerOpen && mediaCategories === undefined);
  const [basis, setBasis] = useState<AuthorPhotoRightsBasis | null>(null);
  const [credit, setCredit] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [choiceError, setChoiceError] = useState<string | null>(null);

  // An upload finishes after other edits and saves, so it applies the photo
  // through the latest form value and callbacks, never those of its start.
  const latest = useRef({ value, onChange, onUploaded, onHeldChange, disabled, locked });
  latest.current = { value, onChange, onUploaded, onHeldChange, disabled, locked };
  const [heldPhoto, setHeldPhoto] = useState<AuthorPhotoFormValue | null>(null);
  const [attaching, setAttaching] = useState(false);

  const applyPhoto = useCallback(async (photo: AuthorPhotoFormValue): Promise<void> => {
    const current = latest.current;
    // Reselecting the current image keeps its crop.
    const next =
      photo.assetId === current.value?.assetId
        ? { ...photo, focalX: current.value.focalX, focalY: current.value.focalY }
        : photo;
    if (current.onUploaded) await current.onUploaded(next);
    else current.onChange(next);
  }, []);

  // A held photo is added once the save or lifecycle response has arrived.
  // An archived profile cannot take it.
  useEffect(() => {
    if (!heldPhoto || locked) return;
    setHeldPhoto(null);
    if (disabled) {
      setChoiceError(ARCHIVED_PHOTO_MESSAGE);
      return;
    }
    // The chooser is closed by now, so the failure shows as a field error.
    // The photo stays pending, and leaving still asks, until it is attached.
    setAttaching(true);
    applyPhoto(heldPhoto)
      .finally(() => setAttaching(false))
      .catch((failure: unknown) => {
        setChoiceError(
          failure instanceof Error && failure.message ? failure.message : "That photo could not be used. Try again.",
        );
      });
  }, [applyPhoto, heldPhoto, locked, disabled]);

  // Leaving while a photo uploads or is held drops it, so the editor asks first.
  const pending = uploading || attaching || heldPhoto !== null;
  useEffect(() => {
    latest.current.onHeldChange?.(pending);
    if (!pending) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => {
      window.removeEventListener("beforeunload", preventUnload);
      latest.current.onHeldChange?.(false);
    };
  }, [pending]);

  const missingDetail = value ? missingAuthorPhotoDetail(value) : null;

  const id = (name: string) => `${idPrefix}-photo-${name}`;
  const who = subject === "self" ? "your" : `${subjectName ?? "this person"}'s`;

  function resetChooser(): void {
    setFile(null);
    setSelectedAsset(null);
    setPickerOpen(false);
    setBasis(null);
    setCredit("");
    setUploadError(null);
    setChoiceError(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function chooseFile(chosen: File | null): Promise<void> {
    setUploadError(null);
    setChoiceError(null);
    if (!chosen) {
      setFile(null);
      return;
    }
    const check = await checkAuthorPhotoFile(chosen);
    if (!check.ok) {
      setFile(null);
      setChoiceError(check.error);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setSelectedAsset(null);
    setBasis(null);
    setCredit("");
    setFile(chosen);
  }

  function chooseExistingAsset(asset: MediaAssetSummary): void {
    // Type, size and dimensions still block, so say so before the profile save.
    const problems = asset.kind === "image" ? checkAuthorPhotoAsset(asset, asset.id) : ["That file is not an image"];
    if (problems.length > 0) {
      // Drop any earlier pending choice so "Use photo" cannot save it instead.
      resetChooser();
      setChoiceError(`That image cannot be a profile photo. ${problems.join(". ")}. Choose another image.`);
      return;
    }
    setFile(null);
    setSelectedAsset(asset);
    setBasis(authorPhotoRightsBasisForLicense(asset.license));
    setCredit(asset.credit ?? "");
    setUploadError(null);
    setChoiceError(null);
    setPickerOpen(false);
    if (fileInput.current) fileInput.current.value = "";
  }

  // A library image keeps its recorded basis. One without a profile-photo
  // license offers the choice, like a new upload.
  const askBasis = selectedAsset === null || authorPhotoRightsBasisForLicense(selectedAsset.license) === null;
  const readyToUse = file !== null || selectedAsset !== null;

  async function usePhoto(): Promise<void> {
    if (!file && !selectedAsset) return;
    setUploading(true);
    setUploadError(null);
    try {
      const asset = file ? await onUpload(file, { rightsBasis: basis, credit }) : selectedAsset;
      if (!asset) return;
      // An upload can match a file that is already in the library. Details the
      // library records fill the ones left empty here.
      const selectedPhoto = photoFormValueFromAsset(
        asset,
        basis ?? authorPhotoRightsBasisForLicense(asset.license),
        credit.trim() || (asset.credit ?? "").trim(),
      );
      if (latest.current.locked) {
        resetChooser();
        setHeldPhoto(selectedPhoto);
        return;
      }
      if (latest.current.disabled) {
        resetChooser();
        setChoiceError(ARCHIVED_PHOTO_MESSAGE);
        return;
      }
      await applyPhoto(selectedPhoto);
      resetChooser();
    } catch (uploadFailure) {
      setUploadError(
        uploadFailure instanceof Error && uploadFailure.message
          ? uploadFailure.message
          : "That photo could not be used. Try again.",
      );
    } finally {
      setUploading(false);
    }
  }

  return (
    <section aria-labelledby={`${groupId}-heading`} className="author-photo">
      <h3 className="author-photo-heading" id={`${groupId}-heading`} aria-label="Profile photo">
        Profile photo
        <InfoTooltip
          label="Profile photo"
          content={`${AUTHOR_PROFILE_RELEASE_COPY.photoDescription(who)} Use a JPEG, PNG, WebP or AVIF image at least ${AUTHOR_PHOTO_MIN_DIMENSION} pixels on each side and under ${authorPhotoMegabytes()} MB. The photo rights and the credit are optional. Removing takes the photo off ${who} profile when you save. The file stays in the media library.`}
        />
      </h3>

      {error ? (
        <p className="field-error" id={id("error")}>
          {error}
        </p>
      ) : null}

      <div className="author-photo-editor">
        {value ? (
          <div className="author-photo-placement">
            <FocalPointControl
              disabled={disabled}
              onChange={({ x, y }) => onChange({ ...value, focalX: x, focalY: y })}
              size={value}
              src={mediaDisplayUrl(value, 288, 288)}
              value={{ x: value.focalX, y: value.focalY }}
            />
            <p className="field-hint">
              This preview shows the square crop for the public profile.
              {describeSize(value) ? ` Original: ${describeSize(value)}.` : ""}
            </p>
          </div>
        ) : (
          <div className="author-photo-empty">
            <span>No photo selected</span>
          </div>
        )}

        <div className="author-photo-chooser">
          <div className="author-profile-actions author-photo-source-actions">
            {loadMedia ? (
              <Button disabled={disabled || uploading} onClick={() => setPickerOpen(true)} variant="secondary">
                Choose from media library
              </Button>
            ) : null}
            <Button disabled={disabled || uploading} onClick={() => fileInput.current?.click()} variant="secondary">
              {file ? "Choose another file" : value ? "Replace photo" : "Upload a photo"}
            </Button>
            {value ? (
              <Button disabled={disabled} onClick={() => onChange(null)} variant="ghost">
                Remove photo
              </Button>
            ) : null}
          </div>
          <input
            accept={AUTHOR_PHOTO_ACCEPT}
            aria-describedby={id("file-hint")}
            aria-label={value ? "Replace with a different photo" : "Choose a photo"}
            className="sr-only"
            disabled={disabled || uploading}
            id={id("file")}
            onChange={(event) => void chooseFile(event.target.files?.[0] ?? null)}
            ref={fileInput}
            type="file"
          />
          <p className="sr-only" id={id("file-hint")}>
            Use a JPEG, PNG, WebP or AVIF image at least {AUTHOR_PHOTO_MIN_DIMENSION} pixels on each side and under{" "}
            {authorPhotoMegabytes()} MB. The photo rights and the credit are optional.
          </p>

          {value ? (
            <div className="author-photo-controls">
              <div className="author-profile-field">
                <div className="editor-field-label-row">
                  <label htmlFor={id("credit")}>Photo credit</label>
                  <InfoTooltip label="Photo credit" content="Optional. Stored with the photo when you add one." />
                </div>
                <p className="sr-only" id={id("credit-hint")}>
                  Optional. Stored with the photo when you add one.
                </p>
                <TextInput
                  aria-describedby={
                    [id("credit-hint"), error ? id("error") : null].filter(Boolean).join(" ") || undefined
                  }
                  disabled={disabled}
                  id={id("credit")}
                  maxLength={AUTHOR_PROFILE_LIMITS.photoCredit}
                  onChange={(event) => onChange({ ...value, credit: event.target.value })}
                  value={value.credit}
                />
              </div>

              <PhotoRightsChoice
                disabled={disabled}
                name={id("saved-basis")}
                onChange={(rightsBasis) => onChange({ ...value, rightsBasis })}
                value={value.rightsBasis}
              />
              {missingDetail ? <p className="field-hint">{PHOTO_DETAIL_REMINDERS[missingDetail]}</p> : null}
            </div>
          ) : null}

          {heldPhoto ? (
            <p className="field-hint" role="status">
              The photo is uploaded and will be added when the save finishes. Keep this profile open until then.
            </p>
          ) : null}

          {choiceError ? (
            <p className="field-error" role="alert">
              {choiceError}
            </p>
          ) : null}

          {file || selectedAsset ? (
            <>
              {selectedAsset ? (
                <div className="author-photo-preview">
                  <img
                    alt=""
                    className="author-photo-preview-image"
                    {...mediaImageSources(selectedAsset, 960)}
                    loading="lazy"
                    decoding="async"
                  />
                  <p className="field-hint">Selected from the media library: {selectedAsset.name}.</p>
                  {basis && !askBasis ? (
                    <p className="field-hint">Rights: {AUTHOR_PHOTO_BASIS_LABELS[basis].label}.</p>
                  ) : null}
                </div>
              ) : null}
              {askBasis ? (
                <PhotoRightsChoice
                  disabled={disabled || uploading}
                  name={id("basis")}
                  onChange={setBasis}
                  value={basis}
                />
              ) : null}

              {basis === "licensed-photo" ? (
                <div className="author-profile-field">
                  <label htmlFor={id("new-credit")}>Photographer's credit (optional)</label>
                  <TextInput
                    disabled={disabled || uploading}
                    id={id("new-credit")}
                    maxLength={AUTHOR_PROFILE_LIMITS.photoCredit}
                    onChange={(event) => setCredit(event.target.value)}
                    value={credit}
                  />
                </div>
              ) : null}

              {uploadError ? <InlineMessage tone="error">{uploadError}</InlineMessage> : null}

              <div className="author-profile-actions">
                <AsyncActionButton
                  disabled={disabled || !readyToUse}
                  label={
                    selectedAsset
                      ? onUploaded
                        ? "Use and save photo"
                        : "Use photo"
                      : onUploaded
                        ? "Upload and save photo"
                        : "Upload photo"
                  }
                  onClick={() => void usePhoto()}
                  pending={uploading}
                  pendingAnnouncement={
                    selectedAsset
                      ? onUploaded
                        ? "Using and saving the photo."
                        : "Using the photo."
                      : onUploaded
                        ? "Uploading and saving the photo."
                        : "Uploading the photo."
                  }
                  pendingLabel={
                    selectedAsset
                      ? onUploaded
                        ? "Using and saving…"
                        : "Using…"
                      : onUploaded
                        ? "Uploading and saving…"
                        : "Uploading…"
                  }
                  variant="secondary"
                />
                <Button disabled={uploading} onClick={resetChooser} variant="ghost">
                  Cancel this choice
                </Button>
              </div>
              <p className="field-hint">
                {authorPhotoActionCopy({
                  assetSource: selectedAsset ? "library" : "upload",
                  profileIsPublished,
                  saveMode: onUploaded ? "immediate" : "profile-save",
                  subject,
                })}
              </p>
            </>
          ) : null}
        </div>
      </div>
      {pickerOpen && loadMedia ? (
        <MediaChooserDialog
          open
          title="Choose an image"
          confirmLabel="Use this image"
          types={["image"]}
          description="For Profile photo."
          currentId={value?.assetId ?? ""}
          loadMedia={loadMedia}
          categories={mediaCategories ?? categoryRegistry.categories}
          onClose={() => setPickerOpen(false)}
          onChoose={(choice) => {
            if (choice.type !== "video") chooseExistingAsset(choice.asset);
          }}
        />
      ) : null}
    </section>
  );
}
