import { useEffect } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { ExitGuardProvider, useExitGuard, useRegisterExitGuard } from "../src/routes/ExitGuard";
import {
  acceptRetriedUpload,
  attachUploadOwner,
  keepFailedUpload,
  newUploadOwner,
  publishUploadQueue,
  setRoutedLibraryFiles,
  setUploadBatchRunning,
  retryDetailsFor,
  updateUploadRow,
} from "../src/lib/upload-batch-store";
import { registerLibraryUpload, resetUploadRouter, uploadRouterSnapshot } from "../src/lib/upload-router";
import type { MediaAssetSummary } from "../src/lib/functions";

const asset = { id: "asset-1", name: "Harbor" } as MediaAssetSummary;

function SignOut({ onExit }: { onExit: () => void }) {
  const requestExit = useExitGuard();
  return <button onClick={() => requestExit(onExit)}>Sign out</button>;
}

const saveEditor = vi.fn(async () => ({ status: "saved" as const }));
const editorHasWork = () => true;

function DirtyEditor() {
  useRegisterExitGuard({ saving: false, hasUnsavedWork: editorHasWork, save: saveEditor });
  return null;
}

function setViewport(compact: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: compact && query.includes("max-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

function startClosedBatch() {
  const owner = newUploadOwner();
  const detach = attachUploadOwner(owner);
  act(() => {
    publishUploadQueue(owner, [{ id: "c", name: "dock.jpg", status: "uploading", asset: null }]);
    detach();
  });
  return owner;
}

function renderShell(onExit = vi.fn(), editor = false) {
  const router = createMemoryRouter([
    {
      path: "*",
      element: <ExitGuardProvider>{editor ? <DirtyEditor /> : null}<SignOut onExit={onExit} /><ShellUploadTray /></ExitGuardProvider>,
    },
  ], { initialEntries: ["/content"] });
  render(<RouterProvider router={router} />);
  return router;
}

describe("ShellUploadTray", () => {
  it("shows a closed form's batch in any workspace and asks before sign-out ends it", async () => {
    const onExit = vi.fn();
    const router = renderShell(onExit);
    const open = newUploadOwner();
    const closed = newUploadOwner();
    attachUploadOwner(open);
    const detach = attachUploadOwner(closed);
    act(() => {
      publishUploadQueue(open, [{ id: "a", name: "open-form.jpg", status: "pending", asset: null }]);
      publishUploadQueue(closed, [
        { id: "b", name: "harbor.jpg", status: "succeeded", asset },
        { id: "c", name: "dock.jpg", status: "uploading", asset: null },
      ]);
      setUploadBatchRunning(closed, true);
      detach();
    });

    expect(await screen.findByRole("heading", { name: "Uploads" })).toBeVisible();
    expect(screen.getAllByText("Uploading 2 of 2").length).toBeGreaterThan(0);
    expect(screen.queryByText("open-form.jpg")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop dock.jpg" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "View asset harbor.jpg" }));
    expect(router.state.location.pathname).toBe("/media/images");
    expect(router.state.location.search).toBe("?asset=asset-1");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeVisible();
  });

  it("opens an uploaded voiceover in the Audio workspace", async () => {
    setViewport(false);
    const router = renderShell();
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    act(() => {
      publishUploadQueue(owner, [
        { id: "w", name: "tide.wav", status: "succeeded", asset: { id: "audio-1", name: "Tide", kind: "audio" } as MediaAssetSummary },
        { id: "x", name: "surf.wav", status: "uploading", asset: null },
      ]);
      detach();
    });
    fireEvent.click(await screen.findByRole("button", { name: "View asset tide.wav" }));
    expect(router.state.location.pathname).toBe("/media/voiceovers");
    expect(router.state.location.search).toBe("?asset=audio-1");
  });

  it("retries a kept failed upload in Media's upload form", async () => {
    setViewport(false);
    const router = renderShell();
    const owner = startClosedBatch();
    const file = new File(["dock"], "dock.jpg", { type: "image/jpeg" });
    act(() => {
      updateUploadRow(owner, "c", { status: "failed", message: "The network dropped." });
      keepFailedUpload(owner, "c", file, { name: "Dock at noon" });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Retry dock.jpg" }));
    expect(router.state.location.pathname).toBe("/media/images");
    expect(uploadRouterSnapshot().library).toEqual([file]);
    expect(retryDetailsFor(file)).toEqual({ name: "Dock at noon" });
    // The row stays until a form accepts the file, so a full form loses nothing.
    expect(screen.getByRole("button", { name: "Retry dock.jpg" })).toBeVisible();
    act(() => acceptRetriedUpload(file));
    expect(screen.queryByRole("button", { name: "Retry dock.jpg" })).not.toBeInTheDocument();
    // The router outlives this test's shell; the next test must not inherit the held file.
    resetUploadRouter();
  });

  it("hands a retry to the tab that accepts it, not to the tab staff leave", async () => {
    setViewport(false);
    const received: string[] = [];
    function MediaTab({ name }: { name: string }) {
      useEffect(() => registerLibraryUpload((files) => received.push(`${name}: ${files[0].name}`)), [name]);
      return null;
    }
    const router = createMemoryRouter([{
      element: <ExitGuardProvider><Outlet /><ShellUploadTray /></ExitGuardProvider>,
      children: [
        { path: "/media/images", element: <MediaTab key="images" name="Images" /> },
        { path: "/media/voiceovers", element: <MediaTab key="audio" name="Audio" /> },
      ],
    }], { initialEntries: ["/media/voiceovers"] });
    render(<RouterProvider router={router} />);
    const owner = startClosedBatch();
    act(() => {
      publishUploadQueue(owner, [
        { id: "c", name: "dock.jpg", status: "failed", asset: null },
        { id: "w", name: "tide.wav", status: "failed", asset: null },
      ]);
      keepFailedUpload(owner, "c", new File(["dock"], "dock.jpg", { type: "image/jpeg" }), {});
      keepFailedUpload(owner, "w", new File(["tide"], "tide.wav", { type: "audio/wav" }), {});
    });
    fireEvent.click(await screen.findByRole("button", { name: "Retry dock.jpg" }));
    await waitFor(() => expect(received).toEqual(["Images: dock.jpg"]));
    fireEvent.click(screen.getByRole("button", { name: "Retry tide.wav" }));
    await waitFor(() => expect(received).toEqual(["Images: dock.jpg", "Audio: tide.wav"]));
    // Back returns to the retry's history entry and hands over nothing.
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/media/images");
    expect(received).toHaveLength(2);
  });

  it("names both losses at sign-out and offers no save that would still stop the upload", () => {
    const onExit = vi.fn();
    renderShell(onExit, true);
    startClosedBatch();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText(/the changes are discarded and the upload stops/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save and leave" })).not.toBeInTheDocument();
    expect(saveEditor).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("updates an open sign-out prompt when the last upload finishes", () => {
    renderShell(vi.fn(), true);
    const owner = startClosedBatch();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.queryByRole("button", { name: "Save and leave" })).not.toBeInTheDocument();
    act(() => updateUploadRow(owner, "c", { status: "succeeded", asset }));
    expect(screen.getByRole("button", { name: "Save and leave" })).toBeVisible();
    expect(screen.queryByText(/the upload stops/)).not.toBeInTheDocument();
  });

  it("says nothing is unsaved when the upload that held sign-out finishes with no editor open", () => {
    const onExit = vi.fn();
    renderShell(onExit);
    const owner = startClosedBatch();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    act(() => updateUploadRow(owner, "c", { status: "succeeded", asset }));
    expect(screen.queryByText(/unsaved changes/i)).not.toBeInTheDocument();
    expect(screen.getByText("No upload is running now, and nothing is unsaved.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(onExit).toHaveBeenCalledOnce();
  });

  it("warns before reload and sign-out while routed files are not uploaded", () => {
    const onExit = vi.fn();
    renderShell(onExit);
    act(() => setRoutedLibraryFiles([new File(["image"], "routed.png", { type: "image/png" })]));
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText("Some files are not uploaded yet. If you leave now, they are discarded.")).toBeVisible();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("opens the rows in a drawer from the compact pill", async () => {
    setViewport(true);
    try {
      const router = renderShell();
      const owner = startClosedBatch();
      fireEvent.click(await screen.findByRole("button", { name: /^Open upload details/ }));
      expect(await screen.findByRole("button", { name: "Stop dock.jpg" })).toBeVisible();
      act(() => updateUploadRow(owner, "c", { status: "succeeded", asset }));
      fireEvent.click(await screen.findByRole("button", { name: "View asset dock.jpg" }));
      expect(router.state.location.search).toBe("?asset=asset-1");
      expect(screen.queryByRole("button", { name: "View asset dock.jpg" })).not.toBeInTheDocument();
    } finally {
      setViewport(false);
    }
  });

  it("renders nothing when no closed form has uploads", () => {
    renderShell();
    expect(screen.queryByRole("heading", { name: "Uploads" })).not.toBeInTheDocument();
  });
});
