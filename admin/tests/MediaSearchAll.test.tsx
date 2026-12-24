import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MediaSearchAll, type MediaSearchAllProps } from "../src/components/media/MediaSearchAll";
import { HttpError } from "../src/lib/functions";
import type { MediaSearchRecord, MediaSearchSource } from "../src/lib/source-media";
import type { Principal } from "../../packages/content-core/src/rbac";

const mocks = vi.hoisted(() => ({ search: vi.fn() }));

vi.mock("../src/lib/source-media", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/source-media")>()),
  searchMedia: mocks.search,
}));

const editor: Principal = { id: "editor-1", grants: [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }] };
const staff: Principal = { id: "staff-1", grants: [{ role: "staff" }] };

type Kind = MediaSearchRecord["kind"];

function hit(id: string, name: string, kind: Kind, sourceId = kind === "video" ? "video-library" : "media-library"): MediaSearchRecord {
  return { id, name, kind, sourceId, thumbnail: kind === "image" ? `https://media.example.org/${id}-thumb.webp` : null };
}

function source(id: string, label: string, total: number | null): MediaSearchSource {
  return { id, label, fields: ["name", "tags", "altText"], status: total === null ? "unavailable" : "searched", total };
}

function response(records: MediaSearchRecord[], sources: MediaSearchSource[]) {
  return { success: true, records, sources, nextCursor: null };
}

const VIDEOS = source("video-library", "Videos", 38);
const HITS: Record<string, ReturnType<typeof response>> = {
  image: response([hit("img-1", "Harbor at dawn", "image"), hit("doc-1", "Harbor map", "document")],
    [source("media-library", "Images and documents", 76)]),
  audio: response([hit("take-1", "Harbor narration", "audio")], [source("audio-library", "Audio", 1)]),
  video: response([hit("vid-1", "Dusk harbor", "video"), hit("vid-2", "Harbor b-roll", "video", "archive-working")],
    [VIDEOS, source("archive-working", "NJ Spotlight News archive working files", 3)]),
};

/** Answers each kind from HITS, or from `overrides` where it has the kind. */
function answer(overrides: Record<string, () => Promise<unknown>> = {}) {
  mocks.search.mockImplementation(async (_token: string, { kinds }: { kinds: Kind[] }) =>
    overrides[kinds[0]] ? overrides[kinds[0]]() : HITS[kinds[0]]);
}

function panel(props: Partial<MediaSearchAllProps> = {}) {
  return (
    <MemoryRouter>
      <MediaSearchAll
        currentSource="audio-library"
        emptyResults={null}
        getIdToken={async () => "token"}
        principal={editor}
        query="harbor"
        {...props}
      />
    </MemoryRouter>
  );
}

function links() {
  return screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
}

function group(name: string) {
  return screen.getByRole("group", { name });
}

beforeEach(() => {
  mocks.search.mockReset();
  answer();
});

describe("MediaSearchAll", () => {
  it("links to every other tab with its number of matches and leaves out the current one", async () => {
    const { unmount } = render(panel());
    await screen.findByRole("link", { name: "Videos (38)" });
    const images = ["Images and documents (76)", "/media/images?q=harbor"];
    const working = ["Archive working files (3)", "/media/videos/archive-working?q=harbor"];
    expect(links()).toEqual([images, ["Videos (38)", "/media/videos?q=harbor"], working]);
    // The current tab's kind is not searched again.
    expect(mocks.search.mock.calls.map(([, { kinds }]) => kinds)).toEqual([["image", "document"], ["video"]]);
    unmount();
    render(panel({ currentSource: "video-library" }));
    await screen.findByRole("link", { name: "Audio (1)" });
    expect(links()).toEqual([images, working, ["Audio (1)", "/media/voiceovers?q=harbor"]]);
  });

  it("shows a source with no match as text and an unread source without a number", async () => {
    answer({
      image: async () => response([], [source("media-library", "Images and documents", 0)]),
      video: async () => response([], [VIDEOS, source("archive-originals", "NJ Spotlight News archive originals", null)]),
    });
    render(panel());
    expect(await screen.findByText("Images and documents (0)")).toBeInTheDocument();
    expect(links().map(([text]) => text)).toEqual(["Videos (38)", "Archive originals"]);
    expect(screen.getByRole("alert")).toHaveTextContent("not searched");
  });

  it("keeps the other kinds when one fails, and tries that kind again", async () => {
    let fail = true;
    answer({ video: async () => { if (fail) throw new HttpError(500, "Server error"); return HITS.video; } });
    render(panel());
    const retry = await screen.findByRole("button", { name: "Try again: Videos" });
    expect(links().map(([text]) => text)).toEqual(["Images and documents (76)", "Videos"]);
    fail = false;
    mocks.search.mockClear();
    fireEvent.click(retry);
    expect(group("Other media for “harbor”")).toHaveFocus();
    expect(await screen.findByRole("link", { name: "Videos (38)" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledTimes(1);
  });

  it("lists the other kinds' best matches when the tab itself found nothing", async () => {
    const { rerender } = render(panel());
    await screen.findByRole("link", { name: "Videos (38)" });
    expect(screen.queryByRole("link", { name: /Harbor at dawn/ })).not.toBeInTheDocument();
    rerender(panel({ emptyResults: document.body.appendChild(document.createElement("div")) }));
    expect(within(group("Images")).getByRole("link", { name: /Harbor at dawn/ })).toHaveAttribute("href", "/media/images?q=harbor&asset=img-1");
    expect(screen.getByRole("link", { name: /Harbor map/ })).toHaveAttribute("href", "/media/images?q=harbor&asset=doc-1");
    expect(within(group("Videos")).getByRole("link", { name: /Dusk harbor/ })).toHaveAttribute("href", "/media/videos?q=harbor&asset=vid-1");
    expect(screen.getByRole("link", { name: /Harbor b-roll/ })).toHaveAttribute("href", "/media/videos/archive-working?q=harbor&asset=vid-2");
    expect(screen.queryByRole("group", { name: "Audio" })).not.toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledTimes(2);
  });

  it("leaves out the kinds the person may not search", async () => {
    answer({ video: async () => { throw new HttpError(403, "You do not have permission to search media."); } });
    const { unmount } = render(panel({ principal: staff, currentSource: "video-library" }));
    await screen.findByRole("link", { name: "Audio (1)" });
    expect(links()).toHaveLength(1);
    unmount();
    render(panel({ principal: staff }));
    expect(await screen.findByText("No other media to search.")).toBeInTheDocument();
  });

  it("drops every kind's results of an earlier search", async () => {
    const release: Record<string, () => void> = {};
    mocks.search.mockImplementation((_token: string, { q, kinds }: { q: string; kinds: Kind[] }) => q === "harbor"
      ? new Promise((resolve) => { release[kinds[0]] = () => resolve(HITS[kinds[0]]); })
      : Promise.resolve(response([], [source(kinds[0], `Ferry ${kinds[0]}`, 2)])));
    const { rerender } = render(panel());
    await waitFor(() => expect(Object.keys(release).sort()).toEqual(["image", "video"]));
    rerender(panel({ query: "ferry" }));
    await screen.findByRole("link", { name: "Ferry video (2)" });
    Object.values(release).forEach((resolve) => resolve());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(links().map(([text]) => text)).toEqual(["Ferry image (2)", "Ferry video (2)"]);
  });

  it("sends the whole search text", async () => {
    const long = `${"harbor ".repeat(26)}ferry`;
    render(panel({ query: long }));
    await screen.findByRole("link", { name: "Videos (38)" });
    expect(mocks.search.mock.calls.map(([, { q }]) => q)).toEqual([long, long]);
  });

  it("lists the fields each source searched, the current tab's too, and nothing without a search", async () => {
    answer({ video: async () => response([], [source("archive-originals", "NJ Spotlight News archive originals", null)]) });
    const { unmount } = render(panel());
    await screen.findByRole("link", { name: "Archive originals" });
    fireEvent.click(screen.getByRole("button", { name: "What this search covers" }));
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Audio: name, tags, alt text, .* and voiceover details$/),
      "Images and documents: name, tags, and alt text",
      "NJ Spotlight News archive originals: name, tags, and alt text (could not be searched)",
    ]);
    unmount();
    expect(render(panel({ query: "  " })).container).toBeEmptyDOMElement();
  });

  it("keeps the tab's related results mounted between searches and hides them without one", async () => {
    let mounts = 0;
    function Related() { useEffect(() => { mounts += 1; }, []); return <button type="button">Related results</button>; }
    const children = <Related />;
    const { rerender } = render(panel({ children, query: "" }));
    expect(screen.queryByRole("button", { name: "Related results" })).toBeNull();
    rerender(panel({ children }));
    expect(screen.getByRole("button", { name: "Related results" })).toBeVisible();
    await screen.findByRole("link", { name: "Videos (38)" });
    rerender(panel({ children, query: "" }));
    expect(screen.queryByRole("button", { name: "Related results" })).toBeNull();
    expect(mounts).toBe(1);
  });
});
