// @vitest-environment node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { DATA_HUB_DATA_FIGURES } from "../../packages/content-core/src/data-hub-data";
import { inventoryDataHubData, readLegacyDataHub } from "../../scripts/inventory-data-hub-data.mjs";

const reader = new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url);
const html = readFileSync(reader, "utf8");
const legacy = readLegacyDataHub(html);
const snapshot = new URL(`../src/data/data-hub-revisions/${legacy.asOf}.json`, import.meta.url);
const json = readFileSync(snapshot, "utf8");
function replaceSource(source: unknown) {
  return html.replace(
    /(<script id="source-data" type="application\/json">)[\s\S]*?(<\/script>)/,
    (_match, open, close) => `${open}${JSON.stringify(source)}${close}`,
  );
}

describe("read-only Data Hub migration inventory", () => {
  it("preserves all 18 specialized payloads and the complete source envelope", () => {
    const inventory = inventoryDataHubData(html, json);
    expect(inventory.legacySource).toEqual(JSON.parse(json));
    expect(inventory.figures.map((figure: { id: string }) => figure.id).sort()).toEqual(
      [...DATA_HUB_DATA_FIGURES].sort(),
    );
    for (const figure of inventory.figures) {
      expect(figure.legacyPayload).toEqual(legacy.metrics.find((metric: { id: string }) => metric.id === figure.id));
      expect(figure.readyForReview).toBe(false);
      expect(figure.metadataToReview).toContain("preliminary_or_final_per_observation");
      expect(figure.metadataToReview).toContain("reuse_display_and_exports_evidence");
      expect(figure.metadataToReview).toContain("independent_validation");
      expect(figure.dependencyCandidateLines.length).toBeGreaterThan(0);
    }
    expect(
      inventory.figures
        .filter((figure: { profile: string }) => figure.profile !== "pending")
        .map((figure: { id: string }) => figure.id),
    ).toEqual(["electricity"]);
    expect(inventory).not.toHaveProperty("approvedBy");
    expect(inventory.state).toBe("inventory_only");
    expect(inventory.sourceKind).toBe("compiled_source");
  });
  it("retains unrecognized specialized fields for explicit migration review", () => {
    const source = structuredClone(legacy);
    source.metrics[0].unmappedFutureField = { nested: [1, 2, 3] };
    const inventory = inventoryDataHubData(replaceSource(source), JSON.stringify(source));
    expect(inventory.figures[0].legacyPayload.unmappedFutureField).toEqual({ nested: [1, 2, 3] });
    expect(inventory.figures[0].readyForReview).toBe(false);
  });
  it("refuses a mismatched dated snapshot", () => {
    const source = structuredClone(legacy);
    source.metrics[0].value += 1;
    expect(() => inventoryDataHubData(html, JSON.stringify(source))).toThrow(/differ/);
  });
  it.each(["missing", "duplicate", "unknown"])("refuses a %s registry member", (kind) => {
    const source = structuredClone(legacy);
    if (kind === "missing") source.metrics.pop();
    if (kind === "duplicate") source.metrics[1] = source.metrics[0];
    if (kind === "unknown") source.metrics[0].id = "new-energy-jobs";
    expect(() => readLegacyDataHub(replaceSource(source))).toThrow(/registry/);
  });
  it("rejects ambiguous source elements and nonfinite legacy numbers", () => {
    expect(() => readLegacyDataHub(`${html}<script id="source-data" type="application/json">{}</script>`)).toThrow(
      /exactly one/,
    );
    const source = structuredClone(legacy);
    source.metrics[0].value = "nonfinite-test-value";
    const nonfinite = replaceSource(source).replace('"nonfinite-test-value"', "1e400");
    expect(() => readLegacyDataHub(nonfinite)).toThrow(/Nonfinite/);
  });
  it("runs the CLI without changing source or historical snapshot bytes", () => {
    const result = spawnSync(
      process.execPath,
      [new URL("../../scripts/inventory-data-hub-data.mjs", import.meta.url).pathname],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(inventoryDataHubData(html, json));
    expect(readFileSync(reader, "utf8")).toBe(html);
    expect(readFileSync(snapshot, "utf8")).toBe(json);
  });
});
