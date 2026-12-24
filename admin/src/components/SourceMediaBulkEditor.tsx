import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { UnsavedChangesPrompt } from "./ui/UnsavedChangesPrompt";
import { useNavigate } from "react-router";
import { ComponentEditorDialog } from "./ComponentEditorDialog";
import { MediaCollectionPicker } from "./MediaCollectionPicker";
import type { MenuItem } from "./ui/Menu";
import { useSuccessNotice } from "./ui/SuccessNoticeRegion";
import { Button, InlineMessage, Select, TextInput, Textarea } from "./ui/Primitives";
import type { MediaAssetSummary } from "../lib/functions";
import type { MediaSourceSummary, SourceMediaAssetSummary } from "../lib/source-media";
import { useMetadataBatch, useSelectionMarks, type BatchEntry, type MetadataBatch } from "../lib/use-metadata-batch";
import { invalidateVideoSearchCorpus } from "../lib/video-search-session-cache";
import {
  BULK_TEXT_FIELDS,
  MAX_BULK_VIDEOS,
  buildBulkMetadataPlan,
  buildImageBulkPlan,
  emptyBulkMetadataDraft,
  hasBulkMetadataIntent,
  pendingBulkResults,
  type BulkAsset,
  type BulkMetadataDraft,
  type BulkMetadataPlan,
  type ImageBulkPatch,
  type MetadataPatch,
  type TextField,
} from "../lib/source-media-bulk";
import "./SourceMediaBulkEditor.css";
import { mediaCollectionsPath } from "../lib/routes";
import { SelectionBar } from "./media/SelectionBar";
import {
  VIDEO_SELECTION_CAP,
  collectionCapError,
  emptySelection,
  offPageCount,
  pageSelectionState,
  refreshSelected,
  removeSelected,
  selectionSummary,
  setPageSelection,
  type MediaSelection,
  type SelectionRules,
} from "../lib/media-selection";
import { mediaBarActions, mediaSelectionActions, type MediaTileActionId } from "../lib/media-tile-actions";
import { mediaLabels } from "../lib/media-labels";
import { ShootLocationField } from "./media/ShootLocationField";
import { MediaBulkInspector } from "./media/MediaBulkInspector";
import { setMediaFavorites } from "../lib/media-favorites";
import type { useMediaFavorites } from "../lib/use-media-favorites";
import { markMediaTabCountsStale, publishFavoritesChange } from "../lib/media-session-cache";
import { focusAfterReply } from "../lib/focus-after-reply";

interface NavigationGuard {
  navigationBlocked: boolean;
  onKeepNavigation: () => void;
  onDiscardNavigation: () => void;
}
const fieldLabels = {
  description: "Description",
  shootLocation: mediaLabels.shootLocation,
  credit: "Credit",
  license: "License",
  tags: "Tags",
  rightsStatus: "Rights review",
};
const statusLabels = { pending: "Not attempted", unchanged: "Unchanged" };

function displayValue(key: string, value: unknown) {
  if (Array.isArray(value)) return value.length ? value.join(", ") : "No tags";
  if (key === "rightsStatus" && value === "pending") return "Needs review";
  if (key === "rightsStatus" && value === "complete") return "Recorded";
  return typeof value === "string" && value ? value : "Empty";
}

interface BulkEditorCommonProps extends NavigationGuard {
  initialDraft?: BulkMetadataDraft;
  onBackToEditing?: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
}

export type BatchStart<P = MetadataPatch> = {
  nextKey: number | undefined;
  starting: boolean;
  error?: string;
  start: (operationKey: number, entries: BatchEntry<P>[]) => Promise<void>;
};

export type SourceMediaBulkEditorProps = BulkEditorCommonProps &
  (
    | {
        surface?: "video";
        sourceId: string;
        assets: readonly SourceMediaAssetSummary[];
        canEdit?: never;
        batch: BatchStart;
        onClose: () => void;
      }
    | {
        surface: "images";
        sourceId?: never;
        assets: readonly MediaAssetSummary[];
        canEdit: (asset: MediaAssetSummary) => boolean;
        batch: BatchStart<ImageBulkPatch>;
        /** The inspector owns image editing, so image review always starts from its frozen draft. */
        initialDraft: BulkMetadataDraft;
        onClose: () => void;
      }
  );

type ReviewAsset = BulkAsset & { name: string; originalName: string; kind?: string };

interface BulkEditorCoreProps<T extends ReviewAsset, P extends object> extends BulkEditorCommonProps {
  surface: "images" | "video";
  assets: readonly T[];
  buildPlan: (draft: BulkMetadataDraft) => BulkMetadataPlan<T, P> & {
    excluded?: { asset: T; reason: string }[];
  };
  batch: BatchStart<P>;
  onClose: () => void;
}

export function SourceMediaBulkEditor(props: SourceMediaBulkEditorProps) {
  if (props.surface === "images") {
    const { assets, canEdit, ...common } = props;
    return (
      <BulkEditorCore<MediaAssetSummary, ImageBulkPatch>
        {...common}
        assets={assets}
        surface="images"
        buildPlan={(draft) => buildImageBulkPlan(assets, draft, canEdit)}
      />
    );
  }
  const { assets, sourceId, onClose, ...common } = props;
  return (
    <BulkEditorCore<SourceMediaAssetSummary, MetadataPatch>
      {...common}
      assets={assets}
      surface="video"
      onClose={onClose}
      buildPlan={(draft) => buildBulkMetadataPlan(sourceId, assets, draft)}
    />
  );
}

function BulkEditorCore<T extends ReviewAsset, P extends object>({
  surface,
  assets,
  initialDraft,
  onBackToEditing,
  onClose,
  onDirtyChange,
  onSavingChange,
  navigationBlocked,
  onKeepNavigation,
  onDiscardNavigation,
  buildPlan,
  batch,
}: BulkEditorCoreProps<T, P>) {
  const id = useId();
  const [draft, setDraft] = useState(() => initialDraft ?? emptyBulkMetadataDraft());
  const [reviewing, setReviewing] = useState(Boolean(initialDraft));
  const [validationRequested, setValidationRequested] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const submittedKey = useRef<number>();
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const plan = useMemo(() => buildPlan(draft), [buildPlan, draft]);
  const excluded = plan.excluded ?? [];
  const kinds = new Set(assets.map((asset) => asset.kind).filter((kind): kind is string => Boolean(kind)));
  const imageNoun =
    kinds.size === 1 && kinds.has("image")
      ? ["image", "images"]
      : kinds.size === 1 && kinds.has("document")
        ? ["document", "documents"]
        : ["item", "items"];
  const [singular, plural] = surface === "images" ? imageNoun : ["video", "videos"];
  const countLabel = (count: number) => (count === 1 ? singular : plural);
  const changedCount = plan.entries.filter((entry) => Object.keys(entry.changes).length > 0).length;
  const saving = batch.starting;
  const dirty = hasBulkMetadataIntent(draft);
  // Before paint, so the page above knows about work by the time a person can see it and click.
  useLayoutEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useLayoutEffect(() => {
    onSavingChange(saving);
    return () => onSavingChange(false);
  }, [saving, onSavingChange]);
  useEffect(() => {
    if (reviewing) reviewHeading.current?.focus();
  }, [reviewing]);
  useEffect(() => {
    if (confirmClose) keepEditing.current?.focus();
  }, [confirmClose]);

  function close() {
    if (saving) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }
  async function apply() {
    if (saving || !reviewing || plan.errors.length || changedCount === 0) return;
    const operationKey = submittedKey.current ?? batch.nextKey;
    if (operationKey === undefined) return;
    submittedKey.current = operationKey;
    await batch.start(
      operationKey,
      plan.entries.map(({ asset, changes }) => ({
        assetId: asset.id,
        expectedVersion: asset.version,
        changes,
      })),
    );
  }
  function setText(field: TextField, change: Partial<BulkMetadataDraft[TextField]>) {
    setDraft((previous) => ({ ...previous, [field]: { ...previous[field], ...change } }));
  }
  const rows = pendingBulkResults(plan);

  return (
    <ComponentEditorDialog
      open
      title={`Edit selected ${plural}`}
      description={`${assets.length} selected ${plural}. Only the fields you choose will change.`}
      onClose={close}
      closeDisabled={saving}
      closeLabel="Cancel"
      focusTargetId={initialDraft ? undefined : `${id}-tags-action`}
      footerNote="Updates affect staff-library metadata only, not the original files or public site."
      footerActions={
        <>
          {reviewing && !saving ? (
            <Button
              onClick={() => {
                if (onBackToEditing) {
                  onBackToEditing();
                  return;
                }
                submittedKey.current = undefined;
                setReviewing(false);
                requestAnimationFrame(() => document.getElementById(`${id}-tags-action`)?.focus());
              }}
            >
              Back to editing
            </Button>
          ) : null}
          <Button
            variant="primary"
            type="submit"
            form={`${id}-form`}
            disabled={
              saving ||
              (reviewing &&
                (changedCount === 0 ||
                  plan.errors.length > 0 ||
                  (batch.nextKey === undefined && submittedKey.current === undefined)))
            }
          >
            {reviewing ? `Apply to ${changedCount} ${countLabel(changedCount)}` : "Review changes"}
          </Button>
        </>
      }
    >
      <div className="source-bulk-editor">
        {navigationBlocked ? (
          <UnsavedChangesPrompt
            title="Leave with unsaved batch changes?"
            question="Leaving discards this batch form. Already saved files are not undone."
            discardLabel="Leave without saving"
            onKeep={onKeepNavigation}
            onDiscard={onDiscardNavigation}
          />
        ) : null}
        {confirmClose ? (
          <UnsavedChangesPrompt
            title="Discard batch changes?"
            question="This discards the unapplied form. Previously saved changes are not undone."
            discardLabel="Discard batch changes"
            keepRef={keepEditing}
            onKeep={() => {
              setConfirmClose(false);
              requestAnimationFrame(() =>
                reviewing ? reviewHeading.current?.focus() : document.getElementById(`${id}-tags-action`)?.focus(),
              );
            }}
            onDiscard={() => onClose()}
          />
        ) : null}
        {batch.error ? (
          <InlineMessage tone="error" title="Batch needs attention">
            {batch.error} Close this review to check the latest batch from the library.
          </InlineMessage>
        ) : null}
        {batch.starting ? <p role="status">Starting {singular} batch…</p> : null}
        <form
          id={`${id}-form`}
          onSubmit={(event) => {
            event.preventDefault();
            if (reviewing) {
              void apply();
              return;
            }
            setValidationRequested(true);
            if (!plan.errors.length) {
              setReviewing(true);
              setConfirmClose(false);
            }
          }}
        >
          {!reviewing ? (
            <div className="source-bulk-fields">
              <p>
                Leave unchanged preserves each video's own value, even when the selected videos have different metadata.
                Titles and filenames are not changed in bulk.
              </p>
              <fieldset>
                <legend>Tags</legend>
                <label htmlFor={`${id}-tags-action`}>Tag action</label>
                <Select
                  id={`${id}-tags-action`}
                  value={draft.tags.mode}
                  onChange={(event) =>
                    setDraft((previous) => ({
                      ...previous,
                      tags: { ...previous.tags, mode: event.target.value as BulkMetadataDraft["tags"]["mode"] },
                    }))
                  }
                >
                  <option value="keep">Leave unchanged</option>
                  <option value="add">Add tags</option>
                  <option value="remove">Remove specific tags</option>
                  <option value="replace">Replace all tags</option>
                  <option value="clear">Clear all tags</option>
                </Select>
                {!["keep", "clear"].includes(draft.tags.mode) ? (
                  <label>
                    Tags to {draft.tags.mode === "replace" ? "use" : draft.tags.mode}
                    <Textarea
                      maxLength={2460}
                      aria-describedby={`${id}-tag-help`}
                      value={draft.tags.value}
                      onChange={(event) =>
                        setDraft((previous) => ({ ...previous, tags: { ...previous.tags, value: event.target.value } }))
                      }
                    />
                  </label>
                ) : null}
                <p id={`${id}-tag-help`}>
                  Separate tags with commas or new lines. Spelling and case must match existing tags. Each video can
                  have 30 tags; each tag can have 80 characters.
                </p>
                {draft.tags.mode === "replace" || draft.tags.mode === "clear" ? (
                  <p className="source-bulk-warning">
                    This removes the selected videos' existing tags. Check the before-and-after review before applying.
                  </p>
                ) : null}
              </fieldset>
              <details className="source-bulk-metadata">
                <summary>Other metadata</summary>
                {BULK_TEXT_FIELDS.map((field) => (
                  <fieldset key={field}>
                    <legend>{fieldLabels[field]}</legend>
                    <label>
                      {fieldLabels[field]} action
                      <Select
                        value={draft[field].mode}
                        onChange={(event) =>
                          setText(field, { mode: event.target.value as BulkMetadataDraft[TextField]["mode"] })
                        }
                      >
                        <option value="keep">Leave unchanged</option>
                        <option value="set">Set the same value</option>
                        <option value="clear">Clear this field</option>
                      </Select>
                    </label>
                    {draft[field].mode === "set" ? (
                      <label>
                        New {fieldLabels[field].toLowerCase()}
                        {field === "description" ? (
                          <Textarea
                            maxLength={2000}
                            value={draft[field].value}
                            onChange={(event) => setText(field, { value: event.target.value })}
                          />
                        ) : field === "shootLocation" ? (
                          <ShootLocationField
                            id={`${id}-shot`}
                            value={draft[field].value}
                            onChange={(value) => setText(field, { value })}
                          />
                        ) : (
                          <TextInput
                            maxLength={500}
                            value={draft[field].value}
                            onChange={(event) => setText(field, { value: event.target.value })}
                          />
                        )}
                      </label>
                    ) : null}
                  </fieldset>
                ))}
                <fieldset>
                  <legend>Rights review</legend>
                  <label>
                    Rights review action
                    <Select
                      value={draft.rightsStatus}
                      onChange={(event) =>
                        setDraft((previous) => ({
                          ...previous,
                          rightsStatus: event.target.value as BulkMetadataDraft["rightsStatus"],
                        }))
                      }
                    >
                      <option value="keep">Leave unchanged</option>
                      <option value="pending">Needs review</option>
                      <option value="complete">Recorded</option>
                    </Select>
                  </label>
                  <p>
                    Recorded means staff completed the review. It does not grant permission to publish or use a video.
                  </p>
                </fieldset>
              </details>
              {validationRequested && plan.errors.length ? (
                <InlineMessage tone="error" title="Fix these changes before reviewing">
                  <ul>
                    {plan.errors.map((error, index) => (
                      <li key={index}>{error}</li>
                    ))}
                  </ul>
                </InlineMessage>
              ) : null}
            </div>
          ) : (
            <section aria-labelledby={`${id}-review`}>
              <h3 ref={reviewHeading} id={`${id}-review`} tabIndex={-1}>
                Review changes
              </h3>
              {plan.errors.length ? (
                <InlineMessage tone="error" title="Fix these changes before applying">
                  <ul>
                    {plan.errors.map((error, index) => (
                      <li key={index}>{error}</li>
                    ))}
                  </ul>
                </InlineMessage>
              ) : null}
              <p>
                {changedCount} {countLabel(changedCount)} will change; {plan.entries.length - changedCount} will stay
                the same. Expand an item to compare its current and proposed values. Nothing is saved until you select
                Apply.
              </p>
              {excluded.length ? (
                <section aria-labelledby={`${id}-excluded`}>
                  <h4 id={`${id}-excluded`}>Images left out</h4>
                  <ul>
                    {excluded.map(({ asset, reason }) => (
                      <li key={asset.id}>
                        <strong>{asset.name}</strong>: {reason}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <ul className="source-bulk-review" aria-label={`Selected ${plural} and changes`}>
                {rows.map((row, index) => (
                  <li key={row.asset.id}>
                    <div className="source-bulk-review-heading">
                      <strong>{row.asset.name}</strong>
                      <span>{statusLabels[row.status]}</span>
                    </div>
                    <p>{row.asset.originalName}</p>
                    {Object.keys(row.changes).length ? (
                      <details>
                        <summary>Changes for {row.asset.name}</summary>
                        <dl>
                          {Object.entries(row.changes).map(([key, value]) => (
                            <div key={key}>
                              <dt>{fieldLabels[key as keyof typeof fieldLabels]}</dt>
                              <dd>
                                <span>
                                  Before:{" "}
                                  {displayValue(
                                    key,
                                    (plan.entries[index].asset as unknown as Record<string, unknown>)[key],
                                  )}
                                </span>
                                <span>After: {displayValue(key, value)}</span>
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    ) : (
                      <p>Nothing changes; no save needed.</p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </form>
      </div>
    </ComponentEditorDialog>
  );
}

/**
 * Selection stays local to one user/source and never expands an unloaded query. The shared
 * grid (MediaGrid) changes the selection through changeSelection and rules; this hook owns the
 * shared SelectionBar, the collection picker and the batch editor.
 */
export function useSourceMediaBulkEditing({
  source,
  userId,
  records,
  favorites,
  pageTags = [],
  recentTags = [],
  getIdToken,
  disabled,
  onRefresh,
  onTagsSaved,
  returnFocus,
  onDownload,
}: {
  source: MediaSourceSummary;
  userId: string;
  records: SourceMediaAssetSummary[];
  favorites: Pick<ReturnType<typeof useMediaFavorites>, "retryDisabled" | "reconcile" | "allFavorites">;
  pageTags?: readonly string[];
  recentTags?: readonly string[];
  getIdToken: () => Promise<string>;
  disabled: boolean;
  onRefresh: () => void;
  onTagsSaved?: (tags: readonly string[]) => void;
  /** Decision 3: after Clear selection or a bulk action. Defaults to the search field. */
  returnFocus?: () => void;
  /** The selection's Download; the bar and selection menu offer it only when given. */
  onDownload?: (assets: SourceMediaAssetSummary[]) => void;
}) {
  const navigate = useNavigate();
  const notice = useSuccessNotice();
  const scope = `${userId}:${source.id}`;
  const currentScope = useRef({ scope });
  if (currentScope.current.scope !== scope) currentScope.current = { scope };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const favoriteRequest = useRef<symbol>();
  const [favoriteFeedback, setFavoriteFeedback] = useState({ scope, saving: false, status: "", error: "" });
  const favoriteState = favoriteFeedback.scope === scope ? favoriteFeedback : undefined;
  const favoritesSaving = favoriteState?.saving === true;
  const [scoped, setScoped] = useState<{ scope: string; selection: MediaSelection<SourceMediaAssetSummary> }>({
    scope,
    selection: emptySelection(),
  });
  const [session, setSession] = useState<{
    scope: string;
    assets: SourceMediaAssetSummary[];
    reviewing: boolean;
    draft?: BulkMetadataDraft;
  }>();
  const [inspectorDirty, setInspectorDirty] = useState(false);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [saving, setSaving] = useState(false);
  const recovery = useMetadataBatch(userId, source.canEditMetadata, getIdToken, {
    endpoint: "cmsSourceMediaMetadataBatch",
    scope: { sourceId: source.id },
    noun: "video",
    // A lost advance found settled outside a run refreshes the list now; a run's refresh waits for its results to close.
    onAdvanced: (recovered) => {
      invalidateVideoSearchCorpus(source.id);
      if (recovered && !batchOpen && recovery.takeRefresh()) onRefresh();
    },
  });
  const [batchOpenScope, setBatchOpenScope] = useState<string>();
  const batchOpen = batchOpenScope === scope && source.canEditMetadata;
  // The started batch: each item's tags, and the selection mark of each item it read.
  const submitted = useRef<{ operationKey: number; entries: Map<string, string[]>; selected: Map<string, symbol> }>();
  // A card's Add to collection names its one video and keeps the selection; the bar's names
  // the selection and clears it once the videos are added.
  const [pickerTarget, setPickerTarget] = useState<{
    assets: SourceMediaAssetSummary[];
    bulk: boolean;
    opener: Element | null;
  }>();
  const [collectionSuccess, setCollectionSuccess] = useState("");
  const selection = scoped.scope === scope ? scoped.selection : emptySelection<SourceMediaAssetSummary>();
  const assets = selection.items;
  const selectionMarks = useSelectionMarks(assets.map((asset) => asset.id));
  const visible = records.filter((asset) => asset.sourceId === source.id);
  const editing = Boolean(session && session.scope === scope && source.canEditMetadata);
  const open = editing || batchOpen;
  const reviewOpen = editing && session?.reviewing === true;
  const pickerOpen = Boolean(pickerTarget);
  const selectionBusy = open || pickerOpen || favoritesSaving;
  const locked = disabled || selectionBusy;
  const rules = useMemo<SelectionRules<SourceMediaAssetSummary>>(
    () => ({
      cap: VIDEO_SELECTION_CAP,
      accepts: (asset) => asset.sourceId === source.id,
    }),
    [source.id],
  );
  const focusAfter = () => requestAnimationFrame(() => (returnFocus ?? focusVideoSearch)());
  useEffect(() => {
    setScoped({ scope, selection: emptySelection() });
    setSession(undefined);
    setBatchOpenScope(undefined);
    setPickerTarget(undefined);
    setCollectionSuccess("");
    submitted.current = undefined;
  }, [scope, source.canEditMetadata]);
  useEffect(() => {
    favoriteRequest.current = undefined;
    setFavoriteFeedback({ scope, saving: false, status: "", error: "" });
  }, [scope]);
  useEffect(() => {
    if (selectionBusy || !records.length) return;
    setScoped((previous) => {
      if (previous.scope !== scope) return previous;
      const next = refreshSelected(
        previous.selection,
        records,
        (item, record) => record.sourceId === source.id && record.id === item.id,
      );
      return next === previous.selection ? previous : { scope, selection: next };
    });
  }, [records, scope, source.id, selectionBusy]);

  function changeSelection(next: MediaSelection<SourceMediaAssetSummary>) {
    if (locked) return;
    setScoped({ scope, selection: next });
    setCollectionSuccess("");
  }
  function clear() {
    if (selectionBusy) return;
    setScoped({ scope, selection: emptySelection() });
    focusAfter();
  }
  function refreshAsset(asset: SourceMediaAssetSummary) {
    setScoped((previous) =>
      previous.scope !== scope
        ? previous
        : {
            scope,
            selection: {
              ...previous.selection,
              items: previous.selection.items.map((item) =>
                item.id === asset.id && item.sourceId === asset.sourceId ? asset : item,
              ),
            },
          },
    );
  }
  function removeAsset(id: string) {
    setScoped((previous) => ({ ...previous, selection: removeSelected(previous.selection, id) }));
  }
  function collect(target?: SourceMediaAssetSummary) {
    if (locked) return;
    const opener = document.activeElement;
    if (target) setPickerTarget({ assets: [target], bulk: false, opener });
    else if (assets.length && !collectionCapError(assets.length, "videos"))
      setPickerTarget({ assets: [...assets], bulk: true, opener });
  }
  function edit() {
    if (locked || !assets.length || !source.canEditMetadata) return;
    if (recovery.batch?.status === "active") {
      inspectBatch();
      return;
    }
    setSession({ scope, assets: [...assets], reviewing: false });
  }
  function inspectBatch() {
    if (locked || !source.canEditMetadata) return;
    setBatchOpenScope(scope);
    void recovery.run({ action: "inspect" });
  }
  function startBatch(operationKey: number, entries: BatchEntry[]) {
    const selected = new Map(
      entries.flatMap(({ assetId }) => {
        const mark = selectionMarks.get(assetId);
        return mark ? [[assetId, mark] as const] : [];
      }),
    );
    return recovery.run({
      action: "start",
      operationKey,
      entries,
      onStarted(batch) {
        submitted.current = {
          operationKey: batch.operationKey,
          entries: new Map(entries.map((entry) => [entry.assetId, entry.changes.tags ?? []])),
          selected,
        };
        close();
        setBatchOpenScope(scope);
      },
    });
  }
  async function favoriteSelection(favorite: boolean) {
    if (
      locked ||
      favorites.retryDisabled ||
      favoriteRequest.current ||
      !userId ||
      !assets.length ||
      assets.length > 100
    )
      return;
    const request = Symbol();
    const requestScope = currentScope.current;
    const isCurrent = () =>
      mounted.current && currentScope.current === requestScope && favoriteRequest.current === request;
    favoriteRequest.current = request;
    // A prior single-item Undo must not race this selection's new intent.
    notice.show("Saving favorites.");
    setFavoriteFeedback({ scope, saving: true, status: "", error: "" });
    try {
      const token = await getIdToken();
      if (!isCurrent()) return;
      const result = await setMediaFavorites(
        token,
        assets.map((asset) => ({ backend: "s3", sourceId: asset.sourceId, id: asset.id })),
        favorite,
      );
      if (!isCurrent()) return;
      const saved = result.results.filter((item) => "changed" in item);
      const changed = saved.filter((item) => item.changed).length;
      const unchanged = saved.length - changed;
      const failed = result.results.length - saved.length;
      const savedIds = new Set(saved.map((item) => item.ref.id));
      setScoped((previous) =>
        previous.scope !== scope
          ? previous
          : {
              scope,
              selection: {
                ...previous.selection,
                items: previous.selection.items.filter((asset) => !savedIds.has(asset.id)),
                error: "",
              },
            },
      );
      const message = [
        `${favorite ? "Added" : "Removed"} ${changed} ${favorite ? "to" : "from"} favorites.`,
        unchanged ? `${unchanged} already ${favorite ? "a favorite" : "not a favorite"}.` : "",
        failed ? `${failed} could not be changed. They remain selected; try again.` : "",
      ]
        .filter(Boolean)
        .join(" ");
      setFavoriteFeedback({ scope, saving: true, status: failed ? "" : message, error: failed ? message : "" });
      notice.show(message, failed ? { tone: "error" } : undefined);
      if (!failed)
        focusAfterReply(() => {
          if (mounted.current && currentScope.current === requestScope) (returnFocus ?? focusVideoSearch)();
        });
    } catch {
      if (!isCurrent()) return;
      markMediaTabCountsStale();
      const message = "The favorite changes were not confirmed. Check the refreshed hearts before trying again.";
      setFavoriteFeedback({ scope, saving: true, status: "", error: message });
      notice.show(message, { tone: "error" });
    } finally {
      if (isCurrent()) {
        favorites.reconcile();
        publishFavoritesChange();
        favoriteRequest.current = undefined;
        setFavoriteFeedback((previous) => ({ ...previous, saving: false }));
      }
    }
  }
  function selectionAction(id: MediaTileActionId) {
    if (id === "favorite-add" || id === "favorite-remove") void favoriteSelection(id === "favorite-add");
    if (id === "clear-selection") clear();
    if (id === "collect") collect();
    if (id === "edit-selected") edit();
    if (id === "download" && assets.length) onDownload?.([...assets]);
  }
  function close() {
    setSession(undefined);
    setInspectorDirty(false);
    setReviewDirty(false);
  }
  function closeBatch() {
    const batch = recovery.batch;
    if (batch) {
      const recorded = submitted.current;
      if (recorded?.operationKey === batch.operationKey) {
        const completedIds = new Set<string>();
        const tags: string[] = [];
        for (const item of batch.items) {
          if (item.status !== "saved" && item.status !== "unchanged") continue;
          const added = recorded.entries.get(item.assetId);
          if (!added) continue;
          if (item.status === "saved") tags.push(...added);
          // An item selected again since the start stays selected.
          const mark = recorded.selected.get(item.assetId);
          if (mark && mark === selectionMarks.get(item.assetId)) completedIds.add(item.assetId);
          recorded.entries.delete(item.assetId);
        }
        if (completedIds.size)
          setScoped((previous) => ({
            ...previous,
            selection: {
              ...previous.selection,
              items: previous.selection.items.filter((asset) => !completedIds.has(asset.id)),
              error: "",
            },
          }));
        if (tags.length) onTagsSaved?.(tags);
      }
    }
    if (recovery.takeRefresh()) onRefresh();
    setBatchOpenScope(undefined);
    focusAfter();
  }
  function discard() {
    close();
    setBatchOpenScope(undefined);
  }
  const offPage = offPageCount(assets, visible);
  const pageState = pageSelectionState(assets, visible);
  const selectionActions = mediaSelectionActions({
    surface: "video",
    count: assets.length,
    canEdit: source.canEditMetadata,
    allFavorites: favorites.allFavorites(assets.map(({ id, sourceId }) => ({ backend: "s3", sourceId, id }))),
    download: Boolean(onDownload),
  }).map((action) =>
    favorites.retryDisabled && (action.id === "favorite-add" || action.id === "favorite-remove")
      ? { ...action, hidden: true, disabledReason: "Wait for the favorite save to finish." }
      : action,
  );
  return {
    open,
    reviewOpen,
    dirty: editing && (reviewOpen ? reviewDirty : inspectorDirty),
    saving:
      (editing && saving) ||
      (batchOpen && (recovery.activity === "saving" || recovery.activity === "canceling")) ||
      favoritesSaving,
    discard,
    refreshAsset,
    removeAsset,
    selectionActions,
    selectionBusy,
    selection,
    rules,
    changeSelection,
    clear,
    collect,
    edit,
    selectionAction,
    /** The list header's Select this page: the same state and change as the bar's. */
    pageSelection: {
      state: pageState,
      disabled: locked || !visible.length,
      onChange: (checked: boolean) => changeSelection(setPageSelection(selection, visible, checked, rules)),
    },
    latestBatchItem: source.canEditMetadata ? latestBatchItem(recovery, "video", locked, inspectBatch) : null,
    /** Selecting and card actions wait while the viewer, the batch editor or the picker is open. */
    locked,
    pickerOpen,
    /** The always-mounted announcement of the count; the bar has no live region of its own. */
    summary: assets.length ? selectionSummary({ count: assets.length, offPage, cap: MAX_BULK_VIDEOS }) : "",
    notice: (
      <>
        {collectionSuccess ? (
          <InlineMessage tone="success" title="Items added to collection">
            {collectionSuccess}
          </InlineMessage>
        ) : null}
        {!notice.available && favoritesSaving ? <p role="status">Saving favorites…</p> : null}
        {!notice.available && favoriteState?.status ? (
          <InlineMessage tone="success" title="Favorites updated">
            {favoriteState.status}
          </InlineMessage>
        ) : null}
        {!notice.available && favoriteState?.error ? (
          <InlineMessage tone="error" title="Favorites need attention">
            {favoriteState.error}
          </InlineMessage>
        ) : null}
        {/* A refused change with nothing selected has no bar to carry its message. */}
        {!assets.length && selection.error ? (
          <p className="source-bulk-selection-error" role="alert">
            {selection.error}
          </p>
        ) : null}
        {pickerTarget ? (
          <MediaCollectionPicker
            open
            userId={userId}
            refs={pickerTarget.assets.map((asset) => ({
              backend: "s3" as const,
              sourceId: asset.sourceId,
              id: asset.id,
            }))}
            getIdToken={getIdToken}
            onClose={() => setPickerTarget(undefined)}
            focusOpener={pickerTarget.opener}
            onFocusFallback={returnFocus ?? focusVideoSearch}
            onOpenCollections={() => navigate(mediaCollectionsPath())}
            onAdded={(collection) => {
              const count = pickerTarget.assets.length;
              setPickerTarget(undefined);
              if (pickerTarget.bulk) setScoped({ scope, selection: emptySelection() });
              if (!notice.available)
                setCollectionSuccess(
                  `${count} ${count === 1 ? "video was" : "videos were"} added to ${collection.name}.`,
                );
            }}
          />
        ) : null}
      </>
    ),
    bar: (
      <SelectionBar
        actions={mediaBarActions(selectionActions)}
        actionsDisabled={locked}
        cap={MAX_BULK_VIDEOS}
        clearDisabled={selectionBusy}
        count={assets.length}
        error={selection.error}
        info="Selection carries across pages and filters."
        label="Video selection"
        offPage={offPage}
        onAction={selectionAction}
        onClear={clear}
        onPageChange={(checked) => changeSelection(setPageSelection(selection, visible, checked, rules))}
        pageDisabled={locked || !visible.length}
        pageState={pageState}
      />
    ),
    inspector:
      editing && session ? (
        <MediaBulkInspector
          key={`inspector:${scope}`}
          open={!reviewOpen}
          reviewing={reviewOpen}
          surface="video"
          assets={session.assets}
          pageTags={pageTags}
          recentTags={recentTags}
          offPageCount={offPage}
          focusRequest={focusRequest}
          onCancel={() => close()}
          onReview={(draft) => {
            setReviewDirty(true);
            setSession((previous) => (previous ? { ...previous, draft, reviewing: true } : previous));
          }}
          onDirtyChange={setInspectorDirty}
        />
      ) : null,
    editor: (navigation: NavigationGuard) =>
      batchOpen ? (
        <MetadataBatchDialog key={`batch:${scope}`} recovery={recovery} noun="video" onClose={closeBatch} />
      ) : reviewOpen && session?.draft ? (
        <SourceMediaBulkEditor
          key={`review:${scope}`}
          sourceId={source.id}
          assets={session.assets}
          batch={batchStart(recovery, startBatch)}
          initialDraft={session.draft}
          onBackToEditing={() => {
            setSession((previous) => (previous ? { ...previous, reviewing: false } : previous));
            setFocusRequest((value) => value + 1);
          }}
          onClose={close}
          onDirtyChange={setReviewDirty}
          onSavingChange={setSaving}
          {...navigation}
        />
      ) : null,
  };
}

/**
 * The library's More menu item for the latest batch. The batch is known only after the library has
 * loaded, so it lives in the closed menu, where its arrival never moves the results.
 */
export function latestBatchItem(
  { activity, batch, error }: Pick<MetadataBatchRecovery, "activity" | "batch" | "error">,
  noun: "item" | "video",
  locked: boolean,
  onSelect: () => void,
): MenuItem | null {
  if (!batch && !error) return null;
  return {
    key: "latest-batch",
    label: `${batch ? "Latest" : "Check"} ${noun === "video" ? "video " : ""}batch`,
    icon: "list",
    onSelect,
    disabledReason: activity
      ? "Boardwalk is checking the batch."
      : locked
        ? "Finish or close the open changes first."
        : undefined,
  };
}

/** The review's apply port: the next operation key once the latest batch is known and settled. */
export function batchStart<P>(recovery: MetadataBatchRecovery, start: BatchStart<P>["start"]): BatchStart<P> {
  const { batch } = recovery;
  return {
    nextKey: batch === undefined || batch?.status === "active" ? undefined : (batch?.operationKey ?? 0) + 1,
    starting: recovery.activity === "saving",
    error: recovery.error,
    start,
  };
}

type MetadataBatchRecovery = ReturnType<typeof useMetadataBatch>;

const batchStatus = {
  pending: "Pending",
  saved: "Saved",
  unchanged: "Unchanged",
  stale: "Changed elsewhere",
  unavailable: "Unavailable",
  canceled: "Canceled",
} satisfies Record<MetadataBatch["items"][number]["status"], string>;

/** The latest batch for one library: its results, with resume and cancel while items are pending. */
export function MetadataBatchDialog({
  recovery,
  noun,
  onClose,
}: {
  recovery: MetadataBatchRecovery;
  noun: string;
  onClose: () => void;
}) {
  const { batch, activity, error, pausing, pause, run } = recovery;
  const [confirmKey, setConfirmKey] = useState<number>();
  const summaryId = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  const keepBatch = useRef<HTMLButtonElement>(null);
  const pending = batch?.items.filter((item) => item.status === "pending").length ?? 0;
  const saved = batch?.items.filter((item) => item.status === "saved").length ?? 0;
  const canContinue = batch?.status === "active" && !activity && !error;
  const confirming = canContinue && confirmKey === batch.operationKey;
  const title = `${noun[0].toUpperCase()}${noun.slice(1)}`;
  useEffect(() => {
    if (confirming) keepBatch.current?.focus();
    else summary.current?.focus();
  }, [activity, confirming]);
  return (
    <ComponentEditorDialog
      open
      title={`${title} batch results`}
      focusTargetId={summaryId}
      onClose={onClose}
      closeDisabled={activity === "saving" || activity === "canceling"}
      closeLabel="Back to library"
      footerNote="The library keeps your latest batch results."
      footerActions={
        activity === "saving" ? (
          <Button disabled={pausing} onClick={pause}>
            {pausing ? `Pausing after current ${noun}` : `Pause after current ${noun}`}
          </Button>
        ) : error ? (
          <Button disabled={Boolean(activity)} onClick={() => void run({ action: "inspect" })}>
            Check batch status
          </Button>
        ) : canContinue && !confirming ? (
          <>
            <Button onClick={() => setConfirmKey(batch.operationKey)}>Cancel remaining {noun}s</Button>
            <Button variant="primary" onClick={() => void run({ action: "resume", operationKey: batch.operationKey })}>
              Resume batch
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="source-bulk-editor">
        <p ref={summary} id={summaryId} tabIndex={-1} role="status">
          {activity === "checking"
            ? "Checking latest batch…"
            : activity === "canceling"
              ? `Canceling remaining ${noun}s…`
              : batch
                ? `${saved} saved · ${pending} pending${activity === "saving" ? " · Saving" : ""}`
                : error
                  ? "Batch results are unavailable."
                  : `No ${noun} batch yet.`}
        </p>
        {error ? (
          <InlineMessage tone="error" title="Batch needs attention">
            {error}
          </InlineMessage>
        ) : null}
        {confirming ? (
          <InlineMessage tone="warning" title={`Cancel the remaining ${noun}s?`}>
            <p>Saved {noun} changes will stay in the library.</p>
            <Button
              onClick={() => {
                setConfirmKey(undefined);
                void run({ action: "cancel", operationKey: batch.operationKey });
              }}
            >
              Confirm cancellation
            </Button>
            <Button ref={keepBatch} onClick={() => setConfirmKey(undefined)}>
              Keep batch
            </Button>
          </InlineMessage>
        ) : null}
        {batch ? (
          <ul className="source-bulk-review">
            {batch.items.map((item, index) => (
              <li key={item.assetId}>
                <div className="source-bulk-review-heading">
                  <strong>{item.name || item.originalName || `${title} ${index + 1}`}</strong>
                  <span>{batchStatus[item.status]}</span>
                </div>
                {item.originalName && item.originalName !== item.name ? <p>{item.originalName}</p> : null}
                {item.status === "stale" ? (
                  <p>Open the {noun} to review its latest details before making another change.</p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ComponentEditorDialog>
  );
}

function focusVideoSearch() {
  document.getElementById("video-search")?.focus();
}
