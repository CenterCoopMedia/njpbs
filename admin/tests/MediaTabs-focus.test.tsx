import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MediaTabs } from "../src/components/media/MediaTabs";
import { installPointerFocusTracking } from "../src/lib/input-modality";
import type { MediaTab } from "../src/lib/media-tabs";

let stop: () => void;
beforeEach(() => {
  stop = installPointerFocusTracking();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return this.textContent?.includes("Comments") ? 260 : 0;
  });
});
afterEach(() => { cleanup(); stop(); vi.restoreAllMocks(); });

const tabs = [
  { id: "images", label: "Images", path: "/media/images", icon: "image" },
  { id: "comments", label: "Comments", path: "/media/comments", icon: "comment" },
] as unknown as MediaTab[];

// #1947: the browser leaves a tab half outside the strip when it takes the focus.
it("brings a tab into the strip when the keyboard reaches it, and leaves it in place for a press", () => {
  render(<MemoryRouter><MediaTabs currentId="images" tabs={tabs} /></MemoryRouter>);
  const strip = screen.getByRole("navigation", { name: "Media sources" });
  const comments = screen.getByRole("link", { name: "Comments" });
  fireEvent.pointerDown(comments);
  comments.focus();
  expect(strip.scrollLeft).toBe(0);
  comments.blur();
  fireEvent.keyDown(document.body, { key: "Tab" });
  comments.focus();
  expect(strip.scrollLeft).toBeGreaterThanOrEqual(40);
});
