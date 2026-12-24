// Video viewer layout (#1490). Staff choose how big the player is (Large, Compact, Mini) and which
// column gets the room. The wide column is not stored on its own: it is read from the stored
// Watch & details width, so a width staff set by dragging the separator and the Wide column
// choice can never disagree. Player size and the mini player's corner offset are stored together
// with the account (account-display.ts). Changing either changes only attributes and CSS on the same elements, so the
// video never remounts and playback continues.
export const VIDEO_CONTEXT_MIN_PERCENT = 30;
export const VIDEO_CONTEXT_MAX_PERCENT = 70;
/** Watch & details width when Video & details is the wide column (the default). */
export const VIDEO_WIDE_VIDEO_PERCENT = 60;
/** Watch & details width when Transcript is the wide column. */
export const VIDEO_WIDE_TRANSCRIPT_PERCENT = 34;
const VIDEO_CONTEXT_STEP_PERCENT = 2;
export const VIDEO_CONTEXT_WIDTH_KEY = "cms.video-viewer.context-width";
export const VIDEO_PLAYER_KEY = "cms.video-viewer.player";
const MINI_CORNER = { x: 24, y: 24 };

type Store = Pick<Storage, "getItem" | "setItem">;

export type VideoPlayerSize = "large" | "compact" | "mini";
export type VideoWideColumn = "video" | "transcript";
export interface VideoPlayerLayout {
  size: VideoPlayerSize;
  /** Mini player offset from the bottom-right corner of the window, in px. */
  miniOffset: { x: number; y: number };
}

export const DEFAULT_VIDEO_PLAYER_LAYOUT: VideoPlayerLayout = { size: "large", miniOffset: MINI_CORNER };

/** Before the panes are measured: the wide column a stored width gives. */
export function videoWideColumn(contextWidth: number): VideoWideColumn {
  return contextWidth > 50 ? "video" : "transcript";
}

export function videoWideColumnWidth(column: VideoWideColumn): number {
  return column === "video" ? VIDEO_WIDE_VIDEO_PERCENT : VIDEO_WIDE_TRANSCRIPT_PERCENT;
}

/** Keeps the whole mini window, with its handle and Restore player, inside the window. */
export function clampMiniOffset(
  x: number,
  y: number,
  size: { width: number; height: number } = { width: 120, height: 80 },
): { x: number; y: number } {
  const width = globalThis.innerWidth ?? 1280;
  const height = globalThis.innerHeight ?? 800;
  return {
    x: Math.round(Math.max(0, Math.min(width - size.width, x))),
    y: Math.round(Math.max(0, Math.min(height - size.height, y))),
  };
}

export function stepMiniOffset(
  offset: { x: number; y: number },
  key: string,
  size?: { width: number; height: number },
  step = 24,
) {
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [offset.x + step, offset.y],
    ArrowRight: [offset.x - step, offset.y],
    ArrowUp: [offset.x, offset.y + step],
    ArrowDown: [offset.x, offset.y - step],
    Home: [MINI_CORNER.x, MINI_CORNER.y],
  };
  const next = moves[key];
  return next ? clampMiniOffset(next[0], next[1], size) : null;
}

export function readVideoPlayerLayout(store: Store): VideoPlayerLayout {
  try {
    const raw = JSON.parse(store.getItem(VIDEO_PLAYER_KEY) ?? "null") as {
      size?: unknown;
      miniOffset?: { x?: unknown; y?: unknown };
    } | null;
    if (!raw) return DEFAULT_VIDEO_PLAYER_LAYOUT;
    const { x, y } = raw.miniOffset ?? {};
    return {
      size: raw.size === "compact" || raw.size === "mini" ? raw.size : "large",
      miniOffset:
        typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
          ? clampMiniOffset(x, y)
          : MINI_CORNER,
    };
  } catch {
    return DEFAULT_VIDEO_PLAYER_LAYOUT;
  }
}

export function storeVideoPlayerLayout(store: Store, layout: VideoPlayerLayout) {
  try {
    store.setItem(VIDEO_PLAYER_KEY, JSON.stringify(layout));
  } catch {
    // Blocked storage keeps the player size for this open viewer only.
  }
}
const VIDEO_PANE_MIN_REM = 18;
/** The separator between the columns, as wide as the grid column in SourceMediaLibrary.css. */
export const VIDEO_RESIZE_TRACK_PX = 12;
export const VIDEO_SIDE_BY_SIDE_QUERY = "(min-width: 48.8125rem)";

export interface VideoContextBounds {
  min: number;
  max: number;
}

export function clampVideoContextWidth(
  value: number,
  bounds: VideoContextBounds = {
    min: VIDEO_CONTEXT_MIN_PERCENT,
    max: VIDEO_CONTEXT_MAX_PERCENT,
  },
): number {
  if (!Number.isFinite(value)) return VIDEO_WIDE_VIDEO_PERCENT;
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)) * 4) / 4;
}

export function videoPaneMinimumPixels(): number {
  if (typeof document === "undefined") return VIDEO_PANE_MIN_REM * 16;
  const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return VIDEO_PANE_MIN_REM * (Number.isFinite(rootSize) ? rootSize : 16);
}

export function videoContextBounds(workspaceWidth: number, paneMinimum = videoPaneMinimumPixels()): VideoContextBounds {
  if (workspaceWidth <= 0) return { min: VIDEO_CONTEXT_MIN_PERCENT, max: VIDEO_CONTEXT_MAX_PERCENT };
  const min = Math.max(VIDEO_CONTEXT_MIN_PERCENT, (paneMinimum / workspaceWidth) * 100);
  const max = Math.min(
    VIDEO_CONTEXT_MAX_PERCENT,
    ((workspaceWidth - VIDEO_RESIZE_TRACK_PX - paneMinimum) / workspaceWidth) * 100,
  );
  if (max < min) return { min: 50, max: 50 };
  const roundedMin = Math.ceil(min * 4) / 4;
  const roundedMax = Math.floor(max * 4) / 4;
  if (roundedMax >= roundedMin) return { min: roundedMin, max: roundedMax };
  // Rounding can cross bounds that only just fit; keep one consistent separator value.
  const only = Math.round(((min + max) / 2) * 4) / 4;
  return { min: only, max: only };
}

export function readVideoContextWidth(store: Store): number | undefined {
  try {
    const raw = store.getItem(VIDEO_CONTEXT_WIDTH_KEY);
    if (raw === null || raw.trim() === "") return undefined;
    return clampVideoContextWidth(Number(raw));
  } catch {
    return undefined;
  }
}

export function storeVideoContextWidth(store: Store, value: number) {
  try {
    store.setItem(VIDEO_CONTEXT_WIDTH_KEY, String(value));
  } catch {
    // Blocked storage keeps the resized panes for this open viewer only.
  }
}

export function stepVideoContextWidth(value: number, key: string, bounds: VideoContextBounds): number | null {
  if (key === "ArrowLeft") return clampVideoContextWidth(value - VIDEO_CONTEXT_STEP_PERCENT, bounds);
  if (key === "ArrowRight") return clampVideoContextWidth(value + VIDEO_CONTEXT_STEP_PERCENT, bounds);
  if (key === "Home") return bounds.min;
  if (key === "End") return bounds.max;
  return null;
}
