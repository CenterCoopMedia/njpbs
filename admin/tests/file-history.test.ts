import { describe, expect, it } from "vitest";
import { videoFilePeriods } from "../src/lib/file-history";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";
import type { VideoReplacementStatus } from "../src/lib/source-video-replacement";

const asset = { originalName: "now.mp4", sizeBytes: 3000, createdAt: "2026-10-01T12:00:00Z", uploadedBy: { name: "Uploader" } } as SourceMediaAssetSummary;
type Entry = VideoReplacementStatus["history"][number];
const entry = (action: string, at: string, originalName: string, more: Partial<Entry> = {}): Entry => ({ action, at, by: "Editor", originalName, ...more });
const read = (history: Entry[], olderHistory = false, previous: VideoReplacementStatus["previous"] = null) =>
  videoFilePeriods({ history, olderHistory, asset, previous }, asset);

describe("video file history", () => {
  it("shows the only file of a video that was never replaced", () => {
    expect(read([])).toEqual({ older: false, periods: [expect.objectContaining({
      name: "now.mp4", sizeBytes: 3000, from: asset.createdAt, to: null, by: "Uploader" })] });
  });

  it("ends each file where the next one starts, and leaves out requests", () => {
    const { periods } = read([
      entry("replace.request", "2026-12-05T12:00:00Z", "refused.mp4"),
      entry("rollback", "2026-12-04T12:00:00Z", "first.mp4", { previousSizeBytes: 2000 }),
      entry("replace", "2026-12-03T12:00:00Z", "second.mp4", { previousSizeBytes: 3000 }),
    ]);
    expect(periods.map(({ name, sizeBytes, from, to, restored }) => [name, sizeBytes, from, to, restored])).toEqual([
      ["first.mp4", 3000, "2026-12-04T12:00:00Z", null, true],
      ["second.mp4", 2000, "2026-12-03T12:00:00Z", "2026-12-04T12:00:00Z", false],
      ["first.mp4", 3000, asset.createdAt, "2026-12-03T12:00:00Z", false],
    ]);
  });

  it("names the first file only when a record has its name", () => {
    const one = [entry("replace", "2026-12-03T12:00:00Z", "second.mp4")];
    const two = [entry("replace", "2026-12-04T12:00:00Z", "third.mp4"), ...one];
    const previous = { id: "p", scope: "file" as const, originalName: "kept.mp4", expiresAt: "2027-01-02T12:00:00Z" };
    const firstName = (...args: Parameters<typeof read>) => read(...args).periods.at(-1)!.name;
    expect(firstName(one, false, previous)).toBe("kept.mp4");
    expect(firstName(one)).toBeNull();
    // The kept file is the second one here, or only a viewing copy.
    expect(firstName(two, false, previous)).toBeNull();
    expect(firstName(one, false, { ...previous, scope: "viewing_copy" })).toBeNull();
  });

  it("keeps a file in use across a new viewing copy, and ends that copy with the next file", () => {
    const { periods } = read([
      entry("replace", "2026-12-05T12:00:00Z", "second.mp4", { previousSizeBytes: 1000 }),
      entry("replace", "2026-12-03T12:00:00Z", "first.mp4", { scope: "viewing_copy", previousSizeBytes: 1000 }),
    ]);
    expect(periods.map(({ kind, to }) => [kind, to])).toEqual([
      ["file", null], ["viewing_copy", "2026-12-05T12:00:00Z"], ["file", "2026-12-05T12:00:00Z"]]);
  });

  it("does not guess the first file when older entries are missing", () => {
    const history = Array.from({ length: 20 }, (_, index) => entry("replace", `2026-12-${20 - index < 10 ? "0" : ""}${20 - index}T12:00:00Z`, `${index}.mp4`));
    const { periods, older } = read(history, true);
    expect(older).toBe(true);
    expect(periods).toHaveLength(20);
  });

  it("keeps the file in use when a full list has only copies and requests", () => {
    const history = Array.from({ length: 20 }, (_, index) =>
      entry(index % 2 ? "replace.request" : "replace", "2026-12-03T12:00:00Z", "now.mp4", { scope: "viewing_copy" }));
    const { periods } = read(history, true);
    expect(periods).toHaveLength(11);
    expect(periods.at(-1)).toMatchObject({ kind: "file", name: "now.mp4", sizeBytes: 3000, from: null, to: null, by: null });
  });
});
