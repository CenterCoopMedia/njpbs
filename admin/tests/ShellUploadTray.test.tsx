import { closeUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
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
import { resetUploadRouter, uploadRouterSnapshot } from "../src/lib/upload-router";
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
    expect(screen.getAllByText("1 of 2 done").length).toBeGreaterThan(0);
    expect(screen.getByText("Uploaded to Images")).toBeVisible();
    expect(screen.queryByText("open-form.jpg")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop dock.jpg" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Open harbor.jpg" }));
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
    fireEvent.click(await screen.findByRole("button", { name: "Open tide.wav" }));
    expect(router.state.location.pathname).toBe("/media/voiceovers");
    expect(router.state.location.search).toBe("?asset=audio-1");
  });

  it("retries a kept failed upload in the upload dialog", async () => {
    setViewport(false);
    const router = renderShell();
    const owner = startClosedBatch();
    const file = new File(["dock"], "dock.jpg", { type: "image/jpeg" });
    act(() => {
      updateUploadRow(owner, "c", { status: "failed", message: "The network dropped." });
      keepFailedUpload(owner, "c", file, { name: "Dock at noon" });
    });
    // A row that did not upload offers Remove, which also drops its kept file.
    expect(await screen.findByRole("button", { name: "Remove dock.jpg" })).toHaveTextContent("Remove");
    fireEvent.click(await screen.findByRole("button", { name: "Retry dock.jpg" }));
    // The dialog opens over the current screen with the file and its details.
    expect(router.state.location.pathname).toBe("/content");
    expect(uploadDialogRequest()).not.toBeNull();
    expect(uploadRouterSnapshot().library).toEqual([file]);
    expect(retryDetailsFor(file)).toEqual({ name: "Dock at noon" });
    // The row stays until the dialog accepts the file, so a full dialog loses nothing.
    expect(screen.getByRole("button", { name: "Retry dock.jpg" })).toBeVisible();
    act(() => acceptRetriedUpload(file));
    expect(screen.queryByRole("button", { name: "Retry dock.jpg" })).not.toBeInTheDocument();
    // The router and dialog store outlive this test's shell; the next test must not inherit them.
    resetUploadRouter();
    closeUploadDialog();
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
      fireEvent.click(await screen.findByRole("button", { name: "Open dock.jpg" }));
      expect(router.state.location.search).toBe("?asset=asset-1");
      expect(screen.queryByRole("button", { name: "Open dock.jpg" })).not.toBeInTheDocument();
    } finally {
      setViewport(false);
    }
  });

  it("renders nothing when no closed form has uploads", () => {
    renderShell();
    expect(screen.queryByRole("heading", { name: "Uploads" })).not.toBeInTheDocument();
  });
});
