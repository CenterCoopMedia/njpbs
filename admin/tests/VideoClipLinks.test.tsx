import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { VideoClipSections } from "../src/components/media/VideoClipLinks";
import { listVideoClipLinks, type SourceMediaAssetSummary, type VideoClipLinks } from "../src/lib/source-media";

vi.mock("../src/lib/source-media", () => ({ listVideoClipLinks: vi.fn() }));

const asset = { id: "parent", sourceId: "video-library", name: "Council meeting", fileVersion: "v1" } as SourceMediaAssetSummary;
const clipAsset = { ...asset, id: "clip-1", name: "Opening",
  parentSource: { sourceId: "video-library", assetId: "parent", inMs: 1000, outMs: 6000, fileVersion: "v1" } } as SourceMediaAssetSummary;
const answer = (overrides: Partial<VideoClipLinks> = {}): VideoClipLinks =>
  ({ success: true, original: null, clips: [], more: false, posters: [], ...overrides });
const show = (shown: SourceMediaAssetSummary) =>
  render(<MemoryRouter><VideoClipSections asset={shown} getIdToken={async () => "token"} /></MemoryRouter>);

beforeEach(() => { window.localStorage.clear(); vi.mocked(listVideoClipLinks).mockReset(); });

it("lists a video's clips when the section opens, and marks a clip of an earlier file", async () => {
  vi.mocked(listVideoClipLinks).mockResolvedValue(answer({
    clips: [
      { id: "clip-1", name: "Opening", inMs: 1000, outMs: 6000, earlierFile: true },
      { id: "clip-2", name: "Vote", inMs: 60000, outMs: 65000, earlierFile: false },
      { id: "clip-3", name: "Gavel", inMs: 1100, outMs: 1400, earlierFile: false },
    ],
    posters: [{ assetId: "clip-1", url: "https://signed.example/clip-1", expiresAt: "2026-12-22T15:05:00.000Z" }],
  }));
  const { container } = show(asset);
  expect(screen.queryByRole("button", { name: "Original video" })).not.toBeInTheDocument();
  expect(listVideoClipLinks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Saved clips" }));
  const rows = await screen.findAllByRole("listitem");
  expect(within(rows[0]).getByRole("link", { name: "Opening" })).toHaveAttribute("href", expect.stringMatching(/\?asset=clip-1$/));
  expect(rows[0]).toHaveTextContent("Saved from an earlier file of this video");
  expect(rows[0]).toHaveTextContent("0:01 to 0:06");
  expect(within(rows[0]).getByTitle("00:00:01.000 to 00:00:06.000")).toBeInTheDocument();
  expect(rows[1]).toHaveTextContent("1:00 to 1:05");
  expect(rows[2]).toHaveTextContent("00:00:01.100 to 00:00:01.400");
  expect(rows[1]).not.toHaveTextContent("earlier file");
  expect(container.querySelectorAll("img")).toHaveLength(1);
});

it("shows the original of a clip at once and opens it at the clip's range", async () => {
  vi.mocked(listVideoClipLinks).mockResolvedValue(answer({ original: { id: "parent", name: "Council meeting", inMs: 1000, outMs: 6000, earlierFile: false } }));
  show(clipAsset);
  expect(await screen.findByRole("link", { name: "Council meeting" })).toHaveAttribute("href", expect.stringMatching(/\?asset=parent&t=1&file=v1$/));
});

it("opens a replaced original at its start and says that the clip shows the earlier file", async () => {
  vi.mocked(listVideoClipLinks).mockResolvedValue(answer({ original: { id: "parent", name: "Council meeting", inMs: 1000, outMs: 6000, earlierFile: true } }));
  show(clipAsset);
  expect(await screen.findByRole("link", { name: "Council meeting" })).toHaveAttribute("href", expect.stringMatching(/\?asset=parent$/));
  expect(screen.getByText(/The clip shows the earlier file/)).toBeInTheDocument();
});

it("says when the original left the library, and loads again after a failure", async () => {
  vi.mocked(listVideoClipLinks).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(answer());
  show(clipAsset);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByText("The original video is no longer in the library.")).toBeInTheDocument());
});

it("adds a clip that staff save while the list is open, and keeps the list on screen until then", async () => {
  const first = { id: "clip-1", name: "Opening", inMs: 1000, outMs: 6000, earlierFile: false };
  let finish!: (value: VideoClipLinks) => void;
  vi.mocked(listVideoClipLinks).mockResolvedValueOnce(answer({ clips: [first] }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = (savedClips: number) =>
    <MemoryRouter><VideoClipSections asset={asset} getIdToken={async () => "token"} savedClips={savedClips} /></MemoryRouter>;
  const { rerender } = render(view(0));
  fireEvent.click(screen.getByRole("button", { name: "Saved clips" }));
  await screen.findByRole("link", { name: "Opening" });
  rerender(view(1));
  await waitFor(() => expect(listVideoClipLinks).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("link", { name: "Opening" })).toBeInTheDocument();
  finish(answer({ clips: [first, { ...first, id: "clip-2", name: "Vote" }] }));
  expect(await screen.findByRole("link", { name: "Vote" })).toBeInTheDocument();
});
