// The library upload queue: files, their details, validation and the upload loop. The upload
// dialog and the post editor picker's form share it, so both upload the same way (#1490).
import { EMPTY_UPLOAD_MEDIA_TAGS, uploadMediaTagsText, type UploadMediaTagDraft } from "../../lib/media-tags";
import { useEffect, useRef, useState, type FormEvent, type MutableRefObject } from "react";
import type { MediaCategoryDefinition, MediaAssetSummary, UploadMediaMetadata } from "../../lib/functions";
import {
  AUDIO_UPLOAD_MIME_TYPE,
  IMAGE_UPLOAD_MIME_TYPES,
  binnedDuplicate,
  normalizeMediaTags,
  validateMediaUploadFile,
} from "../../lib/media-upload";
import {
  libraryFileKind,
  SAVED_BEFORE_STOP_MESSAGE,
  sendKeptFile,
  uploadFailure,
  uploadSavedMessage,
  type MediaUploader,
} from "../../lib/library-upload";
import { photoFilePlace } from "../../lib/photo-file-place";
import { shootLocationProblem } from "../../lib/shoot-location";
import { dropUploadFile, keepUploadFile, noteUploadFailure } from "../../lib/upload-file-store";
import { splitUploadFiles, unsupportedUploadMessage, VIDEO_UPLOAD_ACCEPT } from "../../lib/upload-destination";
import { routeChosenFiles } from "../../lib/upload-router";
import {
  attachUploadOwner,
  acceptRetriedUpload,
  keepFailedUpload,
  newUploadOwner,
  publishUploadQueue,
  setUploadBatchRunning,
  setUploadController,
  setUploadOwnerDirty,
  retryDetailsFor,
  updateUploadRow,
  type SavedBeforeStop,
  type UploadCollection,
  type UploadFormDraftStore,
} from "../../lib/upload-batch-store";

export interface MediaUploadInitialState {
  file?: File;
  name?: string;
  category?: string;
  categories?: string[];
  description?: string;
  altText?: string;
  license?: string;
  credit?: string;
  tags?: string;
  metadataUpdateRequested?: boolean;
  optimizeToWebp?: boolean;
  uploading?: boolean;
}

export interface MediaUploadBatchFailure {
  fileName: string;
  message: string;
}

export interface MediaUploadBatchReuse {
  fileName: string;
  asset: MediaAssetSummary;
}

/** The receipt for a batch closed before every file finished. */
export function partialUploadReceipt(
  succeeded: MediaAssetSummary[],
  reused: MediaUploadBatchReuse[],
): MediaUploadBatchReceipt {
  return { succeeded, failed: [], ...(reused.length > 0 ? { reused } : {}) };
}

export interface MediaUploadBatchReceipt {
  succeeded: MediaAssetSummary[];
  failed: MediaUploadBatchFailure[];
  /** Succeeded files that matched an existing asset. Also listed in succeeded. */
  reused?: MediaUploadBatchReuse[];
}

export type MediaUploadQueueStatus = "pending" | "uploading" | "succeeded" | "failed";

export interface MediaUploadQueueProjection {
  id: string;
  name: string;
  status: MediaUploadQueueStatus;
  message?: string;
  asset: MediaAssetSummary | null;
}

/** Who gave a file its credit or license: the form's starting value, staff for every file, or staff for this file. */
type RightsSource = "start" | "all" | "file";
/** For the credit and the license: staff changed the value for every file. */
type BatchRightsTyped = Record<"credit" | "license", boolean>;

interface MediaUploadQueueItem {
  id: string;
  file: File | null;
  name: string;
  category: string;
  assignedCategories: string[];
  description: string;
  altText: string;
  license: string;
  licenseSource: RightsSource;
  credit: string;
  creditSource: RightsSource;
  shootLocation: string;
  /** The place came from the photo file, so a place typed for every file replaces it. */
  shootLocationFromFile?: boolean;
  tags: UploadMediaTagDraft;
  metadataUpdateRequested: boolean;
  metadataRequestOverridden: boolean;
  optimizeToWebp: boolean;
  /** The collection this file goes to once it uploads. */
  collection?: UploadCollection;
  status: MediaUploadQueueStatus;
  error: string | null;
  /** The file failed on its way to the server, so the same file and details can be sent again. */
  sendAgain?: boolean;
  asset: MediaAssetSummary | null;
  /** The file was already in the library, and its existing asset was used. */
  reused: boolean;
  /** The file was saved, but the server's answer did not arrive. */
  answerLost?: boolean;
  savedBeforeStop?: SavedBeforeStop;
}

interface IntakeError {
  fileName: string;
  message: string;
}

/** The credit, license and WebP choice that every file starts with. */
export interface UploadBatchValues {
  credit: string;
  license: string;
  optimizeToWebp: boolean;
}

/** The unsaved part of a closed form: files that are not uploading, and the batch details. */
interface MediaUploadFormDraft {
  items: MediaUploadQueueItem[];
  nextItemId: number;
  batchTitle: string;
  batchDescription: string;
  batchShootLocation: string;
  batchMetadataRequested: boolean;
  batchLicense: string;
  batchCredit: string;
  batchRightsTyped: BatchRightsTyped;
  batchOptimizeToWebp: boolean;
  appliedIncoming: readonly File[] | null;
  pendingIncoming: readonly File[];
}

export type MediaUploadScope = "document" | "library" | "image" | "images-and-documents" | "audio";

export const SCOPED_UPLOAD_ACCEPT: Record<Exclude<MediaUploadScope, "library">, string> = {
  document: "application/pdf,.pdf",
  image: [...IMAGE_UPLOAD_MIME_TYPES].join(","),
  "images-and-documents": [...IMAGE_UPLOAD_MIME_TYPES, "application/pdf", VIDEO_UPLOAD_ACCEPT].join(","),
  audio: `audio/wav,audio/x-wav,audio/wave,audio/vnd.wave,.wav,${VIDEO_UPLOAD_ACCEPT}`,
};

function validateScopedUploadFile(file: File, scope: MediaUploadScope): string | null {
  if (scope === "document" && file.type !== "application/pdf") return "Choose a PDF file.";
  if (scope === "audio" && file.type !== AUDIO_UPLOAD_MIME_TYPE) {
    return IMAGE_UPLOAD_MIME_TYPES.has(file.type) || file.type === "application/pdf"
      ? "Upload images and PDFs from Images."
      : "Choose a WAV file in Audio.";
  }
  if (scope === "images-and-documents" && !IMAGE_UPLOAD_MIME_TYPES.has(file.type) && file.type !== "application/pdf") {
    return file.type === AUDIO_UPLOAD_MIME_TYPE ? "Upload WAV files from Audio." : "Choose an image or PDF in Images.";
  }
  return validateMediaUploadFile(file, scope === "image");
}

export function uploadHeading(scope: MediaUploadScope): string {
  if (scope === "document") return "Upload PDFs";
  if (scope === "image") return "Upload images";
  if (scope === "images-and-documents") return "Choose images or PDFs";
  if (scope === "audio") return "Choose WAV audio";
  return "Upload media";
}

export function queueStatusLabel(status: MediaUploadQueueStatus): string {
  switch (status) {
    case "uploading":
      return "Uploading";
    case "succeeded":
      return "Uploaded";
    case "failed":
      return "Failed";
    default:
      return "Pending";
  }
}

export function queueStatusTone(status: MediaUploadQueueStatus): "neutral" | "pending" | "success" | "failed" {
  switch (status) {
    case "uploading":
      return "pending";
    case "succeeded":
      return "success";
    case "failed":
      return "failed";
    default:
      return "neutral";
  }
}

function itemMatchesInitialState(item: MediaUploadQueueItem, initial: MediaUploadQueueItem): boolean {
  return (
    item.file === initial.file &&
    item.name === initial.name &&
    item.category === initial.category &&
    JSON.stringify(item.assignedCategories) === JSON.stringify(initial.assignedCategories) &&
    item.description === initial.description &&
    item.altText === initial.altText &&
    item.license === initial.license &&
    item.credit === initial.credit &&
    item.shootLocation === initial.shootLocation &&
    item.tags.committed === initial.tags.committed &&
    item.tags.draft === initial.tags.draft &&
    item.metadataUpdateRequested === initial.metadataUpdateRequested &&
    item.optimizeToWebp === initial.optimizeToWebp
  );
}

function itemIsBlankPlaceholder(
  item: MediaUploadQueueItem,
  defaultCategory: string,
  batch: UploadBatchValues,
): boolean {
  return (
    item.file === null &&
    item.name === "" &&
    item.category === defaultCategory &&
    item.assignedCategories.length === 1 &&
    item.assignedCategories[0] === defaultCategory &&
    item.description === "" &&
    item.altText === "" &&
    item.license === batch.license &&
    item.licenseSource !== "file" &&
    item.credit === batch.credit &&
    item.creditSource !== "file" &&
    item.shootLocation === "" &&
    !uploadMediaTagsText(item.tags) &&
    !item.metadataUpdateRequested &&
    item.optimizeToWebp === batch.optimizeToWebp &&
    item.status === "pending" &&
    item.error === null &&
    item.asset === null
  );
}

export interface MediaUploadQueueOptions {
  defaultCategory: string;
  onBatchComplete?: (receipt: MediaUploadBatchReceipt) => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Called per committed file; `reuse` is set when an existing file was used. */
  onUploaded: (asset: MediaAssetSummary, reuse?: MediaUploadBatchReuse) => void;
  canUploadCategory: (category: string) => boolean;
  categories: readonly MediaCategoryDefinition[];
  uploadMedia: MediaUploader;
  uploadController?: MutableRefObject<AbortController | null>;
  initialState?: MediaUploadInitialState;
  imagesOnly?: boolean;
  /** Limits a tab-owned form to the kinds that remain visible in that tab. */
  uploadScope?: MediaUploadScope;
  /** Videos chosen here are sent to Videos. */
  onVideoFiles?: (files: readonly File[]) => void;
  /** Library files chosen somewhere else. Applied when the array identity changes. */
  incomingFiles?: readonly File[] | null;
  addFilesRef?: MutableRefObject<((files: readonly File[]) => void) | null>;
  /** A read-only projection for route-owned presentation such as the upload tray. */
  onQueueChange?: (queue: readonly MediaUploadQueueProjection[]) => void;
  /** Keeps unsaved work when the form closes and restores it when it opens again. */
  draftStore?: UploadFormDraftStore;
  /** A host that follows this form's uploads after it closes names its owner. */
  owner?: string;
  /** The collection a newly added file starts with. */
  newFileCollection?: () => UploadCollection | undefined;
  /** Adds an uploaded file to its collection. Also runs for a file that was already in the library. */
  onPlace?: (id: string, asset: MediaAssetSummary, collection: UploadCollection) => void;
}

export function useMediaUploadQueue({
  defaultCategory,
  onBatchComplete,
  onDirtyChange,
  onUploaded,
  canUploadCategory,
  categories,
  uploadMedia,
  uploadController,
  initialState,
  imagesOnly = false,
  uploadScope = "library",
  onVideoFiles,
  incomingFiles,
  addFilesRef,
  onQueueChange,
  draftStore,
  owner: hostOwner,
  newFileCollection,
  onPlace,
}: MediaUploadQueueOptions) {
  const resolvedUploadScope = imagesOnly ? "image" : uploadScope;
  const internalController = useRef<AbortController | null>(null);
  const activeController = uploadController ?? internalController;
  const stopBatchRequested = useRef(false);
  const filePlaces = useRef(new WeakMap<File, string>());
  const [owner] = useState(() => hostOwner ?? newUploadOwner());
  const [restored] = useState(() => draftStore?.peek() as MediaUploadFormDraft | undefined);
  const itemCounter = useRef(restored?.nextItemId ?? 1);
  const completionReported = useRef(false);
  const [initialBatch] = useState<UploadBatchValues>(() => ({
    credit: initialState?.credit ?? "",
    license: initialState?.license ?? "",
    optimizeToWebp: initialState?.optimizeToWebp ?? true,
  }));
  const [batchLicense, setBatchLicense] = useState(restored?.batchLicense ?? initialBatch.license);
  const [batchCredit, setBatchCredit] = useState(restored?.batchCredit ?? initialBatch.credit);
  const [batchRightsTyped, setBatchRightsTyped] = useState<BatchRightsTyped>(
    restored?.batchRightsTyped ?? { credit: false, license: false },
  );
  const [batchOptimizeToWebp, setBatchOptimizeToWebp] = useState(
    restored?.batchOptimizeToWebp ?? initialBatch.optimizeToWebp,
  );
  const [batchTitle, setBatchTitle] = useState(restored?.batchTitle ?? "");
  const [batchDescription, setBatchDescription] = useState(restored?.batchDescription ?? "");
  const [batchShootLocation, setBatchShootLocation] = useState(restored?.batchShootLocation ?? "");
  const [batchMetadataRequested, setBatchMetadataRequested] = useState(restored?.batchMetadataRequested ?? false);
  const makeItem = (file: File | null, seed?: Partial<MediaUploadQueueItem>): MediaUploadQueueItem => ({
    id: `media-upload-${itemCounter.current++}`,
    file,
    name: seed?.name ?? "",
    category: seed?.category ?? defaultCategory,
    assignedCategories: seed?.assignedCategories ?? [defaultCategory],
    description: seed?.description ?? "",
    altText: seed?.altText ?? "",
    license: seed?.license ?? batchLicense,
    licenseSource: seed?.licenseSource ?? (batchRightsTyped.license ? "all" : "start"),
    credit: seed?.credit ?? batchCredit,
    creditSource: seed?.creditSource ?? (batchRightsTyped.credit ? "all" : "start"),
    shootLocation: seed?.shootLocation ?? "",
    shootLocationFromFile: seed?.shootLocationFromFile,
    tags: seed?.tags ?? EMPTY_UPLOAD_MEDIA_TAGS,
    metadataUpdateRequested: seed?.metadataUpdateRequested ?? batchMetadataRequested,
    metadataRequestOverridden: seed?.metadataRequestOverridden ?? false,
    optimizeToWebp: seed?.optimizeToWebp ?? batchOptimizeToWebp,
    // A retried file keeps its own choice, also when that choice was no collection.
    collection: seed && "collection" in seed ? seed.collection : newFileCollection?.(),
    status: seed?.status ?? "pending",
    error: seed?.error ?? null,
    asset: seed?.asset ?? null,
    reused: seed?.reused ?? false,
  });
  const [items, setItems] = useState<MediaUploadQueueItem[]>(
    () =>
      restored?.items ?? [
        makeItem(initialState?.file ?? null, {
          name: initialState?.name ?? "",
          category: initialState?.category ?? defaultCategory,
          assignedCategories: initialState?.categories ?? [initialState?.category ?? defaultCategory],
          description: initialState?.description ?? "",
          altText: initialState?.altText ?? "",
          license: initialState?.license ?? "",
          credit: initialState?.credit ?? "",
          tags: { committed: "", draft: initialState?.tags ?? "" },
          metadataUpdateRequested: initialState?.metadataUpdateRequested ?? false,
          optimizeToWebp: initialState?.optimizeToWebp ?? true,
          status: initialState?.uploading ? "uploading" : "pending",
        }),
      ],
  );
  // A restored draft is unsaved work, so it is compared with a blank form, not with itself.
  const [initialItemValue] = useState(() => (restored ? makeItem(null) : items[0]));
  const initialItem = useRef(initialItemValue);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [intakeErrors, setIntakeErrors] = useState<IntakeError[]>([]);
  const [pendingIncoming, setPendingIncoming] = useState<readonly File[]>(restored?.pendingIncoming ?? []);
  const pendingIncomingRef = useRef<readonly File[]>(restored?.pendingIncoming ?? []);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploadingBatch, setUploadingBatch] = useState(false);
  const [stopping, setStopping] = useState(false);
  const current = items[currentIndex] ?? items[0];
  const uploading = items.some((item) => item.status === "uploading");
  const busy = uploading || uploadingBatch;
  const realItems = items.filter((item) => item.file);
  const succeeded = realItems.filter((item) => item.status === "succeeded");
  const failed = realItems.filter((item) => item.status === "failed");
  const pending = realItems.filter((item) => item.status === "pending");
  const completedQueue = realItems.length > 0 && realItems.every((item) => item.status === "succeeded");
  // An upload in flight, and a running batch with its details and remaining files, finish
  // after the form closes, so they are not unsaved work. A credit, license or WebP choice for
  // every file is not work on its own either: without a file there is nothing to lose.
  const dirty =
    (!uploadingBatch &&
      (batchTitle !== "" || batchDescription !== "" || batchShootLocation !== "" || batchMetadataRequested)) ||
    pendingIncoming.length > 0 ||
    items.some((item) => {
      if (item.status === "succeeded" || item.status === "uploading") return false;
      if (uploadingBatch && item.status === "pending") return false;
      // Removing the last queued file deliberately returns the form to its pristine empty
      // placeholder. Its generated id is implementation detail, not an unsaved user change.
      const batch = { credit: batchCredit, license: batchLicense, optimizeToWebp: batchOptimizeToWebp };
      if (itemIsBlankPlaceholder(item, defaultCategory, batch)) {
        return false;
      }
      if (item.id !== initialItem.current.id) {
        return true;
      }
      return !itemMatchesInitialState(item, initialItem.current);
    });

  useEffect(() => {
    onDirtyChange(dirty);
    if (draftStore) setUploadOwnerDirty(owner, dirty);
    return () => {
      onDirtyChange(false);
      setUploadOwnerDirty(owner, false);
    };
  }, [dirty, draftStore, onDirtyChange, owner]);

  // A closed form's upload keeps running for the shell tray, but its host has moved on: the
  // host's callbacks must not act on a later form or a surface that is gone.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const detach = attachUploadOwner(owner);
    return () => {
      mounted.current = false;
      detach();
    };
  }, [owner]);

  useEffect(() => {
    const queued = items.filter((item): item is MediaUploadQueueItem & { file: File } => Boolean(item.file));
    const queue = queued.map((item) => ({
      id: item.id,
      name: item.file.name,
      status: item.status,
      ...(item.error ? { message: item.error } : {}),
      ...(item.savedBeforeStop ? { message: SAVED_BEFORE_STOP_MESSAGE, savedBeforeStop: item.savedBeforeStop } : {}),
      asset: item.asset,
      kind: libraryFileKind(item.file),
    }));
    // The shell tray may outlive this form's receipt, so its row carries what the form says about a saved file.
    publishUploadQueue(
      owner,
      queue.map((row, index) => {
        const { answerLost, asset, reused } = queued[index];
        if (!asset || row.message) return row;
        return { ...row, message: uploadSavedMessage(row.name, { answerLost, asset, reusedDuplicate: reused }) };
      }),
    );
    onQueueChange?.(queue);
  }, [items, onQueueChange, owner]);

  // A retried file this form committed no longer needs its kept row in the shell tray.
  useEffect(() => {
    for (const item of items) if (item.file) acceptRetriedUpload(item.file);
  }, [items]);

  useEffect(() => {
    setPreviewUrl(null);
    if (!current?.file || !current.file.type.startsWith("image/") || typeof URL.createObjectURL !== "function") {
      return;
    }
    const url = URL.createObjectURL(current.file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [current?.file]);

  function updateCurrent(
    patch: Partial<MediaUploadQueueItem> | ((item: MediaUploadQueueItem) => Partial<MediaUploadQueueItem>),
  ) {
    setItems((existing) =>
      existing.map((item, index) =>
        index === currentIndex ? { ...item, ...(typeof patch === "function" ? patch(item) : patch) } : item,
      ),
    );
  }

  function updateBatchLicense(nextLicense: string) {
    // A space typed after a default leaves it the same, so it is still the default.
    if (nextLicense === batchLicense) return;
    setBatchLicense(nextLicense);
    setBatchRightsTyped((typed) => ({ ...typed, license: true }));
    setItems((existing) =>
      existing.map((item) =>
        item.licenseSource !== "file" && item.status !== "uploading" && item.status !== "succeeded"
          ? {
              ...item,
              license: nextLicense,
              licenseSource: "all",
            }
          : item,
      ),
    );
  }

  /** Changes the credit of every waiting file, except one that staff gave its own credit. */
  function updateBatchCredit(credit: string) {
    if (credit === batchCredit) return;
    setBatchCredit(credit);
    setBatchRightsTyped((typed) => ({ ...typed, credit: true }));
    setItems((existing) =>
      existing.map((item) =>
        item.creditSource !== "file" && item.status !== "uploading" && item.status !== "succeeded"
          ? { ...item, credit, creditSource: "all" }
          : item,
      ),
    );
  }

  function updateBatchOptimizeToWebp(optimizeToWebp: boolean) {
    setBatchOptimizeToWebp(optimizeToWebp);
    setItems((existing) =>
      existing.map((item) =>
        item.status === "uploading" || item.status === "succeeded" ? item : { ...item, optimizeToWebp },
      ),
    );
  }

  function receiptFor(queue: readonly MediaUploadQueueItem[]): MediaUploadBatchReceipt {
    const reused = queue.flatMap((item) =>
      item.file && item.asset && item.reused ? [{ fileName: item.file.name, asset: item.asset }] : [],
    );
    return {
      // Two files can resolve to one existing asset; list that asset once.
      succeeded: queue.flatMap((item, index) =>
        item.asset && queue.findIndex((other) => other.asset?.id === item.asset?.id) === index ? [item.asset] : [],
      ),
      failed: queue.flatMap((item) =>
        item.file && item.status === "failed"
          ? [
              {
                fileName: item.file.name,
                message: item.error ?? "The media file could not be uploaded.",
              },
            ]
          : [],
      ),
      ...(reused.length > 0 ? { reused } : {}),
    };
  }

  function completeBatch(queue: readonly MediaUploadQueueItem[]) {
    if (!mounted.current || completionReported.current || pendingIncomingRef.current.length > 0) return;
    completionReported.current = true;
    onBatchComplete?.(receiptFor(queue));
  }

  function takeFiles(fileList: FileList | readonly File[] | null) {
    if (resolvedUploadScope === "image" || resolvedUploadScope === "document") addFiles(fileList);
    else routeChosenFiles(fileList ?? []);
  }

  function addFiles(fileList: FileList | readonly File[] | null) {
    const selected = Array.from(fileList ?? []);
    if (selected.length === 0 || busy) return;
    const routed = splitUploadFiles(selected);
    if (resolvedUploadScope === "library" && routed.video.length) {
      onVideoFiles?.(routed.video);
    }
    completionReported.current = false;
    const accepted: File[] = [];
    const rejected: IntakeError[] =
      resolvedUploadScope === "library"
        ? routed.unsupported.map((file) => ({
            fileName: file.name,
            message: unsupportedUploadMessage(file.name),
          }))
        : [];
    const candidates =
      resolvedUploadScope === "library" ? routed.library : [...routed.library, ...routed.video, ...routed.unsupported];
    candidates.forEach((file) => {
      const validationError = validateScopedUploadFile(file, resolvedUploadScope);
      if (validationError) {
        rejected.push({ fileName: file.name, message: validationError });
        return;
      }
      // A file retried twice from the shell tray arrives twice; the form holds it once.
      if (accepted.includes(file) || realItems.some((item) => item.file === file)) return;
      accepted.push(file);
    });
    setIntakeErrors(rejected);
    if (accepted.length === 0) return;
    if (completedQueue) onDirtyChange(true);
    // A file retried from the shell tray brings back the details staff entered for it. They are
    // read here, not in the updater, which StrictMode runs twice.
    const retried = new Map(
      accepted.map((file) => {
        const kept = retryDetailsFor(file) as MediaUploadQueueItem | undefined;
        return [file, kept && { ...kept, status: "pending" as const, error: null, asset: null, reused: false }];
      }),
    );
    setItems((existing) => {
      const placeholder =
        existing.length === 1 && existing[0].file === null && existing[0].status === "pending" ? existing[0] : null;
      const seed = placeholder
        ? {
            name: placeholder.name,
            category: placeholder.category,
            assignedCategories: placeholder.assignedCategories,
            description: placeholder.description,
            altText: placeholder.altText,
            license: placeholder.license,
            licenseSource: placeholder.licenseSource,
            credit: placeholder.credit,
            creditSource: placeholder.creditSource,
            shootLocation: placeholder.shootLocation,
            tags: placeholder.tags,
            metadataUpdateRequested: placeholder.metadataUpdateRequested,
            metadataRequestOverridden: placeholder.metadataRequestOverridden,
            optimizeToWebp: placeholder.optimizeToWebp,
          }
        : undefined;
      const additions = accepted.map((file) => makeItem(file, retried.get(file) ?? seed));
      const replaceCompleted =
        existing.some((item) => item.file) &&
        existing.filter((item) => item.file).every((item) => item.status === "succeeded");
      const next = placeholder || replaceCompleted ? additions : [...existing, ...additions];
      setCurrentIndex(placeholder || replaceCompleted ? 0 : existing.length);
      return next;
    });
    for (const file of accepted) if (!retried.get(file)) void fillPlaceFromFile(file);
  }

  /** Starts a photo with the city saved in it. A place that staff typed or cleared stays. */
  function withFilePlace(item: MediaUploadQueueItem): MediaUploadQueueItem {
    const shootLocation = item.file && filePlaces.current.get(item.file);
    const untouched = item.status === "pending" && !item.shootLocation && item.shootLocationFromFile === undefined;
    return shootLocation && untouched ? { ...item, shootLocation, shootLocationFromFile: true } : item;
  }

  async function fillPlaceFromFile(file: File) {
    const place = await photoFilePlace(file);
    if (!place) return;
    filePlaces.current.set(file, place);
    setItems((existing) => existing.map(withFilePlace));
  }

  /** A file's own place. Empty when the place typed for every file replaces the one from the file. */
  function ownPlace(item: MediaUploadQueueItem) {
    return item.shootLocationFromFile && batchShootLocation.trim() ? "" : item.shootLocation;
  }

  if (addFilesRef) addFilesRef.current = addFiles;
  const pendingAddFiles = useRef(addFiles);
  pendingAddFiles.current = addFiles;
  const [appliedIncoming, setAppliedIncoming] = useState<readonly File[] | null>(restored?.appliedIncoming ?? null);
  const latest = useRef({
    items,
    dirty,
    uploadingBatch,
    batchTitle,
    batchDescription,
    batchShootLocation,
    batchMetadataRequested,
    batchLicense,
    batchCredit,
    batchRightsTyped,
    batchOptimizeToWebp,
    appliedIncoming,
    pendingIncoming,
  });
  latest.current = {
    items,
    dirty,
    uploadingBatch,
    batchTitle,
    batchDescription,
    batchShootLocation,
    batchMetadataRequested,
    batchLicense,
    batchCredit,
    batchRightsTyped,
    batchOptimizeToWebp,
    appliedIncoming,
    pendingIncoming,
  };
  useEffect(() => {
    if (!draftStore) return;
    draftStore.claim();
    return () => {
      const state = latest.current;
      if (!state.dirty) {
        draftStore.release(null);
        return;
      }
      // An upload in flight, and a running batch's remaining files, finish without the form.
      // A fileless item is the placeholder; its edits are unsaved work too.
      const kept = state.items.filter(
        (item) =>
          !item.file ||
          (item.status !== "succeeded" &&
            item.status !== "uploading" &&
            !(state.uploadingBatch && item.status === "pending")),
      );
      draftStore.release({
        items:
          kept.length > 0
            ? kept
            : [
                makeItem(null, {
                  license: state.batchLicense,
                  licenseSource: state.batchRightsTyped.license ? "all" : "start",
                  credit: state.batchCredit,
                  creditSource: state.batchRightsTyped.credit ? "all" : "start",
                  optimizeToWebp: state.batchOptimizeToWebp,
                  metadataUpdateRequested: state.batchMetadataRequested,
                }),
              ],
        nextItemId: itemCounter.current,
        batchTitle: state.batchTitle,
        batchDescription: state.batchDescription,
        batchShootLocation: state.batchShootLocation,
        batchMetadataRequested: state.batchMetadataRequested,
        batchLicense: state.batchLicense,
        batchCredit: state.batchCredit,
        batchRightsTyped: state.batchRightsTyped,
        batchOptimizeToWebp: state.batchOptimizeToWebp,
        appliedIncoming: state.appliedIncoming,
        pendingIncoming: state.pendingIncoming,
      } satisfies MediaUploadFormDraft);
    };
    // makeItem only reads refs and the batch defaults captured in the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStore]);
  if (incomingFiles && incomingFiles !== appliedIncoming) {
    setAppliedIncoming(incomingFiles);
    if (incomingFiles.length > 0) {
      if (busy || pendingIncomingRef.current.length > 0) {
        pendingIncomingRef.current = [...pendingIncomingRef.current, ...incomingFiles];
        setPendingIncoming(pendingIncomingRef.current);
      } else addFiles(incomingFiles);
    }
  }
  useEffect(() => {
    if (busy || pendingIncoming.length === 0) return;
    const files = pendingIncomingRef.current;
    pendingIncomingRef.current = [];
    setPendingIncoming([]);
    pendingAddFiles.current(files);
  }, [busy, pendingIncoming]);

  function findNextPending(queue: readonly MediaUploadQueueItem[], afterIndex: number): number {
    const following = queue.findIndex((item, index) => index > afterIndex && item.status === "pending");
    if (following >= 0) return following;
    return queue.findIndex((item) => item.status === "pending");
  }

  function continueBatch() {
    const nextIndex = findNextPending(items, currentIndex);
    if (nextIndex >= 0) setCurrentIndex(nextIndex);
  }

  function removeCurrent() {
    if (current) removeItem(current.id);
  }

  function removeItem(id: string) {
    const removed = items.findIndex((item) => item.id === id);
    if (removed < 0 || busy || items[removed].status === "succeeded") return;
    if (items[removed].file) void dropUploadFile(items[removed].file);
    const next = items.filter((_, index) => index !== removed);
    if (next.length === 0) {
      setItems([makeItem(null)]);
      setCurrentIndex(0);
      return;
    }
    setItems(next);
    setCurrentIndex(Math.min(removed < currentIndex ? currentIndex - 1 : currentIndex, next.length - 1));
    if (
      next.some((item) => item.status === "succeeded") &&
      !next.some((item) => item.status === "pending" || item.status === "failed")
    ) {
      completeBatch(next);
    }
  }

  /** The details staff entered, with the batch title, description and place where the file has none. */
  function typedDetails(item: MediaUploadQueueItem) {
    return {
      ...item,
      file: null,
      asset: null,
      name: item.name.trim() || batchTitle.trim(),
      description: item.description.trim() || batchDescription.trim(),
      shootLocation: ownPlace(item).trim() || batchShootLocation.trim(),
      shootLocationFromFile: item.shootLocationFromFile && !batchShootLocation.trim(),
    };
  }

  /** What the server receives for a file, or why it cannot be sent. */
  function prepareUpload(
    item: MediaUploadQueueItem & { file: File },
  ): { metadata: UploadMediaMetadata; error: null } | { metadata: null; error: string } {
    const fileError = validateScopedUploadFile(item.file, resolvedUploadScope);
    if (fileError) return { metadata: null, error: fileError };
    const category = item.category.trim().toLocaleLowerCase("en-US");
    const selectedCategory = categories.find((candidate) => candidate.id === category);
    if (!selectedCategory?.active || !selectedCategory.canUpload || !canUploadCategory(category)) {
      return { metadata: null, error: "Choose a category you can upload to." };
    }
    const tagResult = normalizeMediaTags(uploadMediaTagsText(item.tags));
    if (tagResult.error) return { metadata: null, error: tagResult.error };
    // Extra categories are discovery guidance. Keep the authorized primary category and
    // omit stale choices rather than preventing an otherwise valid upload.
    const additionalCategories = item.assignedCategories
      .filter((id) => id !== category && categories.some((candidate) => candidate.id === id && candidate.active))
      .slice(0, 7);
    const { name, description, shootLocation: typedLocation } = typedDetails(item);
    // Only a photo was shot somewhere: a place typed for every file leaves out the PDFs and audio.
    const shootLocation = item.file.type.startsWith("image/") ? typedLocation : "";
    const locationProblem = shootLocationProblem(shootLocation);
    if (locationProblem) return { metadata: null, error: locationProblem };
    return {
      error: null,
      metadata: {
        name: name || undefined,
        metadataUpdateRequested: item.metadataUpdateRequested,
        category,
        categories: [category, ...additionalCategories],
        description: description || undefined,
        altText: item.file.type === AUDIO_UPLOAD_MIME_TYPE ? undefined : item.altText.trim() || undefined,
        license: item.license.trim() || undefined,
        credit: item.credit.trim() || undefined,
        shootLocation: shootLocation || undefined,
        tags: tagResult.tags,
        imageProcessing:
          item.optimizeToWebp && (item.file.type === "image/jpeg" || item.file.type === "image/png")
            ? "webp"
            : undefined,
      },
    };
  }

  /** Keeps a file in the browser from the moment staff send it, so a reload does not lose it. */
  function keepInBrowser(item: MediaUploadQueueItem) {
    if (!item.file) return;
    void keepUploadFile(item.file, {
      metadata: prepareUpload({ ...item, file: item.file }).metadata,
      details: typedDetails(item),
      collection: item.collection,
    });
  }

  // A closed form cannot show a failure, so the shell tray keeps the file and its details for a
  // retry.
  function keepIfClosed(item: MediaUploadQueueItem, sendAgain: boolean) {
    const { file, id, collection } = item;
    if (mounted.current || !file) return;
    const { metadata } = prepareUpload({ ...item, file });
    const details = typedDetails(item);
    const send =
      sendAgain && metadata
        ? () => sendKeptFile({ owner, id, file, metadata, details, collection, upload: uploadMedia, place: onPlace })
        : undefined;
    keepFailedUpload(owner, id, file, details, send);
  }

  async function uploadItem(
    queue: readonly MediaUploadQueueItem[],
    index: number,
    onSuccess?: (nextQueue: readonly MediaUploadQueueItem[]) => void,
  ): Promise<{ queue: MediaUploadQueueItem[]; stopped: boolean }> {
    const item = queue[index];
    if (!item?.file || item.status === "succeeded") {
      return { queue: [...queue], stopped: false };
    }
    const prepared = prepareUpload({ ...item, file: item.file });
    if (prepared.error !== null) {
      const validationError = prepared.error;
      const failedQueue = queue.map((candidate, candidateIndex) =>
        candidateIndex === index
          ? {
              ...candidate,
              status: "failed" as const,
              error: validationError,
              sendAgain: false,
            }
          : candidate,
      );
      setItems(failedQueue);
      updateUploadRow(owner, item.id, { status: "failed", message: validationError });
      void noteUploadFailure(item.file, validationError, true);
      keepIfClosed(item, false);
      return { queue: failedQueue, stopped: false };
    }

    const uploadingQueue = queue.map((candidate, candidateIndex) =>
      candidateIndex === index ? { ...candidate, status: "uploading" as const, error: null } : candidate,
    );
    setItems(uploadingQueue);
    const controller = new AbortController();
    activeController.current = controller;
    setUploadController(owner, controller);
    updateUploadRow(owner, item.id, { status: "uploading", message: undefined, binned: undefined });
    try {
      const response = await uploadMedia(item.file, prepared.metadata, controller.signal, (message) =>
        updateUploadRow(owner, item.id, { message }),
      );
      // The file was saved before the stop reached the server.
      const savedBeforeStop = controller.signal.aborted ? { recycle: response.recycle } : undefined;
      const next = uploadingQueue.map((candidate, candidateIndex) =>
        candidateIndex === index
          ? {
              ...candidate,
              status: "succeeded" as const,
              error: null,
              asset: response.asset,
              reused: response.reusedDuplicate === true,
              answerLost: response.answerLost,
              savedBeforeStop,
            }
          : candidate,
      );
      setItems(next);
      void dropUploadFile(item.file);
      updateUploadRow(owner, item.id, {
        status: "succeeded",
        message: savedBeforeStop ? SAVED_BEFORE_STOP_MESSAGE : uploadSavedMessage(item.file.name, response),
        asset: response.asset,
        savedBeforeStop,
      });
      if (item.collection) onPlace?.(item.id, response.asset, item.collection);
      if (mounted.current) {
        onUploaded(
          response.asset,
          response.reusedDuplicate ? { fileName: item.file.name, asset: response.asset } : undefined,
        );
      }
      if (!savedBeforeStop) onSuccess?.(next);
      return { queue: next, stopped: savedBeforeStop !== undefined };
    } catch (uploadError) {
      const { message, needsChanges } = uploadFailure(uploadError, controller.signal.aborted);
      const sendAgain = !needsChanges;
      const failedQueue = uploadingQueue.map((candidate, candidateIndex) =>
        candidateIndex === index
          ? {
              ...candidate,
              status: "failed" as const,
              error: message,
              sendAgain,
            }
          : candidate,
      );
      setItems(failedQueue);
      updateUploadRow(owner, item.id, { status: "failed", message, binned: binnedDuplicate(uploadError) });
      void noteUploadFailure(item.file, message, needsChanges);
      keepIfClosed(item, sendAgain);
      return { queue: failedQueue, stopped: controller.signal.aborted };
    } finally {
      if (activeController.current === controller) {
        activeController.current = null;
      }
      setStopping(false);
      setUploadController(owner, null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Portal submit events still bubble through a surrounding record form.
    event.stopPropagation();
    if (!current?.file || busy || current.status === "succeeded") return;
    keepInBrowser(current);
    await uploadItem(items, currentIndex, (nextQueue) => {
      const nextPendingIndex = findNextPending(nextQueue, currentIndex);
      if (nextPendingIndex >= 0) {
        setCurrentIndex(nextPendingIndex);
        return;
      }
      const nextFailureIndex = nextQueue.findIndex((item) => item.status === "failed");
      if (nextFailureIndex >= 0) setCurrentIndex(nextFailureIndex);
      else completeBatch(nextQueue);
    });
  }

  /** Uploads every pending file, and one failed file when its id is given. */
  async function uploadAllFiles(retryId?: string) {
    let queue = items.map((item) =>
      item.id === retryId && item.status === "failed" ? { ...item, status: "pending" as const, error: null } : item,
    );
    if (busy || !queue.some((item) => item.file && item.status === "pending")) return;
    stopBatchRequested.current = false;
    for (const item of queue) if (item.status === "pending") keepInBrowser(item);
    setUploadingBatch(true);
    setUploadBatchRunning(owner, true);
    let stopped = false;
    try {
      while (!stopBatchRequested.current) {
        const nextIndex = queue.findIndex((item) => item.status === "pending");
        if (nextIndex < 0) break;
        setCurrentIndex(nextIndex);
        // A slow drive can answer after the batch starts, and the batch works on its own list.
        const result = await uploadItem(queue.map(withFilePlace), nextIndex);
        queue = result.queue;
        if (result.stopped) {
          stopped = true;
          break;
        }
      }
    } finally {
      // Files the batch never reached are kept too, before the store marks them not uploaded.
      for (const item of queue) if (item.status === "pending") keepIfClosed(item, true);
      setUploadBatchRunning(owner, false);
    }
    setUploadingBatch(false);
    if (stopped || stopBatchRequested.current) return;
    const firstFailureIndex = queue.findIndex((item) => item.status === "failed");
    if (firstFailureIndex >= 0) {
      setCurrentIndex(firstFailureIndex);
      return;
    }
    completeBatch(queue);
  }

  const activeFileNumber = current?.file ? currentIndex + 1 : 0;
  const canEditCurrent = Boolean(current && current.status !== "succeeded" && !busy);
  // Audio has no alt text or image processing.
  const currentIsAudio = current?.file?.type === AUDIO_UPLOAD_MIME_TYPE;
  const currentIsDocument = resolvedUploadScope === "document" || current?.file?.type === "application/pdf";
  const nextPendingIndex = findNextPending(items, currentIndex);
  function stop() {
    stopBatchRequested.current = true;
    const controller = activeController.current;
    if (controller) setStopping(true);
    controller?.abort();
    if (!controller && current) updateCurrent({ status: "failed", error: "The upload was canceled." });
  }
  function setBatchMetadataRequestedForAll(checked: boolean) {
    setBatchMetadataRequested(checked);
    setItems((existing) =>
      existing.map((item) =>
        !item.metadataRequestOverridden && item.status !== "uploading" && item.status !== "succeeded"
          ? { ...item, metadataUpdateRequested: checked }
          : item,
      ),
    );
  }
  function setCollectionForAll(collection: UploadCollection | undefined) {
    setItems((existing) =>
      existing.map((item) =>
        item.status === "uploading" || item.status === "succeeded" ? item : { ...item, collection },
      ),
    );
  }
  /** Clears every file that is not uploading and the batch details. */
  function discard() {
    if (busy) return;
    for (const item of items) if (item.file) void dropUploadFile(item.file);
    setItems([makeItem(null, { ...initialBatch, creditSource: "start", licenseSource: "start" })]);
    setBatchRightsTyped({ credit: false, license: false });
    setCurrentIndex(0);
    setIntakeErrors([]);
    setBatchTitle("");
    setBatchDescription("");
    setBatchShootLocation("");
    setBatchMetadataRequested(false);
    setBatchLicense(initialBatch.license);
    setBatchCredit(initialBatch.credit);
    setBatchOptimizeToWebp(initialBatch.optimizeToWebp);
  }
  return {
    activeFileNumber,
    addFiles,
    batchDescription,
    batchShootLocation,
    batchLicense,
    batchCredit,
    batchOptimizeToWebp,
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
    setIntakeErrors,
    items,
    nextPendingIndex,
    owner,
    ownPlace,
    pending,
    pendingIncoming,
    previewUrl,
    realItems,
    removeCurrent,
    removeItem,
    setBatchMetadataRequestedForAll,
    setCollectionForAll,
    resolvedUploadScope,
    setBatchDescription,
    setBatchShootLocation,
    setBatchMetadataRequested,
    setBatchTitle,
    setCurrentIndex,
    setDraggingFiles,
    setItems,
    stop,
    stopping,
    submit,
    succeeded,
    takeFiles,
    updateBatchCredit,
    updateBatchLicense,
    updateBatchOptimizeToWebp,
    updateCurrent,
    uploadAllFiles,
    uploading,
    uploadingBatch,
  };
}

export type MediaUploadQueue = ReturnType<typeof useMediaUploadQueue>;
