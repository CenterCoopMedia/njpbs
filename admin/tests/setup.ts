import { repositoryFixture } from "../../tests/helpers/repository-identity.mjs";
Object.assign(process.env, repositoryFixture);
import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import { afterAll, beforeEach, vi } from "vitest";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { publicStatusBody } from "./public-site";

const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const body = publicStatusBody(new URL(input instanceof Request ? input.url : input, "http://localhost"));
  return body ? Response.json(body) : nativeFetch(input, init);
};

// findBy and waitFor give up after 1 s by default. On a shared CI host a heavy
// editor render can take longer, so allow 5 s before reporting a missing element.
// The polite announcer repeats a visible result's text for screen readers (#720). Text queries
// look for what is on the page, so they skip that copy; tests/polite-announcer.test.tsx covers it.
configure({
  asyncUtilTimeout: 5_000,
  defaultIgnore: "script, style, [data-polite-announcer], [data-polite-announcer] *",
});

// Each test opens a fresh browser store. Remounts within a test still share it, including
// drafts written when the previous editor unmounted. Uploads also outlive their form, so a
// test that leaves one in flight must not hand it to the next test.
beforeEach(() => {
  if (typeof window !== "undefined") window.localStorage.clear();
  resetUploadBatches();
});

// jsdom has no layout and omits Range geometry used by ProseMirror's selection
// scrolling. Browser tests verify actual geometry; component tests need the API.
if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect();
}

// @tiptap/react destroys an unmounted editor on a 1 ms timer. Testing Library
// unmounts after the last test, and jsdom is torn down right after the file
// finishes, so on a slow runner that timer ran without `window` and Vitest
// reported an uncaught ReferenceError. Let pending timers run first.
afterAll(async () => {
  vi.useRealTimers(); // a file that left fake timers on would otherwise stall this wait
  await new Promise((resolve) => setTimeout(resolve, 20));
});

// jsdom has the dialog element but not its native modal methods. Browser tests
// separately verify top-layer focus and inertness; component tests need lifecycle.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
}
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}
