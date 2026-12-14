import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mediaLabels } from "../src/lib/media-labels";

// Labels that exist only because of the redesign must come from the table, never as raw strings,
// so video and photo cannot drift apart again (#1490, audit class 4).
const TABLE_ONLY = ["basicsSection", "detailsSheet", "saveGroup", "clipGroup", "productionGroup"] as const;

function sourceFiles(dir: string, rel = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const relPath = join(rel, name);
    if (statSync(path).isDirectory()) return name === "dev" ? [] : sourceFiles(path, relPath);
    // Media screens only: other workspaces may say "Save changes" for their own forms.
    return /\.(ts|tsx)$/.test(name) && /media|video|transcript|actiongroup|sheet/i.test(relPath) ? [path] : [];
  });
}

describe("media label table", () => {
  it("has no label equal to the one around it", () => {
    expect(mediaLabels.detailsSheet).not.toBe(mediaLabels.detailsTab);
    expect(mediaLabels.basicsSection).not.toBe(mediaLabels.detailsTab);
  });

  it("is the only source of the redesign's group and section labels", () => {
    const root = join(__dirname, "../src");
    const offenders: string[] = [];
    for (const file of sourceFiles(root)) {
      if (file.endsWith("media-labels.ts")) continue;
      const text = readFileSync(file, "utf8");
      for (const key of TABLE_ONLY) if (text.includes(`"${mediaLabels[key]}"`)) offenders.push(`${file}: ${key}`);
    }
    expect(offenders).toEqual([]);
  });
});
