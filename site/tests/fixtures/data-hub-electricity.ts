import type { DataHubElectricityInput } from "../../../packages/content-core/src/data-hub-data";
import {
  HUB_ELECTRICITY_SERIES,
  HUB_ELECTRICITY_SOURCE,
  HUB_ELECTRICITY_US_SERIES,
} from "../../../packages/content-core/src/data-hub-electricity";

/** Synthetic source and values. Never a candidate for public publication. */
export function electricityInput(): DataHubElectricityInput {
  return {
    schemaVersion: 1,
    figureId: "electricity",
    baseRevisionId: "legacy-2026-11-09",
    changeKind: "new_release",
    changeNote: "Synthetic monthly review fixture.",
    source: {
      publisher: "Example statistical office",
      title: "Residential price table",
      url: HUB_ELECTRICITY_SOURCE,
      datasetId: "residential-price",
      methodologyId: "revenue-per-kwh-v1",
      releasedOn: "2026-10-20",
      vintage: "2026-10-20 release",
    },
    verifiedOn: "2026-11-09",
    nextReviewOn: "2026-11-24",
    reuse: {
      display: "allowed",
      exports: "allowed",
      evidenceUrl: "https://example.org/reuse",
      note: "Synthetic permission evidence for test only.",
      checkedOn: "2026-11-09",
    },
    methodNote: "Residential revenue divided by kWh sold, same source vintage for all observations.",
    chartText: "Synthetic matched monthly price comparison; not a monthly household bill.",
    payload: {
      kind: "electricity-price",
      unit: "cents_kwh",
      adjustment: "not_seasonally_adjusted",
      sector: "residential",
      currentMonth: "2026-08",
      observations: [
        {
          period: "2025-08",
          geography: { level: "state", code: "NJ" },
          seriesId: HUB_ELECTRICITY_SERIES,
          value: 20,
          status: "final",
        },
        {
          period: "2026-08",
          geography: { level: "state", code: "NJ" },
          seriesId: HUB_ELECTRICITY_SERIES,
          value: 21,
          status: "preliminary",
        },
        {
          period: "2025-08",
          geography: { level: "nation", code: "US" },
          seriesId: HUB_ELECTRICITY_US_SERIES,
          value: 15,
          status: "final",
        },
        {
          period: "2026-08",
          geography: { level: "nation", code: "US" },
          seriesId: HUB_ELECTRICITY_US_SERIES,
          value: 16,
          status: "preliminary",
        },
      ],
    },
  };
}
