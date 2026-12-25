import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectReportDiagnostics } from "../src/lib/report-diagnostics";
import { createHash, webcrypto } from "node:crypto";
import { CONNECTION_FAILED_MESSAGE, HttpError, postFunction, RequestNotDispatchedError } from "../src/lib/functions";
import { OFFLINE_MESSAGE, RECONNECTING_MESSAGE } from "../src/lib/upload-wait";
import { transferVideo, startVideoUpload, MAX_VIDEO_FILE_BYTES, UploadFileMismatchError, VideoUploadCompletedError } from "../src/lib/source-media-upload";
vi.mock("../src/lib/firebase", () => ({ auth: { currentUser: null }, firebaseConfig: { projectId: "demo-njpbs" }, getRequiredAppCheckToken: async () => null }));
vi.mock("../src/lib/functions", async (original) => ({ ...(await original<typeof import("../src/lib/functions")>()), postFunction: vi.fn() }));
const session = { sessionId: "session-1", assetId: "asset-1", version: 1, partSize: 4, totalParts: 2, expiresAt: "2026-09-15T00:00:00Z" };
function file(data = "abcdefgh") {
  return { name: "news.mp4", size: data.length, lastModified: 42, slice: (start: number, end: number) => {
    const bytes = new TextEncoder().encode(data.slice(start, end));
    return { size: bytes.length, arrayBuffer: async () => bytes.buffer };
  } } as File;
}
const callbacks = () => ({ sourceId: "video-library", session, file: file(), getIdToken: async () => "fresh-token", signal: new AbortController().signal, onProgress: vi.fn(), onSession: vi.fn(), onPhase: vi.fn() });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function advanceUntil(condition: () => boolean) {
  for (let index = 0; index < 100 && !condition(); index += 1) await Promise.resolve();
  expect(condition()).toBe(true);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("crypto", webcrypto);
});
describe("resumable video transfers", () => {
  it("rejects oversized browser uploads before requesting a session", () => {
    const oversized = { ...file(), size: MAX_VIDEO_FILE_BYTES + 1 } as File;
    expect(() => startVideoUpload("token", "video-library", oversized, { name: "news" })).toThrow("250 GiB");
    expect(postFunction).not.toHaveBeenCalled();
  });
  it("stops waiting for a hung start while retaining the same request id for retry", async () => {
    vi.mocked(postFunction).mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();
    const collectionId = "a".repeat(64);
    const request = startVideoUpload("token", "video-library", file(), { name: "news" },
      { requestId: "local-row-1", signal: controller.signal, collectionId });
    expect(postFunction).toHaveBeenCalledWith("cmsStartSourceMediaUpload", "token",
      expect.objectContaining({ requestId: "local-row-1", originalName: "news.mp4", collectionId }), {},
      { appCheck: true, signal: expect.any(AbortSignal) });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });
  it("preserves a typed pre-dispatch failure from the request transport", async () => {
    const failure = new RequestNotDispatchedError(
      new Error("Account-request protection is not configured"),
    );
    vi.mocked(postFunction).mockRejectedValueOnce(failure);
    await expect(startVideoUpload("token", "video-library", file(), { name: "news" }))
      .rejects.toBe(failure);
  });
  it("does not send a start when its token arrives after cancellation", async () => {
    let resolveToken!: (token: string) => void;
    const token = () => new Promise<string>(resolve => { resolveToken = resolve; });
    const controller = new AbortController();
    const request = startVideoUpload(token, "video-library", file(), { name: "news" },
      { requestId: "local-row-1", signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    resolveToken("late-token");
    await Promise.resolve();
    expect(postFunction).not.toHaveBeenCalled();
  });
  it("refuses oversized retained parts before hashing file bytes", async () => {
    vi.mocked(postFunction).mockResolvedValueOnce({ success: true, upload: { ...session, partSize: 64 * 1024 ** 2 + 1, originalName: "news.mp4", sizeBytes: 8, lastModified: 42, completedParts: [] } });
    await expect(transferVideo(callbacks())).rejects.toThrow("This upload cannot continue. Cancel it, then upload the video again.");
    expect(postFunction).toHaveBeenCalledTimes(1);
  });
  it("recovers a completed upload after losing the completion response", async () => {
    const asset = { id: "asset-1", collectionPlacement: "added" };
    vi.mocked(postFunction).mockResolvedValueOnce({ success: true, asset });
    expect(await transferVideo(callbacks())).toEqual(asset);
    expect(postFunction).toHaveBeenCalledTimes(1);
    expect(postFunction).toHaveBeenCalledWith("cmsResumeSourceMediaUpload", "fresh-token", { sourceId: "video-library", sessionId: "session-1" }, {}, { appCheck: true, signal: expect.any(AbortSignal) });
  });
  it("refuses a completed saved replacement before accepting the newly selected file", async () => {
    vi.mocked(postFunction).mockResolvedValueOnce({ success: true, asset: { id: "asset-1" } });
    const selected = { ...file("new-file"), name: "next-cut.mp4" } as File;
    await expect(transferVideo({ ...callbacks(), file: selected, requireActiveSession: true }))
      .rejects.toBeInstanceOf(VideoUploadCompletedError);
    expect(postFunction).toHaveBeenCalledTimes(1);
    expect(postFunction).not.toHaveBeenCalledWith("cmsCompleteSourceMediaUpload", expect.anything(), expect.anything(), expect.anything(), expect.anything());
  });
  it("resumes matching retained bytes when a replacement requires an active session", async () => {
    const asset = { id: "asset-1" };
    vi.mocked(postFunction)
      .mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42,
        completedParts: ["abcd", "efgh"].map((bytes, index) => ({ partNumber: index + 1, etag: `part-${index + 1}`,
          checksumSha256: createHash("sha256").update(bytes).digest("base64") })) } })
      .mockResolvedValueOnce({ success: true, asset });
    const options = callbacks();
    await expect(transferVideo({ ...options, requireActiveSession: true })).resolves.toEqual(asset);
    expect(options.onProgress).toHaveBeenLastCalledWith(8);
    expect(postFunction).toHaveBeenLastCalledWith("cmsCompleteSourceMediaUpload", "fresh-token",
      { sourceId: "video-library", sessionId: "session-1", version: 1 }, {}, { appCheck: true, signal: expect.any(AbortSignal) });
  });
  describe("when the server has no free place", () => {
    const stored = { success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42,
      completedParts: ["abcd", "efgh"].map((bytes, index) => ({ partNumber: index + 1, etag: `part-${index + 1}`,
        checksumSha256: createHash("sha256").update(bytes).digest("base64") })) } };
    const full = () => Object.assign(new Error("Wait for your viewing copies to finish"), { status: 429, data: { code: "wait_for_turn" } });
    const finishes = () => vi.mocked(postFunction).mock.calls.filter(([name]) => name === "cmsCompleteSourceMediaUpload");
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("waits and finishes by itself, without sending the file again", async () => {
      const asset = { id: "asset-1" };
      vi.mocked(postFunction).mockResolvedValueOnce(stored)
        .mockRejectedValueOnce(full()).mockRejectedValueOnce(full()).mockResolvedValueOnce({ success: true, asset });
      const options = callbacks();
      const transfer = transferVideo(options);
      await vi.waitFor(() => expect(options.onPhase).toHaveBeenLastCalledWith("waiting"));
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(transfer).resolves.toEqual(asset);
      expect(finishes()).toHaveLength(3);
      expect(finishes()[2].slice(0, 3)).toEqual(finishes()[0].slice(0, 3));
      expect(options.onPhase.mock.calls.flat()).toEqual(["checking", "uploading", "finishing", "waiting"]);
    });

    it("stops the wait at once for a pause or a cancel", async () => {
      vi.mocked(postFunction).mockResolvedValueOnce(stored).mockRejectedValue(full());
      const controller = new AbortController(), options = { ...callbacks(), signal: controller.signal };
      const transfer = transferVideo(options);
      const stopped = expect(transfer).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(options.onPhase).toHaveBeenLastCalledWith("waiting"));
      controller.abort();
      await stopped;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(finishes()).toHaveLength(1);
    });

    it("shows any other refusal at once", async () => {
      const ended = Object.assign(new Error("Upload session expired"), { status: 410, data: {} });
      vi.mocked(postFunction).mockResolvedValueOnce(stored).mockRejectedValueOnce(full()).mockRejectedValueOnce(ended);
      const options = callbacks();
      const refused = expect(transferVideo(options)).rejects.toBe(ended);
      await vi.waitFor(() => expect(options.onPhase).toHaveBeenLastCalledWith("waiting"));
      await vi.advanceTimersByTimeAsync(15_000);
      await refused;
    });
  });
  it("rejects a different reselected file before signing any new parts", async () => {
    vi.mocked(postFunction).mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "other.mp4", sizeBytes: 8, lastModified: 42, completedParts: [] } });
    await expect(transferVideo(callbacks())).rejects.toBeInstanceOf(UploadFileMismatchError);
    expect(postFunction).toHaveBeenCalledTimes(1);
  });
  it("checks retained part bytes even when name, size and modification time match", async () => {
    vi.mocked(postFunction).mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42, completedParts: [{ partNumber: 1, etag: "etag", checksumSha256: "wrong-digest" }] } });
    await expect(transferVideo(callbacks())).rejects.toBeInstanceOf(UploadFileMismatchError);
    expect(postFunction).toHaveBeenCalledTimes(1);
  });
  it("ends the other parts and waits when one part is refused", async () => {
    vi.mocked(postFunction)
      .mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42, completedParts: [] } })
      .mockResolvedValueOnce({ success: true, version: 2, parts: [
        { partNumber: 1, url: "https://example.invalid/1", requiredHeaders: {} },
        { partNumber: 2, url: "https://example.invalid/2", requiredHeaders: {} },
      ] });
    let sent = 0;
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      status = 0;
      timeout = 0;
      onload: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      send() {
        if (++sent === 2) queueMicrotask(() => { this.status = 403; this.onload?.(); });
      }
      abort() { this.onabort?.(); }
    });

    const stop = new AbortController();
    const transfer = transferVideo({ ...callbacks(), signal: stop.signal, onWait: () => stop.abort() });
    await expect(transfer).rejects.toMatchObject({ name: "AbortError" });
    // The status goes to a problem report, without the signed address.
    expect(collectReportDiagnostics().recentRequests).toContainEqual(expect.objectContaining({ path: "/video-part-upload", status: 403 }));
    expect(sent).toBe(2);
  });
  it("prepares one next part at a time during PUTs and signs it only after the batch settles", async () => {
    const nextFourth = deferred<void>();
    const nextFifth = deferred<void>();
    const reads: number[] = [];
    let activeNextReads = 0;
    let maxActiveNextReads = 0;
    const data = "abcdefghijklmnopqrst";
    const trackedFile = {
      name: "news.mp4",
      size: data.length,
      lastModified: 42,
      slice: (start: number, end: number) => {
        const bytes = new TextEncoder().encode(data.slice(start, end));
        const partNumber = start / 4 + 1;
        return {
          size: bytes.length,
          arrayBuffer: async () => {
            reads.push(partNumber);
            if (partNumber >= 4) {
              activeNextReads += 1;
              maxActiveNextReads = Math.max(maxActiveNextReads, activeNextReads);
            }
            try {
              if (partNumber === 4) await nextFourth.promise;
              if (partNumber === 5) await nextFifth.promise;
              return bytes.buffer;
            } finally {
              if (partNumber >= 4) activeNextReads -= 1;
            }
          },
        };
      },
    } as File;
    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn(async () => new Uint8Array(32).buffer) },
    });
    const signBatches: number[][] = [];
    vi.mocked(postFunction).mockImplementation(async (endpoint, _token, body) => {
      if (endpoint === "cmsResumeSourceMediaUpload") {
        return { success: true, upload: {
          ...session, partSize: 4, totalParts: 5, originalName: "news.mp4",
          sizeBytes: data.length, lastModified: 42, completedParts: [],
        } } as never;
      }
      if (endpoint === "cmsSignSourceMediaUploadParts") {
        const request = body as { parts: { partNumber: number }[] };
        const numbers = request.parts.map(part => part.partNumber);
        signBatches.push(numbers);
        return { success: true, version: signBatches.length + 1, parts: numbers.map(partNumber => ({
          partNumber, url: `https://example.invalid/${partNumber}`, requiredHeaders: {},
        })) } as never;
      }
      if (endpoint === "cmsCompleteSourceMediaUpload") {
        return { success: true, asset: { id: "asset-1" } } as never;
      }
      throw new Error(`Unexpected endpoint ${endpoint}`);
    });
    const requests: Array<{ partNumber: number; succeed: () => void }> = [];
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      status = 0;
      timeout = 0;
      partNumber = 0;
      onload: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open(_method: string, url: string) { this.partNumber = Number(url.split("/").at(-1)); }
      setRequestHeader() {}
      send() {
        requests.push({
          partNumber: this.partNumber,
          succeed: () => { this.status = 200; this.onload?.(); },
        });
      }
      abort() { this.onabort?.(); }
    });

    const transfer = transferVideo({ ...callbacks(), file: trackedFile });
    await advanceUntil(() => requests.length === 3 && reads.includes(4));
    expect(signBatches).toEqual([[1, 2, 3]]);
    expect(maxActiveNextReads).toBe(1);

    nextFourth.resolve();
    await advanceUntil(() => reads.includes(5));
    expect(maxActiveNextReads).toBe(1);
    nextFifth.resolve();
    await advanceUntil(() => activeNextReads === 0);
    expect(signBatches).toEqual([[1, 2, 3]]);

    requests.slice(0, 3).forEach(request => request.succeed());
    await advanceUntil(() => requests.length === 5);
    expect(signBatches).toEqual([[1, 2, 3], [4, 5]]);
    requests.slice(3).forEach(request => request.succeed());
    await expect(transfer).resolves.toEqual({ id: "asset-1" });
    expect(reads).toEqual([1, 2, 3, 4, 5]);
  });
  it("stops overlapped preparation after a PUT failure without signing another batch", async () => {
    const fourth = deferred<void>();
    const reads: number[] = [];
    const data = "abcdefghijklmnopqrst";
    const trackedFile = {
      name: "news.mp4",
      size: data.length,
      lastModified: 42,
      slice: (start: number, end: number) => {
        const bytes = new TextEncoder().encode(data.slice(start, end));
        const partNumber = start / 4 + 1;
        return {
          size: bytes.length,
          arrayBuffer: async () => {
            reads.push(partNumber);
            if (partNumber === 4) await fourth.promise;
            return bytes.buffer;
          },
        };
      },
    } as File;
    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn(async () => new Uint8Array(32).buffer) },
    });
    const signed: number[][] = [];
    vi.mocked(postFunction).mockImplementation(async (endpoint, _token, body) => {
      if (endpoint === "cmsResumeSourceMediaUpload") {
        return { success: true, upload: {
          ...session, partSize: 4, totalParts: 5, originalName: "news.mp4",
          sizeBytes: data.length, lastModified: 42, completedParts: [],
        } } as never;
      }
      if (endpoint === "cmsSignSourceMediaUploadParts") {
        const request = body as { parts: { partNumber: number }[] };
        const numbers = request.parts.map(part => part.partNumber);
        signed.push(numbers);
        return { success: true, version: 2, parts: numbers.map(partNumber => ({
          partNumber, url: `https://example.invalid/${partNumber}`, requiredHeaders: {},
        })) } as never;
      }
      throw new Error(`Unexpected endpoint ${endpoint}`);
    });
    const requests: Array<{ partNumber: number; fail: () => void }> = [];
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      status = 0;
      timeout = 0;
      partNumber = 0;
      onload: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open(_method: string, url: string) { this.partNumber = Number(url.split("/").at(-1)); }
      setRequestHeader() {}
      send() {
        requests.push({
          partNumber: this.partNumber,
          fail: () => { this.status = 403; this.onload?.(); },
        });
      }
      abort() { this.onabort?.(); }
    });

    const stop = new AbortController();
    const transfer = transferVideo({ ...callbacks(), file: trackedFile, signal: stop.signal, onWait: () => stop.abort() });
    await advanceUntil(() => requests.length === 3 && reads.includes(4));
    requests[0].fail();
    await expect(transfer).rejects.toMatchObject({ name: "AbortError" });
    fourth.resolve();
    await advanceUntil(() => reads.length >= 4);
    await Promise.resolve();
    expect(reads).toEqual([1, 2, 3, 4]);
    expect(signed).toEqual([[1, 2, 3]]);
  });
  it("retries a transient part failure without staff intervention", async () => {
    const asset = { id: "asset-1" };
    vi.mocked(postFunction)
      .mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42, completedParts: [] } })
      .mockResolvedValueOnce({ success: true, version: 2, parts: [
        { partNumber: 1, url: "https://example.invalid/1", requiredHeaders: {} },
        { partNumber: 2, url: "https://example.invalid/2", requiredHeaders: {} },
      ] })
      .mockResolvedValueOnce({ success: true, asset });
    let sent = 0;
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      status = 0;
      timeout = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      send() {
        const attempt = ++sent;
        queueMicrotask(() => {
          if (attempt === 1) this.onerror?.();
          else { this.status = 200; this.onload?.(); }
        });
      }
      abort() {}
    });

    await expect(transferVideo(callbacks())).resolves.toEqual(asset);
    expect(sent).toBe(3);
  });
  it("sends a part again twice after S3 RequestTimeout, then waits", async () => {
    vi.mocked(postFunction)
      .mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42, completedParts: [] } })
      .mockResolvedValueOnce({ success: true, version: 2, parts: [
        { partNumber: 1, url: "https://example.invalid/1", requiredHeaders: {} },
        { partNumber: 2, url: "https://example.invalid/2", requiredHeaders: {} },
      ] });
    let sent = 0;
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      status = 0;
      responseText = "<Error><Code>RequestTimeout</Code></Error>";
      timeout = 0;
      part = 0;
      onload: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open(_method: string, url: string) { this.part = url.endsWith("/1") ? 1 : 2; }
      setRequestHeader() {}
      send() {
        if (this.part === 1) ++sent;
        queueMicrotask(() => { this.status = this.part === 1 ? 400 : 200; this.onload?.(); });
      }
      abort() { this.onabort?.(); }
    });

    const stop = new AbortController();
    const transfer = transferVideo({ ...callbacks(), signal: stop.signal, onWait: () => stop.abort() });
    await expect(transfer).rejects.toMatchObject({ name: "AbortError" });
    expect(sent).toBe(3);
  }, 10_000);
  it("does not complete an aborted transfer", async () => {
    vi.mocked(postFunction).mockResolvedValueOnce({ success: true, upload: { ...session, originalName: "news.mp4", sizeBytes: 8, lastModified: 42, completedParts: [] } });
    const abort = new AbortController();
    abort.abort();
    await expect(transferVideo({ ...callbacks(), signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(postFunction).not.toHaveBeenCalled();
  });
});

const PART = 16 * 1024 ** 2; // DEFAULT_PART_SIZE in functions/lib/source-media-upload-contract.js
const lost = () => new TypeError(CONNECTION_FAILED_MESSAGE);
/** An uplink that every request shares, a storage that keeps whole parts, and Boardwalk's answers about them. */
function newsroom({ parts = 6, bitsPerSecond = 80_000_000 } = {}) {
  const state = {
    bitsPerSecond, cut: false, storageBlocked: false, addressSeconds: 900, refuse: undefined as (() => unknown) | undefined,
    completed: false, version: 1, sentParts: 0, reads: 0, asked: [] as string[], stored: new Map<number, string>(),
  };
  const upload = { ...session, partSize: PART, totalParts: parts };
  const signed = new Map<number, string>();
  const size = parts * PART;
  const video = { name: "news.mp4", size, lastModified: 42, slice: (start: number, end: number) => ({
    size: end - start, arrayBuffer: async () => { state.reads += 1; return new TextEncoder().encode(`${start}`).buffer; } }) } as unknown as File;
  vi.mocked(postFunction).mockImplementation((async (endpoint: string, _token: string, body: { version?: number; parts?: { partNumber: number; checksumSha256: string }[] }) => {
    state.asked.push(endpoint);
    if (state.cut) throw lost();
    const refusal = state.refuse?.();
    if (refusal) throw refusal;
    if (endpoint === "cmsResumeSourceMediaUpload") {
      return state.completed ? { asset: { id: "asset-1" } } : { upload: { ...upload, version: state.version, originalName: "news.mp4", sizeBytes: size, lastModified: 42,
        completedParts: [...state.stored].map(([partNumber, checksumSha256]) => ({ partNumber, etag: "etag", checksumSha256 })) } };
    }
    if (body.version !== state.version) throw new HttpError(409, "This upload changed.");
    if (endpoint === "cmsSignSourceMediaUploadParts") {
      state.version += 1;
      body.parts!.forEach((part) => signed.set(part.partNumber, part.checksumSha256));
      return { version: state.version, parts: body.parts!.map(({ partNumber }) => ({ partNumber, url: `https://s3.invalid/${partNumber}?until=${Date.now() + state.addressSeconds * 1000}`, requiredHeaders: {} })) };
    }
    expect(state.stored.size).toBe(parts);
    state.completed = true;
    return { asset: { id: "asset-1" } };
  }) as never);
  const open = new Set<Put>();
  class Put {
    upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
    status = 0; responseText = ""; url = ""; size = 0; sent = 0; dead = false;
    onload = () => {}; onerror = () => {}; onabort = () => {};
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader() {}
    send(body: Blob) { this.size = body.size; open.add(this); }
    abort() { if (open.delete(this)) this.onabort(); }
  }
  // The real digest runs outside the simulated clock.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_algorithm, data) => data as ArrayBuffer);
  vi.stubGlobal("XMLHttpRequest", Put);
  setInterval(() => {
    for (const put of [...open]) {
      if (!open.has(put)) continue;
      const until = Number(put.url.split("until=")[1]);
      if (state.cut || state.storageBlocked) { open.delete(put); put.onerror(); continue; }
      if (put.sent === 0 && Date.now() > until) { open.delete(put); put.status = 403; put.onload(); continue; }
      // A request on a dead connection never moves again, also when the connection is back.
      if (state.bitsPerSecond === 0) put.dead = true;
      if (put.dead) continue;
      put.sent += state.bitsPerSecond / 8 / open.size;
      put.upload.onprogress?.({ loaded: Math.min(put.sent, put.size) });
      if (put.sent < put.size) continue;
      open.delete(put);
      const number = Number(put.url.split("/").at(-1)!.split("?")[0]);
      state.stored.set(number, signed.get(number)!);
      state.sentParts += 1;
      put.status = 200;
      put.onload();
    }
  }, 1000);
  const waits: string[] = [];
  const stop = new AbortController();
  const result: { value?: unknown; error?: Error } = {};
  const send = (extra = {}) => void transferVideo({ ...callbacks(), file: video, signal: stop.signal, onWait: (message) => waits.push(message), ...extra })
    .then((value) => { result.value = value; }, (error: Error) => { result.error = error; });
  return { state, waits, stop, send, result };
}

// A connection, a sleeping computer or a restarting server can interrupt an upload of hours (#2432).
describe("an interrupted video upload", () => {
  const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);
  const until = async (condition: () => boolean, limit: number) => {
    for (let second = 0; second < limit && !condition(); second += 1) await seconds(1);
    expect(condition()).toBe(true);
  };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("waits an hour without a connection, then goes on from the stored parts", async () => {
    const { state, waits, send, result } = newsroom({ bitsPerSecond: 40_000_000 });
    send();
    await until(() => state.sentParts === 3, 60);
    const reads = state.reads;
    state.cut = true;
    await seconds(3600);
    expect(result).toEqual({});
    expect(waits.at(-1)).toBe(RECONNECTING_MESSAGE);
    state.cut = false;
    const back = Date.now();
    await until(() => state.asked.at(-1) === "cmsSignSourceMediaUploadParts", 60);
    expect(Date.now() - back).toBeLessThanOrEqual(16_000);
    await until(() => result.value !== undefined, 60);
    expect(result.value).toEqual({ id: "asset-1" });
    expect(state.sentParts).toBe(6);
    // Only the parts that were on their way are read again.
    expect(state.reads - reads).toBeLessThanOrEqual(3);
  });

  it("goes on when the browser says that it is online again", async () => {
    const { state, waits, send, result } = newsroom();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    state.cut = true;
    send();
    await seconds(600);
    expect(waits).toEqual([OFFLINE_MESSAGE]);
    expect(state.asked).toHaveLength(1);
    state.cut = false;
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await until(() => result.value !== undefined, 60);
    expect(state.sentParts).toBe(6);
  });

  it("asks for new part addresses after the computer slept", async () => {
    const { state, send, result } = newsroom();
    state.addressSeconds = 0;
    send();
    await until(() => state.asked.filter((name) => name === "cmsSignSourceMediaUploadParts").length === 2, 30);
    state.addressSeconds = 900;
    await until(() => result.value !== undefined, 60);
    expect(result.value).toEqual({ id: "asset-1" });
  });

  it("finishes on an uplink that needs more than five minutes for a part", async () => {
    const { state, waits, send, result } = newsroom({ bitsPerSecond: 600_000 });
    send();
    await until(() => result.value !== undefined, 3600);
    expect(state.sentParts).toBe(6);
    expect(waits).toEqual([]);
  });

  it("sends a part again when its bytes stop moving", async () => {
    const { state, send, result } = newsroom();
    state.bitsPerSecond = 0;
    send();
    await seconds(30);
    state.bitsPerSecond = 80_000_000;
    await until(() => result.value !== undefined, 400);
    expect(state.sentParts).toBe(6);
  });

  it("gets past a server restart and a lost last answer without sending a part twice", async () => {
    const { state, send, result } = newsroom();
    send({ requireActiveSession: true });
    await until(() => state.sentParts === 3, 60);
    state.refuse = () => new HttpError(503, "The server could not finish this request. Try again.");
    await seconds(90);
    state.refuse = undefined;
    await until(() => state.sentParts === 6, 120);
    // The file is finished on the server, and the answer does not arrive.
    state.completed = true;
    state.refuse = () => { state.refuse = undefined; return lost(); };
    await until(() => result.value !== undefined, 60);
    expect(result.value).toEqual({ id: "asset-1" });
    expect(state.sentParts).toBe(6);
  });

  it("asks staff for another network when only the storage cannot be reached", async () => {
    const { state, send, result } = newsroom();
    state.storageBlocked = true;
    send();
    await until(() => result.error !== undefined, 900);
    expect(result.error?.message).toBe("Boardwalk answers, but this network does not reach the video storage. Use another network to continue.");
  });

  it("shows a decision of the server at once", async () => {
    for (const refusal of [new HttpError(410, "This upload is no longer available. Upload the video again."), new HttpError(503, "Video replacement is not turned on.", { code: "replacement_unavailable" })]) {
      const { state, waits, send, result } = newsroom();
      state.refuse = () => refusal;
      send();
      await seconds(1);
      expect(result.error).toBe(refusal);
      expect(waits).toEqual([]);
    }
  });

  it("stops the wait at once for a pause", async () => {
    const { state, stop, send, result } = newsroom();
    state.cut = true;
    send();
    await seconds(30);
    stop.abort();
    await seconds(0);
    expect(result.error?.name).toBe("AbortError");
    const asked = state.asked.length;
    await seconds(60);
    expect(state.asked).toHaveLength(asked);
  });

  it("starts with the same request id when the connection returns", async () => {
    vi.mocked(postFunction).mockRejectedValueOnce(lost()).mockRejectedValueOnce(new RequestNotDispatchedError(Object.assign(new Error("offline"), { code: "appCheck/fetch-network-error" })))
      .mockResolvedValueOnce({ success: true, upload: session });
    const onWait = vi.fn();
    const started = startVideoUpload("token", "video-library", file(), { name: "news" }, { requestId: "row-1", onWait });
    await seconds(10);
    await expect(started).resolves.toMatchObject({ upload: session });
    expect(vi.mocked(postFunction).mock.calls.map(([, , body]) => (body as { requestId: string }).requestId)).toEqual(["row-1", "row-1", "row-1"]);
    expect(onWait).toHaveBeenCalledTimes(2);
  });

  it("takes a security check that cannot finish for the connection only after a request was sent", async () => {
    const stalled = () => new RequestNotDispatchedError(new Error("The security check did not finish."));
    const start = () => startVideoUpload("token", "video-library", file(), { name: "news" }, { requestId: "row-1" });
    vi.mocked(postFunction).mockRejectedValueOnce(stalled());
    await expect(start()).rejects.toThrow(RequestNotDispatchedError);
    vi.mocked(postFunction).mockRejectedValueOnce(lost()).mockRejectedValueOnce(stalled()).mockResolvedValueOnce({ success: true, upload: session });
    const started = start();
    await seconds(10);
    await expect(started).resolves.toMatchObject({ upload: session });
  });

  it("says that it checks the stored parts after a wait", async () => {
    const { state, send, result } = newsroom();
    state.stored.set(1, btoa("0"));
    state.cut = true;
    const said: string[] = [];
    send({ onWait: (message: string) => said.push(message), onPhase: (phase: string) => said.push(phase), onProgress: (bytes: number) => said.push(`${bytes / PART} parts`) });
    await seconds(1);
    state.cut = false;
    await until(() => result.value !== undefined, 60);
    expect(said.slice(0, 4)).toEqual([RECONNECTING_MESSAGE, "checking", "1 parts", "uploading"]);
  });
});
