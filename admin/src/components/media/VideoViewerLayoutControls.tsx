// Video viewer layout controls (#1490): player size and the wide column, shown above the player
// while the two columns sit side by side. The mini player moves by its handle: pointer drag, or
// the arrow keys; Home puts it back in the corner. Layout rules are in lib/video-viewer-layout.ts.
import type { KeyboardEvent, PointerEvent } from "react";
import { useRef } from "react";
import { useControlPresentation } from "../../context/ControlPresentationContext";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Button } from "../ui/Primitives";
import {
  clampMiniOffset,
  stepMiniOffset,
  type VideoPlayerLayout,
  type VideoPlayerSize,
  type VideoWideColumn,
} from "../../lib/video-viewer-layout";

export function VideoViewerLayoutControls({
  player,
  wideColumn,
  onPlayerChange,
  onWideColumnChange,
}: {
  player: VideoPlayerSize;
  wideColumn: VideoWideColumn;
  onPlayerChange: (size: VideoPlayerSize) => void;
  onWideColumnChange: (column: VideoWideColumn) => void;
}) {
  const iconOnly = useControlPresentation() === "icons";
  return (
    <div className="video-viewer-layout-controls" role="group" aria-label="Viewer layout">
      <span className="video-viewer-layout-label" aria-hidden="true">
        Player
      </span>
      <SegmentedControl<VideoPlayerSize>
        label="Player size"
        iconOnly={iconOnly}
        value={player}
        onChange={onPlayerChange}
        options={[
          { value: "large", label: "Large", icon: "player-large" },
          { value: "compact", label: "Compact", icon: "player-compact" },
          { value: "mini", label: "Mini", icon: "player-mini" },
        ]}
      />
      <span className="video-viewer-layout-label" aria-hidden="true">
        Wide column
      </span>
      <SegmentedControl<VideoWideColumn>
        label="Wide column"
        iconOnly={iconOnly}
        value={wideColumn}
        onChange={onWideColumnChange}
        options={[
          { value: "video", label: "Video & details", icon: "panel-right" },
          { value: "transcript", label: "Transcript", icon: "panel-left" },
        ]}
      />
    </div>
  );
}

export function MiniPlayerBar({
  layout,
  onChange,
}: {
  layout: VideoPlayerLayout;
  onChange: (change: Partial<VideoPlayerLayout>) => void;
}) {
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const windowSize = (handle: HTMLElement) =>
    handle.closest(".video-viewer-preview")?.getBoundingClientRect() ?? { width: 120, height: 80 };
  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // Start from where the window shows, which CSS may have pulled in from a stored offset.
    const shown = event.currentTarget.closest(".video-viewer-preview")?.getBoundingClientRect();
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      ox: shown ? innerWidth - shown.right : layout.miniOffset.x,
      oy: shown ? innerHeight - shown.bottom : layout.miniOffset.y,
    };
  }
  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start) return;
    onChange({
      miniOffset: clampMiniOffset(
        start.ox - (event.clientX - start.x),
        start.oy - (event.clientY - start.y),
        windowSize(event.currentTarget),
      ),
    });
  }
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const next = stepMiniOffset(layout.miniOffset, event.key, windowSize(event.currentTarget));
    if (!next) return;
    event.preventDefault();
    onChange({ miniOffset: next });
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
      <Button size="compact" onClick={() => onChange({ size: "large" })}>
        Restore player
      </Button>
    </div>
  );
}
