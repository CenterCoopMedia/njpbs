// #1490 desktop layout controls: player size and which column is the main one. The mini player is
// moved with its handle (pointer drag, or arrow keys; Home puts it back in the corner).
import type { KeyboardEvent, PointerEvent } from "react";
import { useRef } from "react";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Button } from "../ui/Primitives";
import type { MainPanel, PlayerSize, VideoViewerArrangement } from "../../lib/video-viewer-arrangement";

export function VideoViewerLayoutControls({
  layout,
  onChange,
}: {
  layout: VideoViewerArrangement;
  onChange: (change: Partial<VideoViewerArrangement>) => void;
}) {
  return (
    <div className="video-viewer-layout-controls" role="group" aria-label="Viewer layout">
      <span className="video-viewer-layout-label" aria-hidden="true">
        Player
      </span>
      <SegmentedControl<PlayerSize>
        label="Player size"
        value={layout.player}
        onChange={(player) => onChange({ player })}
        options={[
          { value: "large", label: "Large" },
          { value: "compact", label: "Compact" },
          { value: "mini", label: "Mini" },
        ]}
      />
      <span className="video-viewer-layout-label" aria-hidden="true">
        Wide column
      </span>
      <SegmentedControl<MainPanel>
        label="Wide column"
        value={layout.main}
        onChange={(main) => onChange({ main })}
        options={[
          { value: "video", label: "Video & details" },
          { value: "transcript", label: "Transcript" },
        ]}
      />
    </div>
  );
}

const STEP = 24;

export function MiniPlayerBar({
  layout,
  onChange,
}: {
  layout: VideoViewerArrangement;
  onChange: (change: Partial<VideoViewerArrangement>) => void;
}) {
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  function clamp(x: number, y: number) {
    return {
      x: Math.max(0, Math.min(window.innerWidth - 120, x)),
      y: Math.max(0, Math.min(window.innerHeight - 80, y)),
    };
  }
  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, ox: layout.miniOffset.x, oy: layout.miniOffset.y };
  }
  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (!drag.current) return;
    const start = drag.current;
    onChange({ miniOffset: clamp(start.ox - (event.clientX - start.x), start.oy - (event.clientY - start.y)) });
  }
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const { x, y } = layout.miniOffset;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [x + STEP, y],
      ArrowRight: [x - STEP, y],
      ArrowUp: [x, y + STEP],
      ArrowDown: [x, y - STEP],
      Home: [24, 24],
    };
    const next = moves[event.key];
    if (!next) return;
    event.preventDefault();
    onChange({ miniOffset: clamp(next[0], next[1]) });
  }
  return (
    <div className="video-mini-player-bar">
      <button
        type="button"
        className="video-mini-player-handle"
        aria-label="Move mini player. Use the arrow keys; Home returns it to the corner."
        title="Drag to move"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={onKeyDown}
      >
        <span aria-hidden="true">⠿</span>
      </button>
      <Button size="compact" onClick={() => onChange({ player: "large" })}>
        Restore player
      </Button>
    </div>
  );
}
