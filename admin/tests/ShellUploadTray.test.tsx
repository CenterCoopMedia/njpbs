import { closeUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { RECONNECTING_MESSAGE } from "../src/lib/upload-wait";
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

function renderShell(onExit = vi.fn(), editor = false, canOpenRecycleBin = false) {
  const router = createMemoryRouter([
    {
      path: "*",
      element: <ExitGuardProvider>{editor ? <DirtyEditor /> : null}<SignOut onExit={onExit} /><ShellUploadTray canOpenRecycleBin={canOpenRecycleBin} /></ExitGuardProvider>,
    },
  ], { initialEntries: ["/content"] });
  render(<RouterProvider router={router} />);
  return router;
}

describe("ShellUploadTray", () => {
  it("says at the top of the list that the upload waits for the connection", async () => {
    renderShell(vi.fn());
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    act(() => {
      publishUploadQueue(owner, [
        { id: "a", name: "harbor.jpg", status: "succeeded", asset },
        { id: "c", name: "pier.jpg", status: "uploading", asset: null },
        { id: "b", name: "dock.jpg", status: "uploading", asset: null },
      ]);
      setUploadBatchRunning(owner, true);
      detach();
    });
    expect((await screen.findAllByText("1 of 3 done")).length).toBeGreaterThan(0);
    act(() => updateUploadRow(owner, "b", { message: RECONNECTING_MESSAGE }));
    expect(screen.getByText("Waiting for the connection, 1 of 3 done", { selector: "header span" })).toBeVisible();
    act(() => updateUploadRow(owner, "b", { status: "succeeded", message: undefined }));
    expect(screen.getByText("2 of 3 done", { selector: "header span" })).toBeVisible();
  });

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

  it("opens a file the server refused in the upload dialog with its details", async () => {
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
    fireEvent.click(await screen.findByRole("button", { name: "Review details for dock.jpg" }));
    // The dialog opens over the current screen with the file and its details.
    expect(router.state.location.pathname).toBe("/content");
    expect(uploadDialogRequest()).not.toBeNull();
    expect(uploadRouterSnapshot().library).toEqual([file]);
    expect(retryDetailsFor(file)).toEqual({ name: "Dock at noon" });
    // The row stays until the dialog accepts the file, so a full dialog loses nothing.
    expect(screen.getByRole("button", { name: "Review details for dock.jpg" })).toBeVisible();
    act(() => acceptRetriedUpload(file));
    expect(screen.queryByRole("button", { name: "Review details for dock.jpg" })).not.toBeInTheDocument();
    // The router and dialog store outlive this test's shell; the next test must not inherit them.
    resetUploadRouter();
    closeUploadDialog();
  });

  it.each([true, false])("opens the recycle bin for a file whose copy may be there (media manager: %s)", async (manager) => {
    setViewport(false);
    const router = renderShell(vi.fn(), false, manager);
    const owner = startClosedBatch();
    act(() => updateUploadRow(owner, "c", { status: "failed", message: "It may be in the recycle bin.", binned: { show: "images", asset: "gone" } }));
    expect(await screen.findByRole("button", { name: "Remove dock.jpg" })).toBeVisible();
    const open = screen.queryByRole("button", { name: "Open recycle bin for dock.jpg" });
    if (!manager) {
      expect(open).toBeNull();
      return;
    }
    fireEvent.click(open!);
    expect(router.state.location.pathname + router.state.location.search).toBe("/media/recycle-bin?show=images&asset=gone");
    // Sending the file again takes the offer away.
    act(() => updateUploadRow(owner, "c", { status: "uploading", message: undefined }));
    expect(screen.queryByRole("button", { name: "Open recycle bin for dock.jpg" })).toBeNull();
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

describe("sending a failed upload again from the tray", () => {
  it("names a failed file first and sends it again once from the tray", async () => {
    setViewport(false);
    renderShell();
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    act(() => {
      publishUploadQueue(owner, [
        { id: "a", name: "harbor.jpg", status: "succeeded", asset },
        { id: "c", name: "dock.jpg", status: "uploading", asset: null },
      ]);
      detach();
    });
    let finish: () => void = () => {};
    const send = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const file = new File(["dock"], "dock.jpg", { type: "image/jpeg" });
    act(() => {
      updateUploadRow(owner, "c", { status: "failed", message: "The connection failed." });
      keepFailedUpload(owner, "c", file, {}, send);
    });
    // The collapsed tray shows only this line, so it names the file.
    expect(await screen.findByText("1 of 2 done, not uploaded: dock.jpg", { selector: "header span" })).toBeVisible();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("dock.jpg");
    expect(screen.queryByRole("button", { name: "Try all again" })).not.toBeInTheDocument();

    const again = screen.getByRole("button", { name: "Try again for dock.jpg" });
    fireEvent.click(again);
    fireEvent.click(again);
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(uploadDialogRequest()).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again for dock.jpg" })).not.toBeInTheDocument();
    await act(async () => {
      updateUploadRow(owner, "c", { status: "succeeded", asset });
      finish();
    });
    expect(screen.getByText("2 of 2 done", { selector: "header span" })).toBeVisible();
    expect(send).toHaveBeenCalledOnce();
  });

  it("sends every failed file again one at a time, and lets staff stop one that waits", async () => {
    setViewport(false);
    renderShell();
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    act(() => {
      publishUploadQueue(owner, ["a.jpg", "b.jpg", "c.jpg"].map((name) => ({ id: name, name, status: "uploading", asset: null })));
      detach();
    });
    const finish: (() => void)[] = [];
    const sent: string[] = [];
    act(() => {
      for (const name of ["a.jpg", "b.jpg", "c.jpg"]) {
        updateUploadRow(owner, name, { status: "failed", message: "The connection failed." });
        keepFailedUpload(owner, name, new File([name], name, { type: "image/jpeg" }), {}, () => {
          sent.push(name);
          return new Promise<void>((resolve) => finish.push(resolve));
        });
      }
    });
    expect(await screen.findByText("0 of 3 done, 3 files not uploaded", { selector: "header span" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try all again" }));
    await waitFor(() => expect(sent).toEqual(["a.jpg"]));
    fireEvent.click(screen.getByRole("button", { name: "Stop b.jpg" }));
    await act(async () => {
      updateUploadRow(owner, "a.jpg", { status: "succeeded", asset });
      finish[0]();
    });
    await waitFor(() => expect(sent).toEqual(["a.jpg", "c.jpg"]));
    // The stopped file stays kept, so staff can still send it.
    expect(screen.getByRole("button", { name: "Try again for b.jpg" })).toBeEnabled();
    await act(async () => finish[1]());
  });

  it("holds a retry until the batch it came from has ended, so Stop reaches the running file", async () => {
    setViewport(false);
    renderShell();
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    const send = vi.fn(async () => {});
    act(() => {
      publishUploadQueue(owner, ["a.jpg", "b.jpg"].map((name) => ({ id: name, name, status: "uploading", asset: null })));
      setUploadBatchRunning(owner, true);
      detach();
      updateUploadRow(owner, "a.jpg", { status: "failed", message: "The connection failed." });
      keepFailedUpload(owner, "a.jpg", new File(["a"], "a.jpg", { type: "image/jpeg" }), {}, send);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Try again for a.jpg" }));
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      updateUploadRow(owner, "b.jpg", { status: "succeeded", asset });
    });
    expect(send).not.toHaveBeenCalled();
    await act(async () => setUploadBatchRunning(owner, false));
    // The batch ends the files it never reached, but not a file that waits to be sent again.
    expect(screen.queryByText(/The batch stopped before this file/)).not.toBeInTheDocument();
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
  });
});
