import { expect, it } from "vitest";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";
import { datasetChanges, putBackRelease, type PublicMeasure } from "../src/lib/dataset-changes";

it("names each public field that differs and nothing else", () => {
  const from = datasetRelease();
  expect(datasetChanges(from, { ...datasetRelease(), changeKind: "correction", changeNote: "Note", nextReviewOn: "2030-01-01" })).toEqual([]);
  const to = { ...datasetRelease(), marginOfError: 0.2, breakdowns: [{ title: "Age", rowLabel: "Age group", order: "highest" as const, markValue: true as const, rows: [{ label: "Under 18", value: 2 }] }], points: from.points.slice(1) };
  const changes = datasetChanges(from, to);
  expect(changes.map((change) => change.field)).toEqual(["Value", "Age: column title", "Age: order of the bars", "Age: line on the chart", "Age: Under 18", `Observation ${from.points[0].period}`]);
  expect(changes[0].after).toMatch(/ ± /);
  const percent = { ...datasetRelease(), unit: "percent" as const };
  expect(datasetChanges(percent, { ...percent, marginOfError: 0.2 })[0].after).toMatch(/% ± 0\.2 percentage points$/);
  expect(changes[1].before).toBe("");
  expect(changes[5].after).toBe("");
  expect(datasetChanges(from, { ...datasetRelease(), value: Number.NaN })[0]).toMatchObject({ field: "Value", after: "" });
});

it("takes the permission of an earlier version only with its other source, and drops a next release date before it", () => {
  const latest = { ...datasetRelease(), nextReleaseOn: "2020-01-01", reuse: { ...datasetRelease().reuse, exports: "denied" as const } };
  const earlier = datasetRelease();
  const same = putBackRelease(latest, earlier, "Back.");
  expect(same.reuse.exports).toBe("denied");
  expect(same.nextReleaseOn).toBeUndefined();
  const other = { ...earlier, source: { ...earlier.source, url: "https://example.org/other" } };
  expect(putBackRelease(latest, other, "Back.").reuse).toEqual(earlier.reuse);
});

/** Optional fields too, so a new public field fails the type check here until the release below has it. */
type Every<T> = T extends (infer Item)[] ? Every<Item>[] : T extends object ? { [Key in keyof T]-?: Every<T[Key]> } : NonNullable<T> | Extract<T, null>;

it("names a change of every field that becomes public, and has a first release name them all", () => {
  const period = { start: "2026-09-01", end: "2026-09-30", label: "September 2026" };
  const geography = { level: "state" as const, code: "NJ", label: "New Jersey" };
  const source = { publisher: "Example agency", title: "Monthly release", url: "https://example.org/data", seriesId: "rate" };
  const every: Every<PublicMeasure> = {
    label: "Rate", unit: "percent", value: 4, marginOfError: 0.1, period, geography, adjustment: "seasonally_adjusted", source,
    points: [{ period: "2026-08-31", value: 3, marginOfError: 0.1, missingReason: "" }, { period: "2026-09-30", value: null, marginOfError: 0, missingReason: "Not reported" }],
    breakdowns: [{ title: "County", rowLabel: "County name", order: "highest", markValue: true, rows: [{ label: "Essex", value: 19.4, marginOfError: 0.2 }] }],
    comparators: [{ label: "United States", unit: "percent", value: 5, marginOfError: 0.3, period, geography, adjustment: "seasonally_adjusted", source, comparisonNote: "The nation." }],
    chartText: "The rate is 4%.", methodNote: "A survey.", releasedOn: "2026-10-15", verifiedOn: "2026-10-16", nextReleaseOn: "2026-11-15",
    changeKind: "correction", changeNote: "Essex was wrong.", reuse: { display: "allowed", exports: "allowed", note: "Example agency", license: "CC0" },
  };
  const fields = (value: unknown, path: string[] = []): string[][] =>
    value && typeof value === "object" ? Object.entries(value).flatMap(([key, item]) => fields(item, [...path, key])) : [path];
  const changed = (path: string[]) => {
    const copy = structuredClone(every) as PublicMeasure;
    const holder = path.slice(0, -1).reduce((item, key) => (item as Record<string, unknown>)[key], copy as unknown) as Record<string, unknown>;
    const key = path.at(-1)!;
    const value = holder[key];
    // `order` and `markValue` have one value each, so only their absence is a change.
    holder[key] = value === "highest" || value === true ? undefined : value === "correction" ? "new_release" : typeof value === "string" ? `${value} changed` : Number(value) + 1;
    return copy;
  };
  expect(fields(every).filter((path) => !datasetChanges(every, changed(path)).length).map((path) => path.join("."))).toEqual([
    // An observation has a value or the reason why it is missing.
    "points.0.missingReason", "points.1.marginOfError",
    // The person who approves a second correction writes this note in the same form.
    "changeNote",
  ]);
  expect(datasetChanges(every, { ...every, changeKind: "new_release", changeNote: "" })).toEqual([{ field: "Correction note", before: "Essex was wrong.", after: "" }]);
  const first = datasetChanges(null, every);
  expect(first).toContainEqual({ field: "County: Essex", before: "", after: "19.4% ± 0.2 percentage points" });
  expect(first).toContainEqual({ field: "United States: value", before: "", after: "5% ± 0.3 percentage points" });
});
