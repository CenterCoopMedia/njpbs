#!/usr/bin/env node
/** Read-only inventory. No network, credentials, CMS writes or publication. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const require = createRequire(import.meta.url);
const { DATA_HUB_DATA_FIGURES } = require("../functions/lib/data-hub-data.js");
const sourcePattern = /<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/g;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function checkNumbers(value) {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Nonfinite legacy value.");
  if (value && typeof value === "object") Object.values(value).forEach(checkNumbers);
}

export function readLegacyDataHub(readerHtml) {
  const matches = [...readerHtml.matchAll(sourcePattern)];
  if (matches.length !== 1) throw new Error("Expected exactly one compiled Data Hub source payload.");
  const source = JSON.parse(matches[0][1]);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(source.asOf) ||
    !Number.isFinite(Date.parse(`${source.asOf}T00:00:00Z`)) ||
    new Date(`${source.asOf}T00:00:00Z`).toISOString().slice(0, 10) !== source.asOf
  ) {
    throw new Error("Expected a real dated source snapshot.");
  }
  const ids = source.metrics?.map((metric) => metric.id);
  if (
    !Array.isArray(ids) ||
    ids.length !== DATA_HUB_DATA_FIGURES.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !DATA_HUB_DATA_FIGURES.includes(id))
  ) {
    throw new Error("Expected the complete, unique existing figure registry.");
  }
  checkNumbers(source);
  return source;
}

/** Preserve heterogeneous payloads for audit, never coerce them into review inputs.
 * Dependency locations are candidates for manual review, not a complete static
 * analysis of the renderer. Even the electricity profile needs a reviewed adapter.
 */
export function inventoryDataHubData(readerHtml, snapshotJson) {
  const source = readLegacyDataHub(readerHtml);
  const snapshot = JSON.parse(snapshotJson);
  if (!isDeepStrictEqual(source, snapshot)) throw new Error("Compiled reader and dated snapshot differ.");
  const outsideSource = readerHtml.replace(sourcePattern, (match) => match.replace(/[^\n]/g, " "));
  const lines = outsideSource.split("\n");
  return {
    schemaVersion: 1,
    state: "inventory_only",
    sourceKind: "compiled_source",
    asOf: source.asOf,
    readerSha256: sha256(readerHtml),
    snapshotSha256: sha256(snapshotJson),
    reviewRequired: [
      "Check every data-bearing reader literal, no-script table, accessible description, caption and export.",
      "Source terms and existing verified labels are legacy claims, not independent validation or approval.",
      "Review the complete source envelope, release calendar and geographic datasets before migration.",
      "This inventory does not inspect CMS bindings, approved dataset releases or production output.",
    ],
    // Retain the whole envelope as well as each specialized figure. No data loss.
    legacySource: source,
    figures: source.metrics.map((metric) => ({
      id: metric.id,
      legacyPayload: structuredClone(metric),
      profile: metric.id === "electricity" ? "electricity-price" : "pending",
      readyForReview: false,
      metadataToReview: [
        "typed_periods",
        "geographic_identifiers",
        "series_and_methodology_identifiers",
        "source_vintage",
        "preliminary_or_final_per_observation",
        "reuse_display_and_exports_evidence",
        "independent_validation",
        "editorial_approval",
        "owner_and_next_review",
      ],
      dependencyCandidateLines: lines.flatMap((line, index) => (line.includes(metric.id) ? [index + 1] : [])),
    })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2)
    throw new Error("This read-only inventory takes no arguments. Run functions:build first.");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const html = readFileSync(resolve(root, "site/src/data/njpbs-data-hub-v16.html"), "utf8");
  const { asOf } = readLegacyDataHub(html);
  const snapshot = readFileSync(resolve(root, `site/src/data/data-hub-revisions/${asOf}.json`), "utf8");
  process.stdout.write(`${JSON.stringify(inventoryDataHubData(html, snapshot), null, 2)}\n`);
}
