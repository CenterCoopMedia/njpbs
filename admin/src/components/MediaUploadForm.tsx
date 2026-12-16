import { InfoTooltip } from "./ui/InfoTooltip";
import { MediaUploadTagInput } from "./media/MediaTagInput";
import { uploadMediaTagsText } from "../lib/media-tags";
import { Link } from "react-router";
import { mediaRecycleBinPath } from "../lib/routes";
import { useId } from "react";
import { AUDIO_UPLOAD_MIME_TYPE, MAX_MEDIA_UPLOAD_BATCH_FILES } from "../lib/media-upload";
import { universalUploadAccept } from "../lib/upload-destination";
import {
  queueStatusLabel,
  queueStatusTone,
  SCOPED_UPLOAD_ACCEPT,
  uploadHeading,
  useMediaUploadQueue,
  type MediaUploadQueueOptions,
} from "./media/useMediaUploadQueue";
import {
  AsyncActionButton,
  Button,
  InlineMessage,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  TextInput,
} from "./ui/Primitives";

export function MediaUploadForm(
  props: MediaUploadQueueOptions & {
    onCancel: () => void;
    heading?: string;
    canOpenRecycleBin?: boolean;
    librarySearch?: string;
    autoFocusFileInput?: boolean;
  },
) {
  const {
    onCancel,
    heading,
    canOpenRecycleBin = false,
    librarySearch,
    autoFocusFileInput = true,
    defaultCategory,
    categories,
    canUploadCategory,
  } = props;
  const {
    acceptsFiles,
    activeFileNumber,
    addFiles,
    batchDescription,
    batchLicense,
    batchMetadataRequested,
    batchTitle,
    busy,
    canEditCurrent,
    completeBatch,
    completedQueue,
    continueBatch,
    current,
    currentIndex,
    currentIsAudio,
    currentIsDocument,
    dirty,
    discard,
    draggingFiles,
    failed,
    intakeErrors,
    items,
    nextPendingIndex,
    owner,
    pending,
    pendingIncoming,
    previewUrl,
    realItems,
    removeCurrent,
    resolvedUploadScope,
    setBatchDescription,
    setBatchMetadataRequested,
    setBatchTitle,
    setCurrentIndex,
    setDraggingFiles,
    setItems,
    stop,
    submit,
    succeeded,
    takeFiles,
    updateBatchLicense,
    updateCurrent,
    uploadAllFiles,
    uploading,
    uploadingBatch,
  } = useMediaUploadQueue(props);
  const resolvedHeading = heading ?? uploadHeading(resolvedUploadScope);
  const headingId = useId();
  const queueStatusId = useId();
  const batchLicenseInputId = useId();
  const batchLicenseHintId = useId();
  const currentLicenseInputId = useId();
  const currentLicenseHintId = useId();

  return (
    <Panel className="media-upload-panel" aria-labelledby={headingId}>
      <div className="media-upload-heading">
        <div>
          <div className="editor-field-label-row">
            <h3 id={headingId}>{resolvedHeading}</h3>
            <InfoTooltip
              label={resolvedHeading}
              content={`Add up to ${MAX_MEDIA_UPLOAD_BATCH_FILES} files. Edit details when needed, then upload one file or the whole batch.`}
            />
          </div>
        </div>
        {realItems.length > 0 ? (
          <span aria-live="polite" id={queueStatusId}>
            {succeeded.length} of {realItems.length} uploaded
          </span>
        ) : null}
      </div>

      <label
        className="media-upload-file"
        data-dragging={draggingFiles || undefined}
        data-disabled={!acceptsFiles || undefined}
        onDragOver={(event) => {
          if (!acceptsFiles || (event.dataTransfer.types && !event.dataTransfer.types.includes("Files"))) {
            return;
          }
          event.preventDefault();
          setDraggingFiles(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDraggingFiles(false);
          }
        }}
        onDrop={(event) => {
          if (event.dataTransfer.types && !event.dataTransfer.types.includes("Files")) {
            return;
          }
          event.preventDefault();
          setDraggingFiles(false);
          if (acceptsFiles) takeFiles(event.dataTransfer.files);
        }}
      >
        {realItems.length > 0 ? "Add files" : "Files"} (25 MB maximum each)
        <span className="field-hint">
          Drop files here or use the file picker.
          {currentIsAudio ? " WAV: PCM mono or stereo, 44.1 or 48 kHz, 16 or 24 bit, up to 10 MiB." : ""}
        </span>
        <input
          autoFocus={autoFocusFileInput && !busy && !current?.error}
          className="field-control"
          type="file"
          multiple
          accept={
            resolvedUploadScope === "library" ? universalUploadAccept() : SCOPED_UPLOAD_ACCEPT[resolvedUploadScope]
          }
          aria-describedby={realItems.length > 0 ? queueStatusId : undefined}
          disabled={!acceptsFiles}
          onChange={(event) => {
            takeFiles(event.target.files);
            event.target.value = "";
          }}
        />
      </label>

      {current &&
      (current.assignedCategories.length === 0 ||
        current.assignedCategories.length > 8 ||
        current.assignedCategories.some(
          (id) => !categories.some((category) => category.id === id && category.active),
        )) ? (
        <InlineMessage tone="warning" title="Category choices need review">
          The authorized primary category will be kept. Inactive or excess extra categories will be omitted; you can
          still upload.
        </InlineMessage>
      ) : null}
      <fieldset className="media-upload-batch-license" disabled={busy}>
        <legend>Batch assignment</legend>
        <p>Used for files without their own title or description.</p>
        <label>
          Batch title default
          <TextInput maxLength={180} value={batchTitle} onChange={(event) => setBatchTitle(event.target.value)} />
        </label>
        <label>
          Batch description default
          <Textarea
            maxLength={2_000}
            rows={2}
            value={batchDescription}
            onChange={(event) => setBatchDescription(event.target.value)}
          />
        </label>
        <label className="media-upload-processing">
          <input
            type="checkbox"
            checked={batchMetadataRequested}
            onChange={(event) => {
              const checked = event.target.checked;
              setBatchMetadataRequested(checked);
              setItems((existing) =>
                existing.map((item) =>
                  !item.metadataRequestOverridden && item.status !== "uploading" && item.status !== "succeeded"
                    ? { ...item, metadataUpdateRequested: checked }
                    : item,
                ),
              );
            }}
          />{" "}
          Request metadata update for the batch
        </label>
      </fieldset>
      <div className="media-upload-batch-license">
        <div className="editor-field-label-row">
          <label htmlFor={batchLicenseInputId}>Batch license default</label>
          <InfoTooltip
            label="Batch license default"
            content="Applies to new files and queued files that do not have a custom license."
          />
        </div>
        <TextInput
          id={batchLicenseInputId}
          value={batchLicense}
          maxLength={120}
          aria-describedby={batchLicenseHintId}
          disabled={busy}
          onChange={(event) => updateBatchLicense(event.target.value)}
        />
        <span className="sr-only" id={batchLicenseHintId}>
          Applies to new files and queued files that do not have a custom license.
        </span>
      </div>

      {intakeErrors.length > 0 ? (
        <InlineMessage tone="error" title="Some files were not added">
          <ul className="media-upload-intake-errors">
            {intakeErrors.map((error, index) => (
              <li key={`${error.fileName}-${index}`}>
                <strong>{error.fileName}</strong>: <span>{error.message}</span>
              </li>
            ))}
          </ul>
        </InlineMessage>
      ) : null}

      {pendingIncoming.length > 0 ? (
        <p role="status">
          {pendingIncoming.length} {pendingIncoming.length === 1 ? "file is" : "files are"} waiting for the current
          upload to finish.
        </p>
      ) : null}

      {realItems.length > 0 ? (
        <div className="media-upload-batch" aria-label="Upload batch">
          <div className="media-upload-progress">
            <progress aria-label="Batch progress" max={realItems.length} value={succeeded.length + failed.length} />
            <span>
              {pending.length} pending, {failed.length} failed
            </span>
          </div>
          <ol className="media-upload-queue">
            {items.map((item, index) =>
              item.file ? (
                <li key={item.id} data-status={item.status}>
                  <Button
                    className="media-upload-queue-item"
                    variant="ghost"
                    aria-current={index === currentIndex ? "step" : undefined}
                    disabled={busy}
                    onClick={() => setCurrentIndex(index)}
                  >
                    <span>
                      {index + 1}. {item.file.name}
                    </span>
                    <StatusBadge tone={queueStatusTone(item.status)}>{queueStatusLabel(item.status)}</StatusBadge>
                  </Button>
                </li>
              ) : null,
            )}
          </ol>
        </div>
      ) : null}

      <form aria-busy={busy} onSubmit={submit}>
        {current?.file ? (
          <div className="media-upload-current" aria-live="polite">
            <div>
              <span className="eyebrow">
                File {activeFileNumber} of {realItems.length}
              </span>
              <strong>{current.file.name}</strong>
              <span>{queueStatusLabel(current.status)}</span>
            </div>
            {previewUrl ? (
              <img src={previewUrl} alt="" />
            ) : (
              <span className="media-upload-preview-placeholder" aria-hidden="true">
                {current.file.type === "application/pdf" ? "PDF" : currentIsAudio ? "WAV" : "File"}
              </span>
            )}
          </div>
        ) : (
          <p className="field-hint">Choose one or more files to begin.</p>
        )}

        <div className="media-upload-fields">
          <label>
            Name
            <TextInput
              value={current?.name ?? ""}
              maxLength={180}
              placeholder={batchTitle || "Uses the filename when empty"}
              disabled={!canEditCurrent}
              onChange={(event) => updateCurrent({ name: event.target.value, error: null })}
            />
          </label>
          <label>
            Category
            <Select
              aria-label="Category"
              aria-describedby={`${headingId}-category-description`}
              value={current?.category ?? defaultCategory}
              required
              disabled={!canEditCurrent}
              onChange={(event) => {
                const nextCategory = event.target.value;
                const assignedCategories = current?.assignedCategories ?? [];
                updateCurrent({
                  category: nextCategory,
                  assignedCategories: assignedCategories.includes(nextCategory)
                    ? [nextCategory, ...assignedCategories.filter((id) => id !== nextCategory)]
                    : [nextCategory, ...assignedCategories].slice(0, 8),
                  error: null,
                });
              }}
            >
              {categories
                .filter((candidate) => candidate.active && candidate.canUpload && canUploadCategory(candidate.id))
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.label}
                    {candidate.description ? ` — ${candidate.description}` : ""}
                  </option>
                ))}
            </Select>
            <small id={`${headingId}-category-description`}>
              {categories.find((candidate) => candidate.id === (current?.category ?? defaultCategory))?.description}
            </small>
          </label>
          {categories.filter((candidate) => candidate.active).length > 1 ? (
            <fieldset className="media-category-assignments" aria-label="Category assignments">
              <legend>
                Category assignments{" "}
                <InfoTooltip
                  label="Category assignments"
                  content="The primary category is required. Additional categories improve discovery."
                />
              </legend>
              <div>
                {categories
                  .filter((candidate) => candidate.active)
                  .map((candidate) => {
                    const primary = candidate.id === current?.category;
                    const checked = current?.assignedCategories.includes(candidate.id) ?? false;
                    return (
                      <label key={candidate.id}>
                        <input
                          type="checkbox"
                          aria-label={`${candidate.label}${primary ? " (primary)" : ""}`}
                          aria-describedby={
                            candidate.description ? `${headingId}-${candidate.id}-description` : undefined
                          }
                          checked={checked}
                          disabled={!canEditCurrent || primary}
                          onChange={() => {
                            const assignments = current?.assignedCategories ?? [];
                            if (assignments.includes(candidate.id)) {
                              updateCurrent({
                                assignedCategories: assignments.filter((id) => id !== candidate.id),
                                error: null,
                              });
                              return;
                            }
                            if (assignments.length >= 8) {
                              updateCurrent({
                                error: "Choose no more than eight categories.",
                              });
                              return;
                            }
                            updateCurrent({
                              assignedCategories: [...assignments, candidate.id],
                              error: null,
                            });
                          }}
                        />
                        <span>
                          {candidate.label}
                          {primary ? " (primary)" : ""}
                          {candidate.description ? (
                            <small id={`${headingId}-${candidate.id}-description`}>{candidate.description}</small>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
              </div>
            </fieldset>
          ) : null}
          {current?.file ? (
            <div className="media-upload-license-field">
              <label htmlFor={currentLicenseInputId}>License</label>
              <TextInput
                id={currentLicenseInputId}
                value={current.license}
                maxLength={120}
                aria-describedby={currentLicenseHintId}
                disabled={!canEditCurrent}
                onChange={(event) =>
                  updateCurrent({
                    license: event.target.value,
                    licenseOverridden: true,
                    error: null,
                  })
                }
              />
              <span className="field-hint" id={currentLicenseHintId}>
                {current.licenseOverridden
                  ? "Custom license for this file. Later batch-default changes will not replace it."
                  : batchLicense.trim()
                    ? "Using the batch license default. Edit this value to customize this file."
                    : "No batch license is set. Enter the license for this file."}
              </span>
              {current.license.trim() ? null : (
                <InlineMessage tone="warning" title="No license entered">
                  {currentIsAudio
                    ? "You can upload without a license. Enter it here if known so the rights are on record."
                    : "You can upload this file without a license. Add the license later in the media library so the rights are on record."}
                </InlineMessage>
              )}
            </div>
          ) : null}
          <label>
            Credit
            <TextInput
              value={current?.credit ?? ""}
              maxLength={300}
              disabled={!canEditCurrent}
              onChange={(event) => updateCurrent({ credit: event.target.value, error: null })}
            />
          </label>
          {currentIsAudio || currentIsDocument ? (
            <label>
              Tags
              <TextInput
                value={current ? uploadMediaTagsText(current.tags) : ""}
                placeholder="studio, control room"
                disabled={!canEditCurrent}
                onChange={(event) => updateCurrent({ tags: { committed: "", draft: event.target.value }, error: null })}
              />
            </label>
          ) : (
            <MediaUploadTagInput
              key={current?.id}
              surface="images"
              value={current?.tags}
              disabled={!canEditCurrent}
              onUpdate={(patch) => updateCurrent((item) => ({ tags: { ...item.tags, ...patch }, error: null }))}
            />
          )}
          {currentIsAudio || currentIsDocument ? null : (
            <label>
              Alt-text suggestion
              <TextInput
                value={current?.altText ?? ""}
                maxLength={500}
                disabled={!canEditCurrent}
                onChange={(event) => updateCurrent({ altText: event.target.value, error: null })}
              />
            </label>
          )}
        </div>
        {currentIsAudio || currentIsDocument ? null : (
          <div>
            <div className="editor-field-label-row">
              <label className="media-upload-processing">
                <input
                  checked={current?.optimizeToWebp ?? true}
                  disabled={!canEditCurrent}
                  onChange={(event) => updateCurrent({ optimizeToWebp: event.target.checked })}
                  type="checkbox"
                />
                Optimize JPEG and PNG files and convert them to WebP
              </label>
              <InfoTooltip
                label="Image optimization"
                content="On by default. Turn this off to keep the original JPEG or PNG file. Other file types stay unchanged."
              />
            </div>
          </div>
        )}
        <label>
          Description
          <Textarea
            value={current?.description ?? ""}
            placeholder={batchDescription || undefined}
            maxLength={2_000}
            rows={2}
            disabled={!canEditCurrent}
            onChange={(event) => updateCurrent({ description: event.target.value, error: null })}
          />
        </label>
        <label className="media-upload-processing">
          <input
            type="checkbox"
            disabled={!canEditCurrent}
            checked={current?.metadataUpdateRequested ?? false}
            onChange={(event) =>
              updateCurrent({ metadataUpdateRequested: event.target.checked, metadataRequestOverridden: true })
            }
          />{" "}
          Request metadata update
        </label>
        <small>
          Records a request for tags, description and alt text where supported. Person-edited values must be kept.
        </small>
        {current?.error ? (
          <InlineMessage tone="error" title="Media was not uploaded">
            {current.error}
            {current.duplicateAssetId ? (
              <p>
                {canOpenRecycleBin
                  ? "The matching image may be in the Recycle bin. Restore it from the Media library's Recycle bin."
                  : "The matching image may be in the Recycle bin. Ask a media manager to restore it."}{" "}
                {canOpenRecycleBin && librarySearch !== undefined ? (
                  <Link to={mediaRecycleBinPath({ show: "images", asset: current.duplicateAssetId })}>
                    Find it in the Recycle bin
                  </Link>
                ) : null}
              </p>
            ) : null}
          </InlineMessage>
        ) : null}
        {succeeded.length > 0 && (pending.length > 0 || failed.length > 0) ? (
          <InlineMessage tone="success" title="Uploaded files are safe">
            {succeeded.length} completed {succeeded.length === 1 ? "asset is" : "assets are"} already in the library.
            Closing or stopping this batch will not remove {succeeded.length === 1 ? "it" : "them"}.
          </InlineMessage>
        ) : null}

        <div className="media-upload-step-actions">
          <Button
            disabled={busy || currentIndex <= 0}
            onClick={() => setCurrentIndex((index) => Math.max(0, index - 1))}
          >
            Previous file
          </Button>
          <Button
            disabled={busy || currentIndex >= items.length - 1}
            onClick={() => setCurrentIndex((index) => Math.min(items.length - 1, index + 1))}
          >
            Next file
          </Button>
        </div>
        {realItems.length > 1 ? (
          <p className="field-hint">
            Upload all files uses their current details. Staff with media management access can add or change details
            later.
          </p>
        ) : null}
        <div className="media-form-actions">
          {uploadingBatch || pending.length > 1 ? (
            <AsyncActionButton
              disabled={pending.length < 2}
              label="Upload all files"
              onClick={() => void uploadAllFiles()}
              pending={uploadingBatch}
              pendingLabel="Uploading batch…"
              type="button"
              variant="primary"
            />
          ) : null}
          {!uploadingBatch && current?.status !== "succeeded" ? (
            <AsyncActionButton
              disabled={!current?.file}
              label={current?.status === "failed" ? "Retry upload" : realItems.length <= 1 ? "Upload" : "Upload file"}
              pending={uploading}
              pendingLabel="Uploading…"
              type="submit"
              variant={realItems.length > 1 ? "secondary" : "primary"}
            />
          ) : null}
          {current?.status === "failed" && nextPendingIndex >= 0 ? (
            <Button onClick={continueBatch}>Continue with remaining files</Button>
          ) : null}
          {current?.status === "failed" && nextPendingIndex < 0 ? (
            <Button onClick={() => completeBatch(items)}>Finish batch</Button>
          ) : null}
          {current && current.status !== "succeeded" && current.status !== "uploading" && current.file ? (
            <Button variant="ghost" onClick={removeCurrent}>
              Remove file
            </Button>
          ) : null}
          <Button
            type="button"
            onClick={() => {
              if (!busy) {
                onCancel();
                return;
              }
              stop();
            }}
          >
            {uploadingBatch ? "Stop batch" : uploading ? "Stop upload" : "Cancel"}
          </Button>
        </div>
      </form>
      {uploading && current?.file ? (
        <p role="status" aria-label="Media upload progress" aria-live="polite">
          {current.file.name} is uploading. Other files are waiting.
        </p>
      ) : null}
    </Panel>
  );
}
