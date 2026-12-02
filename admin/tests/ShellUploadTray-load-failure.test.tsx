import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { attachUploadOwner, newUploadOwner, publishUploadQueue, uploadBatchRows } from "../src/lib/upload-batch-store";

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
    await act(async () => {
      publishUploadQueue(owner, [{ id: "a", name: "dock.jpg", status: "uploading", asset: null }]);
      detach();
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(screen.getByText("Editor with unsaved work")).toBeInTheDocument();
    expect(screen.queryByText("Shell failed")).not.toBeInTheDocument();
    expect(uploadBatchRows()).toEqual([expect.objectContaining({ name: "dock.jpg", status: "uploading" })]);
  });
});
