import { File as NodeFile } from "node:buffer";
import { webcrypto } from "node:crypto";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoReplaceButton } from "../src/components/media/VideoReplaceButton";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";

// Firebase identity/App Check is an external boundary. Exercise the real HTTP,
// upload and replacement helpers, without mocking component internals.
vi.mock("../src/lib/firebase", () => ({ auth: { currentUser: null }, firebaseConfig: { projectId: "demo-njpbs" }, getRequiredAppCheckToken: async () => null }));
const asset: SourceMediaAssetSummary = { id: "video-fixture", sourceId: "video-library", kind: "video", name: "County meeting",
  originalName: "meeting.mp4", description: "Meeting", mimeType: "video/mp4", sizeBytes: 1024, preview: "browser",
  credit: "NJ PBS", license: "Station owned", tags: ["county"], rightsStatus: "complete", version: 2,
  fileVersion: "old-file-version", createdAt: null, updatedAt: null, uploadedBy: null,
  viewingCopy: { state: "ready", durationSeconds: 2 } };
const requests: { endpoint: string; body: Record<string, unknown> }[] = [];
let answer: (endpoint: string, body: Record<string, unknown>) => Response | Promise<Response>;
const onUpdated = vi.fn(), onBusyChange = vi.fn();
function show(overrides: Partial<Parameters<typeof VideoReplaceButton>[0]> = {}) {
  return render(<VideoReplaceButton asset={asset} userId="editor" canReplace getIdToken={async () => "fixture-token"}
    onUpdated={onUpdated} onBusyChange={onBusyChange} {...overrides} />);
}
function choose(name = "corrected.mp4") {
  fireEvent.change(screen.getByLabelText("Choose a replacement video for County meeting"), {
    target: { files: [new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], name, { type: "video/mp4", lastModified: 1234 })] },
  });
}
function status(overrides = {}) {
  return { asset, state: "complete", migrationPending: false, transcriptPending: false, previous: null, previousExpired: false, olderHistory: false,
    history: [{ action: "replace", at: "2026-11-03T14:20:00Z", by: "Editor", originalName: "corrected.mp4" }], ...overrides };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:22:00Z"));
  requests.length = 0; localStorage.clear(); vi.clearAllMocks();
  answer = endpoint => endpoint === "cmsGetSourceVideoReplacement" ? Response.json(status()) : Response.json({ error: "The current file stays live" }, { status: 409 });
  vi.stubGlobal("fetch", vi.fn(async (input, init) => {
    const endpoint = String(input).split("/").at(-1)!;
    const body = JSON.parse(String(init?.body ?? "{}")); requests.push({ endpoint, body }); return answer(endpoint, body);
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("video Replace file", () => {
  it.each(["upload_completed", "session_changed"])("clears only a known completed upload when cancellation returns %s", async code => {
    const key = `boardwalk-video-replacement:editor:${asset.id}`;
    const saved = { requestId: "previous-request", expectedVersion: 2, session: { sessionId: "saved-session", assetId: asset.id,
      partSize: 16 * 1024 * 1024, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } };
    localStorage.setItem(key, JSON.stringify(saved));
    answer = endpoint => endpoint === "cmsGetSourceVideoReplacement"
      ? Response.json(status({ state: "none", history: [] }))
      : Response.json({ error: "Upload session changed", code }, { status: 409 });
    show();
    const cancel = screen.getByRole("button", { name: "Cancel saved replacement" });
    cancel.focus(); fireEvent.click(cancel);
    expect(screen.getByRole("heading", { name: "File versions" })).toHaveFocus();
    expect(await screen.findByRole("alert")).toHaveTextContent(code === "upload_completed" ? "already finished and cannot be canceled" : "The upload was not canceled. Choose Cancel saved replacement to try again.");
    expect(requests.filter(row => row.endpoint === "cmsCancelSourceMediaUpload")).toHaveLength(1);
    expect(localStorage.getItem(key)).toBe(code === "upload_completed" ? null : JSON.stringify(saved));
    if (code === "upload_completed") {
      expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Cancel saved replacement" })).toBeNull();
    } else expect(screen.getByRole("button", { name: "Resume replacement" })).toBeEnabled();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it.each(["unsupported extension", "oversized file"])("keeps no saved replacement after an %s refusal", async reason => {
    const view = show();
    const file = new File([new Uint8Array([0])], reason === "unsupported extension" ? "replacement.txt" : "replacement.mp4");
    if (reason === "oversized file") Object.defineProperty(file, "size", { value: 250 * 1024 ** 3 + 1 });
    fireEvent.change(screen.getByLabelText("Choose a replacement video for County meeting"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
    expect(requests.some(row => row.endpoint === "cmsStartSourceMediaUpload")).toBe(false);
    expect(localStorage.getItem("boardwalk-video-replacement:editor:video-fixture")).toBeNull();
    expect(screen.queryByRole("button", { name: "Resume replacement" })).not.toBeInTheDocument();
    view.unmount();
    show();
    expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Cancel saved replacement" })).not.toBeInTheDocument();
  });

  it("recovers the processing state when the same file's completion response was lost", async () => {
    const key = `boardwalk-video-replacement:editor:${asset.id}`;
    localStorage.setItem(key, JSON.stringify({ requestId: "lost-completion", expectedVersion: 2,
      session: { sessionId: "completed-session", assetId: asset.id, partSize: 16 * 1024 * 1024,
        totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } }));
    const processingAsset = { ...asset, version: 3, replacement: { state: "processing" as const, requestedAt: null, requestedBy: "Editor" } };
    let resumed = false;
    answer = endpoint => {
      if (endpoint === "cmsResumeSourceMediaUpload") { resumed = true; return Response.json({ asset: processingAsset }); }
      if (endpoint === "cmsGetSourceVideoReplacement") return Response.json(status({
        state: resumed ? "processing" : "none", asset: resumed ? processingAsset : asset }));
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    };
    show(); await act(async () => {});
    choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(processingAsset));
    expect(localStorage.getItem(key)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled();
    expect(screen.getByText(/^Preparing the new file/)).toBeVisible();
    await waitFor(() => expect(requests.filter(row => row.endpoint === "cmsGetSourceVideoReplacement")).toHaveLength(2));
    expect(requests.some(row => row.endpoint === "cmsStartSourceMediaUpload")).toBe(false);
  });

  it("waits for the connection during a saved upload, and staff can pause it", async () => {
    const key = `boardwalk-video-replacement:editor:${asset.id}`;
    localStorage.setItem(key, JSON.stringify({ requestId: "stopped-request", expectedVersion: 2,
      session: { sessionId: "stopped-session", assetId: asset.id, partSize: 16 * 1024 * 1024,
        totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } }));
    answer = endpoint => {
      if (endpoint === "cmsResumeSourceMediaUpload") throw new TypeError("Failed to fetch");
      return Response.json(status({ state: "none", history: [] }));
    };
    show(); choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    expect((await screen.findAllByText("The connection failed. Trying again.")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pause upload" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Upload paused. Choose the same file to resume");
    expect(screen.getByRole("button", { name: "Resume replacement" })).toBeEnabled();
  });

  it("names the Resume replacement button when the start of a new upload gets no answer", async () => {
    answer = endpoint => {
      if (endpoint === "cmsStartSourceMediaUpload") throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      return Response.json(status({ state: "none", history: [] }));
    };
    show(); choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The new video did not start to upload. Choose Resume replacement, then select the same file.");
    expect(screen.getByRole("button", { name: "Resume replacement" })).toBeEnabled();
  });

  it("keeps the reason of a failed restore while an upload is saved", async () => {
    localStorage.setItem(`boardwalk-video-replacement:editor:${asset.id}`, JSON.stringify({ requestId: "paused-request", expectedVersion: 2,
      session: { sessionId: "paused-session", assetId: asset.id, partSize: 16 * 1024 * 1024,
        totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } }));
    answer = endpoint => {
      if (endpoint === "cmsRequestVideoViewingCopy") throw new TypeError("Failed to fetch");
      return Response.json(status({ state: "none", history: [] }));
    };
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Make a new viewing copy" }));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm new viewing copy/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The connection failed. Check your internet connection, then try again.");
  });

  it("uploads the next chosen file after clearing a completed transfer whose completion response was lost", async () => {
    // The server completed the previous upload, but the browser retained its
    // session because it never received the completion response.
    const key = `boardwalk-video-replacement:editor:${asset.id}`;
    const saved = { requestId: "lost-completion-request", expectedVersion: 2,
      session: { sessionId: "completed-session", assetId: asset.id, partSize: 16 * 1024 * 1024,
        totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } };
    localStorage.setItem(key, JSON.stringify(saved));
    const bytes = [0, 0, 0, 24, 102, 116, 121, 112, 7];
    const nextFile = new NodeFile([new Uint8Array(bytes)], "next-cut.mp4", { type: "video/mp4", lastModified: 5678 });
    const freshSession = { ...saved.session, sessionId: "next-session" };
    const sent: number[][] = [];
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      status = 200;
      onload: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      async send(body: Blob) { sent.push(Array.from(new Uint8Array(await body.arrayBuffer()))); this.onload?.(); }
    });
    answer = (endpoint, body) => {
      if (endpoint === "cmsGetSourceVideoReplacement") return Response.json(status({ state: "complete", history: [] }));
      if (endpoint === "cmsStartSourceMediaUpload") return Response.json({ upload: freshSession });
      if (endpoint === "cmsResumeSourceMediaUpload") return body.sessionId === saved.session.sessionId
        ? Response.json({ asset })
        : Response.json({ upload: { ...freshSession, originalName: nextFile.name, sizeBytes: nextFile.size,
          lastModified: nextFile.lastModified, completedParts: [] } });
      if (endpoint === "cmsSignSourceMediaUploadParts") return Response.json({ version: 2,
        parts: [{ partNumber: 1, url: "https://uploads.example.test/next-part", requiredHeaders: {} }] });
      if (endpoint === "cmsCompleteSourceMediaUpload") return Response.json({ asset });
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    };
    const selectNext = () => fireEvent.change(screen.getByLabelText("Choose a replacement video for County meeting"), {
      target: { files: [nextFile] },
    });
    show(); await act(async () => {});
    selectNext(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    const notice = await screen.findByText(/To replace it with another file, choose that file again/);
    await waitFor(() => expect(requests.filter(row => row.endpoint === "cmsGetSourceVideoReplacement")).toHaveLength(2));
    expect(notice).toBeVisible();
    expect(localStorage.getItem(key)).toBeNull();
    expect(sent).toEqual([]);
    expect(requests.filter(row => row.endpoint === "cmsStartSourceMediaUpload")).toEqual([]);
    expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Cancel saved replacement" })).toBeNull();
    selectNext(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    await waitFor(() => expect(requests.some(row => row.endpoint === "cmsCompleteSourceMediaUpload")).toBe(true));
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
    expect(sent).toEqual([bytes]);
    const started = requests.find(row => row.endpoint === "cmsStartSourceMediaUpload")!;
    expect(started.body).toMatchObject({ originalName: "next-cut.mp4", sizeBytes: bytes.length, lastModified: 5678 });
    expect(started.body.requestId).not.toBe(saved.requestId);
    expect(requests.find(row => row.endpoint === "cmsCompleteSourceMediaUpload")?.body.sessionId).toBe("next-session");
  });

  it("rediscovers an uploaded replacement when a viewer reopens with its cached idle descriptor", async () => {
    const processingAsset = { ...asset, replacement: { state: "processing" as const, requestedAt: null, requestedBy: "Editor" } };
    let uploaded = false, promoted = false;
    answer = endpoint => {
      if (endpoint === "cmsStartSourceMediaUpload") return Response.json({ upload: { sessionId: "completed-upload", assetId: asset.id,
        partSize: 16 * 1024 * 1024, totalParts: 1, expiresAt: "2026-11-17T14:20:00Z", version: 1 } });
      if (endpoint === "cmsResumeSourceMediaUpload") { uploaded = true; return Response.json({ asset: processingAsset }); }
      return Response.json(status({ state: promoted ? "complete" : uploaded ? "processing" : "none",
        asset: promoted ? { ...asset, fileVersion: "promoted-file", version: 3 } : processingAsset }));
    };
    const first = show(); choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    await waitFor(() => expect(uploaded).toBe(true));
    await waitFor(() => expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled());
    first.unmount(); requests.length = 0;
    vi.useFakeTimers();
    const reopened = show();
    try {
      await act(async () => {});
      expect(requests.some(row => row.endpoint === "cmsGetSourceVideoReplacement")).toBe(true);
      expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled();
      promoted = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ fileVersion: "promoted-file", version: 3 }));
    } finally { reopened.unmount(); vi.useRealTimers(); }
  });

  it.each(["idle", "failure"])("ignores a late mount-time %s response after a newer upload", async response => {
    let releaseInitial: (value: Response) => void;
    const initial = new Promise<Response>(resolve => { releaseInitial = resolve; });
    const processingAsset = { ...asset, replacement: { state: "processing" as const, requestedAt: null, requestedBy: "Editor" } };
    let reads = 0, uploaded = false;
    answer = endpoint => {
      if (endpoint === "cmsStartSourceMediaUpload") return Response.json({ upload: { sessionId: "completed-upload", assetId: asset.id,
        partSize: 16 * 1024 * 1024, totalParts: 1, expiresAt: "2026-11-17T14:20:00Z", version: 1 } });
      if (endpoint === "cmsResumeSourceMediaUpload") { uploaded = true; return Response.json({ asset: processingAsset }); }
      return ++reads === 1 ? initial : Response.json(status({ asset: { ...asset, fileVersion: "latest-file", version: 3 } }));
    };
    vi.useFakeTimers();
    const view = show();
    try {
      await act(async () => {});
      expect(reads).toBe(1);
      await act(async () => { choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" })); });
      expect(uploaded).toBe(true);
      await act(async () => { releaseInitial(response === "idle" ? Response.json(status({ state: "none" }))
        : Response.json({ error: "Old status check failed" }, { status: 503 })); });
      expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled();
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ fileVersion: "latest-file" }));
    } finally { view.unmount(); vi.useRealTimers(); }
  });
  it.each([404, 410].flatMap(code => ["resume", "cancel"].map(action => [code, action] as const)))(
    "releases a saved upload after HTTP %s on %s so staff can start again", async (code, action) => {
      const key = `boardwalk-video-replacement:editor:${asset.id}`;
      const session = { sessionId: "expired-session", assetId: asset.id, partSize: 16 * 1024 * 1024,
        totalParts: 1, expiresAt: "2026-11-02T14:20:00Z", version: 1 };
      localStorage.setItem(key, JSON.stringify({ requestId: "old-request", expectedVersion: 2, session }));
      answer = endpoint => endpoint === "cmsStartSourceMediaUpload"
        ? Response.json({ error: "New reservation reached" }, { status: 409 })
        : Response.json({ error: "Upload session expired" }, { status: code });
      show();
      if (action === "resume") { choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" })); }
      else fireEvent.click(screen.getByRole("button", { name: "Cancel saved replacement" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled());
      expect(screen.getByText("The saved upload is no longer available. Choose Replace file to start again. The current file is unchanged.")).toBeVisible();
      expect(localStorage.getItem(key)).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel saved replacement" })).toBeNull();
      choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("New reservation reached");
      const fresh = requests.find(row => row.endpoint === "cmsStartSourceMediaUpload");
      expect(fresh?.body.requestId).not.toBe("old-request");
      expect(onUpdated).not.toHaveBeenCalled();
    });
  it("says that the video is gone when it was removed before the replacement started", async () => {
    answer = () => Response.json({ error: "This video is no longer in the library." }, { status: 404 });
    show(); choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This video is no longer in the library.");
    expect(screen.queryByText(/saved upload is no longer available/)).toBeNull();
  });
  it("shows the button only for permitted shared-library videos and respects dirty/busy guards", () => {
    const view = show({ canReplace: false }); expect(screen.queryByRole("button", { name: "Replace file" })).toBeNull();
    view.rerender(<VideoReplaceButton asset={asset} userId="editor" canReplace disabled getIdToken={async () => "fixture-token"} onUpdated={onUpdated} onBusyChange={onBusyChange} />);
    expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled(); expect(requests).toEqual([]);
  });
  it("requires confirmation and sends only stable identity/version to the real upload HTTP contract", async () => {
    show(); choose();
    expect(screen.getByRole("dialog")).toHaveTextContent("One previous file is available for rollback for 14 days");
    expect(requests).toEqual([]);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The current file stays live");
    expect(screen.queryByText("Starting replacement upload…")).toBeNull();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ endpoint: "cmsStartSourceMediaUpload", body: {
      sourceId: asset.sourceId, originalName: "corrected.mp4", replacement: { assetId: asset.id, expectedVersion: 2, confirmed: true },
    } });
    expect(requests[0].body).not.toHaveProperty("metadata");
    expect(onUpdated).not.toHaveBeenCalled(); expect(onBusyChange).toHaveBeenCalledWith(false);
  });
  it("keeps the focus on the button while the replacement is sent", async () => {
    let reply!: (response: Response) => void;
    answer = () => new Promise<Response>(resolve => { reply = resolve; });
    show(); choose();
    const confirm = screen.getByRole("button", { name: "Confirm replacement" });
    confirm.focus(); fireEvent.click(confirm);
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(confirm).not.toBeDisabled();
    expect(confirm).toHaveFocus();
    await waitFor(() => expect(requests).toHaveLength(1));
    reply(Response.json({ error: "The current file stays live" }, { status: 409 }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Replace file" })).toHaveFocus());
  });
  it("canceling confirmation does not start an upload", () => {
    show(); choose(); fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull(); expect(requests).toEqual([]);
  });
  it.each(["replacement", "rollback"])("requires a fresh %s confirmation after a background version change", async action => {
    answer = endpoint => endpoint === "cmsGetSourceVideoReplacement" ? Response.json(status({ previous: {
      id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" }, state: "none" }))
      : Response.json({ error: "Fresh confirmation reached" }, { status: 409 });
    const view = show();
    await act(async () => {});
    if (action === "replacement") choose();
    else {
      fireEvent.click(screen.getByRole("button", { name: "View file history" }));
      fireEvent.click(await screen.findByRole("button", { name: "Restore previous file" }));
    }
    view.rerender(<VideoReplaceButton asset={{ ...asset, version: 3 }} userId="editor" canReplace
      getIdToken={async () => "fixture-token"} onUpdated={onUpdated} onBusyChange={onBusyChange} />);
    fireEvent.click(screen.getByRole("button", { name: `Confirm ${action}` }));
    expect(screen.getByRole("alert")).toHaveTextContent("The video changed");
    expect(screen.queryByRole("dialog")).toBeNull();
    const endpoint = action === "replacement" ? "cmsStartSourceMediaUpload" : "cmsRollbackSourceVideoReplacement";
    expect(requests.filter(row => row.endpoint === endpoint)).toEqual([]);
    if (action === "replacement") choose();
    else fireEvent.click(screen.getByRole("button", { name: "Restore previous file" }));
    fireEvent.click(screen.getByRole("button", { name: `Confirm ${action}` }));
    await waitFor(() => expect(requests.find(row => row.endpoint === endpoint)?.body).toMatchObject(
      action === "replacement" ? { replacement: { expectedVersion: 3 } } : { expectedVersion: 3 }));
  });
  it("renders file history and hides restore after its 14 days", async () => {
    answer = () => Response.json(status({ previousExpired: true }));
    show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
    expect(await screen.findByText("The 14 days to restore the previous file have ended.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Restore previous file" })).toBeNull();
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(/corrected\.mp4In use since Nov 3, 2026.*Added by Editor/);
    expect(rows[1]).toHaveTextContent("First file");
  });
  it("requires confirmation before rollback and keeps the same video identity", async () => {
    answer = endpoint => Response.json(endpoint === "cmsGetSourceVideoReplacement" ? status({ previous: {
      id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" }, state: "none" }) : { asset });
    show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore previous file" }));
    expect(requests.filter(row => row.endpoint === "cmsRollbackSourceVideoReplacement")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirm rollback" }));
    await waitFor(() => expect(requests.some(row => row.endpoint === "cmsRollbackSourceVideoReplacement")).toBe(true));
    expect(requests.find(row => row.endpoint === "cmsRollbackSourceVideoReplacement")?.body).toEqual({ sourceId: asset.sourceId, assetId: asset.id, expectedVersion: 2, confirmed: true });
  });
  it.each(["replacement_permission_changed", "replacement_video_changed"])("unlocks a permanently stopped %s attempt with a clear recovery message", code => {
    show({ asset: { ...asset, replacement: { state: "failed", requestedAt: null, requestedBy: "Editor", errorCode: code } } });
    expect(screen.getByRole("alert")).toHaveTextContent("The replacement stopped because");
    expect(screen.getByRole("alert")).toHaveTextContent("current file is unchanged");
    expect(screen.getByRole("alert")).toHaveTextContent("authorized staff member");
    expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
    expect(screen.queryByText(/Processing will retry automatically/)).not.toBeInTheDocument();
  });
  it("shows processing failure while the prior video remains available", async () => {
    show({ asset: { ...asset, replacement: { state: "failed", requestedAt: null, requestedBy: "Editor", errorCode: "processing_failed" } } });
    expect(screen.getByRole("alert")).toHaveTextContent("previous file is still live");
    expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
  });
});

it("defers a completed-file refresh while details are dirty, then applies it once", async () => {
  answer = () => Response.json(status({ asset: { ...asset, fileVersion: "new-file-version", version: 3 } }));
  const view = show({ disabled: true });
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await screen.findByRole("list"); expect(onUpdated).not.toHaveBeenCalled();
  view.rerender(<VideoReplaceButton asset={asset} userId="editor" canReplace getIdToken={async () => "fixture-token"} onUpdated={onUpdated} onBusyChange={onBusyChange} />);
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(3));
  expect(onUpdated).toHaveBeenCalledTimes(1);
});

it("keeps replacement and rollback available while transcription is waiting", async () => {
  answer = () => Response.json(status({ transcriptPending: true, errorCode: "transcription_waiting",
    previous: { id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" } }));
  show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  expect(await screen.findByRole("button", { name: "Restore previous file" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled();
  expect(screen.getByText("The video is ready. Its transcript is waiting to be processed.")).toBeVisible();
});

it("cancels with the current version when the server says that the saved one is old, without resuming the upload", async () => {
  const session = { sessionId: "stale-session", assetId: asset.id, partSize: 16 * 1024 * 1024, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 };
  localStorage.setItem(`boardwalk-video-replacement:editor:${asset.id}`, JSON.stringify({ requestId: "stale-request", expectedVersion: 2, session }));
  answer = (endpoint, body) => {
    if (endpoint !== "cmsCancelSourceMediaUpload") return Response.json(status({ state: "none", history: [] }));
    return body.version === 3 ? Response.json({ canceled: true }) : Response.json({ error: "This upload changed. Try again.", version: 3 }, { status: 409 });
  };
  show(); fireEvent.click(screen.getByRole("button", { name: "Cancel saved replacement" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel saved replacement" })).toBeNull());
  expect(requests.filter(row => row.endpoint === "cmsCancelSourceMediaUpload").map(row => row.body.version)).toEqual([1, 3]);
  expect(requests.some(row => row.endpoint === "cmsResumeSourceMediaUpload")).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("retains a deferred cleanup session so staff can cancel without recovering the file first", async () => {
  const upload = { sessionId: "cleanup-session", assetId: asset.id, partSize: 16 * 1024 * 1024, totalParts: 1, expiresAt: "2026-11-04T14:20:00Z", version: 1 };
  answer = endpoint => endpoint === "cmsStartSourceMediaUpload" ? Response.json({ error: "Previous file cleanup is still pending", upload }, { status: 503 }) : Response.json({ canceled: true });
  show(); choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("cleanup is still pending");
  fireEvent.click(screen.getByRole("button", { name: "Cancel saved replacement" }));
  await waitFor(() => expect(requests.some(row => row.endpoint === "cmsCancelSourceMediaUpload")).toBe(true));
  expect(requests.find(row => row.endpoint === "cmsCancelSourceMediaUpload")?.body).toEqual({ sourceId: asset.sourceId, sessionId: upload.sessionId, version: 1 });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel saved replacement" })).toBeNull());
});

it("hides rollback automatically when its 14-day retention expires in an open viewer", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-17T14:19:59Z"));
  try {
    answer = () => Response.json(status({ previous: { id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" } }));
    show(); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View file history" })); });
    expect(screen.getByRole("button", { name: "Restore previous file" })).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
    expect(screen.queryByRole("button", { name: "Restore previous file" })).toBeNull();
    expect(screen.getByText(/14 days to restore the previous file have ended/)).toBeVisible();
    expect(screen.queryByText("Previous version deleted after 14 days")).toBeNull();
  } finally { vi.useRealTimers(); }
});

it("announces history loading, ignores duplicate opens and recovers its error with an empty state", async () => {
  let release: (response: Response) => void = () => {};
  answer = () => new Promise<Response>(resolve => { release = resolve; });
  show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  expect(screen.getByText("Loading file history…")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => { release(Response.json({ error: "unavailable" }, { status: 503 })); });
  expect(screen.getByRole("alert")).toHaveTextContent("File history could not be loaded");
  answer = () => Response.json(status({ history: [] }));
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  const rows = await screen.findAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toHaveTextContent("In use");
  expect(screen.queryByRole("alert")).toBeNull();
});


it("suppresses a prior completion message after the next replacement is rejected", async () => {
  show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await screen.findByRole("list");
  expect(screen.getByText("Video file replaced.")).toBeVisible();
  choose(); fireEvent.click(screen.getByRole("button", { name: "Confirm replacement" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The current file stays live");
  expect(screen.queryByText("Video file replaced.")).toBeNull();
  expect(screen.queryByText("Starting replacement upload…")).toBeNull();
});


it("offers rollback with an actionable error when a published owner cannot refresh", async () => {
  answer = endpoint => Response.json(endpoint === "cmsGetSourceVideoReplacement" ? status({ migrationPending: true, errorCode: "publication_refresh_failed",
    previous: { id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" } }) : { asset });
  show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Some published players could not be updated");
  expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Restore previous file" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm rollback" }));
  await waitFor(() => expect(requests.some(row => row.endpoint === "cmsRollbackSourceVideoReplacement")).toBe(true));
});

it("refreshes a saved publication error automatically and clears it when the owner recovers", async () => {
  answer = () => Response.json(status({ errorCode: null, migrationPending: false }));
  show({ asset: { ...asset, replacement: { state: "complete", requestedAt: null, requestedBy: "Editor", errorCode: "publication_refresh_failed" } } });
  await waitFor(() => expect(requests.some(row => row.endpoint === "cmsGetSourceVideoReplacement")).toBe(true));
  await waitFor(() => expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled());
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["complete", "error"])("ignores an older %s poll after a newer history read and keeps polling", async outcome => {
  vi.useFakeTimers();
  try {
    let finishOld!: (response: Response) => void;
    let reads = 0;
    const updated = { ...asset, fileVersion: "new-file-version", version: 3 };
    answer = () => ++reads === 1 ? new Promise(resolve => { finishOld = resolve; })
      : Response.json(status({ asset: updated, transcriptPending: reads < 3,
        history: [{ action: "replace", at: "2026-11-03T14:21:00Z", by: "Editor", originalName: "newest.mp4" }] }));
    await act(async () => { show({ asset: { ...asset, replacement: { state: "processing", requestedAt: null, requestedBy: "Editor" } } }); });
    expect(reads).toBe(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View file history" })); });
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(updated);
    await act(async () => { finishOld(outcome === "complete" ? Response.json(status()) : Response.json({ error: "Old status failed" }, { status: 503 })); });
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(updated);
    expect(screen.getByRole("list")).toHaveTextContent("newest.mp4");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "View file history" })).toBeEnabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reads).toBe(3);
  } finally { vi.useRealTimers(); }
});

it.each(["replacement", "rollback"])("discards status reads that span a %s and preserves its newer completion", async action => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T14:22:00Z"));
  try {
    let finishOldPoll!: (response: Response) => void;
    let finishOldHistory!: (response: Response) => void;
    let finishMutation!: (response: Response) => void;
    let reads = 0;
    const previous = { id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" };
    const pending = { ...asset, version: 3, replacement: { state: "processing" as const, requestedAt: null, requestedBy: "Editor" } };
    const updated = { ...asset, fileVersion: "new-file-version", version: 4 };
    const upload = { sessionId: "finished-session", assetId: asset.id, partSize: 16 * 1024 * 1024, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 };
    answer = endpoint => {
      if (endpoint === "cmsGetSourceVideoReplacement") {
        reads += 1;
        if (reads === 1) return Response.json(status({ previous, transcriptPending: true }));
        if (reads === 2) return new Promise(resolve => { finishOldPoll = resolve; });
        if (reads === 3) return new Promise(resolve => { finishOldHistory = resolve; });
        return Response.json(status({ asset: updated, transcriptPending: reads < 5,
          lastAction: action === "rollback" ? "rollback" : "replace",
          history: [{ action: action === "rollback" ? "rollback" : "replace", at: "2026-11-03T14:21:00Z", by: "Editor", originalName: "newest.mp4" }] }));
      }
      if (endpoint === "cmsStartSourceMediaUpload") return Response.json({ success: true, upload });
      // A resumed upload can already be complete on the server while its response is pending.
      if (endpoint === "cmsResumeSourceMediaUpload" || endpoint === "cmsRollbackSourceVideoReplacement") {
        return new Promise(resolve => { finishMutation = resolve; });
      }
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    };
    show();
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reads).toBe(2);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View file history" })); });
    expect(reads).toBe(3);
    await act(async () => {
      if (action === "rollback") fireEvent.click(screen.getByRole("button", { name: "Restore previous file" }));
      else choose();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: action === "rollback" ? "Confirm rollback" : "Confirm replacement" }));
    });
    expect(finishMutation).toBeDefined();
    await act(async () => { finishOldHistory(Response.json({ error: "Obsolete status failed" }, { status: 503 })); });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { finishMutation(Response.json({ success: true, asset: pending })); });
    if (action === "rollback") expect(onUpdated).toHaveBeenLastCalledWith(pending);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View file history" })); });
    expect(reads).toBe(4);
    expect(onUpdated).toHaveBeenLastCalledWith(updated);
    const acceptedUpdates = onUpdated.mock.calls.length;
    await act(async () => { finishOldPoll(Response.json(status({ previous }))); });
    expect(onUpdated).toHaveBeenCalledTimes(acceptedUpdates);
    expect(screen.getByRole("list")).toHaveTextContent("newest.mp4");
    expect(screen.queryByText("Loading file history…")).toBeNull();
    expect(screen.getByRole("button", { name: "View file history" })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reads).toBe(5);
    expect(onUpdated).toHaveBeenCalledTimes(acceptedUpdates);
  } finally { vi.useRealTimers(); }
});

it("drops an old history read when another consumer refreshes the binary descriptor", async () => {
  let finishOld!: (value: Response) => void, reads = 0;
  const old = new Promise<Response>(resolve => { finishOld = resolve; });
  const fresh = { ...asset, fileVersion: "external-file", version: 3 };
  answer = () => ++reads === 1 ? old : Response.json(status({ asset: fresh,
    history: [{ action: "replace", at: "2026-11-04T12:00:00Z", by: "Editor", originalName: "new-prior.mp4" }] }));
  const view = show();
  await waitFor(() => expect(reads).toBe(1));
  view.rerender(<VideoReplaceButton asset={fresh} userId="editor" canReplace getIdToken={async () => "fixture-token"}
    onUpdated={onUpdated} onBusyChange={onBusyChange} />);
  await waitFor(() => expect(reads).toBe(2));
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await waitFor(() => expect(reads).toBe(3));
  await act(async () => { finishOld(Response.json(status({ history: [
    { action: "replace", at: "2026-11-03T12:00:00Z", by: "Editor", originalName: "old-prior.mp4" }] }))); });
  expect(await screen.findByRole("list")).toHaveTextContent("new-prior.mp4");
  expect(screen.getByRole("list")).not.toHaveTextContent("old-prior.mp4");
  expect(onUpdated).not.toHaveBeenCalled();
});

describe("new viewing copy", () => {
  const COPY_ENDPOINT = "cmsRequestVideoViewingCopy";
  const current = { ...asset, approvalVersions: { original: "original-1", viewingCopy: "copy-1" } };
  const converting = { ...current, replacement: { scope: "viewing_copy" as const, state: "processing" as const, requestedAt: null, requestedBy: "Editor" } };
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Make a new viewing copy" }));
  const confirm = () => fireEvent.click(screen.getByRole("button", { name: /^Confirm new viewing copy/ }));

  it("sends one confirmed request for a double click and reports that the current copy stays available", async () => {
    let started = false;
    answer = endpoint => {
      if (endpoint === COPY_ENDPOINT) { started = true; return Response.json({ asset: converting }); }
      return Response.json(started ? status({ scope: "viewing_copy", state: "processing", asset: converting, history: [] }) : status({ state: "none", asset: current, history: [] }));
    };
    show({ asset: current }); await act(async () => {});
    open();
    expect(screen.getByRole("dialog")).toHaveTextContent("The original file, transcript, clips and placements stay the same");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(requests.some(row => row.endpoint === COPY_ENDPOINT)).toBe(false);
    confirm(); confirm();
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(converting));
    expect(requests.filter(row => row.endpoint === COPY_ENDPOINT)).toEqual([{ endpoint: COPY_ENDPOINT,
      body: { sourceId: asset.sourceId, assetId: asset.id, expectedVersion: 2, confirmed: true } }]);
    expect(await screen.findByText("Preparing the viewing copy. The current viewing copy stays available.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Make a new viewing copy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled();
  });

  it("applies the finished copy once although the original file did not change", async () => {
    const renewed = { ...current, version: 3, approvalVersions: { original: "original-1", viewingCopy: "copy-2" } };
    answer = () => Response.json(status({ scope: "viewing_copy", lastAction: "replace", asset: renewed }));
    show({ asset: current });
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(renewed));
    expect(screen.getByText("New viewing copy in use.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "View file history" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(onUpdated).toHaveBeenCalledTimes(1);
  });

  it("keeps a saved file upload when a viewing copy request is refused", async () => {
    const key = `boardwalk-video-replacement:editor:${asset.id}`;
    const saved = JSON.stringify({ requestId: "saved-request", expectedVersion: 2 });
    localStorage.setItem(key, saved);
    answer = endpoint => endpoint === COPY_ENDPOINT
      ? Response.json({ error: "The current file stays live" }, { status: 409 })
      : Response.json(status({ state: "none", asset: current, history: [] }));
    show({ asset: current }); await act(async () => {});
    open(); confirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("The current file stays live");
    expect(localStorage.getItem(key)).toBe(saved);
    expect(onUpdated).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Make a new viewing copy" })).toBeEnabled();
  });

  describe("while other videos take all places", () => {
    const wait = () => Response.json({ error: "Wait for your viewing copies to finish", code: "wait_for_turn" }, { status: 429 });
    const sent = () => requests.filter(row => row.endpoint === COPY_ENDPOINT).length;
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); });

    it("waits and then starts the copy by itself", async () => {
      answer = endpoint => endpoint !== COPY_ENDPOINT ? Response.json(status({ state: "none", asset: current, history: [] }))
        : sent() === 1 ? wait() : Response.json({ asset: converting });
      show({ asset: current }); await act(async () => {});
      open(); confirm();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.getByRole("dialog")).toHaveTextContent("This copy starts by itself when a place is free");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(onUpdated).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(sent()).toBe(2);
      expect(onUpdated).toHaveBeenCalledWith(converting);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it.each(["Cancel", "Escape"])("stops waiting on %s without an error and asks no more", async way => {
      answer = endpoint => endpoint === COPY_ENDPOINT ? wait() : Response.json(status({ state: "none", asset: current, history: [] }));
      show({ asset: current }); await act(async () => {});
      open(); confirm();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      if (way === "Cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      else fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(sent()).toBe(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("button", { name: "Make a new viewing copy" })).toBeEnabled();
    });

    it("sends nothing when staff cancel while the next request gets its token", async () => {
      answer = endpoint => endpoint === COPY_ENDPOINT ? wait() : Response.json(status({ state: "none", asset: current, history: [] }));
      let held = false, release: (token: string) => void;
      show({ asset: current, getIdToken: () => held ? new Promise<string>(resolve => { release = resolve; }) : Promise.resolve("fixture-token") });
      await act(async () => {});
      open(); confirm();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      held = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await act(async () => { release("late-token"); await vi.advanceTimersByTimeAsync(1_000); });
      expect(sent()).toBe(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("asks for a restore instead of a request while the original is archived", async () => {
    show({ asset: current, originalUnavailable: true }); await act(async () => {});
    open();
    expect(screen.getByRole("alert")).toHaveTextContent("Restore the original, then try again");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requests.some(row => row.endpoint === COPY_ENDPOINT)).toBe(false);
  });

  it("is off while the viewing copy is being made", () => {
    show({ asset: { ...current, viewingCopy: { state: "processing" } } });
    expect(screen.getByRole("button", { name: "Make a new viewing copy" })).toBeDisabled();
    expect(screen.getByText("The viewing copy is being made.")).toBeVisible();
  });

  it.each(["failed", "not_prepared"] as const)("makes the first copy of a video whose copy is %s", async (state) => {
    const without = { ...current, viewingCopy: { state } };
    const making = { ...current, viewingCopy: { state: "processing" as const } };
    answer = endpoint => Response.json(endpoint === COPY_ENDPOINT ? { asset: making } : status({ state: "none", asset: without, history: [] }));
    show({ asset: without }); await act(async () => {});
    expect(screen.getByText("This video has no viewing copy. You can make one from the original file.")).toBeVisible();
    open();
    expect(screen.getByRole("dialog")).toHaveTextContent("You can watch the video and make clips from it when the copy is ready.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("current viewing copy");
    confirm();
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(making));
    expect(screen.queryByText(/The current (one|viewing copy) stays available/)).toBeNull();
  });

  it.each([
    ["processing_failed", "Choose Make a new viewing copy to try again"],
    ["original_archived", "Restore the original, then try again"],
    ["replacement_video_changed", "The new viewing copy stopped because the video changed"],
  ])("explains a %s conversion and says the current copy stays", (errorCode, text) => {
    show({ asset: { ...current, replacement: { ...converting.replacement, state: "failed", errorCode } } });
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("alert")).toHaveTextContent(/current viewing copy (stays in use|is unchanged)/);
    expect(screen.getByRole("button", { name: "Make a new viewing copy" })).toBeEnabled();
  });

  it("explains why a ready copy waits", async () => {
    answer = () => Response.json(status({ scope: "viewing_copy", state: "ready", errorCode: "viewing_copy_in_use", asset: converting }));
    show({ asset: converting });
    expect(await screen.findByText(/It goes into use after the transcript or clip work on this video finishes/)).toBeVisible();
  });

  it("names the copy in the history and restores it only after confirmation", async () => {
    answer = endpoint => Response.json(endpoint === "cmsGetSourceVideoReplacement" ? status({ scope: "viewing_copy", asset: current,
      previous: { id: "copy-1", scope: "viewing_copy", originalName: "meeting.mp4", expiresAt: "2026-11-17T14:20:00Z" },
      history: [{ scope: "viewing_copy", action: "replace", at: "2026-11-03T14:20:00Z", by: "Editor", originalName: "meeting.mp4" }] }) : { asset: current });
    show({ asset: current }); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore previous viewing copy" }));
    const [copy, file] = within(screen.getByRole("region", { name: "Video file versions" })).getAllByRole("listitem");
    expect(copy).toHaveTextContent(/New viewing copyIn use since Nov 3, 2026.*Made by Editor.*The copy before it can be restored until/);
    expect(file).toHaveTextContent(/In use/);
    expect(screen.getByRole("dialog")).toHaveTextContent("Restore the previous viewing copy?");
    expect(requests.some(row => row.endpoint === "cmsRollbackSourceVideoReplacement")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm rollback" }));
    await waitFor(() => expect(requests.some(row => row.endpoint === "cmsRollbackSourceVideoReplacement")).toBe(true));
  });
});

it("offers the restore beside the status and dates it on the file it brings back", async () => {
  answer = () => Response.json(status({
    previous: { id: "prior", originalName: "second.mp4", expiresAt: "2026-11-17T14:20:00Z" },
    history: [
      { action: "replace", at: "2026-11-03T14:20:00Z", by: "Editor", originalName: "third.mp4", previousSizeBytes: 2000 },
      { action: "replace.request", at: "2026-11-03T14:10:00Z", by: "Editor", originalName: "third.mp4" },
      { action: "replace", at: "2026-11-01T14:20:00Z", by: "Producer", originalName: "second.mp4", previousSizeBytes: 1000 },
    ],
  }));
  show();
  expect(await screen.findByRole("button", { name: "Restore previous file" })).toBeEnabled();
  expect(screen.getByText("Video file replaced.")).toBeVisible();
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  const row = (await screen.findByText("second.mp4")).closest("li")!;
  expect(row).toHaveTextContent("second.mp4");
  expect(row).toHaveTextContent("In use Nov 1, 2026 to Nov 3, 2026");
  expect(row).toHaveTextContent("Can be restored until");
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getAllByRole("button", { name: "Restore previous file" })).toHaveLength(1);
});

it("says that a file keeps its own transcript before a replacement and a restore", async () => {
  answer = () => Response.json(status({ previous: { id: "prior", originalName: "original.mp4", expiresAt: "2026-11-17T14:20:00Z" } }));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Restore previous file" }));
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/The previous file has its own transcript\. Corrections to the current transcript do not move to it\./);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  choose();
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/If this video has a transcript, the new file gets a new one\. Corrections to the current transcript do not move to it\./);
});

it("does not call a restored viewing copy new", async () => {
  const copy = { scope: "viewing_copy", by: "Editor", originalName: "meeting.mp4" };
  answer = () => Response.json(status({ scope: "viewing_copy", lastAction: "rollback", history: [
    { ...copy, action: "rollback", at: "2026-11-03T14:20:00Z" }, { ...copy, action: "replace", at: "2026-11-03T14:00:00Z" },
  ] }));
  show(); fireEvent.click(screen.getByRole("button", { name: "View file history" }));
  await screen.findByText("New viewing copy");
  const [restored, made] = screen.getAllByRole("listitem");
  expect(restored).toHaveTextContent(/^Viewing copyIn use since.*Restored by Editor/);
  expect(made).toHaveTextContent(/^New viewing copyIn use on.*Made by Editor/);
});

describe("choosing the new file of a video that is on the site", () => {
  const waiting = (scope?: "viewing_copy") => ({ ...asset, replacement: { scope, state: "review" as const, requestedAt: null, requestedBy: "Editor" } });
  let answers: Record<string, () => Response>;
  beforeEach(() => {
    // jsdom has no dialogs or media playback.
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
    answers = {
      cmsGetSourceVideoReplacement: () => Response.json(status({ state: "review", asset: waiting(), history: [],
        candidate: { id: "waiting-1", originalName: "corrected.mp4" },
        previous: { id: "old", originalName: "older.mp4", expiresAt: "2026-11-10T00:00:00Z" } })),
      cmsCreateSourceMediaRead: () => Response.json({ success: true, access: { url: "https://media.example.test/new.mp4" } }),
      cmsChooseSourceVideoReplacement: () => Response.json({ asset: { ...asset, replacement: { state: "ready", requestedAt: null, requestedBy: "Editor" } } }),
    };
    answer = endpoint => answers[endpoint]();
  });
  const sent = (endpoint: string) => requests.filter(row => row.endpoint === endpoint).map(row => row.body);
  async function open(shown = waiting()) {
    show({ asset: shown });
    const button = screen.getByRole("button", { name: "Watch and choose" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    return screen.findByRole("dialog", { name: /^Watch the new/ });
  }

  it("blocks other file changes while the new file waits", async () => {
    show({ asset: waiting() });
    expect(screen.getByText("The new file is ready to watch.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Watch and choose" })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Watch and choose" })).toBeEnabled());
    for (const name of ["Replace file", "Make a new viewing copy"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Restore previous/ })).toBeNull();
  });

  it("uses the new file only after it played", async () => {
    const dialog = await open();
    const use = within(dialog).getByRole("button", { name: "Use this file" });
    expect(within(dialog).getByRole("button", { name: "Decide later" })).toHaveFocus();
    const player = await within(dialog).findByLabelText("New file of County meeting");
    expect(sent("cmsCreateSourceMediaRead")).toEqual([{ sourceId: "video-library", assetId: asset.id, action: "preview", replacementId: "waiting-1" }]);
    expect(use).toBeDisabled();
    fireEvent.playing(player);
    expect(use).toBeEnabled();
    fireEvent.click(use); fireEvent.click(use);
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ replacement: expect.objectContaining({ state: "ready" }) })));
    expect(sent("cmsChooseSourceVideoReplacement")).toEqual([{ sourceId: "video-library", assetId: asset.id, replacementId: "waiting-1", action: "use" }]);
    expect(screen.queryByRole("dialog", { name: /^Watch the new/ })).toBeNull();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps the player open while the video's details refresh, and pauses the current video", async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const props = { userId: "editor", canReplace: true, getIdToken: async () => "fixture-token", onUpdated, onBusyChange };
    const page = (shown: SourceMediaAssetSummary) => <><video aria-label="Current video" /><VideoReplaceButton asset={shown} {...props} /></>;
    // The list still has the state before the new file was ready.
    const view = render(page({ ...asset, replacement: { state: "ready", requestedAt: null, requestedBy: "Editor" } }));
    const button = await screen.findByRole("button", { name: "Watch and choose" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(pause.mock.contexts).toEqual([screen.getByLabelText("Current video")]);
    const player = await screen.findByLabelText("New file of County meeting");
    fireEvent.playing(player);
    view.rerender(page(waiting()));
    await waitFor(() => expect(sent("cmsGetSourceVideoReplacement")).toHaveLength(2));
    expect(screen.getByLabelText("New file of County meeting")).toBe(player);
    expect(screen.getByRole("button", { name: "Use this file" })).toBeEnabled();
    pause.mockRestore();
  });

  it("asks again before it discards the new file", async () => {
    answers.cmsChooseSourceVideoReplacement = () => {
      answers.cmsGetSourceVideoReplacement = () => Response.json(status({ state: "canceled", history: [] }));
      return Response.json({ asset });
    };
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    expect(within(dialog).getByRole("button", { name: "Go back" })).toHaveFocus();
    expect(sent("cmsChooseSourceVideoReplacement")).toEqual([]);
    const discard = within(dialog).getByRole("button", { name: "Discard new file" });
    fireEvent.click(discard); fireEvent.click(discard);
    expect(discard).not.toBeDisabled();
    expect(discard).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(asset));
    expect(sent("cmsChooseSourceVideoReplacement")).toEqual([expect.objectContaining({ action: "discard" })]);
  });

  it("keeps the dialog and the choice when the request fails", async () => {
    answers.cmsChooseSourceVideoReplacement = () => Response.json({ error: "You do not have permission to publish this video" }, { status: 403 });
    const dialog = await open();
    fireEvent.playing(await within(dialog).findByLabelText("New file of County meeting"));
    const use = within(dialog).getByRole("button", { name: "Use this file" });
    use.focus(); fireEvent.click(use);
    expect(use).toHaveAttribute("aria-disabled", "true");
    expect(use).not.toBeDisabled();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("You do not have permission to publish this video");
    expect(use).toBeEnabled();
    expect(use).not.toHaveAttribute("aria-disabled");
    expect(use).toHaveFocus();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it("does not offer a file that will not play, and opens it again on request", async () => {
    const dialog = await open();
    fireEvent.error(await within(dialog).findByLabelText("New file of County meeting"));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("The new file did not play.");
    expect(within(dialog).getByRole("button", { name: "Use this file" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await within(dialog).findByLabelText("New file of County meeting");
    expect(sent("cmsCreateSourceMediaRead")).toHaveLength(2);
  });

  it("names a viewing copy", async () => {
    answers.cmsGetSourceVideoReplacement = () => Response.json(status({ state: "review", scope: "viewing_copy", asset: waiting("viewing_copy"),
      candidate: { id: "waiting-1", originalName: "meeting.mp4" } }));
    const dialog = await open(waiting("viewing_copy"));
    expect(within(dialog).getByRole("button", { name: "Use this viewing copy" })).toBeDisabled();
  });
});
