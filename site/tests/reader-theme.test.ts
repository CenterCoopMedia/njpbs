import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { installReaderTheme, READER_THEME_KEY } from "../src/lib/reader-theme";

/** A stand-in for matchMedia("(prefers-color-scheme: light)"). */
function systemLight(matches: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    change(next: boolean) {
      media.matches = next;
      listeners.forEach((fn) => fn());
    },
  };
  vi.spyOn(window, "matchMedia").mockImplementation(() => media as unknown as MediaQueryList);
  return media;
}

function toggle() {
  document.body.innerHTML = `<header><button type="button" disabled data-reader-theme-toggle>Dark mode</button></header>`;
  return document.querySelector<HTMLButtonElement>("[data-reader-theme-toggle]")!;
}

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  delete document.documentElement.dataset.theme;
  window.localStorage.clear();
});

describe("reader theme", () => {
  const base = readFileSync("src/layouts/Base.astro", "utf8");
  const bootstrap = base.match(/<script is:inline>\s*(\(function \(\) \{\s*var theme = null;[\s\S]*?)<\/script>/)![1];

  it.each([
    [null, false, "dark"],
    [null, true, "light"],
    ["dark", true, "dark"],
    ["light", false, "light"],
    ["invalid", true, "light"],
  ])("sets the theme before paint for saved %s with system light %s", (saved, light, expected) => {
    systemLight(light);
    if (saved !== null) window.localStorage.setItem(READER_THEME_KEY, saved);
    window.eval(bootstrap);
    expect(document.documentElement.dataset.theme).toBe(expected);
    expect(base.indexOf(bootstrap)).toBeLessThan(base.indexOf("<title>"));
  });

  it("follows the system setting when storage is denied", () => {
    systemLight(true);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("blocked");
    });
    window.eval(bootstrap);
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("toggles, saves the choice and reports dark mode as pressed", () => {
    systemLight(false);
    const button = toggle();
    expect(button.disabled).toBe(true);
    expect(button.hasAttribute("aria-pressed")).toBe(false);
    const cleanup = installReaderTheme(document, window);
    expect(button.disabled).toBe(false);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(window.localStorage.getItem(READER_THEME_KEY)).toBe("light");
    cleanup();
  });

  it("follows system changes only until the reader chooses", () => {
    const media = systemLight(false);
    const button = toggle();
    const cleanup = installReaderTheme(document, window);
    media.change(true);
    expect(document.documentElement.dataset.theme).toBe("light");
    button.click();
    media.change(true);
    expect(document.documentElement.dataset.theme).toBe("dark");
    cleanup();
  });

  it("keeps an in-visit choice when storage is denied", () => {
    const media = systemLight(false);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("blocked");
    });
    const button = toggle();
    const cleanup = installReaderTheme(document, window);
    button.click();
    window.dispatchEvent(new Event("pageshow"));
    media.change(false);
    expect(document.documentElement.dataset.theme).toBe("light");
    cleanup();
  });

  it("keeps an in-visit choice over the saved value when the write fails", () => {
    const media = systemLight(false);
    // Storage that reads a saved dark choice but refuses writes, as when full.
    const full = {
      getItem: () => "dark",
      setItem: () => {
        throw new Error("full");
      },
    } as unknown as Storage;
    vi.spyOn(window, "localStorage", "get").mockReturnValue(full);
    const button = toggle();
    const cleanup = installReaderTheme(document, window);
    button.click();
    window.dispatchEvent(new Event("pageshow"));
    media.change(false);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    cleanup();
  });
});
