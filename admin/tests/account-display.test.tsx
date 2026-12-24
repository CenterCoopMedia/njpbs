import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { updateDoc } = vi.hoisted(() => ({ updateDoc: vi.fn() }));
vi.mock("firebase/firestore", async (original) => ({
  ...(await original<typeof import("firebase/firestore")>()),
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  updateDoc,
}));

import { ACCOUNT_FIELDS, forgetDisplayChoices, IMAGES_PER_PAGE_KEY, useDisplayStore, VIDEO_PER_PAGE_KEY } from "../src/lib/account-display";
import { DEFAULT_MEDIA_DISPLAY, DEFAULT_VIDEO_MEDIA_DISPLAY, MEDIA_DISPLAY_STORAGE_KEY, mediaDisplayStorageKey } from "../src/lib/media-display";
import { useItemsPerPage, useMediaDisplay } from "../src/lib/use-media-display";
import { readVideoPlayerLayout, storeVideoPlayerLayout, VIDEO_CONTEXT_WIDTH_KEY, VIDEO_PLAYER_KEY } from "../src/lib/video-viewer-layout";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";

function signedIn(uid: string, mediaDisplay?: Record<string, unknown>) {
  const value = { user: { uid }, userDoc: { preferences: { mediaDisplay } } } as unknown as ShellData;
  return ({ children }: { children: ReactNode }) => <ShellProvider value={value}>{children}</ShellProvider>;
}
const inBrowser = (value: unknown) => localStorage.setItem(MEDIA_DISPLAY_STORAGE_KEY, JSON.stringify(value));

beforeEach(() => {
  vi.useFakeTimers();
  updateDoc.mockResolvedValue(undefined);
});
afterEach(() => {
  forgetDisplayChoices();
  updateDoc.mockReset();
  vi.useRealTimers();
  localStorage.clear();
});

describe("display choices with the account", () => {
  it("has a profile field for each stored choice", () => {
    expect(Object.keys(ACCOUNT_FIELDS).sort()).toEqual([
      ...(["images", "video", "favorites", "collections"] as const).map(mediaDisplayStorageKey),
      IMAGES_PER_PAGE_KEY, VIDEO_PER_PAGE_KEY, VIDEO_PLAYER_KEY, VIDEO_CONTEXT_WIDTH_KEY,
    ].sort());
  });

  it("shows the account's choice in a browser that has another one", () => {
    inBrowser({ layout: "grid", thumbnail: "s" });
    const { result } = renderHook(() => useMediaDisplay(), {
      wrapper: signedIn("alex", { images: { layout: "list", thumbnail: "l" } }),
    });
    expect(result.current.display).toMatchObject({ layout: "list", thumbnail: "l" });
  });

  it("keeps the choice this browser already has while the account has none", () => {
    inBrowser({ layout: "list" });
    const { result } = renderHook(() => useMediaDisplay(), { wrapper: signedIn("alex") });
    expect(result.current.display.layout).toBe("list");
    act(() => void vi.runAllTimers());
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it("saves several quick changes to the account once, and shows them after a tab change", async () => {
    const wrapper = signedIn("alex", { images: { layout: "grid" } });
    const { result, unmount } = renderHook(() => useMediaDisplay(), { wrapper });
    act(() => result.current.setDisplay({ ...result.current.display, layout: "list" }));
    act(() => result.current.setDisplay({ ...result.current.display, thumbnail: "l" }));
    expect(updateDoc).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(updateDoc).toHaveBeenCalledWith("users/alex", {
      "preferences.mediaDisplay.images": { ...DEFAULT_MEDIA_DISPLAY, layout: "list", thumbnail: "l" },
    });
    unmount();
    // The profile this page holds is still the old one.
    expect(renderHook(() => useMediaDisplay(), { wrapper }).result.current.display).toMatchObject({
      layout: "list",
      thumbnail: "l",
    });
  });

  it("saves at once when the tab is hidden", async () => {
    const { result } = renderHook(() => useMediaDisplay(), { wrapper: signedIn("alex") });
    act(() => result.current.setDisplay({ ...result.current.display, layout: "list" }));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(updateDoc).toHaveBeenCalledTimes(1);
    await act(() => vi.runAllTimersAsync());
    expect(updateDoc).toHaveBeenCalledTimes(1);
  });

  it("keeps a reset: an old choice in another browser does not come back", async () => {
    const { result, unmount } = renderHook(() => useMediaDisplay(), {
      wrapper: signedIn("alex", { images: { layout: "list" } }),
    });
    act(() => result.current.resetDisplay());
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(updateDoc).toHaveBeenCalledWith("users/alex", { "preferences.mediaDisplay.images": null });
    unmount();
    forgetDisplayChoices();
    inBrowser({ layout: "list" });
    const elsewhere = renderHook(() => useMediaDisplay(), { wrapper: signedIn("alex", { images: null }) });
    expect(elsewhere.result.current.display).toEqual(DEFAULT_MEDIA_DISPLAY);
  });

  it("keeps the choice in this browser when the account cannot be saved", async () => {
    updateDoc.mockRejectedValue(new Error("unavailable"));
    const { result } = renderHook(() => useMediaDisplay(), { wrapper: signedIn("alex") });
    act(() => result.current.setDisplay({ ...result.current.display, layout: "list" }));
    await act(() => vi.runAllTimersAsync());
    expect(result.current.display.layout).toBe("list");
    expect(JSON.parse(localStorage.getItem(MEDIA_DISPLAY_STORAGE_KEY) ?? "{}").layout).toBe("list");
  });

  it("keeps a choice or a reset the account refused after a reload, and saves it then", async () => {
    updateDoc.mockRejectedValue(new Error("unavailable"));
    const wrapper = signedIn("alex", { images: { layout: "grid" }, video: { layout: "list" } });
    const images = renderHook(() => useMediaDisplay(), { wrapper });
    act(() => images.result.current.setDisplay({ ...images.result.current.display, layout: "list" }));
    const videos = renderHook(() => useMediaDisplay("video"), { wrapper });
    act(() => videos.result.current.resetDisplay());
    await act(() => vi.runAllTimersAsync());
    images.unmount();
    videos.unmount();
    forgetDisplayChoices();
    updateDoc.mockReset();
    updateDoc.mockResolvedValue(undefined);
    expect(renderHook(() => useMediaDisplay("video"), { wrapper }).result.current.display).toEqual(DEFAULT_VIDEO_MEDIA_DISPLAY);
    expect(renderHook(() => useMediaDisplay(), { wrapper }).result.current.display.layout).toBe("list");
    await act(() => vi.runAllTimersAsync());
    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(updateDoc).toHaveBeenCalledWith("users/alex", {
      "preferences.mediaDisplay.images": { ...DEFAULT_MEDIA_DISPLAY, layout: "list" },
      "preferences.mediaDisplay.video": null,
    });
    // The account has them now, so a later choice from another computer shows here.
    forgetDisplayChoices();
    const later = renderHook(() => useMediaDisplay(), { wrapper: signedIn("alex", { images: { layout: "grid" } }) });
    expect(later.result.current.display.layout).toBe("grid");
  });

  it("does not show one person's choice to another who signs in on the same page", () => {
    const first = renderHook(() => useMediaDisplay(), { wrapper: signedIn("alex") });
    act(() => first.result.current.setDisplay({ ...first.result.current.display, layout: "list" }));
    first.unmount();
    const second = renderHook(() => useMediaDisplay(), { wrapper: signedIn("sam", { images: { layout: "grid" } }) });
    expect(second.result.current.display.layout).toBe("grid");
  });

  it("keeps items per page, and reads a count it does not offer as the default", async () => {
    const choices = [30, 60, 90] as const;
    const { result } = renderHook(() => useItemsPerPage(IMAGES_PER_PAGE_KEY, choices), {
      wrapper: signedIn("alex", { imagesPerPage: 60 }),
    });
    expect(result.current[0]).toBe(60);
    act(() => result.current[1](90));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(updateDoc).toHaveBeenCalledWith("users/alex", { "preferences.mediaDisplay.imagesPerPage": 90 });
    const unknown = renderHook(() => useItemsPerPage(IMAGES_PER_PAGE_KEY, choices), {
      wrapper: signedIn("sam", { imagesPerPage: 5000 }),
    });
    expect(unknown.result.current[0]).toBe(30);
  });

  it("keeps the video player's size with the account", async () => {
    const { result } = renderHook(() => useDisplayStore(), {
      wrapper: signedIn("alex", { videoPlayer: { size: "compact", miniOffset: { x: 24, y: 24 } } }),
    });
    expect(readVideoPlayerLayout(result.current).size).toBe("compact");
    storeVideoPlayerLayout(result.current, { size: "mini", miniOffset: { x: 40, y: 40 } });
    await vi.advanceTimersByTimeAsync(500);
    expect(updateDoc).toHaveBeenCalledWith("users/alex", {
      "preferences.mediaDisplay.videoPlayer": { size: "mini", miniOffset: { x: 40, y: 40 } },
    });
  });
});
