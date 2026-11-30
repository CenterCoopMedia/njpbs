import { act, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useMediaDownloads } from "../src/components/media/MediaDownloadNotice";
import type { DownloadFailure } from "../src/lib/media-download";

describe("useMediaDownloads", () => {
  it("keeps an earlier download's failures when a later one overlaps and succeeds", async () => {
    const { result } = renderHook(() => useMediaDownloads());
    let finishSet!: (failed: DownloadFailure[]) => void;
    let first!: Promise<void>;
    act(() => { first = result.current.run(2, () => new Promise(resolve => { finishSet = resolve; })); });
    let second!: Promise<void>;
    act(() => { second = result.current.run(1, async () => []); });
    await act(() => second);
    await act(async () => { finishSet([{ name: "Studio control room", message: "Try again." }]); await first; });

    render(result.current.notice);
    expect(screen.getByText("1 of 3 files could not be downloaded")).toBeInTheDocument();
    expect(screen.getByText("Studio control room: Try again.")).toBeInTheDocument();
  });
});
