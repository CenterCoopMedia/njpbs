import { readFileSync } from "node:fs";

export const SHIFT_WIDTHS = [1280, 390] as const;
export type ShiftWidth = (typeof SHIFT_WIDTHS)[number];

/** One specimen at one width. `click` is null when the specimen has nothing to click. */
export interface ShiftResult {
  id: string;
  width: number;
  load: number;
  click: number | null;
  clicked: string | null;
}

/** The highest accepted score per specimen and width. A missing entry means 0. */
export type ShiftBaseline = Record<string, Partial<Record<ShiftWidth, { load: number; click: number | null }>>>;

const here = new URL(".", import.meta.url);
export const BASELINE_PATH = new URL("baseline.json", here);
const GALLERY_SOURCE = new URL("../../src/dev/gallery.tsx", here);

export function readBaseline(): ShiftBaseline {
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as ShiftBaseline;
}

/**
 * The gallery registry's ids, read from the SHOTS array in gallery.tsx. Playwright names its
 * tests before any browser starts, so the ids come from the source; the spec's first test
 * checks them against the registry the running gallery publishes.
 */
export function galleryShotIds(): string[] {
  const source = readFileSync(GALLERY_SOURCE, "utf8");
  const start = source.indexOf("export const SHOTS: Shot[] = [");
  const end = source.indexOf("\n];\n", start);
  if (start < 0 || end < 0) throw new Error("gallery.tsx no longer declares `export const SHOTS: Shot[] = [ ... ];`");
  return [...source.slice(start, end).matchAll(/^ {2}\{(?:\n {4}| )id: "([^"]+)",/gm)].map((match) => match[1]);
}
