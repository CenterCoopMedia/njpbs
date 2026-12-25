import { useEffect, useRef, type RefObject } from "react";
import type { TranscriptCaption } from "./video-production";

// The loaded captions of a transcript, on the player of the video window. Staff can so check the
// captions as readers see them, before they approve them. The player's own menu turns them on and off.
//
// The browser cannot remove a track that a script added, so each player gets one track for its life,
// and only when it has captions to show.

const LINES = { top: 10, middle: 42 } as const;

/** The text and place of a caption, as in the caption file (functions/lib/video-transcript-contract.js). */
function captionCue({ startSeconds, endSeconds, text, position }: TranscriptCaption): VTTCue {
  // The browser reads the text of a cue as WebVTT markup.
  const plain = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const cue = new VTTCue(startSeconds, endSeconds, plain);
  const [height, side] = (position ?? "bottom-center").split("-");
  if (height === "top" || height === "middle") {
    cue.snapToLines = false;
    cue.line = LINES[height];
  }
  if (side === "left" || side === "right") {
    cue.position = side === "left" ? 10 : 90;
    cue.align = side === "left" ? "start" : "end";
  }
  return cue;
}

/** Returns a function that shows the captions on the player. */
export function usePlayerCaptions(
  player: RefObject<HTMLVideoElement | null>,
  captions: readonly TranscriptCaption[],
  language: string,
): () => void {
  const added = useRef<{ video: HTMLVideoElement; track: TextTrack } | null>(null);
  const wanted = useRef(false);
  const shown = useRef<readonly TranscriptCaption[] | null>(null);
  // No dependencies: the player element can change without a change of the captions.
  useEffect(() => {
    const video = player.current;
    if (!video?.addTextTrack || typeof VTTCue === "undefined") return;
    if (added.current?.video !== video) {
      if (!captions.length) return;
      added.current = { video, track: video.addTextTrack("captions", "Captions", language) };
      shown.current = null;
      if (wanted.current) added.current.track.mode = "showing";
    }
    if (shown.current === captions) return;
    const { track } = added.current;
    const mode = track.mode;
    // A disabled track gives no access to its captions.
    if (mode === "disabled") track.mode = "hidden";
    for (const cue of [...(track.cues ?? [])]) track.removeCue(cue);
    for (const caption of captions) track.addCue(captionCue(caption));
    track.mode = mode;
    shown.current = captions;
  });
  return () => {
    wanted.current = true;
    if (added.current) added.current.track.mode = "showing";
  };
}
