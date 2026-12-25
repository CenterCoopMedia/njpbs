import { confirmLoadSaved } from "./helpers/load-saved";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MediaInspector, type MediaInspectorProps } from "../src/components/media/MediaInspector";
import { HttpError, type MediaAssetSummary } from "../src/lib/functions";

const asset: MediaAssetSummary = {
  id: "image-one",
  name: "Studio control room",
  originalName: "studio.jpg",
  category: "news",
  categories: ["news"],
  tags: ["studio"],
  description: "The main production room",
  altText: "Monitors and switchers",
  license: "NJ PBS owned",
  credit: "NJ PBS",
  mimeType: "image/jpeg",
  kind: "image",
  sizeBytes: 2_048,
  width: 1_600,
  height: 900,
  url: "https://media.example.test/studio.jpg",
  source: "upload",
  lifecycle: "active",
  version: 2,
  etag: '"studio.2"',
  createdAt: null,
  createdBy: null,
  updatedAt: null,
  updatedBy: null,
};

const commonProps = {
  asset,
  categories: [{
    id: "news",
    label: "News",
    description: "News media",
    order: 1,
    active: true,
    reserved: false,
    version: 1,
    etag: '"news.1"',
    canUpload: true,
    canManage: true,
    createdAt: null,
    createdBy: null,
    updatedAt: null,
    updatedBy: null,
  }],
  canEdit: true,
  deleteMedia: vi.fn(),
  onDeleted: vi.fn(),
  onDirtyChange: vi.fn(),
  onReload: vi.fn(),
  onSaved: vi.fn(),
  onSavingChange: vi.fn(),
  saveMetadata: vi.fn(),
} satisfies Omit<MediaInspectorProps, "docked" | "onClose" | "onOpenFullSize">;

describe("MediaInspector viewer modes", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("records who maintains an image, and sends the field only when it changed (#381)", async () => {
    const saveMetadata = vi.fn(async (item: MediaAssetSummary, metadata) => ({
      success: true as const, changed: true, asset: { ...item, ...metadata, etag: `${item.etag}+`, version: item.version + 1 },
    }));
    const onSaveReceipt = vi.fn();
    const props = { ...commonProps, saveMetadata, onSaveReceipt, onClose: vi.fn() };
    const { rerender } = render(<MediaInspector {...props} />);
    const field = () => screen.getByRole("textbox", { name: "Maintained by" });
    fireEvent.change(field(), { target: { value: " Archive team " } });
    fireEvent.submit(field().closest("form")!);
    await waitFor(() => expect(onSaveReceipt).toHaveBeenCalledOnce());
    expect(saveMetadata.mock.calls[0][1]).toMatchObject({ steward: "Archive team" });
    // Undo clears it again.
    expect(onSaveReceipt.mock.calls[0][0].previous).toMatchObject({ steward: null });

    rerender(<MediaInspector {...props} asset={{ ...asset, steward: "Archive team", etag: '"studio.3"' }} />);
    expect(field()).toHaveValue("Archive team");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Control room" } });
    fireEvent.submit(field().closest("form")!);
    await waitFor(() => expect(saveMetadata).toHaveBeenCalledTimes(2));
    expect(saveMetadata.mock.calls[1][1]).not.toHaveProperty("steward");

    rerender(<MediaInspector {...props} canEdit={false} />);
    expect(screen.getByText("Maintained by").parentElement).toHaveTextContent("Unassigned");
  });

  it("records where a photo was shot from the New Jersey list or as typed (#832)", async () => {
    const saveMetadata = vi.fn(async (item: MediaAssetSummary, metadata) => ({
      success: true as const, changed: true, asset: { ...item, ...metadata, etag: `${item.etag}+`, version: item.version + 1 },
    }));
    const onSaveReceipt = vi.fn();
    const props = { ...commonProps, saveMetadata, onSaveReceipt, onClose: vi.fn() };
    const { rerender } = render(<MediaInspector {...props} />);
    const field = () => screen.getByRole("combobox", { name: "Where it was shot" });
    fireEvent.change(field(), { target: { value: "montc" } });
    expect(screen.getByRole("option", { name: "Montclair Township, Essex County" })).toBeInTheDocument();
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(field()).toHaveValue("Montclair Township, Essex County");
    expect(field()).toHaveAttribute("aria-expanded", "false");
    fireEvent.submit(field().closest("form")!);
    await waitFor(() => expect(onSaveReceipt).toHaveBeenCalledOnce());
    expect(saveMetadata.mock.calls[0][1]).toMatchObject({ shootLocation: "Montclair Township, Essex County" });
    expect(onSaveReceipt.mock.calls[0][0].previous).toMatchObject({ shootLocation: null });

    fireEvent.change(field(), { target: { value: "12 Main Street, Newark" } });
    expect(field()).toHaveAccessibleDescription("Enter a town or a place name, not a street address.");
    expect(field()).not.toHaveAttribute("aria-invalid");
    fireEvent.change(field(), { target: { value: "40.7357, -74.1724" } });
    expect(field()).toHaveAccessibleDescription(/not coordinates/);
    fireEvent.submit(field().closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not coordinates/);
    expect(saveMetadata).toHaveBeenCalledOnce();

    rerender(<MediaInspector {...props} asset={{ ...asset, id: "report", kind: "document", mimeType: "application/pdf" }} />);
    expect(screen.queryByRole("combobox", { name: "Where it was shot" })).not.toBeInTheDocument();
    rerender(<MediaInspector {...props} canEdit={false} />);
    expect(screen.getByText("Where it was shot").parentElement).toHaveTextContent("Not recorded");
  });

  it("opens the full-size viewer from the standalone preview", () => {
    const onOpenFullSize = vi.fn();
    render(
      <MediaInspector
        {...commonProps}
        onClose={vi.fn()}
        onOpenFullSize={onOpenFullSize}
      />,
    );

    const preview = screen.getByRole("link", { name: "Open full size" });
    expect(preview).toHaveAttribute("href", asset.url);
    expect(preview).not.toHaveAttribute("target");
    fireEvent.click(preview);
    expect(onOpenFullSize).toHaveBeenCalledOnce();
  });

  it("docks details without duplicate preview controls and keeps the favorite action", () => {
    render(
      <MediaInspector
        {...commonProps}
        docked
        favoriteControl={<button type="button">Add to favorites</button>}
      />,
    );

    const inspector = screen.getByRole("complementary", { name: "Asset details" });
    expect(within(inspector).queryByRole("button", { name: "Close details" })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole("button", { name: "Preview" })).not.toBeInTheDocument();
    expect(within(inspector).queryByText("Open original")).not.toBeInTheDocument();
    expect(within(inspector).getByRole("button", { name: "Add to favorites" })).toBeInTheDocument();
    expect(within(inspector).getByRole("button", { name: "Title and description" })).toBeInTheDocument();
  });

  it("puts Delete from library last, as an open group rather than a disclosure", () => {
    render(<MediaInspector {...commonProps} docked />);
    const form = screen.getByRole("complementary", { name: "Asset details" }).querySelector<HTMLElement>("form > .media-inspector-part")!;
    const zone = within(form).getByRole("region", { name: "Delete from library" });
    expect(form.lastElementChild).toBe(zone);
    expect(within(zone).getByRole("button", { name: "Delete…" })).toBeVisible();
    expect(within(form).queryByRole("button", { name: "Delete from library", expanded: false })).toBeNull();
  });

  it("says before the delete whether the item can come back", () => {
    const { rerender } = render(<MediaInspector {...commonProps} docked />);
    const zone = () => screen.getByRole("region", { name: "Delete from library" });
    expect(zone()).toHaveTextContent("You can restore an image from the recycle bin for 30 days.");
    rerender(<MediaInspector {...commonProps} docked asset={{ ...asset, id: "report", kind: "document", mimeType: "application/pdf" }} />);
    expect(zone()).toHaveTextContent("A deleted document cannot be restored; the original file is kept for audit.");
  });

  it("puts recorded voiceover details directly after the audio preview", () => {
    const voiceover: MediaAssetSummary = { ...asset, id: "take-2", name: "Station identification",
      kind: "audio", mimeType: "audio/wav", source: "voiceover", width: null, height: null,
      voiceover: { id: "take-2", family_id: "station", family: "Station ID", take: 2,
        style: "Warm", performer_id: "pat", performer_name: "Pat Lee", text: "This is NJ PBS",
        complete: true, flags: [], duration_seconds: 17, manifestVersion: 1 } };
    render(<MediaInspector {...commonProps} asset={voiceover} getIdToken={async () => "staff-token"} onClose={vi.fn()} />);
    const headings = within(screen.getByRole("complementary", { name: "Asset details" }))
      .getAllByRole("button", { name: /^(Preview|Voiceover|Title and description)$/ });
    expect(headings.map(heading => heading.getAttribute("aria-label") ?? heading.textContent?.trim()))
      .toEqual(["Preview", "Voiceover", "Title and description"]);
    expect(screen.getByText("Pat Lee")).toBeVisible();
    expect(screen.getByText("Warm")).toBeVisible();
    expect(screen.getByText("0:17")).toBeVisible();
    expect(screen.getByRole("button", { name: "Listen to Station identification" })).toHaveTextContent("Listen");
  });
});

it("lists what uses the file and names the earlier file a draft was saved with", async () => {
  const loadDeleteUsage = vi.fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ posts: [
      { title: "Budget story", published: true },
      { title: "Council draft", published: false, earlierFile: "council-old.jpg" },
    ], more: false });
  const view = render(<MediaInspector {...commonProps} canEdit={false} docked loadDeleteUsage={loadDeleteUsage} />);
  expect(screen.queryByRole("button", { name: "Used in" })).toBeNull();
  view.rerender(<MediaInspector {...commonProps} docked loadDeleteUsage={loadDeleteUsage} />);
  expect(loadDeleteUsage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Used in" }));
  const list = screen.getByRole("region", { name: "Content that uses this image" });
  fireEvent.click(await within(list).findByRole("button", { name: "Try again" }));
  const rows = await within(list).findAllByRole("listitem");
  expect(rows.map(row => [...row.children].map(part => part.textContent))).toEqual([
    ["Budget story", "Published"],
    ["Council draft", "Not published",
      "Last saved with council-old.jpg, an earlier file. It now shows the current file."],
  ]);
});

it.each([false, true])("renders the replace action slot with docked=%s", docked => {
  render(<MediaInspector {...commonProps} {...(docked ? { docked: true } : { onClose: vi.fn() })} replaceControl={<button>Replace file</button>} />);
  const inspector = screen.getByRole("complementary", { name: "Asset details" });
  expect(within(inspector).getAllByRole("button", { name: "Replace file" })).toHaveLength(1);
});

describe("MediaInspector save receipts", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  function submitChangedName(saveMetadata: MediaInspectorProps["saveMetadata"], onSaveReceipt = vi.fn(), chosenAsset = asset) {
    render(
      <MediaInspector
        {...commonProps}
        asset={chosenAsset}
        onClose={vi.fn()}
        onSaveReceipt={onSaveReceipt}
        saveMetadata={saveMetadata}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Updated studio" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));
    return onSaveReceipt;
  }

  it("reports the confirmed previous values and post-save ETag", async () => {
    const savedAsset = {
      ...asset,
      name: "Updated studio",
      version: 3,
      etag: '"studio.3"',
    };
    const saveMetadata = vi.fn(async () => ({
      success: true as const,
      changed: true,
      asset: savedAsset,
    }));
    const onSaveReceipt = submitChangedName(saveMetadata);

    await waitFor(() => expect(onSaveReceipt).toHaveBeenCalledWith({
      previous: {
        name: "Studio control room",
        description: "The main production room",
        altText: "Monitors and switchers",
        license: "NJ PBS owned",
        credit: "NJ PBS",
        tags: ["studio"],
        categories: ["news"],
      },
      asset: savedAsset,
    }));
  });

  it("omits an unchanged uploaded filename that cannot pass rename validation", async () => {
    const source = { ...asset, mimeType: "image/webp", originalName: "studio.jpg" };
    const savedAsset = { ...source, name: "Updated studio", version: 3, etag: '"studio.3"' };
    const onSaveReceipt = submitChangedName(vi.fn(async () => ({
      success: true as const, changed: true, asset: savedAsset,
    })), vi.fn(), source);

    await waitFor(() => expect(onSaveReceipt).toHaveBeenCalledOnce());
    expect(onSaveReceipt.mock.calls[0][0].previous).not.toHaveProperty("originalName");
  });

  it("restores the generated alt-text marker with its prior text", async () => {
    const source = { ...asset, altTextGenerated: true };
    const savedAsset = { ...source, altText: "Edited description", altTextGenerated: false,
      version: 3, etag: '"studio.3"' };
    const onSaveReceipt = vi.fn();
    render(<MediaInspector {...commonProps} asset={source} onClose={vi.fn()}
      onSaveReceipt={onSaveReceipt} saveMetadata={vi.fn(async () => ({ success: true as const, changed: true, asset: savedAsset }))} />);
    expect(screen.getByRole("textbox", { name: "Alt text" })).toHaveAccessibleDescription(
      "Pages and Posts keep their own alt text. To change it there, edit the Page or Post.",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Alt text" }), { target: { value: "Edited description" } });
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(onSaveReceipt).toHaveBeenCalledOnce());
    expect(onSaveReceipt.mock.calls[0][0].previous).toMatchObject({
      altText: "Monitors and switchers", altTextGenerated: true,
    });
  });

  it("offers no Undo when a changed filename cannot be restored", async () => {
    const source = { ...asset, mimeType: "image/webp", originalName: "studio.jpg" };
    const onSaveReceipt = vi.fn();
    render(<MediaInspector {...commonProps} asset={source} onClose={vi.fn()}
      onSaveReceipt={onSaveReceipt} saveMetadata={vi.fn(async () => ({ success: true as const, changed: true,
        asset: { ...source, originalName: "studio.webp", version: 3, etag: '"studio.3"' } }))} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Filename" }), { target: { value: "studio.webp" } });
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(screen.getByText("Media details saved")).toBeInTheDocument());
    expect(onSaveReceipt).not.toHaveBeenCalled();
  });

  it.each([
    ["the server reports no change", asset, false],
    ["the post-save ETag is missing", { ...asset, name: "Updated studio", etag: "" }, true],
  ])("does not report a receipt when %s", async (_label, savedAsset, changed) => {
    const onSaveReceipt = submitChangedName(vi.fn(async () => ({
      success: true as const,
      changed,
      asset: savedAsset,
    })));

    await waitFor(() => expect(screen.getByText("Media details saved")).toBeInTheDocument());
    expect(onSaveReceipt).not.toHaveBeenCalled();
  });

  it("does not report a receipt when the save fails", async () => {
    const onSaveReceipt = submitChangedName(vi.fn(async () => {
      throw new Error("Save failed");
    }));

    await waitFor(() => expect(screen.getByText("Save failed")).toBeInTheDocument());
    expect(onSaveReceipt).not.toHaveBeenCalled();
  });
});

it("lists the files of a replaced image and links to each stored one", async () => {
  const earlierFiles = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "offline" }), { status: 400 }))
    .mockImplementation(async () => new Response(JSON.stringify({ success: true, files: [
      { name: "council-new.jpg", sizeBytes: 4096, url: "https://media.example.org/new.jpg", by: "Editor One", restored: true, usedAgain: false,
        from: "2026-12-03T15:00:00.000Z", to: null, keptUntil: null, reusable: false },
      { name: "council-old.jpg", sizeBytes: 2048, url: "https://media.example.org/old.jpg", by: "Photo desk", restored: false, usedAgain: false,
        from: "2026-12-01T15:00:00.000Z", to: "2026-12-03T15:00:00.000Z", keptUntil: "2027-01-02T15:00:00.000Z", reusable: true },
      { name: "council-new.jpg", sizeBytes: 4096, url: null, by: "Photo desk", restored: false, usedAgain: true,
        from: "2026-11-01T15:00:00.000Z", to: "2026-12-01T15:00:00.000Z", keptUntil: null, reusable: false },
      { name: "council-first.jpg", sizeBytes: null, url: null, by: null, restored: false, usedAgain: false,
        from: "2026-10-01T15:00:00.000Z", to: "2026-11-01T15:00:00.000Z", keptUntil: null, reusable: false },
    ] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  // The details also read comments and approvals.
  const fetchFiles = vi.fn(async (url: string, init: RequestInit) =>
    String(url).endsWith("cmsListMediaUsage") ? earlierFiles(JSON.parse(String(init.body))) : new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchFiles);
  const replaced = { ...commonProps.asset, fileReplacedAt: "2026-12-03T15:00:00.000Z" };
  const getIdToken = async () => "staff-token";
  const view = render(<MediaInspector {...commonProps} docked getIdToken={getIdToken} />);
  expect(screen.queryByRole("button", { name: "File history" })).toBeNull();
  view.rerender(<MediaInspector {...commonProps} canEdit={false} asset={replaced} docked getIdToken={getIdToken} />);
  expect(screen.queryByRole("button", { name: "File history" })).toBeNull();
  view.rerender(<MediaInspector {...commonProps} asset={replaced} docked getIdToken={getIdToken} />);
  // The list loads before the section opens, so the opened section keeps its height.
  await waitFor(() => expect(earlierFiles).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "File history" }));
  const list = screen.getByRole("region", { name: "Files of this image" });
  fireEvent.click(await within(list).findByRole("button", { name: "Try again" }));
  const rows = await within(list).findAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("In use since Dec 3, 2026");
  expect(rows[0]).toHaveTextContent("Restored by Editor One");
  expect(within(rows[1]!).getByRole("link", { name: "council-old.jpg, opens in a new tab" }))
    .toHaveAttribute("href", "https://media.example.org/old.jpg");
  expect(rows[1]).toHaveTextContent("In use Dec 1, 2026 to Dec 3, 2026");
  expect(rows[1]).toHaveTextContent("Added by Photo desk");
  expect(rows[1]).toHaveTextContent("Kept until Jan 2, 2027");
  expect(rows[1]).toHaveTextContent("2.0 KB");
  expect(within(rows[2]!).queryByRole("link")).toBeNull();
  expect(rows[2]).toHaveTextContent("Used again later");
  expect(within(rows[3]!).queryByRole("link")).toBeNull();
  expect(rows[3]).toHaveTextContent("No longer kept");
  expect(earlierFiles).toHaveBeenCalledWith({ assetId: replaced.id, fileHistory: true });
});

it("puts an earlier file back into use after a question, and lists the files again", async () => {
  const file = (name: string | null) => ({ name, sizeBytes: 2048, url: `https://media.example.org/${name}`, by: "Editor", restored: false, usedAgain: false,
    from: "2026-12-01T15:00:00.000Z", to: "2026-12-03T15:00:00.000Z", keptUntil: "2027-01-02T15:00:00.000Z", reusable: true });
  let files = [file("old.jpg"), { ...file("older.jpg"), reusable: false }, file(null)];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(
    JSON.stringify(String(url).endsWith("cmsListMediaUsage") ? { success: true, files } : {}),
    { status: 200, headers: { "Content-Type": "application/json" } })));
  const replaced = { ...commonProps.asset, url: "https://media.example.org/new.jpg", fileReplacedAt: "2026-12-03T15:00:00.000Z" };
  const props = { ...commonProps, docked: true as const, getIdToken: async () => "staff-token" };
  const onUseEarlierFile = vi.fn().mockRejectedValueOnce(new HttpError(412, "This media asset changed since you opened it."))
    .mockImplementationOnce(async () => {
      files = [file("new.jpg")];
      view.rerender(<MediaInspector {...props} onUseEarlierFile={onUseEarlierFile}
        asset={{ ...replaced, url: "https://media.example.org/old.jpg", etag: "next" }} />);
    });
  const view = render(<MediaInspector {...props} asset={replaced} onUseEarlierFile={onUseEarlierFile} />);
  fireEvent.click(screen.getByRole("button", { name: "File history" }));
  const list = screen.getByRole("region", { name: "Files of this image" });
  const use = await within(list).findByRole("button", { name: "Use old.jpg again" });
  // A file with an incomplete record, or with no name, can only be opened.
  expect(within(list).getByRole("link", { name: "Unnamed file, opens in a new tab" })).toBeVisible();
  expect(within(list).getAllByRole("button")).toHaveLength(1);
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "A draft" } });
  expect(use).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: replaced.name } });

  fireEvent.click(use);
  fireEvent.click(within(screen.getByRole("dialog", { name: "Use this file again?" })).getByRole("button", { name: "Cancel" }));
  expect(use).toHaveFocus();
  fireEvent.click(use);
  const dialog = screen.getByRole("dialog", { name: "Use this file again?" });
  expect(onUseEarlierFile).not.toHaveBeenCalled();
  const confirm = within(dialog).getByRole("button", { name: "Use this file" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole("button", { name: "Reload image" })).toBeVisible();
  expect(onUseEarlierFile).toHaveBeenCalledTimes(1);
  fireEvent.click(confirm);
  expect(await within(list).findByRole("button", { name: "Use new.jpg again" })).toBeEnabled();
  expect(screen.queryByRole("dialog", { name: "Use this file again?" })).toBeNull();
  expect(within(list).queryByRole("button", { name: "Use old.jpg again" })).toBeNull();
  expect(list).toHaveFocus();

  // Someone else replaced the file and put this one back: same address, later replacement.
  files = [file("another.jpg")];
  view.rerender(<MediaInspector {...props} onUseEarlierFile={onUseEarlierFile}
    asset={{ ...replaced, url: "https://media.example.org/old.jpg", etag: "later", fileReplacedAt: "2026-12-05T15:00:00.000Z" }} />);
  expect(await within(list).findByRole("button", { name: "Use another.jpg again" })).toBeEnabled();
});

it("shows an unsent comment with the changed details before a reload replaces the panel", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    JSON.stringify({ success: true, comments: [], nextCursor: null }), { status: 200, headers: { "Content-Type": "application/json" } })));
  const onReload = vi.fn();
  const saveMetadata = vi.fn(async () => { throw new HttpError(412, "Reload before saving."); });
  render(<MediaInspector {...commonProps} docked getIdToken={async () => "staff-token"} onReload={onReload} saveMetadata={saveMetadata} />);
  fireEvent.change(await screen.findByRole("textbox", { name: "New comment", hidden: true }), { target: { value: "Crop the left edge" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Control room" } });
  fireEvent.click(screen.getByRole("button", { name: "Save details" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reload asset" }));
  expect(onReload).not.toHaveBeenCalled();
  confirmLoadSaved("Control room\nCrop the left edge");
  expect(onReload).toHaveBeenCalledOnce();
});
