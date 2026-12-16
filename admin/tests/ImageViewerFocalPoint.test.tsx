import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageViewerBody } from "../src/components/media/ImageViewer";
import type { MediaAssetSummary, UpdateMediaMetadata } from "../src/lib/functions";
import { withSavedMetadata } from "../src/lib/media-focal-point";
import { stubViewportWidth } from "./helpers/layout-stubs";

const photo: MediaAssetSummary = {
  id: "photo-one",
  name: "Boardwalk at dawn",
  originalName: "boardwalk.jpg",
  category: "news",
  categories: ["news"],
  tags: [],
  description: null,
  altText: "The boardwalk at dawn",
  license: null,
  credit: null,
  mimeType: "image/jpeg",
  kind: "image",
  sizeBytes: 2_048,
  width: 1_600,
  height: 900,
  url: "https://media.example.test/boardwalk.jpg",
  source: "upload",
  lifecycle: "active",
  version: 2,
  etag: '"photo-one.2"',
  createdAt: null,
  createdBy: null,
  updatedAt: null,
  updatedBy: null,
};

afterEach(() => vi.restoreAllMocks());

function Harness({ initial = photo, canEdit = true, save }: {
  initial?: MediaAssetSummary;
  canEdit?: boolean;
  save: (asset: MediaAssetSummary, metadata: UpdateMediaMetadata) => Promise<unknown>;
}) {
  const [asset, setAsset] = useState(initial);
  return (
    <ImageViewerBody
      asset={asset}
      categories={[]}
      canEdit={canEdit}
      deleteMedia={vi.fn()}
      onDeleted={vi.fn()}
      onDirtyChange={vi.fn()}
      onReload={vi.fn()}
      onSaved={setAsset}
      onSavingChange={vi.fn()}
      saveMetadata={save as never}
    />
  );
}

const savedWith = (asset: MediaAssetSummary, metadata: UpdateMediaMetadata) => {
  const next = withSavedMetadata(asset, metadata);
  return { success: true as const, changed: true, asset: { ...next, version: asset.version + 1, etag: `"${asset.id}.${asset.version + 1}"` } };
};

function openPlacing() {
  fireEvent.load(screen.getByRole("img", { name: "The boardwalk at dawn" }));
  fireEvent.click(screen.getByRole("button", { name: "Set focal point" }));
  return screen.getByRole("region", { name: "Image viewing surface" });
}

describe("library focal point in the photo viewer (#1490, piece 14b)", () => {
  it("sets the point with the arrow keys and saves it once with Details", async () => {
    stubViewportWidth(1440);
    let release: () => void = () => {};
    const save = vi.fn((asset: MediaAssetSummary, metadata: UpdateMediaMetadata) =>
      new Promise((resolve) => { release = () => resolve(savedWith(asset, metadata)); }));
    render(<Harness save={save} />);
    const stage = openPlacing();
    expect(screen.getByRole("button", { name: "Set focal point" })).toHaveAttribute("aria-pressed", "true");
    expect(stage).toHaveAccessibleDescription(/New crops start here; posts already made keep their crop/);
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    fireEvent.keyDown(stage, { key: "ArrowDown", shiftKey: true });
    expect(screen.getByText("Focal point: 52% across, 60% down")).toBeInTheDocument();
    const saveButton = screen.getByRole("button", { name: "Save details" });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![1]).toMatchObject({ focalPoint: { x: 0.52, y: 0.6 } });
    // While the save runs the point holds still, as the Details fields do, so no move is lost.
    await waitFor(() => expect(screen.getByRole("button", { name: "Use center" })).toBeDisabled());
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    expect(screen.getByText("Focal point: 52% across, 60% down")).toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "Use center" })).toBeEnabled());
    expect(screen.getByText("Focal point: 52% across, 60% down")).toBeInTheDocument();
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    expect(screen.getByText("Focal point: 53% across, 60% down")).toBeInTheDocument();
    expect(save).toHaveBeenCalledOnce();
  });

  it("sets the point where the photo is clicked or tapped", async () => {
    stubViewportWidth(390);
    const save = vi.fn(async (asset: MediaAssetSummary, metadata: UpdateMediaMetadata) => savedWith(asset, metadata));
    render(<Harness save={save} />);
    openPlacing();
    const img = screen.getByRole("img", { name: "The boardwalk at dawn" });
    vi.spyOn(img, "getBoundingClientRect").mockReturnValue({ left: 10, top: 20, width: 200, height: 100, right: 210,
      bottom: 120, x: 10, y: 20, toJSON: () => ({}) } as DOMRect);
    fireEvent.click(img, { clientX: 60, clientY: 95 });
    expect(screen.getByText("Focal point: 25% across, 75% down")).toBeInTheDocument();
  });

  it("clears a saved point back to center", async () => {
    stubViewportWidth(1440);
    const save = vi.fn(async (asset: MediaAssetSummary, metadata: UpdateMediaMetadata) => savedWith(asset, metadata));
    render(<Harness initial={{ ...photo, focalPoint: { x: 0.2, y: 0.3 } }} save={save} />);
    openPlacing();
    expect(screen.getByText("Focal point: 20% across, 30% down")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("group", { name: "Focal point" })).getByRole("button", { name: "Use center" }));
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![1]).toMatchObject({ focalPoint: null });
    await waitFor(() => expect(screen.getByText("Focal point: Center")).toBeInTheDocument());
  });

  it("sends no focal point when it did not change, so an older server accepts the save", async () => {
    stubViewportWidth(1440);
    const save = vi.fn(async (asset: MediaAssetSummary, metadata: UpdateMediaMetadata) => savedWith(asset, metadata));
    render(<Harness save={save} />);
    fireEvent.change(screen.getByRole("textbox", { name: /^Title/ }), { target: { value: "Boardwalk, early" } });
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![1]).not.toHaveProperty("focalPoint");
  });

  it("offers no focal point control to someone who cannot edit the photo", () => {
    stubViewportWidth(1440);
    render(<Harness canEdit={false} save={vi.fn()} />);
    fireEvent.load(screen.getByRole("img", { name: "The boardwalk at dawn" }));
    expect(screen.queryByRole("button", { name: "Set focal point" })).toBeNull();
  });
});
