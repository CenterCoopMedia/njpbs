import { MAX_SHOOT_LOCATION_LENGTH, shootLocationProblem } from "./shoot-location";
import { EMPTY_UPLOAD_MEDIA_TAGS, uploadMediaTagsText, type UploadMediaTagDraft } from "./media-tags";
import {
  startVideoUpload,
  findVideoUploadSession,
  cancelVideoUpload,
  reportVideoUploadStopped,
  transferVideo,
  DIFFERENT_FILE_MESSAGE,
  UploadFileMismatchError,
  VideoUploadValidationError,
  type VideoUploadMetadata,
  type VideoUploadResult,
  type VideoUploadSession,
} from "./source-media-upload";
import { HttpError, RequestNotDispatchedError } from "./functions";
import { videoUploadCompletionMessage } from "./upload-destination";
import { cancelFailureMessage, failureMessage } from "./upload-failure";
import { invalidateVideoSearchCorpus } from "./video-search-session-cache";
import { setMediaSourceCount } from "./media-session-cache";
import {
  connectVideoTransfers,
  uploadWorkChanged,
  type UploadCollection,
  type UploadPlacement,
} from "./upload-batch-store";
import { noteCollectionAddition, placeUpload } from "./upload-collections";

// One video transfer queue for each staff account and video source (#282). The queue runs the
// transfers: it holds the chosen files, the abort controllers, the upload slots and the browser
// lock that lets one tab own the queue. The upload dialog shows the queue and its forms; while no
// dialog shows it, the shell upload tray does. A queue outlives the dialog while it holds files or
// runs a transfer, so leaving Media does not stop a transfer. Then it ends and frees the lock for
// other tabs; what staff still need to see moves to the receipts below.
// Queue rows persist in localStorage; file bytes stay in this tab's memory, so a reload or
// sign-out still ends a transfer, and upload-batch-store's warnings count them.

function destinationUnavailable(error: unknown) {
  return error instanceof HttpError && error.status === 404 && error.data.code === "upload_collection_unavailable";
}

export interface TransferDraft {
  name: string;
  description: string;
  credit: string;
  license: string;
  shootLocation?: string;
  tags: UploadMediaTagDraft;
  collection?: UploadCollection;
  metadataUpdateRequested: boolean;
  metadataRequestOverridden?: boolean;
  nameOverridden?: boolean;
  descriptionOverridden?: boolean;
  /** Staff gave this video its own credit or license, so a change for every file leaves it alone. */
  creditOverridden?: boolean;
  licenseOverridden?: boolean;
  shootLocationOverridden?: boolean;
  tagsOverridden?: boolean;
  rightsStatus: "pending" | "complete";
}
/** What the upload form gives a new video: its credit, license and collection for every file. */
export type NewVideoDetails = Partial<Pick<TransferDraft, "credit" | "license" | "collection">>;
export interface Transfer {
  id: string;
  name: string;
  size: number;
  lastModified: number;
  draft?: TransferDraft;
  queued?: boolean;
  startRequested?: boolean;
  session?: VideoUploadSession;
}
export type TransferPhase =
  "checking" | "uploading" | "reconnecting" | "finishing" | "waiting" | "paused" | "error" | "ready";
export interface TransferState {
  phase: TransferPhase;
  bytes: number;
  error?: string;
  /** While "reconnecting": why the transfer waits. It goes on by itself. */
  message?: string;
}
export interface BatchAssignment {
  name: string;
  description: string;
  shootLocation?: string;
  tags: UploadMediaTagDraft;
  metadataUpdateRequested: boolean;
}
export const MAX_TRANSFERS = 20;
export const MAX_ACTIVE_TRANSFERS = 2;
// The built media-preview chunk imports this chunk, and this chunk imports media-tags from it.
// When a route loads media-preview first, this module runs before media-tags, so a load-time
// read of EMPTY_UPLOAD_MEDIA_TAGS here was undefined and the Videos page crashed.
// Keep the batch default free of imported values.
const EMPTY_ASSIGNMENT: BatchAssignment = {
  name: "",
  description: "",
  tags: { committed: "", draft: "" },
  metadataUpdateRequested: false,
};

export function defaultDraft(fileName: string): TransferDraft {
  return {
    name: fileName.replace(/\.[^.]+$/, ""),
    description: "",
    credit: "",
    license: "",
    tags: EMPTY_UPLOAD_MEDIA_TAGS,
    metadataUpdateRequested: false,
    nameOverridden: false,
    descriptionOverridden: false,
    creditOverridden: false,
    licenseOverridden: false,
    tagsOverridden: false,
    rightsStatus: "pending",
  };
}
function restoredTagText(value: unknown): string {
  return typeof value === "string" && value.length <= 2_429 ? value : "";
}

function restoredCollection(value: unknown): TransferDraft["collection"] {
  if (!value || typeof value !== "object") return undefined;
  const { id, name } = value as { id?: unknown; name?: unknown };
  if (typeof id === "string" && /^[0-9a-f]{64}$/.test(id) && typeof name === "string" && name.length <= 120) {
    return { id, name };
  }
  return undefined;
}

function restoredDraft(value: unknown, fileName: string): TransferDraft {
  const fallback = defaultDraft(fileName);
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
  const candidate = value as Partial<Record<keyof TransferDraft, unknown>>;
  const tags =
    typeof candidate.tags === "string"
      ? { draft: candidate.tags }
      : (candidate.tags as Partial<UploadMediaTagDraft> | undefined);
  return {
    name: typeof candidate.name === "string" && candidate.name.length <= 500 ? candidate.name : fallback.name,
    description:
      typeof candidate.description === "string" && candidate.description.length <= 2_000 ? candidate.description : "",
    credit: typeof candidate.credit === "string" && candidate.credit.length <= 500 ? candidate.credit : "",
    license: typeof candidate.license === "string" && candidate.license.length <= 500 ? candidate.license : "",
    ...(typeof candidate.shootLocation === "string" && candidate.shootLocation.length <= MAX_SHOOT_LOCATION_LENGTH
      ? {
          shootLocation: candidate.shootLocation,
          shootLocationOverridden: candidate.shootLocationOverridden === true,
        }
      : {}),
    tags: { committed: restoredTagText(tags?.committed), draft: restoredTagText(tags?.draft) },
    metadataUpdateRequested: candidate.metadataUpdateRequested === true,
    metadataRequestOverridden: candidate.metadataRequestOverridden === true,
    nameOverridden: candidate.nameOverridden !== false,
    descriptionOverridden: candidate.descriptionOverridden !== false,
    // Drafts saved before these flags existed keep the credit and license they have.
    creditOverridden:
      typeof candidate.creditOverridden === "boolean" ? candidate.creditOverridden : Boolean(candidate.credit),
    licenseOverridden:
      typeof candidate.licenseOverridden === "boolean" ? candidate.licenseOverridden : Boolean(candidate.license),
    // Drafts saved before batch tags existed have no flag: their own nonempty tags stay theirs,
    // and empty tags can take the batch tags visibly.
    tagsOverridden:
      typeof candidate.tagsOverridden === "boolean"
        ? candidate.tagsOverridden
        : Boolean(
            uploadMediaTagsText({
              committed: restoredTagText(tags?.committed),
              draft: restoredTagText(tags?.draft),
            }).trim(),
          ),
    rightsStatus: candidate.rightsStatus === "complete" ? "complete" : "pending",
    collection: restoredCollection(candidate.collection),
  };
}
export function draftFor(transfer: Transfer): TransferDraft {
  return transfer.draft ?? defaultDraft(transfer.name);
}
export function metadataFor(transfer: Transfer): VideoUploadMetadata {
  const draft = draftFor(transfer);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const part of uploadMediaTagsText(draft.tags).split(",")) {
    const tag = part.trim();
    const key = tag.toLocaleLowerCase("en-US");
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  const description = draft.description.trim();
  const credit = draft.credit.trim();
  const license = draft.license.trim();
  const shootLocation = draft.shootLocation?.trim();
  return {
    name: draft.name.trim(),
    ...(draft.metadataUpdateRequested ? { metadataUpdateRequested: true } : {}),
    ...(description ? { description } : {}),
    ...(credit ? { credit } : {}),
    ...(license ? { license } : {}),
    ...(shootLocation ? { shootLocation } : {}),
    ...(tags.length ? { tags } : {}),
    rightsStatus: draft.rightsStatus,
  };
}
function metadataErrorFor(transfer: Transfer): string | undefined {
  const metadata = metadataFor(transfer);
  if (!metadata.name) return "Enter a title before uploading.";
  if ((metadata.tags?.length ?? 0) > 30) return "Enter no more than 30 tags.";
  if (metadata.tags?.some((tag) => tag.length > 80)) return "Keep each tag at 80 characters or fewer.";
  return shootLocationProblem(metadata.shootLocation) ?? undefined;
}
function savedTransfers(key: string): Transfer[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item): item is Transfer =>
          item &&
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          Number.isSafeInteger(item.size) &&
          item.size > 0 &&
          Number.isFinite(item.lastModified) &&
          (!item.session || typeof item.session.sessionId === "string"),
      )
      .slice(0, MAX_TRANSFERS)
      .map((item) => ({ ...item, queued: false, draft: restoredDraft(item.draft, item.name) }));
  } catch {
    return [];
  }
}

/** What the queue's current view wants to hear. The queue reads the latest values each time. */
export interface VideoTransferView {
  getIdToken: () => Promise<string>;
  presentation: "inline" | "sheet";
  recordUpload?: ((fileName: string, asset: VideoUploadResult) => void) | null;
  /** The view does not show finished transfers, so they become shell receipts as with no view. */
  receiptsWhileOpen?: boolean;
  onUploaded?: (asset: VideoUploadResult) => void;
  onMoreWork?: (more: boolean) => void;
  onTransferStarted?: () => void;
  onTransferStopped?: (note?: string) => void;
  onCanceled?: (message: string) => void;
  onAdmissionFailed?: (message: string) => void;
  onOwnershipUnavailable?: () => void;
  /** Runs before the rows are replaced, while the old rows are still in the page. */
  onRowsChanging?: (previous: readonly Transfer[], next: readonly Transfer[]) => void;
}

export interface VideoTransferSnapshot {
  transfers: readonly Transfer[];
  states: Readonly<Record<string, TransferState>>;
  active: readonly string[];
  cancelingIds: readonly string[];
  notice: string;
  /** Each upload confirmation is its own event, so a repeated message gets a full interval. */
  completionEvent: number;
  isClearing: boolean;
  ownsQueue: boolean;
  ownershipUnavailable: boolean;
  /** Another tab holds the queue's lock while this tab waits for it. False while the request is only pending. */
  ownershipBlocked: boolean;
  assignment: BatchAssignment;
}

/**
 * A transfer that finished, or stopped with a problem, while no panel showed its queue. The shell
 * tray lists it until staff clear it, and polls a processing viewing copy for its outcome.
 */
export interface VideoTransferReceipt {
  id: string;
  fileName: string;
  sourceId: string;
  getIdToken: () => Promise<string>;
  asset?: VideoUploadResult;
  /** Where the video stands with the collection chosen for it. */
  placement?: UploadPlacement;
  /** The video reached the library, but the queue has no asset details for it. */
  uploaded?: string;
  error?: string;
}

export class VideoTransferQueue {
  readonly key: string;
  readonly sourceId: string;
  readonly storageKey: string;
  private readonly ownerKey: string;
  private rows: Transfer[];
  private readonly files = new Map<string, File>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly busy = new Set<string>();
  private readonly operations = new Map<string, Promise<void>>();
  private readonly cancellations = new Map<string, Promise<boolean>>();
  private readonly pendingMutations = new Set<Promise<unknown>>();
  private readonly listeners = new Set<() => void>();
  /** Rows that arrived through the upload router, so a routed session knows when it is done. */
  readonly routedIds = new Set<string>();
  private clearing = false;
  private ownsQueue = false;
  private alive = true;
  private lastNote = "";
  private completionNotice = "";
  private assignment: BatchAssignment = EMPTY_ASSIGNMENT;
  private lockAbort: AbortController | null = null;
  private lockRequested = false;
  private releaseLock: (() => void) | undefined;
  private snapshot: VideoTransferSnapshot;
  private panel: { readonly current: VideoTransferView } | null = null;
  private idToken: (() => Promise<string>) | null = null;
  private settling = false;

  constructor(userId: string, sourceId: string) {
    this.key = queueKey(userId, sourceId);
    this.sourceId = sourceId;
    this.storageKey = `boardwalk-video-transfers:${userId}:${sourceId}`;
    this.ownerKey = `${this.storageKey}:owner`;
    this.rows = savedTransfers(this.storageKey);
    this.snapshot = {
      transfers: this.rows,
      states: {},
      active: [],
      cancelingIds: [],
      notice: "",
      completionEvent: 0,
      isClearing: false,
      ownsQueue: false,
      ownershipUnavailable: false,
      ownershipBlocked: false,
      assignment: this.assignment,
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  private set(patch: Partial<VideoTransferSnapshot>) {
    if (!this.alive) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
    queuesChanged();
    if (!this.panel) this.settleSoon();
  }

  hasFile(id: string) {
    return this.files.has(id);
  }

  /** The panel that shows this queue, or null while only the shell tray shows it. */
  private get view(): VideoTransferView | null {
    const view = this.panel?.current ?? null;
    if (view) this.idToken = view.getIdToken;
    return view;
  }
  private getIdToken = () => {
    const getIdToken = this.view?.getIdToken ?? this.idToken;
    return getIdToken ? getIdToken() : Promise.reject(new Error("Sign in again to continue this upload."));
  };
  get panelOpen() {
    return this.panel !== null;
  }

  /** File bytes that a reload or sign-out would lose. */
  hasUnsavedWork() {
    return this.busy.size > 0 || this.files.size > 0;
  }
  hasRunningTransfer() {
    return this.busy.size > 0;
  }
  private settleSoon() {
    if (this.settling) return;
    this.settling = true;
    queueMicrotask(() => {
      this.settling = false;
      if (this.panel || !this.alive || this.hasUnsavedWork() || this.pendingMutations.size > 0) return;
      // A problem the queue cannot fix without its panel stays listed after the queue ends.
      for (const row of this.rows) {
        const error = this.snapshot.states[row.id]?.error;
        if (error)
          addReceipt({ id: row.id, fileName: row.name, sourceId: this.sourceId, getIdToken: this.getIdToken, error });
      }
      this.stop();
    });
  }

  /**
   * A panel shows the queue. The first panel takes the browser lock that lets this tab own the
   * queue; the queue keeps it until it stops. The returned function closes the panel: the queue
   * then keeps running while it has work and stops when it has none.
   */
  attach(panel: { readonly current: VideoTransferView }): () => void {
    this.panel = panel;
    this.idToken = panel.current.getIdToken;
    // The panel now shows these rows, so the shell tray drops them.
    queuesChanged();
    if (!this.lockRequested) this.requestLock();
    return () => {
      if (this.panel !== panel) return;
      this.panel = null;
      // Batch defaults belong to the closed form. Staff confirmed leaving them.
      this.assignment = EMPTY_ASSIGNMENT;
      this.set({ assignment: EMPTY_ASSIGNMENT });
      this.settleSoon();
    };
  }

  private requestLock() {
    this.lockRequested = true;
    this.alive = true;
    const abort = new AbortController();
    this.lockAbort = abort;
    const setOwner = (value: boolean, unavailable = false) => {
      this.ownsQueue = value;
      this.set({ ownsQueue: value, ownershipUnavailable: unavailable, ownershipBlocked: false });
      if (unavailable) this.view?.onOwnershipUnavailable?.();
      if (!value) this.abortAll();
    };
    if (!navigator.locks) {
      setOwner(false, true);
      return;
    }
    void navigator.locks
      .request(this.ownerKey, { mode: "exclusive", signal: abort.signal }, async () => {
        if (abort.signal.aborted) return;
        this.rows = savedTransfers(this.storageKey);
        this.set({ transfers: this.rows });
        setOwner(true);
        await new Promise<void>((resolve) => {
          this.releaseLock = resolve;
        });
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setOwner(false, true);
      });
    // A new request waits briefly even when no one holds the lock. Only a holder while this request
    // still waits means another tab owns the queue; until then the dialog says nothing about tabs.
    void navigator.locks
      .query?.()
      .then(({ held = [], pending = [] }) => {
        const waiting = pending.some((lock) => lock.name === this.ownerKey);
        const elsewhere = held.some((lock) => lock.name === this.ownerKey);
        if (waiting && elsewhere && !this.ownsQueue && !abort.signal.aborted) this.set({ ownershipBlocked: true });
      })
      .catch(() => undefined);
  }

  /** Ends the queue: transfers stop, and the lock goes once pending server calls settle. */
  stop() {
    if (!this.alive) return;
    this.lockAbort?.abort();
    this.ownsQueue = false;
    this.abortAll();
    const release = () => this.releaseLock?.();
    void Promise.allSettled([...this.pendingMutations]).then(release);
    this.alive = false;
    this.panel = null;
    forgetVideoTransferQueue(this);
  }

  private abortAll() {
    for (const controller of this.controllers.values()) controller.abort();
  }

  private store(next: Transfer[]) {
    if (this.alive) this.view?.onRowsChanging?.(this.rows, next);
    this.rows = next;
    this.set({ transfers: next });
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(next));
    } catch {
      this.set({ notice: "Browser storage is unavailable. Keep this page open to retain upload progress." });
    }
  }
  private update(id: string, phase: TransferPhase, transferred = 0, error?: string, message?: string) {
    this.set({ states: { ...this.snapshot.states, [id]: { phase, bytes: transferred, error, message } } });
  }
  private clearStates(ids: ReadonlySet<string>) {
    const previous = this.snapshot.states;
    if (![...ids].some((id) => previous[id])) return;
    const next = { ...previous };
    for (const id of ids) delete next[id];
    this.set({ states: next });
  }
  private setActive() {
    this.set({ active: [...this.busy] });
  }
  private setNotice(notice: string) {
    this.set({ notice });
  }

  /** Clears an upload confirmation once its time is up, unless a newer notice replaced it. */
  expireNotice(notice: string) {
    if (this.snapshot.notice === notice) this.setNotice("");
  }
  isCompletionNotice(notice: string) {
    return notice !== "" && notice === this.completionNotice;
  }

  updateDraft(id: string, patch: Partial<TransferDraft> | ((draft: TransferDraft) => Partial<TransferDraft>)) {
    this.store(
      this.rows.map((item) => {
        if (item.id !== id) return item;
        const draft = draftFor(item);
        return { ...item, draft: { ...draft, ...(typeof patch === "function" ? patch(draft) : patch) } };
      }),
    );
    this.clearStates(new Set([id]));
  }
  currentAssignment() {
    return this.assignment;
  }
  /** Refused unless this tab owns the queue: a write here would overwrite another tab's saved rows. */
  updateAssignment(next: BatchAssignment) {
    if (!this.ownsQueue) return false;
    const previous = this.assignment;
    this.assignment = next;
    this.set({ assignment: next });
    this.store(
      this.rows.map((item) => {
        if (item.session || item.queued || item.startRequested !== false || this.busy.has(item.id)) return item;
        const draft = draftFor(item);
        return {
          ...item,
          draft: {
            ...draft,
            ...(next.name !== previous.name && !draft.nameOverridden
              ? { name: next.name.trim() ? next.name : defaultDraft(item.name).name }
              : {}),
            ...(next.description !== previous.description && !draft.descriptionOverridden
              ? { description: next.description }
              : {}),
            ...(next.shootLocation !== previous.shootLocation && !draft.shootLocationOverridden
              ? { shootLocation: next.shootLocation }
              : {}),
            ...(next.tags !== previous.tags && !draft.tagsOverridden ? { tags: next.tags } : {}),
            ...(next.metadataUpdateRequested !== previous.metadataUpdateRequested && !draft.metadataRequestOverridden
              ? { metadataUpdateRequested: next.metadataUpdateRequested }
              : {}),
          },
        };
      }),
    );
    return true;
  }
  private trackMutation<T>(operation: Promise<T>) {
    this.pendingMutations.add(operation);
    const settled = () => {
      this.pendingMutations.delete(operation);
      if (!this.panel) this.settleSoon();
    };
    void operation.then(settled, settled);
    return operation;
  }
  private routedLeft(exceptId?: string) {
    return this.rows.some((item) => this.routedIds.has(item.id)) || [...this.busy].some((id) => id !== exceptId);
  }
  private async run(row: Transfer, file: File) {
    if (this.busy.has(row.id) || this.busy.size >= MAX_ACTIVE_TRANSFERS) return;
    this.busy.add(row.id);
    this.setActive();
    // The row runs again, so an earlier problem receipt for it no longer applies.
    clearProblemReceipt(row.id);
    const controller = new AbortController();
    this.controllers.set(row.id, controller);
    let phase: TransferPhase = "checking";
    let transferred = 0;
    let session = row.session;
    const collectionId = row.draft?.collection?.id;
    // False when a request of this or an earlier run can have made a session on the server.
    let neverStarted = row.startRequested === false;
    this.update(row.id, phase);
    const onWait = (message: string) => {
      phase = "reconnecting";
      this.update(row.id, phase, transferred, undefined, message);
    };
    try {
      if (!session) {
        if (row.startRequested === false) {
          this.store(
            this.rows.map((item) => (item.id === row.id ? { ...item, queued: false, startRequested: true } : item)),
          );
        }
        session = (
          await startVideoUpload(this.getIdToken, this.sourceId, row, metadataFor(row), {
            requestId: row.id,
            signal: controller.signal,
            onWait: (message, error) => {
              if (!(error instanceof RequestNotDispatchedError)) neverStarted = false;
              onWait(message);
            },
            ...(collectionId ? { collectionId } : {}),
          })
        ).upload;
        this.store(this.rows.map((item) => (item.id === row.id ? { ...item, session } : item)));
      }
      const asset = await transferVideo({
        file,
        sourceId: this.sourceId,
        session,
        getIdToken: this.getIdToken,
        signal: controller.signal,
        onProgress: (value) => {
          transferred = value;
          this.update(row.id, phase, value);
        },
        onPhase: (value) => {
          phase = value;
          this.update(row.id, value, transferred);
        },
        onWait,
        onSession: (value) => {
          const clean: VideoUploadSession = {
            sessionId: value.sessionId,
            assetId: value.assetId,
            partSize: value.partSize,
            totalParts: value.totalParts,
            expiresAt: value.expiresAt,
            version: value.version,
          };
          this.store(this.rows.map((item) => (item.id === row.id ? { ...item, session: clean } : item)));
        },
      });
      invalidateVideoSearchCorpus(this.sourceId);
      this.store(this.rows.filter((item) => item.id !== row.id));
      this.files.delete(row.id);
      this.routedIds.delete(row.id);
      this.view?.onMoreWork?.(this.routedLeft(row.id));
      const collection = row.draft?.collection;
      const placed = asset.collectionPlacement;
      if (collection && placed === "added") noteCollectionAddition(collection.id);
      const showsReceipt = !this.panel || this.view?.receiptsWhileOpen;
      // A panel that takes the video back closes, so a video its collection refused is listed in the tray.
      if (this.alive && (showsReceipt || (collection && placed === "unavailable"))) {
        const getIdToken = this.getIdToken;
        const report = (placement: UploadPlacement) => updateReceipt(row.id, { placement });
        const placement: UploadPlacement | undefined =
          !collection || !placed
            ? undefined
            : placed === "added"
              ? { collection, state: "added" }
              : {
                  collection,
                  state: "failed",
                  error: "It may be archived, or your access to it changed.",
                  retry: () =>
                    placeUpload(
                      getIdToken,
                      collection,
                      { backend: "s3", sourceId: this.sourceId, id: asset.id },
                      report,
                    ),
                };
        addReceipt({ id: row.id, fileName: row.name, sourceId: this.sourceId, getIdToken, asset, placement });
      }
      if (this.alive && showsReceipt) {
        setMediaSourceCount(this.sourceId, null);
      } else if (this.alive) {
        this.view?.recordUpload?.(row.name, asset);
        const message = videoUploadCompletionMessage(asset);
        const state = asset.viewingCopy?.state;
        if (state === "ready" || state === "processing") {
          this.completionNotice = message;
          this.set({ notice: message, completionEvent: this.snapshot.completionEvent + 1 });
        }
        this.view?.onUploaded?.(asset);
      }
    } catch (error) {
      if (
        !session &&
        (destinationUnavailable(error) ||
          (neverStarted &&
            (error instanceof RequestNotDispatchedError ||
              error instanceof VideoUploadValidationError ||
              (error instanceof HttpError && [400, 403, 404, 413].includes(error.status)))))
      ) {
        this.store(
          this.rows.map((item) => (item.id === row.id ? { ...item, queued: false, startRequested: false } : item)),
        );
      }
      // A pause is the person's choice, and a wrong file never started. Only a real failure is reported.
      const stopped = this.rows.find((item) => item.id === row.id)?.session;
      if (stopped && !controller.signal.aborted && !(error instanceof UploadFileMismatchError)) {
        void reportVideoUploadStopped(this.getIdToken, this.sourceId, stopped);
      }
      if (error instanceof UploadFileMismatchError) this.files.delete(row.id);
      this.view?.onMoreWork?.(this.routedLeft(row.id));
      this.view?.onTransferStopped?.();
      this.update(
        row.id,
        controller.signal.aborted ? "paused" : "error",
        transferred,
        controller.signal.aborted ? undefined : failureMessage(error, "The upload stopped. Try again."),
      );
    } finally {
      this.busy.delete(row.id);
      this.controllers.delete(row.id);
      this.setActive();
      this.drainQueue();
    }
  }
  private launch(row: Transfer, file: File, staffInitiated = false) {
    if (!this.ownsQueue || this.clearing || this.busy.has(row.id) || this.busy.size >= MAX_ACTIVE_TRANSFERS) return;
    if (!row.session) {
      const error = metadataErrorFor(row);
      if (error) {
        this.update(row.id, "error", 0, error);
        return;
      }
    }
    if (staffInitiated) this.view?.onTransferStarted?.();
    const operation = this.trackMutation(this.run(row, file));
    this.operations.set(row.id, operation);
    void operation.finally(() => {
      if (this.operations.get(row.id) === operation) this.operations.delete(row.id);
    });
  }
  private drainQueue() {
    if (!this.ownsQueue || this.clearing) return;
    for (const row of this.rows) {
      if (this.busy.size >= MAX_ACTIVE_TRANSFERS) return;
      if (!row.queued || this.busy.has(row.id)) continue;
      const file = this.files.get(row.id);
      if (file) this.launch(row, file);
    }
  }
  withAssignment(row: Transfer): Transfer {
    const draft = draftFor(row);
    return {
      ...row,
      draft: {
        ...draft,
        name: draft.name.trim() ? draft.name : this.assignment.name,
        description: draft.description.trim() ? draft.description : this.assignment.description,
        shootLocation: draft.shootLocation?.trim() ? draft.shootLocation : this.assignment.shootLocation,
      },
    };
  }
  private requestStart(row: Transfer, file: File) {
    if (!row.session && row.startRequested === false) {
      const approved = row.queued ? row : this.withAssignment(row);
      const error = metadataErrorFor(approved);
      if (error) {
        this.update(row.id, "error", 0, error);
        return;
      }
      this.clearStates(new Set([row.id]));
      if (!row.queued) {
        this.store(this.rows.map((item) => (item.id === row.id ? { ...approved, queued: true } : item)));
      }
      this.view?.onTransferStarted?.();
      this.drainQueue();
      return;
    }
    this.launch(row, file, true);
  }
  /** Starts or resumes a row. Returns "select-file" when staff must select the original file. */
  resume(row: Transfer): "started" | "select-file" | "refused" {
    if (!this.ownsQueue || this.clearing || (!row.session && row.startRequested === undefined)) return "refused";
    const file = this.files.get(row.id);
    if (!file) return "select-file";
    this.requestStart(row, file);
    return "started";
  }
  pause(id: string) {
    this.controllers.get(id)?.abort();
  }
  startPreparedBatch() {
    const prepared = this.rows.filter(
      (row) => !row.session && row.startRequested === false && !row.queued && this.files.has(row.id),
    );
    const ids = new Set(prepared.map((row) => row.id));
    if (ids.size === 0) return;
    for (const row of prepared) {
      const error = metadataErrorFor(this.withAssignment(row));
      if (error) {
        this.update(row.id, "error", 0, error);
        return;
      }
    }
    this.clearStates(ids);
    this.store(this.rows.map((row) => (ids.has(row.id) ? { ...this.withAssignment(row), queued: true } : row)));
    this.view?.onTransferStarted?.();
    this.drainQueue();
  }
  private async cancel(row: Transfer): Promise<boolean> {
    if (!this.ownsQueue) return false;
    if (this.busy.has(row.id)) {
      const operation = this.operations.get(row.id);
      if (!operation) return false;
      this.controllers.get(row.id)?.abort();
      await operation;
      const current = this.rows.find((item) => item.id === row.id);
      if (!current) return true;
      row = current;
    }
    if (this.busy.has(row.id)) return false;
    this.busy.add(row.id);
    this.setActive();
    this.update(row.id, "finishing");
    let completed = "";
    try {
      let session = row.session;
      if (!session && row.startRequested === undefined) {
        this.store(this.rows.filter((item) => item.id !== row.id));
        this.files.delete(row.id);
        clearProblemReceipt(row.id);
        this.lastNote = this.lastNote
          ? `${this.lastNote} Saved transfer removed from this browser. Server cancellation could not be confirmed.`
          : "Saved transfer removed from this browser. The server did not confirm it. An unfinished upload is deleted from the server within seven days.";
        this.setNotice(this.lastNote);
        if (this.alive && this.rows.length === 0) this.view?.onCanceled?.(this.lastNote);
        return true;
      }
      if (!session && row.startRequested) {
        const collectionId = row.draft?.collection?.id;
        try {
          session = (
            await findVideoUploadSession(this.getIdToken, this.sourceId, row, metadataFor(row), {
              requestId: row.id,
              ...(collectionId ? { collectionId } : {}),
            })
          ).upload;
          this.store(this.rows.map((item) => (item.id === row.id ? { ...item, session } : item)));
        } catch (error) {
          if (!destinationUnavailable(error)) throw error;
        }
      }
      if (session) {
        try {
          await cancelVideoUpload(this.getIdToken, this.sourceId, session);
        } catch (error) {
          if (error instanceof HttpError && error.status === 409 && error.data.code === "upload_completed") {
            completed = `${row.name} is already in the video library. Refresh the library to see it.`;
            this.lastNote = this.lastNote ? `${this.lastNote} ${completed}` : completed;
            this.setNotice(this.lastNote);
          } else if (!(error instanceof HttpError) || ![404, 410].includes(error.status)) throw error;
        }
      }
      this.store(this.rows.filter((item) => item.id !== row.id));
      this.files.delete(row.id);
      clearProblemReceipt(row.id);
      // Cancellation lost the race with completion. Without a panel, only a receipt can say so.
      if (completed && this.alive && (!this.panel || this.view?.receiptsWhileOpen))
        addReceipt({
          id: row.id,
          fileName: row.name,
          sourceId: this.sourceId,
          getIdToken: this.getIdToken,
          uploaded: completed,
        });
      const message = this.lastNote || `${row.name} was canceled.`;
      this.setNotice(message);
      if (this.alive && this.rows.length === 0) this.view?.onCanceled?.(message);
      return true;
    } catch (error) {
      this.update(row.id, "error", 0, cancelFailureMessage(error));
      return false;
    } finally {
      this.busy.delete(row.id);
      this.setActive();
      const routedLeft = this.routedLeft();
      this.view?.onMoreWork?.(routedLeft);
      if (!routedLeft) {
        const note = this.lastNote;
        this.lastNote = "";
        this.view?.onTransferStopped?.(note);
      }
      this.drainQueue();
    }
  }
  private beginCancellation(row: Transfer): Promise<boolean> {
    const existing = this.cancellations.get(row.id);
    if (existing) return existing;
    this.set({ cancelingIds: [...this.snapshot.cancelingIds, row.id] });
    const operation = this.trackMutation(this.cancel(row));
    this.cancellations.set(row.id, operation);
    void operation.finally(() => {
      if (this.cancellations.get(row.id) === operation) this.cancellations.delete(row.id);
      this.set({ cancelingIds: this.snapshot.cancelingIds.filter((id) => id !== row.id) });
    });
    return operation;
  }
  startCancel(row: Transfer) {
    if (!this.ownsQueue || this.clearing) return;
    void this.beginCancellation(row);
  }
  clearQueue() {
    if (!this.ownsQueue || this.clearing || this.rows.length === 0) return;
    this.clearing = true;
    this.set({ isClearing: true });
    const operation = (async () => {
      for (const saved of [...this.rows]) {
        const existing = this.cancellations.get(saved.id);
        if (existing) {
          if (!(await existing)) {
            this.setNotice("Some transfers could not be canceled. Try Clear queue again.");
            break;
          }
          continue;
        }
        const row = this.rows.find((item) => item.id === saved.id);
        if (row && !row.session && row.startRequested === undefined) {
          this.setNotice(
            "Older saved transfers need individual removal. Select Remove saved transfer for each one; the server cannot confirm it.",
          );
          break;
        }
        if (row && !(await this.beginCancellation(row))) {
          this.setNotice("Some transfers could not be canceled. Try Clear queue again.");
          break;
        }
      }
    })().finally(() => {
      if (this.rows.some((row) => row.queued)) {
        this.store(this.rows.map((row) => (row.queued ? { ...row, queued: false } : row)));
      }
      this.clearing = false;
      this.set({ isClearing: false });
    });
    void this.trackMutation(operation);
  }
  /** Staff selected the file again for a saved row. */
  resumeWithFile(id: string, file: File) {
    if (!this.ownsQueue || this.clearing) return;
    const row = this.rows.find((item) => item.id === id);
    if (!row) return;
    if (file.name !== row.name || file.size !== row.size || file.lastModified !== row.lastModified) {
      this.update(row.id, "error", 0, DIFFERENT_FILE_MESSAGE);
      return;
    }
    this.files.set(row.id, file);
    this.requestStart(row, file);
  }
  /** Adds new files as rows that wait for staff to review their details. */
  addFiles(selected: readonly File[], routed = false, starting: NewVideoDetails = {}) {
    if (!this.ownsQueue || this.clearing || !selected.length) return;
    const available = MAX_TRANSFERS - this.rows.length;
    if (selected.length > available) {
      const message = `Add up to ${available} more files to this transfer list.`;
      this.setNotice(message);
      if (routed || this.rows.length === 0 || this.view?.presentation === "sheet")
        this.view?.onAdmissionFailed?.(message);
      return;
    }
    const assignment = this.assignment;
    const additions = selected.map((file) => {
      const row: Transfer = {
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        draft: {
          ...defaultDraft(file.name),
          ...(assignment.name.trim() ? { name: assignment.name } : {}),
          description: assignment.description,
          shootLocation: assignment.shootLocation,
          tags: assignment.tags,
          metadataUpdateRequested: assignment.metadataUpdateRequested,
          ...starting,
        },
        startRequested: false,
      };
      this.files.set(row.id, file);
      return row;
    });
    this.store([...this.rows, ...additions]);
  }
  /** Files from the upload router. Rows added here count toward the routed session. */
  addRoutedFiles(picked: readonly File[], initialBatch: boolean, starting?: NewVideoDetails) {
    const before = new Set(this.rows.map((item) => item.id));
    try {
      this.addFiles(picked, initialBatch, starting);
    } finally {
      for (const item of this.rows) {
        if (!before.has(item.id)) this.routedIds.add(item.id);
      }
    }
  }
}

const queues = new Map<string, VideoTransferQueue>();
let receipts: readonly VideoTransferReceipt[] = [];
const registryListeners = new Set<() => void>();
let registrySnapshot: readonly VideoTransferQueue[] = [];
let registryVersion = 0;
let registryShown = -1;
function queuesChanged() {
  registryVersion += 1;
  for (const listener of registryListeners) listener();
  uploadWorkChanged();
}
function queueKey(userId: string, sourceId: string) {
  return `${userId}\u0000${sourceId}`;
}

/** The queue for one account and source, created on first use. */
export function videoTransferQueue(userId: string, sourceId: string): VideoTransferQueue {
  const key = queueKey(userId, sourceId);
  let queue = queues.get(key);
  if (!queue) {
    queue = new VideoTransferQueue(userId, sourceId);
    // The queue announces itself on its first change, so creating one during a render
    // does not update other components mid-render.
    queues.set(key, queue);
  }
  return queue;
}

function addReceipt(receipt: VideoTransferReceipt) {
  receipts = [...receipts.filter((item) => item.id !== receipt.id), receipt];
  queuesChanged();
}

function clearProblemReceipt(id: string) {
  if (receipts.some((item) => item.id === id && item.error)) clearVideoTransferReceipt(id);
}

export function videoTransferReceipts(): readonly VideoTransferReceipt[] {
  return receipts;
}

export function clearVideoTransferReceipt(id: string) {
  receipts = receipts.filter((item) => item.id !== id);
  queuesChanged();
}

/** The status poll answered for a receipt's processing viewing copy. */
export function updateVideoTransferReceipt(id: string, asset: VideoUploadResult) {
  updateReceipt(id, { asset });
}

function updateReceipt(id: string, patch: Partial<VideoTransferReceipt>) {
  receipts = receipts.map((item) => (item.id === id ? { ...item, ...patch } : item));
  queuesChanged();
}

export function subscribeVideoTransfers(listener: () => void) {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

/** Every live queue. A new array whenever any queue changes, for useSyncExternalStore. */
export function videoTransferQueues(): readonly VideoTransferQueue[] {
  if (registryShown !== registryVersion) {
    registryShown = registryVersion;
    registrySnapshot = [...queues.values()];
  }
  return registrySnapshot;
}

function forgetVideoTransferQueue(queue: VideoTransferQueue) {
  if (queues.get(queue.key) !== queue) return;
  queues.delete(queue.key);
  queuesChanged();
}

// A release replaces every file of the build, and an open tab can no longer fetch the old ones.
// Loading another build's rows module would also bring that build's copy of this store, without
// this tab's transfers. So the shell tray's video rows load with this store, while this build's
// files are still there; the shell asks for them only when a panel closes. If this first load
// fails, the shell's request tries once more.
function importShellRows() {
  return import("../components/media/ShellVideoTransfers");
}
let shellRows = importShellRows();
shellRows.catch(() => undefined);

connectVideoTransfers({
  // Receipts are left out: a finished video is in its library, and a failed row stays saved, so
  // Videos shows it.
  hiddenTransfers: () => {
    const hidden = [...queues.values()]
      .filter((queue) => !queue.panelOpen && queue.getSnapshot().transfers.length > 0)
      .map((queue) => {
        const { transfers, active, cancelingIds } = queue.getSnapshot();
        // Every row that is not running waits for staff, except a queued one, which starts by itself.
        const waiting = transfers.filter((row) => !active.includes(row.id) && !row.queued).length;
        // A row being canceled is in the active set, but it is not uploading.
        const uploading = active.filter((id) => !cancelingIds.includes(id)).length;
        return { sourceId: queue.sourceId, fileName: transfers[0].name, uploading, waiting };
      });
    return hidden.length ? JSON.stringify(hidden) : "";
  },
  landedVideos: (sourceId) => receipts.filter((receipt) => receipt.asset && receipt.sourceId === sourceId).length,
  loadShellRows: () => shellRows.catch(() => (shellRows = importShellRows())),
  hasUnsavedWork: () =>
    [...queues.values()].some((queue) => queue.hasUnsavedWork()) ||
    receipts.some((receipt) => receipt.placement && receipt.placement.state !== "added"),
  hasRunning: () => [...queues.values()].some((queue) => queue.hasRunningTransfer()),
  // Sign-out ends every transfer: the next account must not inherit them or their receipts.
  stopAll: () => {
    for (const queue of [...queues.values()]) queue.stop();
    receipts = [];
    queuesChanged();
  },
});
