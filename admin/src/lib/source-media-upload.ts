import { measureUsage, VIDEO_START_ACTIONS, VIDEO_TRANSFER_ACTIONS } from "./boardwalk-usage";
import { HttpError, postFunction, RequestNotDispatchedError } from "./functions";
import { recordReportRequest } from "./report-diagnostics";
import type { SourceMediaAssetSummary, SourceMediaMarker } from "./source-media";
import { connectionFailed } from "./upload-failure";
import { throughInterruptions, type Interruption } from "./wait-for-connection";
import { delay, whenItsTurn } from "./wait-for-turn";

const STORAGE_UNREACHABLE_MESSAGE =
  "Boardwalk answers, but this network does not reach the video storage. Use another network to continue.";
export const DIFFERENT_FILE_MESSAGE = "This is a different file. Choose the original file to continue the upload.";
export class UploadFileMismatchError extends Error {}
export class VideoUploadValidationError extends Error {}
export class VideoUploadCompletedError extends Error {
  constructor(readonly asset: SourceMediaAssetSummary) {
    super(
      "The saved upload already finished. Review file history. To replace it with another file, choose that file again.",
    );
  }
}

export const MAX_VIDEO_FILE_BYTES = 250 * 1024 ** 3;
const MAX_VIDEO_PART_BYTES = 64 * 1024 ** 2;
const CONTROL_REQUEST_TIMEOUT_MS = 75_000;
const MAX_PART_RETRIES = 2;
// Ends one request whose bytes stopped moving, as on a dead Wi-Fi connection; the part is then sent again. A part has
// no time limit while its bytes move: with one, a connection slower than 1.3 Mbit/s never finished a video (#2432).
const PART_STALLED_MS = 300_000;

export class VideoPartRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** No answer came back. */
    readonly unanswered = false,
  ) {
    super(message);
  }
}

/** Boardwalk itself did not answer in time. */
class ControlRequestTimeoutError extends VideoPartRequestError {
  constructor() {
    super("The server did not answer in time. Try again.", false, true);
  }
}

/**
 * What stopped a request, or null when the answer is final. After an earlier request of the same work left this
 * browser, a security check that cannot finish is a connection that is not back yet.
 */
function interruptionOf(error: unknown, sentBefore: boolean): Interruption | null {
  if (error instanceof RequestNotDispatchedError) {
    if (connectionFailed(error.cause)) return "unreachable";
    return sentBefore ? "failed" : null;
  }
  if (error instanceof ControlRequestTimeoutError || connectionFailed(error)) return "unreachable";
  // The parts go to the video storage, and Boardwalk answered just before that. The next try asks Boardwalk again and
  // gets new addresses for the parts: an address ends after 15 minutes, for example while the computer sleeps.
  if (error instanceof VideoPartRequestError) return "failed";
  if (!(error instanceof HttpError)) return null;
  // The sign-in was renewed while the request was on its way.
  if (error.sessionContinues) return "failed";
  // With a code or a saved upload the server decided something, also when the status is a 503.
  if (error.data.code !== undefined || error.data.upload !== undefined) return null;
  return [408, 429].includes(error.status) || error.status >= 500 ? "failed" : null;
}

async function controlRequest<T>(request: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const bounded = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(CONTROL_REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(CONTROL_REQUEST_TIMEOUT_MS);
  bounded.throwIfAborted();
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<T>((_, reject) => {
    onAbort = () => reject(bounded.reason);
    bounded.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([request(bounded), aborted]);
  } catch (error) {
    if (bounded.aborted && !signal?.aborted) {
      throw new ControlRequestTimeoutError();
    }
    throw error;
  } finally {
    bounded.removeEventListener("abort", onAbort);
  }
}

export interface VideoUploadMetadata {
  metadataUpdateRequested?: boolean;
  name: string;
  description?: string;
  credit?: string;
  license?: string;
  shootLocation?: string;
  tags?: string[];
  rightsStatus?: "pending" | "complete";
  markers?: SourceMediaMarker[];
}
export interface VideoUploadSession {
  sessionId: string;
  assetId: string;
  partSize: number;
  totalParts: number;
  expiresAt: string;
  version: number;
}
export type VideoUploadResult = SourceMediaAssetSummary & {
  collectionPlacement?: "added" | "unavailable";
};
interface CompletedPart {
  partNumber: number;
  etag: string;
  checksumSha256: string;
}
interface SignedPart {
  partNumber: number;
  url: string;
  expiresAt: string;
  requiredHeaders: Record<string, string>;
}
interface PreparedPartBatch {
  numbers: number[];
  slices: Blob[];
  checksums: string[];
}
type ResumeResponse =
  | { success: true; asset: VideoUploadResult }
  | {
      success: true;
      upload: VideoUploadSession & {
        completedParts: CompletedPart[];
        originalName: string;
        sizeBytes: number;
        lastModified: number;
      };
    };

async function checksum(blob: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  return btoa(String.fromCharCode(...digest));
}

async function prepareNextPartBatch(
  file: File,
  numbers: number[],
  partSize: number,
  signal: AbortSignal,
): Promise<PreparedPartBatch> {
  const slices = numbers.map((number) => file.slice((number - 1) * partSize, Math.min(number * partSize, file.size)));
  const checksums: string[] = [];
  // Read one part at a time. The next batch can overlap active PUTs without
  // retaining another whole upload window in ArrayBuffers.
  for (const slice of slices) {
    signal.throwIfAborted();
    checksums.push(await checksum(slice));
    signal.throwIfAborted();
  }
  return { numbers, slices, checksums };
}

type SettledPreparation = { status: "fulfilled"; value: PreparedPartBatch } | { status: "rejected"; reason: unknown };

function settlePreparation(preparation: Promise<PreparedPartBatch>): Promise<SettledPreparation> {
  return preparation.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (reason) => ({ status: "rejected" as const, reason }),
  );
}

const PART_UPLOAD = "/video-part-upload";

function putPart(part: SignedPart, body: Blob, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    let stalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const bytesMoved = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        abort();
      }, PART_STALLED_MS);
    };
    const finish = (error?: Error) => {
      clearTimeout(stallTimer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    // The status goes to the request list of a problem report. Staff do not see it, and the signed address stays out.
    const startedAt = performance.now();
    const record = (status: number) => recordReportRequest(PART_UPLOAD, status, performance.now() - startedAt);
    request.open("PUT", part.url);
    for (const [key, value] of Object.entries(part.requiredHeaders)) request.setRequestHeader(key, value);
    request.upload.onprogress = (event) => {
      bytesMoved();
      progress(event.loaded);
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        finish();
        return;
      }
      record(request.status);
      const retryable =
        request.status === 408 ||
        request.status === 429 ||
        request.status >= 500 ||
        (request.status === 400 && /<Code>\s*RequestTimeout\s*<\/Code>/.test(request.responseText));
      finish(new VideoPartRequestError("Part of this video did not upload. Try again.", retryable));
    };
    request.onerror = () => {
      record(0);
      finish(new VideoPartRequestError("The connection was interrupted. Try again.", true, true));
    };
    request.onabort = () => {
      if (!stalled) {
        finish(new DOMException("Upload paused", "AbortError"));
        return;
      }
      record(0);
      finish(new VideoPartRequestError("The connection was interrupted. Try again.", true, true));
    };
    if (signal.aborted) {
      finish(new DOMException("Upload paused", "AbortError"));
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    bytesMoved();
    request.send(body);
  });
}

async function uploadPart(
  part: SignedPart,
  body: Blob,
  signal: AbortSignal,
  progress: (bytes: number) => void,
): Promise<void> {
  for (let retry = 0; ; retry++) {
    try {
      await putPart(part, body, signal, progress);
      return;
    } catch (error) {
      if (signal.aborted || !(error instanceof VideoPartRequestError) || !error.retryable || retry >= MAX_PART_RETRIES)
        throw error;
      progress(0);
      await delay(1_000 * 2 ** retry, signal);
    }
  }
}

function videoMimeType(file: Pick<File, "name">): string {
  const extensions: Record<string, string> = {
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mpeg: "video/mpeg",
    mpg: "video/mpeg",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    wmv: "video/x-ms-wmv",
    mxf: "application/mxf",
  };
  const inferred = extensions[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
  if (!inferred)
    throw new VideoUploadValidationError("Choose an MP4, MOV, WebM, MPEG, MKV, AVI, WMV, or MXF video file.");
  return inferred;
}

type StartVideoUploadArgs = [
  token: string | null | (() => Promise<string>),
  sourceId: string,
  file: Pick<File, "name" | "size" | "lastModified">,
  metadata: VideoUploadMetadata,
  options?: {
    requestId?: string;
    signal?: AbortSignal;
    /** Says why the upload waits before it starts, and which error stopped the last try. */
    onWait?: (message: string, error: unknown) => void;
    collectionId?: string;
    replacement?: { assetId: string; expectedVersion: number; confirmed: true };
  },
];

/**
 * Starts a person's video upload and records it in Boardwalk usage. With a request id the server gives the same upload
 * to each try, so only such a start waits for the connection.
 */
export function startVideoUpload(...args: StartVideoUploadArgs) {
  checkVideoSize(args[2]);
  const { requestId, signal, onWait } = args[4] ?? {};
  const start = () => requestVideoUploadStart(...args);
  let sent = false;
  const interruption = (error: unknown) => {
    sent ||= !(error instanceof RequestNotDispatchedError);
    return interruptionOf(error, sent);
  };
  return measureUsage(VIDEO_START_ACTIONS, signal, () =>
    requestId === undefined ? start() : throughInterruptions(start, { signal, interruption, onWait }),
  );
}

/** Finds the session of an upload whose start response was lost, so it can be canceled. Records no usage. */
export function findVideoUploadSession(...args: StartVideoUploadArgs) {
  return requestVideoUploadStart(...args);
}

function checkVideoSize(file: Pick<File, "size">) {
  if (file.size > MAX_VIDEO_FILE_BYTES)
    throw new VideoUploadValidationError(
      "Browser uploads support videos up to 250 GiB. Ask an administrator to import larger files.",
    );
}

function requestVideoUploadStart(...[token, sourceId, file, metadata, options = {}]: StartVideoUploadArgs) {
  checkVideoSize(file);
  return controlRequest(async (signal) => {
    const idToken = typeof token === "function" ? await token() : token;
    signal.throwIfAborted();
    return postFunction<{ success: true; upload: VideoUploadSession }>(
      "cmsStartSourceMediaUpload",
      idToken,
      {
        sourceId,
        ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
        originalName: file.name,
        mimeType: videoMimeType(file),
        sizeBytes: file.size,
        lastModified: file.lastModified,
        ...(options.replacement ? { replacement: options.replacement } : { metadata }),
        ...(options.collectionId ? { collectionId: options.collectionId } : {}),
      },
      {},
      { appCheck: true, signal },
    );
  }, options.signal);
}

/**
 * A lost answer to a signing request leaves an old session version here. The server refuses it and
 * answers with the current one, so the cancel is sent once more.
 */
export async function cancelVideoUpload(
  token: string | null | (() => Promise<string>),
  sourceId: string,
  session: VideoUploadSession,
) {
  const cancel = (version: number) =>
    controlRequest(async (signal) => {
      const idToken = typeof token === "function" ? await token() : token;
      signal.throwIfAborted();
      return postFunction<{ success: true; canceled: true }>(
        "cmsCancelSourceMediaUpload",
        idToken,
        { sourceId, sessionId: session.sessionId, version },
        {},
        { appCheck: true, signal },
      );
    });
  try {
    return await cancel(session.version);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 409 || typeof error.data.version !== "number") throw error;
    return cancel(error.data.version);
  }
}

interface TransferVideoRequest {
  file: File;
  sourceId: string;
  session: VideoUploadSession;
  getIdToken: () => Promise<string>;
  signal: AbortSignal;
  onProgress: (bytes: number) => void;
  onSession: (session: VideoUploadSession) => void;
  onPhase: (phase: "checking" | "uploading" | "finishing" | "waiting") => void;
  /** Says why a transfer that still runs waits. The next phase ends the wait. */
  onWait?: (message: string) => void;
  requireActiveSession?: boolean;
}

/**
 * Tells the server that a transfer failed, so Home can say that it stopped (#2010). It is best
 * effort: without the report Home says "not finished".
 */
export async function reportVideoUploadStopped(
  getIdToken: () => Promise<string>,
  sourceId: string,
  session: VideoUploadSession,
): Promise<void> {
  try {
    await controlRequest(async (signal) =>
      postFunction(
        "cmsResumeSourceMediaUpload",
        await getIdToken(),
        { sourceId, sessionId: session.sessionId, version: session.version, stopped: true },
        {},
        { appCheck: true, signal },
      ),
    );
  } catch {
    // The transfer row already tells the person what happened.
  }
}

/**
 * Sends the video and stays with it through interruptions. Each try asks Boardwalk which parts are stored and goes on
 * from there, so nothing is sent twice after a lost answer.
 */
export function transferVideo(request: TransferVideoRequest): Promise<VideoUploadResult> {
  const { signal, onWait } = request;
  const run: TransferRun = { checksums: new Map(), answered: false, partsSent: 0 };
  let partsBefore = 0;
  return measureUsage(VIDEO_TRANSFER_ACTIONS, signal, () =>
    throughInterruptions(() => transferVideoOnce(request, run), {
      signal,
      interruption: (error) => interruptionOf(error, run.answered),
      gotFurther: () => {
        const further = run.partsSent > partsBefore;
        partsBefore = run.partsSent;
        return further;
      },
      onWait,
    }).catch((error: unknown) => {
      if (error instanceof VideoPartRequestError && error.unanswered)
        throw new VideoPartRequestError(STORAGE_UNREACHABLE_MESSAGE, false);
      throw error;
    }),
  );
}

/** What the tries of one transfer know from each other. */
interface TransferRun {
  /** The checksum of each part that this run read from the file, so a new try does not read a long video again. */
  checksums: Map<number, string>;
  /** Boardwalk knew this upload and accepted the file. */
  answered: boolean;
  partsSent: number;
}

async function transferVideoOnce(
  {
    file,
    sourceId,
    session,
    getIdToken,
    signal,
    onProgress,
    onSession,
    onPhase,
    requireActiveSession = false,
  }: TransferVideoRequest,
  run: TransferRun,
): Promise<VideoUploadResult> {
  const resumed = await controlRequest(async (requestSignal) => {
    const token = await getIdToken();
    requestSignal.throwIfAborted();
    return postFunction<ResumeResponse>(
      "cmsResumeSourceMediaUpload",
      token,
      { sourceId, sessionId: session.sessionId },
      {},
      { appCheck: true, signal: requestSignal },
    );
  }, signal);
  if ("asset" in resumed) {
    // After this run's own last step, a finished upload is the result and not an earlier one.
    if (requireActiveSession && !run.answered) throw new VideoUploadCompletedError(resumed.asset);
    return resumed.asset;
  }
  const state = resumed.upload;
  if (!Number.isSafeInteger(state.partSize) || state.partSize < 1 || state.partSize > MAX_VIDEO_PART_BYTES) {
    throw new Error("This upload cannot continue. Cancel it, then upload the video again.");
  }
  if (state.originalName !== file.name || state.sizeBytes !== file.size || state.lastModified !== file.lastModified) {
    throw new UploadFileMismatchError(DIFFERENT_FILE_MESSAGE);
  }
  run.answered = true;
  onPhase("checking");
  onSession(state);
  let version = state.version;
  const completed = new Map(state.completedParts.map((part) => [part.partNumber, part]));
  let uploadedBytes = 0;
  const pending: number[] = [];
  // Check every retained part against the reselected file before mixing old and new bytes.
  for (let number = 1; number <= state.totalParts; number++) {
    signal.throwIfAborted();
    const slice = file.slice((number - 1) * state.partSize, Math.min(number * state.partSize, file.size));
    const old = completed.get(number);
    if (!old) {
      pending.push(number);
      continue;
    }
    if (run.checksums.get(number) === old.checksumSha256) {
      uploadedBytes += slice.size;
      continue;
    }
    if ((await checksum(slice)) !== old.checksumSha256)
      throw new UploadFileMismatchError(
        "This file differs from the original upload. Select the original file or cancel this transfer.",
      );
    run.checksums.set(number, old.checksumSha256);
    uploadedBytes += slice.size;
    onProgress(uploadedBytes);
  }
  onPhase("uploading");
  onProgress(uploadedBytes);
  const concurrency = Math.max(1, Math.min(3, Math.floor((48 * 1024 ** 2) / state.partSize)));
  const initialNumbers = pending.slice(0, concurrency);
  const initialSlices = initialNumbers.map((number) =>
    file.slice((number - 1) * state.partSize, Math.min(number * state.partSize, file.size)),
  );
  let prepared: PreparedPartBatch = {
    numbers: initialNumbers,
    slices: initialSlices,
    checksums: await Promise.all(initialSlices.map(checksum)),
  };
  signal.throwIfAborted();
  for (let offset = 0; offset < pending.length; offset += concurrency) {
    signal.throwIfAborted();
    const { numbers, slices, checksums } = prepared;
    numbers.forEach((number, index) => run.checksums.set(number, checksums[index]));
    const signed = await controlRequest(async (requestSignal) => {
      const token = await getIdToken();
      requestSignal.throwIfAborted();
      return postFunction<{ success: true; version: number; parts: SignedPart[] }>(
        "cmsSignSourceMediaUploadParts",
        token,
        {
          sourceId,
          sessionId: session.sessionId,
          version,
          parts: numbers.map((partNumber, index) => ({
            partNumber,
            sizeBytes: slices[index].size,
            checksumSha256: checksums[index],
          })),
        },
        {},
        { appCheck: true, signal: requestSignal },
      );
    }, signal);
    version = signed.version;
    onSession({ ...state, version });
    const preparationController = new AbortController();
    const nextOffset = offset + concurrency;
    const nextPreparation =
      nextOffset < pending.length
        ? settlePreparation(
            prepareNextPartBatch(
              file,
              pending.slice(nextOffset, nextOffset + concurrency),
              state.partSize,
              AbortSignal.any([signal, preparationController.signal]),
            ),
          )
        : null;
    const progress = new Map<number, number>();
    const batch = new AbortController();
    const abortBatch = () => batch.abort();
    signal.addEventListener("abort", abortBatch, { once: true });
    if (signal.aborted) batch.abort();
    try {
      const results = await Promise.allSettled(
        numbers.map(async (number, index) => {
          const part = signed.parts.find((item) => item.partNumber === number);
          if (!part) throw new VideoPartRequestError("The server did not accept part of this video. Try again.", false);
          try {
            await uploadPart(part, slices[index], batch.signal, (bytes) => {
              progress.set(number, bytes);
              onProgress(uploadedBytes + [...progress.values()].reduce((sum, value) => sum + value, 0));
            });
            run.partsSent += 1;
          } catch (error) {
            batch.abort();
            throw error;
          }
        }),
      );
      const rejected = results.filter((result) => result.status === "rejected");
      const failure = rejected.find((result) => result.reason?.name !== "AbortError") ?? rejected[0];
      if (failure?.status === "rejected") throw failure.reason;
      uploadedBytes += slices.reduce((sum, slice) => sum + slice.size, 0);
      onProgress(uploadedBytes);
    } catch (error) {
      preparationController.abort();
      throw error;
    } finally {
      signal.removeEventListener("abort", abortBatch);
    }
    if (nextPreparation) {
      const result = await nextPreparation;
      if (result.status === "rejected") throw result.reason;
      prepared = result.value;
    }
  }
  signal.throwIfAborted();
  onPhase("finishing");
  // The bytes are stored now. A wait for a free place sends nothing twice.
  const result = await whenItsTurn(
    () =>
      controlRequest(async (requestSignal) => {
        const token = await getIdToken();
        requestSignal.throwIfAborted();
        return postFunction<{ success: true; asset: VideoUploadResult }>(
          "cmsCompleteSourceMediaUpload",
          token,
          { sourceId, sessionId: session.sessionId, version },
          {},
          { appCheck: true, signal: requestSignal },
        );
      }, signal),
    { signal, onWait: () => onPhase("waiting") },
  );
  return result.asset;
}
