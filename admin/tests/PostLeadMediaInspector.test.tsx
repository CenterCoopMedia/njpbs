import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PostLeadMediaInspector, type LeadEditorRender } from "../src/components/PostLeadMediaInspector";
import { PostLeadMediaEditor } from "../src/components/PostLeadMediaEditor";
import { RecordForm } from "../src/components/RecordForm";
import { EditorWorkspaceViewProvider } from "../src/context/EditorWorkspaceView";

afterEach(cleanup);

const libraryImage = { id: "image", name: "The boardwalk", url: "/boardwalk.webp", width: 1600, height: 900, altText: "The boardwalk at dawn", tags: [] };
const loadMedia = vi.fn(async () => ({ success: true as const, records: [libraryImage], total: 1, allCount: 1, page: 1,
  pageCount: 1, categoryCounts: {}, kindCounts: { image: 1, document: 0 } }));
const imageLead = (data: Record<string, unknown> = {}) => ({ leadMedia: { kind: "image", data: { assetId: "image", alt: "", ...data } } });
const editorWith = (load: unknown) => ({ part, record, onChange, imagePicker }: LeadEditorRender) => (
  <PostLeadMediaEditor part={part} record={record} onChange={onChange} imagePicker={imagePicker} fieldId="lead" loadMedia={load as never} />
);

function Harness({ initial, locked = false, onCommit = () => {}, onDirty, load = loadMedia }: {
  initial: Record<string, unknown>; locked?: boolean; onCommit?: (value: unknown) => void;
  onDirty?: (dirty: boolean) => void; load?: unknown;
}) {
  const [record, setRecord] = useState(initial);
  const change = (leadMedia: unknown) => { onCommit(leadMedia); setRecord({ ...record, leadMedia }); };
  return <>
    <PostLeadMediaInspector record={record} loadMedia={load as never} onDirtyChange={onDirty} fieldId="lead"
      onRemove={locked ? undefined : () => change(null)} onChange={locked ? undefined : change}>
      {locked ? () => <span>Read-only review</span> : editorWith(load)}
    </PostLeadMediaInspector>
    <output data-testid="record">{JSON.stringify(record)}</output>
  </>;
}
const stored = () => JSON.parse(screen.getByTestId("record").textContent!);
const crop = () => screen.getByRole("dialog", { name: "Crop and alt text for this post" });

describe("Post lead media summary in the sidebar (#1490, F-36)", () => {
  it.each([
    [{ leadMedia: null }, "No lead media", "Choose lead media"],
    [{}, "No lead media", "Choose lead media"],
    [{ heroImage: "legacy-image", heroImageAlt: "The boardwalk" }, "Library image · Image selected", "Change"],
    [{ leadMedia: { kind: "library-video", data: { sourceId: "video-library", assetId: "video-one", title: "The boardwalk" } } }, "Library video · The boardwalk", "Change"],
    [{ leadMedia: { kind: "linked-video", data: { url: "https://example.org/video", title: "The boardwalk" } } }, "Linked video · The boardwalk", "Change"],
    [{ leadMedia: { kind: "embed", data: { url: "https://youtu.be/abcdefghijk", title: "The boardwalk" } } }, "Embedded video · The boardwalk", "Change"],
    [{ leadMedia: { kind: "unsupported" } }, "Lead media needs review", "Change"],
    [{ leadMedia: { kind: "image", data: { assetId: "", alt: "" } } }, "Library image · No image selected", "Change"],
    [{ leadMedia: { kind: "library-video", data: { sourceId: "video-library", assetId: "", title: "" } } }, "Library video · No video selected", "Change"],
  ])("summarizes the stored selection without editing it (%j)", (record, state, action) => {
    const remove = vi.fn(), change = vi.fn();
    render(<PostLeadMediaInspector record={record} onRemove={remove} onChange={change}>{() => <input aria-label="Lead editor" />}</PostLeadMediaInspector>);
    expect(screen.getByText(state)).toBeVisible();
    expect(screen.getByRole("region", { name: "Lead media" })).toHaveAccessibleDescription(state);
    expect(screen.getByRole("button", { name: action })).toHaveAccessibleDescription(state);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    [{ alt: "The boardwalk at dawn" }, "Alt text from the library", "Crop from the library focal point"],
    [{ alt: "Runners on the boardwalk", placement: { mode: "focal", x: 0.2, y: 0.4 } }, "Alt text for this post", "Custom crop for this post"],
    [{ altDecorative: true, placement: { mode: "fit", background: "navy" } }, "Decorative image, no alt text", "Whole image on a background"],
    [{}, "No alt text", "Crop from the library focal point"],
  ])("names where the alt text and crop come from (%j)", async (data, altState, cropState) => {
    render(<Harness initial={imageLead(data)} />);
    expect(await screen.findByText("Library image · The boardwalk")).toBeVisible();
    expect(screen.getByText(altState)).toBeVisible();
    expect(screen.getByText(cropState)).toBeVisible();
    expect(document.querySelector(".editor-image-role-preview img")).toHaveAttribute("src", "/boardwalk.webp");
    expect(screen.getByRole("button", { name: "Crop and alt text…" })).toBeEnabled();
  });

  it("clears the lead explicitly and returns focus to the action that stays", () => {
    render(<Harness initial={{ heroImage: "legacy-image" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove lead media" }));
    const choose = screen.getByRole("button", { name: "Choose lead media" });
    expect(choose).toHaveFocus();
    expect(choose).toHaveAccessibleDescription("No lead media");
    expect(stored()).toEqual({ heroImage: "legacy-image", leadMedia: null });
  });

  it("keeps a locked lead viewable without editing actions", () => {
    render(<Harness locked initial={{ leadMedia: { kind: "embed", data: { url: "https://youtu.be/abcdefghijk", title: "The boardwalk" } } }} />);
    expect(screen.queryByRole("button", { name: "Remove lead media" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Crop and alt text…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View lead media" }));
    expect(within(screen.getByRole("dialog", { name: "Lead media" })).getByText("Read-only review")).toBeVisible();
  });

  it("opens the image picker in one action from the empty state and returns to the sidebar once an image is chosen", () => {
    const pickerStates: boolean[] = [];
    function Empty() {
      const [record, setRecord] = useState<Record<string, unknown>>({ leadMedia: null });
      return <PostLeadMediaInspector record={record} loadMedia={loadMedia as never} onRemove={vi.fn()} onChange={leadMedia => setRecord({ ...record, leadMedia })}>
        {({ part, imagePicker, onChange }) => { if (part === "source") pickerStates.push(imagePicker.open);
          return part === "source" ? <button onClick={() => onChange({ kind: "image", data: { assetId: "image", alt: "The boardwalk at dawn" } })}>Pick the boardwalk</button> : null; }}
      </PostLeadMediaInspector>;
    }
    render(<Empty />);
    fireEvent.click(screen.getByRole("button", { name: "Choose lead media" }));
    expect(screen.getByRole("dialog", { name: "Lead media" })).toBeVisible();
    expect(pickerStates.at(-1)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Pick the boardwalk" }));
    expect(screen.queryByRole("dialog", { name: "Lead media" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(pickerStates.at(-1)).toBe(false);
  });
});

describe("Crop and alt text dialog (#1490, F-35)", () => {
  it("starts from the library alt text, keeps edits local until Apply and applies them in one change", async () => {
    const commit = vi.fn();
    render(<Harness initial={imageLead()} onCommit={commit} />);
    await screen.findByText("Library image · The boardwalk");
    fireEvent.click(screen.getByRole("button", { name: "Crop and alt text…" }));
    const dialog = within(crop());
    // Opened from the sidebar, the dialog starts on the crop; only a validation link starts on alt text.
    expect(dialog.getByRole("radio", { name: "Library focal point" })).toHaveFocus();
    const alt = dialog.getByRole("textbox", { name: "Lead image alt text" });
    expect(alt).toHaveValue("The boardwalk at dawn");
    fireEvent.change(alt, { target: { value: "Runners on the boardwalk" } });
    fireEvent.click(dialog.getByRole("radio", { name: "Custom for this post" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Lead image caption" }), { target: { value: "Photo: NJ PBS" } });
    expect(commit).not.toHaveBeenCalled();
    expect(stored().leadMedia.data).toEqual({ assetId: "image", alt: "" });
    const apply = dialog.getByRole("button", { name: "Apply" });
    fireEvent.click(apply);
    fireEvent.click(apply);
    expect(commit).toHaveBeenCalledOnce();
    expect(stored().leadMedia).toEqual({ kind: "image", data: { assetId: "image", alt: "Runners on the boardwalk",
      caption: "Photo: NJ PBS", placement: { mode: "focal", x: 0.5, y: 0.5 } } });
    expect(screen.queryByRole("dialog", { name: "Crop and alt text for this post" })).toBeNull();
    expect(screen.getByRole("button", { name: "Crop and alt text…" })).toHaveFocus();
    expect(screen.getByText("Alt text for this post")).toBeVisible();
    expect(screen.getByText("Custom crop for this post")).toBeVisible();
  });

  it("asks before discarding edits and discards nothing when nothing changed", async () => {
    const commit = vi.fn();
    render(<Harness initial={imageLead({ alt: "The boardwalk at dawn" })} onCommit={commit} />);
    await screen.findByText("Library image · The boardwalk");
    const opener = screen.getByRole("button", { name: "Crop and alt text…" });
    fireEvent.click(opener);
    fireEvent.click(within(crop()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Crop and alt text for this post" })).toBeNull();
    fireEvent.click(opener);
    fireEvent.change(within(crop()).getByRole("textbox", { name: "Lead image alt text" }), { target: { value: "Changed" } });
    fireEvent(crop(), new Event("cancel", { cancelable: true }));
    const dialog = within(crop());
    expect(dialog.getByText("Discard your crop and alt text changes for this post?")).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
    expect(dialog.getByRole("textbox", { name: "Lead image alt text" })).toHaveValue("Changed");
    fireEvent.click(dialog.getByRole("button", { name: "Close Crop and alt text for this post" }));
    fireEvent.click(dialog.getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByRole("dialog", { name: "Crop and alt text for this post" })).toBeNull();
    expect(commit).not.toHaveBeenCalled();
    expect(stored().leadMedia.data.alt).toBe("The boardwalk at dawn");
  });

  it("resets this post to the library alt text and focal point", async () => {
    render(<Harness initial={imageLead({ alt: "", altDecorative: true, placement: { mode: "focal", x: 0.1, y: 0.9 } })} />);
    await screen.findByText("Library image · The boardwalk");
    fireEvent.click(screen.getByRole("button", { name: "Crop and alt text…" }));
    const dialog = within(crop());
    fireEvent.click(dialog.getByRole("button", { name: "Reset to library" }));
    expect(dialog.getByRole("textbox", { name: "Lead image alt text" })).toHaveValue("The boardwalk at dawn");
    expect(dialog.getByRole("radio", { name: "Library focal point" })).toBeChecked();
    fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
    expect(stored().leadMedia).toEqual({ kind: "image", data: { assetId: "image", alt: "The boardwalk at dawn" } });
  });
});

describe("Crop and alt text dialog safety (#1490, F-35)", () => {
  it("reports unapplied edits as unsaved media work until Apply or Discard", async () => {
    const dirty = vi.fn();
    render(<Harness initial={imageLead({ alt: "The boardwalk at dawn" })} onDirty={dirty} />);
    await screen.findByText("Library image · The boardwalk");
    const opener = screen.getByRole("button", { name: "Crop and alt text…" });
    fireEvent.click(opener);
    expect(dirty).not.toHaveBeenCalled();
    fireEvent.change(within(crop()).getByRole("textbox", { name: "Lead image alt text" }), { target: { value: "Changed" } });
    expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(within(crop()).getByRole("button", { name: "Apply" }));
    expect(dirty).toHaveBeenLastCalledWith(false);
    fireEvent.click(opener);
    fireEvent.change(within(crop()).getByRole("textbox", { name: "Lead image alt text" }), { target: { value: "Again" } });
    expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent(crop(), new Event("cancel", { cancelable: true }));
    fireEvent.click(within(crop()).getByRole("button", { name: "Discard changes" }));
    expect(dirty).toHaveBeenLastCalledWith(false);
    expect(dirty).toHaveBeenCalledTimes(4);
  });

  it("waits for the library image before Reset to library, so this post's own values stay", async () => {
    const pending = vi.fn(() => new Promise<never>(() => {}));
    render(<Harness load={pending} initial={imageLead({ alt: "Runners at dawn", placement: { mode: "focal", x: 0.1, y: 0.9 } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Crop and alt text…" }));
    const dialog = within(crop());
    expect(dialog.getByRole("button", { name: "Reset to library" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
    expect(stored().leadMedia).toEqual({ kind: "image",
      data: { assetId: "image", alt: "Runners at dawn", placement: { mode: "focal", x: 0.1, y: 0.9 } } });
  });
});

describe("Library focal point in the crop dialog (#1490, piece 14b)", () => {
  const pointed = { ...libraryImage, focalPoint: { x: 0.2, y: 0.3 } };
  const loadPointed = vi.fn(async () => ({ success: true as const, records: [pointed], total: 1, allCount: 1, page: 1,
    pageCount: 1, categoryCounts: {}, kindCounts: { image: 1, document: 0 } }));

  it("starts a newly chosen image from its library point, copied into this post", async () => {
    render(<Harness load={loadPointed} initial={{ leadMedia: null }} />);
    const choose = screen.getByRole("button", { name: "Choose lead media" });
    choose.focus();
    fireEvent.click(choose);
    fireEvent.click(await screen.findByRole("button", { name: /^The boardwalk/ }));
    fireEvent.click(screen.getByRole("button", { name: "Use as lead media" }));
    await waitFor(() => expect(stored().leadMedia).toEqual({ kind: "image",
      data: { assetId: "image", alt: "The boardwalk at dawn", placement: { mode: "focal", x: 0.2, y: 0.3 } } }));
    expect(await screen.findByText("Crop from the library focal point")).toBeVisible();
  });

  it("reads an existing post with no crop as centered, not as the library point, and leaves it unchanged", async () => {
    const commit = vi.fn();
    render(<Harness load={loadPointed} initial={imageLead({ alt: "The boardwalk at dawn" })} onCommit={commit} />);
    expect(await screen.findByText("Custom crop for this post")).toBeVisible();
    expect(stored().leadMedia.data).not.toHaveProperty("placement");
    expect(commit).not.toHaveBeenCalled();
  });

  it("copies the library point into this post when someone chooses it, and Reset does the same", async () => {
    render(<Harness load={loadPointed} initial={imageLead({ alt: "Old text", placement: { mode: "focal", x: 0.9, y: 0.9 } })} />);
    await screen.findByText("Custom crop for this post");
    fireEvent.click(screen.getByRole("button", { name: "Crop and alt text…" }));
    const dialog = within(crop());
    fireEvent.click(dialog.getByRole("radio", { name: "Library focal point" }));
    expect(dialog.getByRole("radio", { name: "Library focal point" })).toBeChecked();
    fireEvent.click(dialog.getByRole("radio", { name: "Custom for this post" }));
    expect(dialog.getByRole("radio", { name: "Custom for this post" })).toBeChecked();
    fireEvent.click(dialog.getByRole("button", { name: "Reset to library" }));
    fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
    expect(stored().leadMedia.data).toEqual({ assetId: "image", alt: "The boardwalk at dawn",
      placement: { mode: "focal", x: 0.2, y: 0.3 } });
    expect(screen.getByText("Crop from the library focal point")).toBeVisible();
  });
});

describe("lead media in the post workspace form", () => {
  const post = { id: "post-1", version: 4, title: "Station update", date: "2026-10-15", tags: [], blocks: [] };

  it("opens the crop dialog at a conflicting alt text error and saves the applied crop on the loaded version", async () => {
    const save = vi.fn();
    render(<EditorWorkspaceViewProvider kind="post"><RecordForm kind="post" canSave allowIncomplete onSave={save} loadMedia={loadMedia as never}
      initial={{ ...post, leadMedia: { kind: "image", data: { assetId: "image", alt: "Old text", altDecorative: true } } }} /></EditorWorkspaceViewProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const alt = await screen.findByRole("textbox", { name: "Lead image alt text" });
    await waitFor(() => expect(alt).toHaveFocus());
    expect(crop()).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(crop()).getByRole("checkbox", { name: "Mark lead image as decorative" }));
    fireEvent.click(within(crop()).getByRole("radio", { name: "Custom for this post" }));
    fireEvent.click(within(crop()).getByRole("button", { name: "Apply" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const [document] = save.mock.calls[0]!;
    expect(document).toMatchObject({ id: "post-1", version: 4,
      leadMedia: { kind: "image", data: { assetId: "image", alt: "Old text", altDecorative: false, placement: { mode: "focal", x: 0.5, y: 0.5 } } } });
  });

  it("opens the crop dialog at a missing alt text error, starting from the library alt text", async () => {
    const save = vi.fn();
    render(<EditorWorkspaceViewProvider kind="post"><RecordForm kind="post" canSave onSave={save} loadMedia={loadMedia as never}
      initial={{ ...post, leadMedia: { kind: "image", data: { assetId: "image", alt: "" } } }} /></EditorWorkspaceViewProvider>);
    await screen.findByText("No alt text");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "Crop and alt text for this post" });
    const alt = within(dialog).getByRole("textbox", { name: "Lead image alt text" });
    await waitFor(() => expect(alt).toHaveFocus());
    expect(screen.queryByRole("dialog", { name: "Lead media" })).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(alt).toHaveValue("The boardwalk at dawn");
    fireEvent.click(within(crop()).getByRole("button", { name: "Apply" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0]).toMatchObject({ leadMedia: { kind: "image", data: { assetId: "image", alt: "The boardwalk at dawn" } } });
  });
});
