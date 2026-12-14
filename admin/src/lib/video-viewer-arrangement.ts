// #1490 desktop layout for the video viewer (Joe, Dec. 14): staff choose how big the player is and
// which column gets the room. Remembered per signed-in user in this browser. Changing either only
// changes CSS on the same elements, so playback never restarts.
import { useCallback, useEffect, useState } from "react";

export type PlayerSize = "large" | "compact" | "mini";
export type MainPanel = "video" | "transcript";
export interface VideoViewerArrangement {
  player: PlayerSize;
  main: MainPanel;
  /** Mini player offset from the bottom-right corner, in px. */
  miniOffset: { x: number; y: number };
}

const DEFAULT: VideoViewerArrangement = { player: "large", main: "video", miniOffset: { x: 24, y: 24 } };

function key(userId: string | undefined) {
  return `njpbs-admin:video-viewer-arrangement:${userId ?? "signed-out"}`;
}

function read(userId: string | undefined): VideoViewerArrangement {
  try {
    const raw = JSON.parse(
      window.localStorage.getItem(key(userId)) ?? "null",
    ) as Partial<VideoViewerArrangement> | null;
    if (!raw) return DEFAULT;
    return {
      player: raw.player === "compact" || raw.player === "mini" ? raw.player : "large",
      main: raw.main === "transcript" ? "transcript" : "video",
      miniOffset:
        raw.miniOffset && Number.isFinite(raw.miniOffset.x) && Number.isFinite(raw.miniOffset.y)
          ? raw.miniOffset
          : DEFAULT.miniOffset,
    };
  } catch {
    return DEFAULT;
  }
}

export function useVideoViewerArrangement(userId: string | undefined) {
  const [layout, setLayout] = useState<VideoViewerArrangement>(() => read(userId));
  useEffect(() => setLayout(read(userId)), [userId]);
  const update = useCallback(
    (change: Partial<VideoViewerArrangement>) => {
      setLayout((previous) => {
        const next = { ...previous, ...change };
        try {
          window.localStorage.setItem(key(userId), JSON.stringify(next));
        } catch {
          // Storage refused: the choice still applies until the viewer closes.
        }
        return next;
      });
    },
    [userId],
  );
  return [layout, update] as const;
}
