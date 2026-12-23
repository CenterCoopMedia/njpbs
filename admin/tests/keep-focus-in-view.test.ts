import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPointerFocusTracking } from "../src/lib/input-modality";
import { installKeepFocusInView } from "../src/lib/keep-focus-in-view";

// jsdom has no layout, so each case states the boxes. The browser walk of the real screens is
// tests/visual/focus-in-view.spec.ts.
const place = (element: Element, top: number, bottom: number) => {
  element.getBoundingClientRect = () => new DOMRect(0, top, 300, bottom - top);
};

describe("keep focus in view", () => {
  let area: HTMLElement;
  let bar: HTMLElement;
  let control: HTMLButtonElement;
  let stops: Array<() => void>;

  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { run(0); return 1; });
    document.body.innerHTML =
      '<div style="overflow-y: auto"><button type="button">Retire label</button><div style="position: sticky"><b>Save</b></div></div>';
    area = document.body.firstElementChild as HTMLElement;
    control = area.querySelector("button")!;
    bar = area.querySelector("div")!;
    Object.defineProperty(area, "scrollHeight", { value: 2000 });
    Object.defineProperty(area, "clientHeight", { value: 600 });
    area.scrollTop = 200;
    place(area, 0, 600);
    document.elementFromPoint = (_x, y) => {
      const { top, bottom } = bar.getBoundingClientRect();
      return y >= top && y < bottom ? bar.firstElementChild : control;
    };
    stops = [installPointerFocusTracking(), installKeepFocusInView()];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, "elementFromPoint");
    document.body.replaceChildren();
  });

  it.each([
    ["partly covers", 500, 540, 520, 228],
    ["covers all of", 540, 576, 520, 264],
  ])("scrolls down when a bar at the bottom %s the control", (_case, top, bottom, barTop, expected) => {
    place(control, top, bottom);
    place(bar, barTop, 600);
    control.focus();
    expect(area.scrollTop).toBe(expected);
  });

  it("scrolls up when a bar at the top covers the control", () => {
    place(control, 20, 56);
    place(bar, 0, 80);
    control.focus();
    expect(area.scrollTop).toBe(132);
  });

  it("does not move a control that nothing covers", () => {
    place(control, 300, 340);
    place(bar, 520, 600);
    control.focus();
    expect(area.scrollTop).toBe(200);
  });

  it("does not move the page after a click or a tap", () => {
    place(control, 540, 576);
    place(bar, 520, 600);
    fireEvent.pointerDown(control);
    control.focus();
    expect(area.scrollTop).toBe(200);
  });

  it("leaves a control inside the bar and a tooltip over the control alone", () => {
    place(bar, 520, 600);
    const save = document.createElement("button");
    bar.append(save);
    place(save, 540, 576);
    save.focus();
    expect(area.scrollTop).toBe(200);
    bar.setAttribute("role", "tooltip");
    place(control, 540, 576);
    control.focus();
    expect(area.scrollTop).toBe(200);
  });
});
