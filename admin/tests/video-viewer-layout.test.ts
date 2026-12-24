import { afterEach, describe, expect, it } from "vitest";
import {
  clampVideoContextWidth,
  readVideoPlayerLayout,
  stepMiniOffset,
  storeVideoPlayerLayout,
  videoWideColumn,
  videoWideColumnWidth,
} from "../src/lib/video-viewer-layout";

describe("video viewer layout", () => {
  afterEach(() => localStorage.clear());

  it("reads the wide column from the stored Watch & details width", () => {
    expect(videoWideColumn(videoWideColumnWidth("video"))).toBe("video");
    expect(videoWideColumn(videoWideColumnWidth("transcript"))).toBe("transcript");
    // A width staff dragged earlier keeps its meaning.
    expect(videoWideColumn(35)).toBe("transcript");
    expect(videoWideColumn(50)).toBe("transcript");
    expect(videoWideColumn(51)).toBe("video");
    expect(clampVideoContextWidth(Number.NaN)).toBe(60);
  });

  it("remembers the player size and the mini offset, and falls back to Large for unreadable values", () => {
    expect(readVideoPlayerLayout(localStorage)).toEqual({ size: "large", miniOffset: { x: 24, y: 24 } });
    storeVideoPlayerLayout(localStorage, { size: "mini", miniOffset: { x: 100, y: 60 } });
    expect(readVideoPlayerLayout(localStorage)).toEqual({ size: "mini", miniOffset: { x: 100, y: 60 } });
    localStorage.setItem("cms.video-viewer.player", JSON.stringify({ size: "huge", miniOffset: { x: "1", y: null } }));
    expect(readVideoPlayerLayout(localStorage)).toEqual({ size: "large", miniOffset: { x: 24, y: 24 } });
    localStorage.setItem("cms.video-viewer.player", "{not json");
    expect(readVideoPlayerLayout(localStorage).size).toBe("large");
  });

  it("keeps a stored mini offset inside the window", () => {
    storeVideoPlayerLayout(localStorage, { size: "mini", miniOffset: { x: 99999, y: -40 } });
    expect(readVideoPlayerLayout(localStorage).miniOffset).toEqual({ x: innerWidth - 120, y: 0 });
  });

  it("moves the mini player with the arrow keys and returns it to the corner with Home", () => {
    expect(stepMiniOffset({ x: 24, y: 24 }, "ArrowLeft")).toEqual({ x: 48, y: 24 });
    expect(stepMiniOffset({ x: 24, y: 24 }, "ArrowUp")).toEqual({ x: 24, y: 48 });
    expect(stepMiniOffset({ x: 24, y: 24 }, "ArrowRight")).toEqual({ x: 0, y: 24 });
    expect(stepMiniOffset({ x: 300, y: 200 }, "Home")).toEqual({ x: 24, y: 24 });
    expect(stepMiniOffset({ x: 24, y: 24 }, "Enter")).toBeNull();
  });
});
