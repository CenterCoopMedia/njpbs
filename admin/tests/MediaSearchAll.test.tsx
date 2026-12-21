import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MediaSearchAll } from "../src/components/media/MediaSearchAll";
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

function source(id: string, label: string, status: MediaSearchSource["status"] = "searched"): MediaSearchSource {
  return { id, label, fields: ["name", "tags", "altText"], status };
}

function response(records: MediaSearchRecord[], sources: MediaSearchSource[] = []) {
  return { success: true, records, sources, nextCursor: null };
}

const HITS: Record<string, ReturnType<typeof response>> = {
  image: response([hit("img-1", "Harbor at dawn", "image"), hit("doc-1", "Harbor map", "document")],
    [source("media-library", "Images and documents")]),
  audio: response([hit("take-1", "Harbor narration", "audio")], [source("audio-library", "Audio")]),
  video: response([hit("vid-1", "Dusk harbor", "video"), hit("vid-2", "Harbor b-roll", "video", "archive-working")],
    [source("video-library", "Videos")]),
};

/** Answers each kind from HITS, or from `overrides` where it has the kind. */
function answer(overrides: Record<string, () => Promise<unknown>> = {}) {
  mocks.search.mockImplementation(async (_token: string, { kinds }: { kinds: Kind[] }) =>
    overrides[kinds[0]] ? overrides[kinds[0]]() : HITS[kinds[0]]);
}

function renderStrip(principal: Principal = editor, query = "harbor") {
  return render(
    <MemoryRouter>
      <MediaSearchAll getIdToken={async () => "token"} principal={principal} query={query} />
    </MemoryRouter>,
  );
}

function group(name: string) {
  return screen.getByRole("group", { name });
}

beforeEach(() => {
  mocks.search.mockReset();
  answer();
});

describe("MediaSearchAll", () => {
  it("shows bounded hits for each kind with links that open the item on its own tab", async () => {
    renderStrip();
    expect(screen.getByRole("heading", { name: "All media" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /Harbor at dawn/ })).toHaveAttribute("href", "/media/images?q=harbor&asset=img-1");
    expect(screen.getByRole("link", { name: /Harbor map/ })).toHaveAttribute("href", "/media/images?q=harbor&asset=doc-1");
    expect(await screen.findByRole("link", { name: /Dusk harbor/ })).toHaveAttribute("href", "/media/videos?q=harbor&asset=vid-1");
    expect(screen.getByRole("link", { name: /Harbor b-roll/ })).toHaveAttribute("href", "/media/videos/archive-working?q=harbor&asset=vid-2");
    expect(await screen.findByRole("link", { name: /Harbor narration/ })).toHaveAttribute("href", "/media/voiceovers?q=harbor&asset=take-1");
    expect(within(group("Images")).getByRole("link", { name: /Harbor at dawn/ }).querySelector("img"))
      .toHaveAttribute("src", "https://media.example.org/img-1-thumb.webp");
    expect(within(group("Videos")).getAllByRole("listitem")).toHaveLength(2);

    expect(mocks.search.mock.calls.map(([token, body]) => [token, body])).toEqual([
      ["token", { q: "harbor", kinds: ["image", "document"], limit: 5 }],
      ["token", { q: "harbor", kinds: ["video"], limit: 5 }],
      ["token", { q: "harbor", kinds: ["audio"], limit: 5 }],
    ]);
  });

  it("puts the kind filter at the full panel width only on phones", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/media/MediaSearchAll.css"), "utf8");
    const phone = css.match(/@media \(max-width: 47\.99rem\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(phone).toMatch(/\.media-search-all-header \.ui-segmented \{[^}]*flex: 1 1 100%;[^}]*width: 100%;/);
    const desktop = css.replace(/@media[\s\S]*?\n\}/g, "");
    expect(desktop).not.toMatch(/\.ui-segmented/);
    expect(desktop).toMatch(/\.media-search-all-header \{[^}]*justify-content: space-between;/);
  });

  it("filters to one kind", async () => {
    renderStrip();
    await screen.findByRole("link", { name: /Dusk harbor/ });
    fireEvent.click(screen.getByRole("radio", { name: "Videos" }));
    expect(screen.getByRole("radio", { name: "Videos" })).toBeChecked();
    expect(screen.queryByRole("group", { name: "Images" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Audio" })).not.toBeInTheDocument();
    expect(group("Videos")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(group("Images")).toBeInTheDocument();
  });

  it("keeps the other kinds when one fails, and tries that kind again", async () => {
    let fail = true;
    answer({ audio: async () => { if (fail) throw new HttpError(500, "Server error"); return HITS.audio; } });
    renderStrip();
    expect(await within(group("Audio")).findByRole("alert")).toHaveTextContent("Not searched");
    expect(await screen.findByRole("link", { name: /Harbor at dawn/ })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /Dusk harbor/ })).toBeInTheDocument();
    fail = false;
    mocks.search.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Try again: Audio" }));
    expect(group("Audio")).toHaveFocus();
    expect(await screen.findByRole("link", { name: /Harbor narration/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledTimes(1);
  });

  it("hides a kind the person may not search and Images without media library access", async () => {
    answer({ video: async () => { throw new HttpError(403, "You do not have permission to search media."); } });
    renderStrip(staff);
    expect(await screen.findByRole("link", { name: /Harbor narration/ })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Videos" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Images" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledTimes(2);
  });

  it("drops every kind's results of an earlier search", async () => {
    const release: Record<string, () => void> = {};
    mocks.search.mockImplementation((_token: string, { q, kinds }: { q: string; kinds: Kind[] }) => q === "harbor"
      ? new Promise((resolve) => { release[kinds[0]] = () => resolve(HITS[kinds[0]]); })
      : Promise.resolve(response([])));
    const { rerender } = renderStrip();
    await waitFor(() => expect(Object.keys(release).sort()).toEqual(["audio", "image", "video"]));
    rerender(
      <MemoryRouter>
        <MediaSearchAll getIdToken={async () => "token"} principal={editor} query="ferry" />
      </MemoryRouter>,
    );
    await within(group("Videos")).findByText("No videos match.");
    Object.values(release).forEach((resolve) => resolve());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryAllByRole("link")).toEqual([]);
    for (const [kind, message] of [["Images", "No images or documents match."], ["Videos", "No videos match."], ["Audio", "No audio matches."]]) {
      expect(within(group(kind)).getByText(message)).toBeInTheDocument();
    }
  });

  it("sends the whole search text", async () => {
    const long = `${"harbor ".repeat(26)}ferry`;
    renderStrip(editor, long);
    await screen.findByRole("link", { name: /Harbor narration/ });
    expect(mocks.search.mock.calls.map(([, { q }]) => q)).toEqual([long, long, long]);
  });

  it("names the sources that could not be searched, next to the hits or in place of the empty message", async () => {
    const failed = [source("video-library", "Videos"), source("archive-originals", "Archive originals", "unavailable"),
      source("archive-working", "Archive working files", "unavailable")];
    answer({ video: async () => response([hit("vid-1", "Dusk harbor", "video")], failed) });
    const { unmount } = renderStrip();
    expect(await screen.findByRole("link", { name: /Dusk harbor/ })).toBeInTheDocument();
    expect(within(group("Videos")).getByRole("alert"))
      .toHaveTextContent("2 sources not searched");
    unmount();
    answer({ video: async () => response([], failed.slice(0, 2)) });
    renderStrip(editor, "ferry");
    expect(await within(group("Videos")).findByRole("alert")).toHaveTextContent("Archive originals not searched");
    expect(within(group("Videos")).queryByText("No videos match.")).not.toBeInTheDocument();
  });

  it("lists each source and the fields it searched", async () => {
    answer({ video: async () => response([], [source("archive-originals", "Archive originals", "unavailable")]) });
    renderStrip();
    await screen.findByRole("link", { name: /Harbor narration/ });
    const coverage = screen.getByText("What this search covers").closest("details") as HTMLElement;
    expect([...coverage.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Images and documents: name, tags, and alt text",
      "Archive originals: name, tags, and alt text (could not be searched)",
      "Audio: name, tags, and alt text",
    ]);
  });

  it("shows an empty message per kind and renders nothing without a search", async () => {
    mocks.search.mockResolvedValue(response([]));
    renderStrip();
    expect(await within(group("Videos")).findByText("No videos match.")).toBeInTheDocument();
    const { container } = renderStrip(editor, "  ");
    expect(container).toBeEmptyDOMElement();
  });
});
