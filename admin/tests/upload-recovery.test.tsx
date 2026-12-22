import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import {
  cmsDeleteMedia,
  cmsListMedia,
  cmsStopUpload,
  cmsUploadMedia,
  CONNECTION_FAILED_MESSAGE,
  HttpError,
} from "../src/lib/functions";
import { hasUnsavedUploadWork, resetUploadBatches, uploadWorkLostByReload } from "../src/lib/upload-batch-store";
import { keepUploadFile, pruneKeptUploads, releaseKeptUploads } from "../src/lib/upload-file-store";
import { useUploadRecovery } from "../src/lib/use-upload-recovery";
import { installTestIndexedDb } from "./helpers/indexed-db";

vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsUploadMedia: vi.fn(),
  cmsStopUpload: vi.fn(),
  cmsListMedia: vi.fn(),
  cmsDeleteMedia: vi.fn(),
}));

let storage: ReturnType<typeof installTestIndexedDb>;
const stored = () => storage.count("boardwalk-uploads-v1", "files");
const getIdToken = async () => "token";
const kept = { metadata: { category: "news", name: "Dock at noon" }, details: { name: "Dock at noon" } };
const NOTE = /stay on this computer until they upload, you remove them or you sign out\. On a shared computer/;

function Shell() {
  useUploadRecovery("ana", getIdToken);
  return <ShellUploadTray />;
}

async function reloadWith(...files: { name: string; needsChanges?: boolean; message?: string }[]) {
  await pruneKeptUploads("ana");
  for (const { name, ...state } of files)
    await keepUploadFile(new File(["x"], name, { type: "image/jpeg" }), { ...kept, ...state });
  releaseKeptUploads();
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <Shell /> }])} />);
}

beforeEach(() => {
  storage = installTestIndexedDb();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (name: string, _options: LockOptions, run: (lock: unknown) => unknown) => run({ name }) },
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
});

afterEach(async () => {
  act(() => resetUploadBatches());
  await pruneKeptUploads(null);
  for (const mock of [cmsUploadMedia, cmsStopUpload]) vi.mocked(mock).mockReset();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
});

describe("uploads after a reload", () => {
  it("lists the file, sends it again with its details and then deletes the browser's copy", async () => {
    vi.mocked(cmsUploadMedia).mockResolvedValue({
      success: true,
      asset: { id: "a1", name: "Dock at noon", kind: "image" },
    } as never);
    await reloadWith({ name: "dock.jpg" });
    expect(await screen.findByText("Boardwalk closed before this file finished uploading.")).toBeVisible();
    expect(screen.getByText(NOTE)).toBeVisible();
    // Another reload keeps it, and a sign-out does not.
    expect(uploadWorkLostByReload()).toBe(false);
    expect(hasUnsavedUploadWork()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Try again for dock.jpg" }));
    expect(await screen.findByText("Uploaded to Images")).toBeVisible();
    expect(vi.mocked(cmsUploadMedia).mock.calls[0][2]).toEqual(kept.metadata);
    await waitFor(() => expect(stored()).toBe(0));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it("keeps the file when it fails again, and deletes it when staff remove it", async () => {
    vi.mocked(cmsUploadMedia).mockRejectedValue(new HttpError(408, "The upload took too long. Try again."));
    vi.mocked(cmsStopUpload).mockResolvedValueOnce({ success: true, asset: null, canDelete: false });
    await reloadWith({ name: "dock.jpg", message: "The connection dropped." });
    expect(await screen.findByText("The connection dropped.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try again for dock.jpg" }));
    expect(await screen.findByText("The upload took too long. Try again.")).toBeVisible();
    expect(stored()).toBe(1);
    fireEvent.click(await screen.findByRole("button", { name: "Remove dock.jpg" }));
    await waitFor(() => expect(stored()).toBe(0));
    expect(hasUnsavedUploadWork()).toBe(false);
  });

  it("offers the details of a file the server refused, and does not send it as it is", async () => {
    await reloadWith({ name: "dock.jpg", needsChanges: true, message: "Choose a category you can upload to." });
    expect(await screen.findByRole("button", { name: "Review details for dock.jpg" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again for dock.jpg" })).not.toBeInTheDocument();
  });

  it("offers one action for several files", async () => {
    await reloadWith({ name: "dock.jpg" }, { name: "pier.jpg" });
    expect(await screen.findByRole("button", { name: "Try all again" })).toBeVisible();
  });
});

const saved = { id: "a1", name: "Dock at noon", kind: "image", etag: "v1" } as never;

describe("an upload whose answer did not arrive", () => {
  /** Sends dock.jpg until the retries end. Each answer is a 520, which the network sends, not Boardwalk. */
  async function loseAnswers() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(cmsUploadMedia).mockRejectedValue(new HttpError(520, "The upload failed."));
    await reloadWith({ name: "dock.jpg" });
    fireEvent.click(await screen.findByRole("button", { name: "Try again for dock.jpg" }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(600_000)));
    await waitFor(() => expect(cmsStopUpload).toHaveBeenCalled());
  }
  const sentIds = () => new Set(vi.mocked(cmsUploadMedia).mock.calls.map((call) => call[4]));

  afterEach(() => void vi.useRealTimers());

  it("says that the file is already saved when the server has it", async () => {
    vi.mocked(cmsStopUpload).mockResolvedValue({ success: true, asset: saved, canDelete: true });
    await loseAnswers();
    expect(
      (await screen.findAllByText("Already saved. The server saved the file, but its answer did not arrive."))[0],
    ).toBeVisible();
    expect(sentIds()).toEqual(new Set([vi.mocked(cmsStopUpload).mock.calls[0][1]]));
    expect(screen.getByRole("button", { name: "Open dock.jpg" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again for dock.jpg" })).not.toBeInTheDocument();
    await waitFor(() => expect(stored()).toBe(0));
  });

  it("keeps the failure when the server does not have the file, and sends it again as a new upload", async () => {
    vi.mocked(cmsStopUpload).mockResolvedValue({ success: true, asset: null, canDelete: false });
    await loseAnswers();
    expect((await screen.findAllByText("The upload failed."))[0]).toBeVisible();
    expect(stored()).toBe(1);
    const first = sentIds();
    vi.mocked(cmsUploadMedia).mockResolvedValue({ success: true, asset: saved });
    fireEvent.click(await screen.findByRole("button", { name: "Try again for dock.jpg" }));
    await waitFor(() => expect(sentIds().size).toBe(first.size + 1));
  });

  it("does not say that the file is missing when it could not check", async () => {
    vi.mocked(cmsStopUpload).mockRejectedValue(new Error(CONNECTION_FAILED_MESSAGE));
    await loseAnswers();
    await act(async () => void (await vi.advanceTimersByTimeAsync(9_000)));
    expect(
      (await screen.findAllByText(/does not know whether the file was saved\. Try again\. A saved file is not added/))[0],
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Try again for dock.jpg" })).toBeEnabled();
  });

  it("does not say canceled when staff press Stop during a check that gets no answer", async () => {
    let loseCheck!: () => void;
    vi.mocked(cmsStopUpload)
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => (loseCheck = () => reject(new Error(CONNECTION_FAILED_MESSAGE)))),
      )
      .mockRejectedValue(new Error(CONNECTION_FAILED_MESSAGE));
    await loseAnswers();
    fireEvent.click(await screen.findByRole("button", { name: "Stop dock.jpg" }));
    loseCheck();
    await act(async () => void (await vi.advanceTimersByTimeAsync(9_000)));
    expect((await screen.findAllByText(/could not check whether the file was saved/))[0]).toBeVisible();
    expect(screen.queryByText("The upload was canceled.")).not.toBeInTheDocument();
  });
});

describe("Stop during an upload", () => {
  /** Sends dock.jpg, and answers only when staff press Stop, as an aborted request does. */
  async function stopDock() {
    vi.mocked(cmsUploadMedia).mockImplementation(
      (_token, _file, _metadata, signal) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true }),
        ),
    );
    await reloadWith({ name: "dock.jpg" });
    fireEvent.click(await screen.findByRole("button", { name: "Try again for dock.jpg" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop dock.jpg" }));
    await waitFor(() => expect(cmsStopUpload).toHaveBeenCalled());
    expect(cmsStopUpload).toHaveBeenCalledWith("token", vi.mocked(cmsUploadMedia).mock.calls[0][4]);
  }

  afterEach(() => {
    for (const mock of [cmsListMedia, cmsDeleteMedia]) vi.mocked(mock).mockReset();
    vi.useRealTimers();
  });

  it("says that a saved file is already saved, and moves it to the recycle bin", async () => {
    vi.mocked(cmsStopUpload).mockResolvedValue({ success: true, asset: saved, canDelete: true });
    await stopDock();
    expect((await screen.findAllByText("Already saved. The upload finished before it stopped."))[0]).toBeVisible();
    expect(screen.getByRole("button", { name: "Open dock.jpg" })).toBeEnabled();
    await waitFor(() => expect(stored()).toBe(0));

    // The file changed after it was saved, so the delete uses its current version.
    const current = { ...(saved as object), etag: "v2" } as never;
    vi.mocked(cmsListMedia)
      .mockResolvedValueOnce({ records: [] } as never)
      .mockResolvedValue({ records: [current] } as never);
    vi.mocked(cmsDeleteMedia).mockRejectedValueOnce(new Error("This file is in use.")).mockResolvedValueOnce({} as never);
    // A list without the file proves nothing, so the row keeps the file and the action.
    fireEvent.click(screen.getByRole("button", { name: "Move dock.jpg to the recycle bin" }));
    expect((await screen.findAllByText(/not moved to the recycle bin. Boardwalk could not read the file/))[0]).toBeVisible();
    expect(cmsDeleteMedia).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Open dock.jpg" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Move dock.jpg to the recycle bin" }));
    expect(
      (await screen.findAllByText("Already saved, and not moved to the recycle bin. This file is in use."))[0],
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Move dock.jpg to the recycle bin" }));
    expect((await screen.findAllByText("Moved to the recycle bin."))[0]).toBeVisible();
    expect(cmsDeleteMedia).toHaveBeenLastCalledWith("token", current);
    expect(screen.queryByRole("button", { name: "Open dock.jpg" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear dock.jpg" })).toBeEnabled();
  });

  it("offers no recycle bin to an account that may not delete", async () => {
    vi.mocked(cmsStopUpload).mockResolvedValue({ success: true, asset: saved, canDelete: false });
    await stopDock();
    expect(await screen.findByRole("button", { name: "Open dock.jpg" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /recycle bin/ })).not.toBeInTheDocument();
  });

  it("says canceled only when the server did not save the file, and sends it again as a new upload", async () => {
    vi.mocked(cmsStopUpload).mockResolvedValue({ success: true, asset: null, canDelete: false });
    await stopDock();
    expect((await screen.findAllByText("The upload was canceled."))[0]).toBeVisible();
    expect(stored()).toBe(1);
    fireEvent.click(await screen.findByRole("button", { name: "Try again for dock.jpg" }));
    await waitFor(() => expect(cmsUploadMedia).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(cmsUploadMedia).mock.calls.map((call) => call[4]);
    expect(second).not.toBe(first);
  });

  it("checks again after a lost connection, and says when it could not check", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(cmsStopUpload).mockRejectedValue(new Error(CONNECTION_FAILED_MESSAGE));
    await stopDock();
    expect(screen.getAllByText("Checking whether the file was saved.")[0]).toBeVisible();
    await act(async () => void (await vi.advanceTimersByTimeAsync(9_000)));
    expect((await screen.findAllByText(/could not check whether the file was saved/))[0]).toBeVisible();
    const uploadId = vi.mocked(cmsUploadMedia).mock.calls[0][4];
    expect(vi.mocked(cmsStopUpload).mock.calls.filter(([, id]) => id === uploadId)).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Try again for dock.jpg" })).toBeEnabled();
  });
});
