import { expect, it } from "vitest";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";
import { datasetChanges, putBackRelease } from "../src/lib/dataset-changes";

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
