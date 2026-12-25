import { useEffect, useLayoutEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { LoadSavedVersion } from "../LoadSavedVersion";
import { ActionGroup, DangerZone } from "../ui/ActionGroup";
import { Inspector, InspectorSection } from "../ui/Inspector";
import type { Token } from "../ui/TokenInput";
import { MediaTagInput } from "./MediaTagInput";
import { AsyncActionButton, Button, InlineMessage, TextInput, Textarea } from "../ui/Primitives";
import { HttpError } from "../../lib/functions";
import { deleteFailureMessage, logVideoDeleteUsageError, readVideoUsage } from "../../lib/media-delete";
import { DeleteMediaDialog } from "./DeleteMediaDialog";
import { MediaUsageSection } from "./MediaUsageSection";
import { deleteSourceMedia, updateSourceMediaMetadata, type SourceMediaAssetSummary } from "../../lib/source-media";
import { sourceFrameRateLabel, isBroadcastFrameRate, sourceFramesPerSecond } from "../../lib/video-frame-rate";
import { formatMediaDuration, formatVideoBytes } from "../../lib/media-format";
import { MediaDialogNotice } from "../../context/MediaDialogContext";
import { shootLocationProblem } from "../../lib/shoot-location";
import { ShootLocationField } from "./ShootLocationField";
import { mediaLabels } from "../../lib/media-labels";
import { videoRightsReminder } from "../../lib/video-rights";
import { useMediaFeedback, type MediaFeedback } from "../../lib/use-media-feedback";
import { tagsToTokens, tokensToTags } from "../../lib/media-tags";
import { MediaApprovals } from "./MediaApprovals";
import { MediaFeedbackSections, type CommentTiming } from "./MediaFeedbackSections";
import { commentsTabLabel } from "../../lib/media-comment-threads";
import { ViewerTabs } from "./ViewerTabs";
import { VideoClipSections } from "./VideoClipLinks";
import { VideoRightsFields } from "./VideoRightsFields";
import "./VideoDetailsInspector.css";
import "./MediaViewerFrame.css";
import { failureMessage } from "../../lib/upload-failure";

export interface VideoDetailsEditableValues {
  name: string;
  description: string;
  steward?: string | null;
  shootLocation?: string | null;
  credit: string;
  license: string;
  tags: string[];
  rightsStatus: SourceMediaAssetSummary["rightsStatus"];
}

export interface VideoDetailsSaveReceipt {
  previous: VideoDetailsEditableValues;
  asset: SourceMediaAssetSummary;
}

export type VideoContextView = "details" | "comments" | "review";

function editableValues(
  asset: SourceMediaAssetSummary,
  includeSteward: boolean,
  includeShootLocation: boolean,
): VideoDetailsEditableValues {
  return {
    name: asset.name,
    description: asset.description ?? "",
    ...(includeSteward ? { steward: asset.steward ?? null } : {}),
    ...(includeShootLocation ? { shootLocation: asset.shootLocation ?? null } : {}),
    credit: asset.credit ?? "",
    license: asset.license ?? "",
    tags: [...asset.tags],
    rightsStatus: asset.rightsStatus,
  };
}

function currentConflictAsset(error: unknown, asset: SourceMediaAssetSummary): SourceMediaAssetSummary | null {
  if (!(error instanceof HttpError) || error.status !== 409) return null;
  const current = error.data.current;
  return current &&
    typeof current === "object" &&
    (current as Partial<SourceMediaAssetSummary>).id === asset.id &&
    (current as Partial<SourceMediaAssetSummary>).sourceId === asset.sourceId &&
    (current as Partial<SourceMediaAssetSummary>).kind === "video" &&
    Number.isSafeInteger((current as Partial<SourceMediaAssetSummary>).version) &&
    Array.isArray((current as Partial<SourceMediaAssetSummary>).tags)
    ? (current as SourceMediaAssetSummary)
    : null;
}

function displayDate(value: string | null): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not recorded"
    : `${date.toLocaleString("en-US", { timeZone: "America/New_York" })} ET`;
}

function ReadOnlyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="video-inspector-readonly-field">
      <span>{label}</span>
      <p>{value || "Not recorded"}</p>
    </div>
  );
}

export function VideoDetailsInspector({
  asset,
  canDelete,
  canEditMetadata,
  commentsTarget,
  contextual = false,
  contextId: suppliedContextId,
  contextView: suppliedContextView,
  commentTiming,
  disabled = false,
  favoriteControl,
  fileActions,
  originalStatus,
  feedback: sharedFeedback,
  collapseFeedback,
  getIdToken,
  hasOtherDirty = false,
  onDeleted,
  onContextViewChange,
  onDetailsRequested,
  onDirtyChange,
  onSavingChange,
  onSaved,
  onSaveSuccess,
  onTagsSaved,
  onUpdated,
  preserveVideoSearchCache,
  pageTags = [],
  recentTags = [],
  savedClips,
}: {
  asset: SourceMediaAssetSummary;
  canDelete: boolean;
  canEditMetadata: boolean;
  /** Moves the comments panel into this desktop side pane without remounting its draft state. */
  commentsTarget?: HTMLElement | null;
  /** Mounted contexts under the video preview rather than a separate column. */
  contextual?: boolean;
  contextId?: string;
  contextView?: VideoContextView;
  /** Player controls for comments on a frame or range, when a player is shown. */
  commentTiming?: CommentTiming;
  disabled?: boolean;
  favoriteControl?: ReactNode;
  /** File actions, such as Replace video, shown with the file facts and before the Save group. */
  fileActions?: ReactNode;
  /** The stored original's state and its check, first in File information. */
  originalStatus?: ReactNode;
  /** Feedback loaded by the viewer, so the player timeline and this list share one state. */
  feedback?: MediaFeedback;
  collapseFeedback?: boolean;
  getIdToken: () => Promise<string>;
  hasOtherDirty?: boolean;
  onDeleted: () => void;
  onContextViewChange?: (view: VideoContextView) => void;
  onDetailsRequested?: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onSaved?: (receipt: VideoDetailsSaveReceipt) => void;
  onSaveSuccess?: (asset: SourceMediaAssetSummary) => void;
  onTagsSaved?: (tags: readonly string[]) => void;
  onUpdated: (asset: SourceMediaAssetSummary, videoSearchRevision?: number) => void;
  preserveVideoSearchCache?: boolean;
  pageTags?: readonly string[];
  recentTags?: readonly string[];
  /** How many clips staff saved from this video since it opened. */
  savedClips?: number;
}) {
  const ownFeedback = useMediaFeedback(
    { backend: "s3", sourceId: asset.sourceId, id: asset.id },
    sharedFeedback ? undefined : getIdToken,
    asset.fileVersion,
    asset.approvalVersions?.original,
  );
  const feedback = sharedFeedback ?? ownFeedback;
  const [ownContextView, setOwnContextView] = useState<VideoContextView>("details");
  const ownContextId = useId();
  const contextView = suppliedContextView ?? ownContextView;
  const contextId = suppliedContextId ?? ownContextId;
  const changeContextView = (view: VideoContextView) => {
    if (suppliedContextView === undefined) setOwnContextView(view);
    onContextViewChange?.(view);
  };
  const [commentDirty, setCommentDirty] = useState(false);
  const metadataFormId = useId();
  const titleInputId = useId();
  useEffect(() => {
    if (commentTiming?.composerRequest || commentTiming?.activeId) changeContextView("comments");
  }, [commentTiming?.composerRequest, commentTiming?.activeId, commentTiming?.navigationRequest]);
  const [detailsOpenRequest, setDetailsOpenRequest] = useState(0);
  const [name, setName] = useState(asset.name);
  const [description, setDescription] = useState(asset.description ?? "");
  const [steward, setSteward] = useState(asset.steward ?? "");
  const [shootLocation, setShootLocation] = useState(asset.shootLocation ?? "");
  const [credit, setCredit] = useState(asset.credit ?? "");
  const [license, setLicense] = useState(asset.license ?? "");
  const [tags, setTags] = useState<Token[]>(() => tagsToTokens(asset.tags));
  const [tagDraft, setTagDraft] = useState("");
  const [rightsStatus, setRightsStatus] = useState(asset.rightsStatus);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const [conflict, setConflict] = useState<SourceMediaAssetSummary>();
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteConflict, setDeleteConflict] = useState<SourceMediaAssetSummary>();
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const committedTags = useRef<string[]>([]);
  const previousAsset = useRef(asset);
  const currentTags = tokensToTags(tags);
  const stewardshipChanged = steward.trim() !== (asset.steward ?? "");
  const shootLocationChanged = shootLocation.trim() !== (asset.shootLocation ?? "");
  const detailsDirty =
    name !== asset.name ||
    description !== (asset.description ?? "") ||
    stewardshipChanged ||
    shootLocationChanged ||
    credit !== (asset.credit ?? "") ||
    license !== (asset.license ?? "") ||
    JSON.stringify(currentTags) !== JSON.stringify(asset.tags) ||
    tagDraft.trim() !== "" ||
    rightsStatus !== asset.rightsStatus;
  const draftDetails = { name, description, steward, shootLocation, credit, license, tags: currentTags, tagDraft };
  const feedbackDirty = feedback.reviewDirty || commentDirty;
  const dirty = detailsDirty || feedbackDirty || hasOtherDirty;
  const busy = disabled || saving || deleting || feedback.pending;

  // Before paint, so the page above knows about work by the time a person can see it and click.
  useLayoutEffect(() => {
    onDirtyChange(detailsDirty || feedbackDirty);
    return () => onDirtyChange(false);
  }, [detailsDirty, feedbackDirty, onDirtyChange]);
  useLayoutEffect(() => {
    onSavingChange(saving || deleting || feedback.pending);
    return () => onSavingChange(false);
  }, [deleting, feedback.pending, onSavingChange, saving]);

  function loadDetails(next: SourceMediaAssetSummary) {
    setName(next.name);
    setDescription(next.description ?? "");
    setSteward(next.steward ?? "");
    setShootLocation(next.shootLocation ?? "");
    setCredit(next.credit ?? "");
    setLicense(next.license ?? "");
    setTags(tagsToTokens(next.tags));
    setTagDraft("");
    setRightsStatus(next.rightsStatus);
    committedTags.current = [];
  }

  useEffect(() => {
    const prior = previousAsset.current;
    previousAsset.current = asset;
    if (prior.id === asset.id && prior.sourceId === asset.sourceId && prior.version === asset.version) return;
    const cleanBeforeUpdate =
      name === prior.name &&
      description === (prior.description ?? "") &&
      steward.trim() === (prior.steward ?? "") &&
      shootLocation.trim() === (prior.shootLocation ?? "") &&
      credit === (prior.credit ?? "") &&
      license === (prior.license ?? "") &&
      JSON.stringify(currentTags) === JSON.stringify(prior.tags) &&
      !tagDraft.trim() &&
      rightsStatus === prior.rightsStatus;
    if (prior.id !== asset.id || (cleanBeforeUpdate && !saving)) loadDetails(asset);
  }, [asset]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEditMetadata || busy || !detailsDirty) return;
    if (tagDraft.trim()) {
      onDetailsRequested?.();
      changeContextView("details");
      setSaveMessage("Press Enter or comma to add the tag before saving.");
      return;
    }
    const locationProblem = shootLocationProblem(shootLocation);
    if (locationProblem) {
      onDetailsRequested?.();
      changeContextView("details");
      setSaveMessage(locationProblem);
      return;
    }
    setSaving(true);
    setSaveMessage("");
    setConflict(undefined);
    const previous = editableValues(asset, stewardshipChanged, shootLocationChanged);
    try {
      const token = await getIdToken();
      const changes = {
        name,
        description,
        credit,
        license,
        tags: currentTags,
        rightsStatus,
        ...(stewardshipChanged ? { steward: steward.trim() || null } : {}),
        ...(shootLocationChanged ? { shootLocation: shootLocation.trim() || null } : {}),
      };
      const response = preserveVideoSearchCache
        ? await updateSourceMediaMetadata(token, asset.sourceId, asset.id, asset.version, changes, {
            preserveVideoSearchCache: true,
          })
        : await updateSourceMediaMetadata(token, asset.sourceId, asset.id, asset.version, changes);
      const savedTags = new Set(response.asset.tags);
      onTagsSaved?.(committedTags.current.filter((tag) => savedTags.has(tag)));
      loadDetails(response.asset);
      if (response.videoSearchRevision === undefined) onUpdated(response.asset);
      else onUpdated(response.asset, response.videoSearchRevision);
      onSaveSuccess?.(response.asset);
      if (
        response.asset.sourceId === asset.sourceId &&
        response.asset.id === asset.id &&
        Number.isSafeInteger(response.asset.version) &&
        response.asset.version > asset.version
      ) {
        onSaved?.({ previous, asset: response.asset });
      }
      setSaveMessage("Video details saved.");
    } catch (error) {
      const current = currentConflictAsset(error, asset);
      setConflict(current ?? undefined);
      setSaveMessage(
        current
          ? "This video changed. Reload its current details before saving."
          : failureMessage(error, "Video details could not be saved. Your edits are still here."),
      );
    } finally {
      setSaving(false);
    }
  }

  /** The delete dialog's send. A conflict also offers Reload details here once the dialog closes. */
  async function removeVideo() {
    if (!canDelete || dirty) throw new Error("Save or discard your edits before deleting.");
    setDeleting(true);
    setDeleteError("");
    setDeleteConflict(undefined);
    try {
      await deleteSourceMedia(await getIdToken(), asset.sourceId, asset.id, asset.version);
    } catch (error) {
      const current = currentConflictAsset(error, asset);
      if (current) {
        setDeleteConflict(current);
        setDeleteError("This video changed. Reload its details before deleting.");
      }
      throw new Error(deleteFailureMessage(error, "video"));
    } finally {
      setDeleting(false);
    }
    onDeleted();
  }

  const actions = (
    <div className="video-inspector-actions">
      {favoriteControl}
      {canEditMetadata ? (
        <AsyncActionButton
          variant="primary"
          form={metadataFormId}
          type="submit"
          disabled={busy || !detailsDirty}
          label="Save details"
          pendingLabel="Saving details"
          pending={saving}
          pendingAnnouncement="Saving video details."
          icon="check"
          title={!detailsDirty ? "No changes to save." : "Save details"}
        />
      ) : null}
    </div>
  );
  const rightsReminder = videoRightsReminder({ rightsStatus, license });
  const saveResult =
    saveMessage || conflict ? (
      <>
        {saveMessage ? <p role={conflict ? "alert" : "status"}>{saveMessage}</p> : null}
        {conflict ? (
          <LoadSavedVersion
            unsaved={detailsDirty}
            draft={draftDetails}
            saved={asset}
            onLoad={() => {
              loadDetails(conflict);
              onUpdated(conflict);
              setConflict(undefined);
              setSaveMessage("");
            }}
          >
            Reload details
          </LoadSavedVersion>
        ) : null}
      </>
    ) : null;
  // In the viewer the save result shows in the frame's notices, outside both panes, so a result
  // that arrives after staff move to Comments, Your review or the transcript stays in view.
  const footer = (
    <div className="video-inspector-footer">
      {contextual ? null : saveResult}
      {actions}
      {canEditMetadata ? null : (
        <InlineMessage title="Read-only media access">Your role can use this video but cannot edit it.</InlineMessage>
      )}
    </div>
  );
  const viewingCopy = asset.viewingCopy;
  const approvalVersions = asset.approvalVersions;

  const detailsFields = (
    <>
      <InspectorSection
        id="details"
        title={mediaLabels.basicsSection}
        openRequest={detailsOpenRequest}
        onOpenRequestHandled={() => document.getElementById(titleInputId)?.focus()}
      >
        {canEditMetadata ? (
          <>
            <label className="video-inspector-field">
              Title
              <TextInput
                id={titleInputId}
                required
                maxLength={500}
                value={name}
                disabled={busy}
                onInvalid={() => {
                  onDetailsRequested?.();
                  changeContextView("details");
                  setDetailsOpenRequest((request) => request + 1);
                }}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="video-inspector-field">
              Description
              <Textarea
                maxLength={2000}
                rows={3}
                value={description}
                disabled={busy}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <div className="video-inspector-field">
              <label htmlFor={`${titleInputId}-shot`}>{mediaLabels.shootLocation}</label>
              <ShootLocationField
                id={`${titleInputId}-shot`}
                value={shootLocation}
                disabled={busy}
                onChange={setShootLocation}
              />
            </div>
            <label className="video-inspector-field">
              {mediaLabels.steward}
              <TextInput
                maxLength={120}
                value={steward}
                disabled={busy}
                placeholder="Person or team"
                onChange={(event) => setSteward(event.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <ReadOnlyField label="Title" value={name} />
            <ReadOnlyField label="Description" value={description} />
            <ReadOnlyField label={mediaLabels.shootLocation} value={asset.shootLocation ?? ""} />
            <ReadOnlyField label={mediaLabels.steward} value={asset.steward ?? "Unassigned"} />
          </>
        )}
        {asset.metadataUpdateRequested ? (
          <InlineMessage tone="info" title="Metadata update requested">
            Request recorded for the metadata pass.
          </InlineMessage>
        ) : null}
      </InspectorSection>

      <InspectorSection count={rightsStatus === "complete" ? "Recorded" : "Needs review"} id="rights" title="Rights">
        {rightsReminder ? (
          <p className="video-inspector-help">{rightsReminder} You can add these details at any time.</p>
        ) : null}
        <VideoRightsFields
          values={{ rightsStatus, credit, license }}
          disabled={busy}
          onChange={
            canEditMetadata
              ? (values) => {
                  setRightsStatus(values.rightsStatus);
                  setCredit(values.credit);
                  setLicense(values.license);
                }
              : undefined
          }
        />
      </InspectorSection>

      <InspectorSection count={tags.length} id="tags" title="Tags">
        {canEditMetadata ? (
          <MediaTagInput
            surface="video"
            disabled={busy}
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

      {approvalVersions && (
        <InspectorSection id="media-approvals" title="Approvals" defaultOpen={false} mountWhenOpen>
          <MediaApprovals
            key={JSON.stringify([asset.sourceId, asset.id, approvalVersions.original, approvalVersions.viewingCopy])}
            mediaRef={{ backend: "s3", sourceId: asset.sourceId, id: asset.id }}
            versions={approvalVersions}
            getIdToken={getIdToken}
            locked={busy}
          />
        </InspectorSection>
      )}
      <VideoClipSections
        key={`clips-${asset.sourceId}-${asset.id}`}
        asset={asset}
        getIdToken={getIdToken}
        savedClips={savedClips}
      />
      {/* The usage read needs the delete permission, the same as the delete dialog's list. */}
      {canDelete ? (
        <MediaUsageSection
          key={`usage-${asset.sourceId}-${asset.id}-${approvalVersions?.viewingCopy ?? ""}`}
          noun="video"
          load={async (signal) => readVideoUsage(await getIdToken(), asset.sourceId, asset.id, signal)}
        />
      ) : null}
    </>
  );
  const fileFields = (
    <>
      <InspectorSection defaultOpen={false} id="file" title="File information">
        {originalStatus}
        <dl className="video-inspector-facts">
          <div>
            <dt>Uploaded by</dt>
            <dd>{asset.uploadedBy?.name ?? "Not recorded"}</dd>
          </div>
          <div>
            <dt>Added to library</dt>
            <dd>{displayDate(asset.createdAt)}</dd>
          </div>
          <div>
            <dt>Filename</dt>
            <dd>{asset.originalName}</dd>
          </div>
          <div>
            <dt>Original file size</dt>
            <dd>{formatVideoBytes(asset.sizeBytes)}</dd>
          </div>
          {viewingCopy?.state === "ready" && viewingCopy.sizeBytes ? (
            <div>
              <dt>Web copy size</dt>
              <dd>{formatVideoBytes(viewingCopy.sizeBytes)}</dd>
            </div>
          ) : null}
          <div>
            <dt>Source frame rate</dt>
            <dd>{sourceFrameRateLabel(viewingCopy)}</dd>
          </div>
          {sourceFramesPerSecond(viewingCopy) !== null && !isBroadcastFrameRate(viewingCopy) ? (
            <div>
              <dt>Broadcast notice</dt>
              <dd>
                Not the 29.97 fps broadcast standard. CentralCast needs 29.97 fps (30000/1001); this source cannot air.
                Selection and publishing remain available.
              </dd>
            </div>
          ) : null}
          {viewingCopy?.state === "ready" && viewingCopy.width && viewingCopy.height ? (
            <div>
              <dt>Web copy frame</dt>
              <dd>
                {viewingCopy.width} × {viewingCopy.height}
              </dd>
            </div>
          ) : null}
          {viewingCopy?.state === "ready" && viewingCopy.durationSeconds !== undefined ? (
            <div>
              <dt>Duration</dt>
              <dd>{formatMediaDuration(viewingCopy.durationSeconds)}</dd>
            </div>
          ) : null}
          {viewingCopy?.state === "failed" && viewingCopy.errorCode ? (
            <div>
              <dt>Preview error reference</dt>
              <dd>{viewingCopy.errorCode}</dd>
            </div>
          ) : null}
          <div>
            <dt>Type</dt>
            <dd>{asset.mimeType}</dd>
          </div>
        </dl>
      </InspectorSection>
    </>
  );
  const deleteZone = canDelete ? (
    <DangerZone heading={mediaLabels.deleteAction}>
      <p className="video-inspector-help">
        The original stays retained for recovery. The video will no longer appear in this library.
      </p>
      {dirty ? <p className="video-inspector-help">Save or discard your edits before deleting.</p> : null}
      {deleteError ? (
        <InlineMessage tone="error" title="Video deletion needs attention">
          {deleteError}
          {deleteConflict ? (
            <LoadSavedVersion
              unsaved={detailsDirty}
              draft={draftDetails}
              saved={asset}
              onLoad={() => {
                loadDetails(deleteConflict);
                onUpdated(deleteConflict);
                setDeleteConflict(undefined);
                setDeleteError("");
              }}
            >
              Reload details
            </LoadSavedVersion>
          ) : null}
        </InlineMessage>
      ) : null}
      <Button
        ref={deleteTrigger}
        variant="danger"
        disabled={busy || dirty || Boolean(deleteConflict)}
        onClick={() => setConfirmDelete(true)}
      >
        {mediaLabels.deleteMenuAction}
      </Button>
      {confirmDelete ? (
        <DeleteMediaDialog
          kind="video"
          name={asset.name}
          loadUsage={async (signal) => readVideoUsage(await getIdToken(), asset.sourceId, asset.id, signal)}
          onUsageError={logVideoDeleteUsageError}
          onClose={() => setConfirmDelete(false)}
          onDelete={removeVideo}
        />
      ) : null}
    </DangerZone>
  ) : null;
  const feedbackSections = (
    <MediaFeedbackSections
      feedback={feedback}
      defaultOpen={!collapseFeedback}
      locked={disabled || saving || deleting}
      context={contextual ? { view: contextView, id: contextId } : undefined}
      commentsTarget={commentsTarget}
      onCommentDirtyChange={setCommentDirty}
      reviewSaveMode="separate"
      timing={commentTiming}
    />
  );

  return (
    <>
      {contextual && saveResult ? (
        <MediaDialogNotice>
          <InlineMessage title="Video details save">{saveResult}</InlineMessage>
        </MediaDialogNotice>
      ) : null}
      <Inspector
        docked
        dirty={detailsDirty}
        footer={contextual ? undefined : footer}
        heading={asset.name}
        label="Video details"
        open
        storageKey="video"
      >
        {contextual ? (
          <ViewerTabs
            className="video-context-tabs"
            label="Asset context"
            value={contextView}
            items={[
              { value: "details", label: "Details", panelId: `${contextId}-details` },
              {
                value: "comments",
                label: commentsTabLabel(feedback.comments.comments, Boolean(feedback.comments.nextCursor)),
                panelId: `${contextId}-comments`,
              },
              { value: "review", label: "Your review", panelId: `${contextId}-review` },
            ]}
            onChange={changeContextView}
          />
        ) : null}
        <form className="video-inspector-form" id={metadataFormId} onSubmit={save}>
          {contextual ? (
            <>
              <div id={`${contextId}-details`} hidden={contextView !== "details"} role="tabpanel" aria-label="Details">
                {detailsFields}
                {fileFields}
                {fileActions}
                <ActionGroup heading={mediaLabels.saveGroup}>{footer}</ActionGroup>
                {deleteZone}
              </div>
              {feedbackSections}
            </>
          ) : (
            <>
              {detailsFields}
              {feedbackSections}
              {fileFields}
              {fileActions}
              {deleteZone}
            </>
          )}
        </form>
      </Inspector>
    </>
  );
}
