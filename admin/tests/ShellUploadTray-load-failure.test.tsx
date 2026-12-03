import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { attachUploadOwner, newUploadOwner, publishUploadQueue, setUploadController, updateUploadRow, uploadBatchRows } from "../src/lib/upload-batch-store";

vi.mock("../src/components/media/ShellUploadTrayView", () => {
  throw new Error("chunk unavailable");
});

describe("ShellUploadTray load failure", () => {
  it("keeps the rest of the shell when the tray cannot load", async () => {
    const router = createMemoryRouter([
      { path: "*", element: <><p>Editor with unsaved work</p><ShellUploadTray /></>, errorElement: <p>Shell failed</p> },
    ], { initialEntries: ["/content"] });
    render(<RouterProvider router={router} />);
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    const controller = new AbortController();
    await act(async () => {
      setUploadController(owner, controller);
      publishUploadQueue(owner, [{ id: "a", name: "dock.jpg", status: "uploading", asset: null }]);
      detach();
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(screen.getByText("Editor with unsaved work")).toBeInTheDocument();
    expect(screen.queryByText("Shell failed")).not.toBeInTheDocument();
    expect(uploadBatchRows()).toEqual([expect.objectContaining({ name: "dock.jpg", status: "uploading" })]);
    expect(screen.getByText("Upload list unavailable")).toBeInTheDocument();
    expect(screen.getByText(/Uploading 1 of 1\. Uploads continue in the background/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop upload" }));
    expect(controller.signal.aborted).toBe(true);
    await act(async () => { updateUploadRow(owner, "a", { status: "failed", message: "The upload could not finish." }); });
    expect(screen.getByText("dock.jpg: The upload could not finish.")).toBeInTheDocument();
    expect(screen.queryByText(/after they finish/)).not.toBeInTheDocument();
  });
});
