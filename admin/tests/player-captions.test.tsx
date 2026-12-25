import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePlayerCaptions } from "../src/lib/player-captions";
import type { TranscriptCaption } from "../src/lib/video-production";

const caption = (text: string, position?: TranscriptCaption["position"]): TranscriptCaption => ({
  index: 0, cue: 0, number: 1, text, startSeconds: 1, endSeconds: 2, transcriptStartSeconds: 1, transcriptEndSeconds: 2, position,
});

/** A player as a browser has it: a disabled track gives no access to its captions. */
function fakePlayer() {
  const tracks: { mode: string; label: string; language: string; list: VTTCue[] }[] = [];
  const addTextTrack = vi.fn((_kind: string, label: string, language: string) => {
    const track = {
      mode: "hidden", label, language, list: [] as VTTCue[],
      get cues() { return this.mode === "disabled" ? null : this.list; },
      addCue(cue: VTTCue) { this.list.push(cue); },
      removeCue(cue: VTTCue) { this.list.splice(this.list.indexOf(cue), 1); },
    };
    tracks.push(track);
    return track;
  });
  return { tracks, video: { addTextTrack } as unknown as HTMLVideoElement };
}

describe("captions on the player of the video window", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubCue = () => vi.stubGlobal("VTTCue", class { snapToLines = true; constructor(public startTime: number, public endTime: number, public text: string) {} });

  it("adds no captions control to a video without captions", () => {
    stubCue();
    const { video } = fakePlayer();
    renderHook(() => usePlayerCaptions({ current: video }, [], "en-US"));
    expect(video.addTextTrack).not.toHaveBeenCalled();
  });

  it("follows the saved captions with one track, also after staff turned it off", () => {
    stubCue();
    const { video, tracks } = fakePlayer();
    const player = { current: video };
    const view = renderHook(({ captions }) => usePlayerCaptions(player, captions, "es-US"), { initialProps: { captions: [caption("Uno")] } });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ mode: "hidden", language: "es-US" });
    view.result.current();
    expect(tracks[0].mode).toBe("showing");
    tracks[0].mode = "disabled";
    view.rerender({ captions: [caption("Dos"), caption("Tres")] });
    expect(tracks).toHaveLength(1);
    expect(tracks[0].mode).toBe("disabled");
    expect(tracks[0].list.map((cue) => cue.text)).toEqual(["Dos", "Tres"]);
  });

  it("shows special characters as the caption file does, not as markup", () => {
    stubCue();
    const { video, tracks } = fakePlayer();
    const player = { current: video }, captions = [caption("Under <5 minutes> & more")];
    renderHook(() => usePlayerCaptions(player, captions, "en-US"));
    expect(tracks[0].list[0].text).toBe("Under &lt;5 minutes&gt; &amp; more");
  });

  it("shows the captions on a player that comes later, at the places of the caption file", () => {
    stubCue();
    const { video, tracks } = fakePlayer();
    const player: { current: HTMLVideoElement | null } = { current: null };
    const captions = [caption("Below"), caption("Above", "top-left"), caption("Beside", "middle-right")];
    const view = renderHook(() => usePlayerCaptions(player, captions, "en-US"));
    view.result.current();
    player.current = video;
    view.rerender();
    expect(tracks[0].mode).toBe("showing");
    expect(tracks[0].list).toEqual([
      expect.objectContaining({ text: "Below", snapToLines: true }),
      expect.objectContaining({ text: "Above", snapToLines: false, line: 10, position: 10, align: "start" }),
      expect.objectContaining({ text: "Beside", snapToLines: false, line: 42, position: 90, align: "end" }),
    ]);
    expect(tracks[0].list[0]).not.toHaveProperty("line");
  });
});
