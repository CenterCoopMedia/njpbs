import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { cmsUploadMedia, HttpError } from "../src/lib/functions";
import { hasUnsavedUploadWork, resetUploadBatches, uploadWorkLostByReload } from "../src/lib/upload-batch-store";
import { keepUploadFile, pruneKeptUploads, releaseKeptUploads } from "../src/lib/upload-file-store";
import { useUploadRecovery } from "../src/lib/use-upload-recovery";
import { installTestIndexedDb } from "./helpers/indexed-db";

vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsUploadMedia: vi.fn(),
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
  vi.mocked(cmsUploadMedia).mockReset();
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
