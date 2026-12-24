import { expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The 404 page showed readers "2026-12-23" under its cards. The machine form of a
// date belongs in the datetime attribute; the text uses formatEditorialDate.
const dist = fileURLToPath(new URL("../dist/", import.meta.url));

it("writes the text of each date for readers", () => {
  const pages = (readdirSync(dist, { recursive: true }) as string[]).filter((path) => path.endsWith(".html"));
  const dates = pages.flatMap((path) =>
    (readFileSync(join(dist, path), "utf8").match(/<time\b[^>]*>[^<]*/g) ?? []).map((tag) => `${path}: ${tag}`),
  );
  expect(dates.length).toBeGreaterThan(0);
  expect(dates.filter((date) => />\s*\d{4}-\d{2}-\d{2}/.test(date))).toEqual([]);
});
