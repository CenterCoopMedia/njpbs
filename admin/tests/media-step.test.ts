import { afterEach, describe, expect, it } from "vitest";
import { stepPosition, viewerKeyAction, type ViewerKeyEvent } from "../src/lib/media-step";

function key(key: string, target: Element | null = document.body, extra: Partial<ViewerKeyEvent> = {}): ViewerKeyEvent {
  return { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, target, ...extra };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("viewer stepping", () => {
  it("does nothing from a text field, a video element, its controls or the transcript", () => {
    document.body.innerHTML = `
      <input id="text" />
      <textarea id="area"></textarea>
      <select id="choice"><option>One</option></select>
      <div id="editable" contenteditable="true"><span id="inside">x</span></div>
      <video id="video" controls></video>
      <audio id="audio" controls></audio>
      <section data-viewer-keys="off"><button id="line">00:01 Hello</button></section>`;
    for (const id of ["text", "area", "choice", "inside", "video", "audio", "line"]) {
      const target = document.getElementById(id);
      for (const name of ["ArrowLeft", "ArrowRight", "Escape"]) expect(viewerKeyAction(key(name, target)), `${id} ${name}`).toBe("none");
      expect(viewerKeyAction(key("y", target, { metaKey: true })), id).toBe("none");
    }
  });
});

describe("viewer position", () => {
  const order = ["a", "b", "c"];
  const videos = { one: "video", other: "videos" };

  it("counts from the library list, not the loaded page", () => {
    expect(stepPosition(order, "c", { offset: 0, total: 470, noun: videos })).toBe("3 of 470 videos");
    expect(stepPosition(order, "a", { offset: 48, total: 470, noun: videos })).toBe("49 of 470 videos");
    expect(stepPosition(order, "b")).toBe("2 of 3");
    expect(stepPosition(order, "z", { total: 470, noun: videos })).toBe("");
  });

  it("never reads a total smaller than the items already loaded", () => {
    expect(stepPosition(order, "b", { offset: 24, total: null, noun: videos })).toBe("26 of 27 videos");
    expect(stepPosition(["a"], "a", { total: 1, noun: videos })).toBe("1 of 1 video");
  });
});
