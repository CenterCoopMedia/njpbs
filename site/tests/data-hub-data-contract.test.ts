// @vitest-environment node
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DATA_HUB_DATA_FIGURES, parseDataHubElectricityInput } from "../../packages/content-core/src/data-hub-data";
import {
  applyHubElectricity,
  hubElectricityProblem,
  readHubElectricity,
} from "../../packages/content-core/src/data-hub-electricity";
import { electricityInput } from "./fixtures/data-hub-electricity";
import { electricityProjection } from "./fixtures/hub-electricity";

const server = createRequire(import.meta.url)("../../functions/lib/data-hub-data.js");
const parsers = [parseDataHubElectricityInput, server.parseDataHubElectricityInput] as const;
type MutableInput = Record<string, unknown> & {
  source: Record<string, unknown>;
  reuse: Record<string, unknown>;
  payload: Record<string, unknown> & {
    observations: (Record<string, unknown> & { geography: Record<string, unknown> })[];
  };
};
type Mutation = (value: MutableInput) => void;
const invalid: [string, Mutation][] = [
  [
    "forged approval",
    (v) => {
      v.approvedBy = "editor@example.org";
    },
  ],
  [
    "forged digest",
    (v) => {
      v.digest = "f".repeat(64);
    },
  ],
  [
    "forged publication state",
    (v) => {
      v.published = true;
    },
  ],
  [
    "unsupported schema",
    (v) => {
      v.schemaVersion = 2;
    },
  ],
  [
    "unimplemented payload",
    (v) => {
      v.figureId = "snap";
    },
  ],
  [
    "unknown figure",
    (v) => {
      v.figureId = "new-energy-jobs";
    },
  ],
  [
    "missing field",
    (v) => {
      delete v.nextReviewOn;
    },
  ],
  [
    "invalid base revision",
    (v) => {
      v.baseRevisionId = "../main";
    },
  ],
  [
    "blank explanation",
    (v) => {
      v.changeNote = " ";
    },
  ],
  [
    "missing source publisher",
    (v) => {
      delete v.source.publisher;
    },
  ],
  [
    "missing source vintage",
    (v) => {
      v.source.vintage = "";
    },
  ],
  [
    "missing methodology",
    (v) => {
      v.source.methodologyId = "";
    },
  ],
  [
    "script URL",
    (v) => {
      v.source.url = "javascript:alert(1)";
    },
  ],
  [
    "HTTP URL",
    (v) => {
      v.source.url = "http://example.org/table";
    },
  ],
  [
    "unrelated source",
    (v) => {
      v.source.url = "https://example.org/table";
    },
  ],
  [
    "credential URL",
    (v) => {
      v.source.url = "https://user:synthetic@example.org/table";
    },
  ],
  [
    "URL whitespace",
    (v) => {
      v.source.url = "https://example.org/a b";
    },
  ],
  [
    "URL backslash",
    (v) => {
      v.source.url = "https://example.org/\\table";
    },
  ],
  [
    "impossible release date",
    (v) => {
      v.source.releasedOn = "2026-02-30";
    },
  ],
  [
    "release before observation month ends",
    (v) => {
      v.source.releasedOn = "2026-08-02";
    },
  ],
  [
    "verification before release",
    (v) => {
      v.verifiedOn = "2026-10-01";
    },
  ],
  [
    "review before verification",
    (v) => {
      v.nextReviewOn = "2026-10-21";
    },
  ],
  [
    "reuse checked after verification",
    (v) => {
      v.reuse.checkedOn = "2026-11-10";
    },
  ],
  [
    "missing reuse evidence",
    (v) => {
      v.reuse.evidenceUrl = "";
    },
  ],
  [
    "unknown reuse field",
    (v) => {
      v.reuse.approved = true;
    },
  ],
  [
    "HTML note",
    (v) => {
      v.methodNote = "<img src=x onerror=alert(1)>";
    },
  ],
  [
    "oversized chart text",
    (v) => {
      v.chartText = "x".repeat(2001);
    },
  ],
  [
    "control character",
    (v) => {
      v.chartText = "Example\u0000text";
    },
  ],
  [
    "unknown payload field",
    (v) => {
      v.payload.comparisonNote = "Override mismatch";
    },
  ],
  [
    "incompatible unit",
    (v) => {
      v.payload.unit = "usd_month";
    },
  ],
  [
    "incompatible adjustment",
    (v) => {
      v.payload.adjustment = "seasonally_adjusted";
    },
  ],
  [
    "incompatible sector",
    (v) => {
      v.payload.sector = "commercial";
    },
  ],
  [
    "invalid month",
    (v) => {
      v.payload.currentMonth = "2026-13";
    },
  ],
  [
    "missing geography",
    (v) => {
      Reflect.deleteProperty(v.payload.observations[0], "geography");
    },
  ],
  [
    "wrong geography level",
    (v) => {
      v.payload.observations[0].geography.level = "nation";
    },
  ],
  [
    "different geography",
    (v) => {
      v.payload.observations[0].geography.code = "NY";
    },
  ],
  [
    "unmatched comparison month",
    (v) => {
      v.payload.observations[0].period = "2025-07";
    },
  ],
  [
    "mixed monthly and annual series",
    (v) => {
      v.payload.observations[0].period = "2025";
    },
  ],
  [
    "different historical series",
    (v) => {
      v.payload.observations[0].seriesId = "commercial-nj";
    },
  ],
  [
    "same series ID for two geographies",
    (v) => {
      v.payload.observations.forEach((r) => {
        r.seriesId = "one-series";
      });
    },
  ],
  [
    "observation source override",
    (v) => {
      v.payload.observations[0].vintage = "different release";
    },
  ],
  [
    "duplicate observation",
    (v) => {
      v.payload.observations[0] = structuredClone(v.payload.observations[1]);
    },
  ],
  [
    "missing national comparison",
    (v) => {
      v.payload.observations.pop();
    },
  ],
  [
    "missing preliminary/final status",
    (v) => {
      delete v.payload.observations[0].status;
    },
  ],
  [
    "legacy verified status",
    (v) => {
      v.payload.observations[0].status = "verified";
    },
  ],
  [
    "nonfinite price",
    (v) => {
      v.payload.observations[0].value = Infinity;
    },
  ],
  [
    "NaN price",
    (v) => {
      v.payload.observations[0].value = NaN;
    },
  ],
  [
    "string price",
    (v) => {
      v.payload.observations[0].value = "20";
    },
  ],
  [
    "negative price",
    (v) => {
      v.payload.observations[0].value = -1;
    },
  ],
  [
    "zero price unsupported by the existing renderer",
    (v) => {
      v.payload.observations[0].value = 0;
    },
  ],
  [
    "unbounded price",
    (v) => {
      v.payload.observations[0].value = 1e15;
    },
  ],
];

describe("Data Hub private electricity review input", () => {
  it("accepts a complete synthetic release without assigning trusted state", () => {
    const input = electricityInput();
    for (const parse of parsers) {
      const parsed = parse(input, { requireClearedReuse: true });
      expect(parsed).toEqual(input);
      expect(parsed).not.toBe(input);
      parsed.payload.observations[0].value = 100;
      expect(input.payload.observations[0].value).toBe(20);
      expect(parsed).not.toHaveProperty("approvedBy");
    }
    expect(server.DATA_HUB_DATA_FIGURES).toEqual(DATA_HUB_DATA_FIGURES);
    expect(DATA_HUB_DATA_FIGURES).toHaveLength(18);
  });
  it.each(invalid)("rejects %s in both form and Functions contracts", (_name, mutate) => {
    const input = electricityInput();
    mutate(input as unknown as MutableInput);
    const messages = parsers.map((parse) => {
      try {
        parse(input, { requireClearedReuse: true });
      } catch (error) {
        return (error as Error).message;
      }
      return null;
    });
    expect(messages[0]).not.toBeNull();
    expect(messages[1]).toBe(messages[0]);
  });
  it.each(["unknown", "denied"] as const)("retains %s reuse as input but refuses the review gate", (decision) => {
    for (const field of ["display", "exports"] as const) {
      const input = electricityInput();
      input.reuse[field] = decision;
      for (const parse of parsers) {
        expect(parse(input).reuse[field]).toBe(decision);
        expect(() => parse(input, { requireClearedReuse: true })).toThrow(/Reuse must be cleared/);
      }
    }
  });
  it("permits initial migration and corrections, with all metadata still required", () => {
    const input = electricityInput();
    input.baseRevisionId = null;
    input.changeKind = "correction";
    for (const parse of parsers) expect(parse(input)).toEqual(input);
  });
  it("accepts matched observations from the existing dataset path without changing its public projection", () => {
    const projection = electricityProjection();
    const release = projection.release;
    const input = electricityInput();
    input.source = {
      ...input.source,
      ...release.source,
      releasedOn: release.releasedOn,
      vintage: `${release.releasedOn} synthetic release`,
    };
    // Source series IDs belong to individual observations, not the shared source.
    Reflect.deleteProperty(input.source, "seriesId");
    input.verifiedOn = release.verifiedOn;
    input.nextReviewOn = "2027-05-24";
    input.reuse.checkedOn = release.verifiedOn;
    input.payload.currentMonth = release.period.start.slice(0, 7);
    input.payload.observations = [
      ...release.points.map((point) => ({
        period: point.period.slice(0, 7),
        value: point.value!,
        geography: { level: "state" as const, code: "NJ" as const },
        seriesId: release.source.seriesId!,
        status: "final" as const,
      })),
      ...release.comparators.map((row) => ({
        period: row.period.start.slice(0, 7),
        value: row.value,
        geography: { level: "nation" as const, code: "US" as const },
        seriesId: row.source.seriesId!,
        status: "preliminary" as const,
      })),
    ];
    for (const parse of parsers) expect(parse(input, { requireClearedReuse: true })).toEqual(input);
    expect(hubElectricityProblem(release)).toBeNull();
    const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
    const metric = readHubElectricity(applyHubElectricity(reader, projection))!;
    for (const row of input.payload.observations) {
      const pair = metric.electricityComparison.find((pair) => pair.year === Number(row.period.slice(0, 4)))!;
      expect(row.geography.code === "NJ" ? pair.nj : pair.us).toBe(row.value);
    }
  });
});
