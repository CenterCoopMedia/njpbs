import { describe, expect, it } from "vitest";
import { emptyDatasetRelease, datasetRightsReminder, validateDatasetRelease } from "../packages/content-core/src/datasets";
import { datasetRelease } from "./fixtures/dataset-release";
import { can } from "../packages/content-core/src/rbac";

describe("dataset release trust boundary", () => {
  it("requires a global approval grant and keeps the Editor access level draft-only", () => {
    for (const tier of ["viewer", "contributor", "editor"] as const) expect(can({ id: "staff", grants: [{ role: "editor", tier }] }, "datasets.approve", {})).toBe(false);
    for (const tier of ["publisher", "admin", "owner"] as const) expect(can({ id: "staff", grants: [{ role: "editor", tier }] }, "datasets.approve", {})).toBe(true);
    expect(can({ id: "staff", grants: [{ role: "editor", sections: ["news"] }] }, "datasets.approve", { section: "news" })).toBe(false);
    expect(can({ id: "staff", grants: [{ role: "editor" }] }, "datasets.approve", {})).toBe(true);
  });
  it("takes a next release date after the release, or an empty one", () => {
    for (const nextReleaseOn of ["2027-01-20", ""])
      expect(() => validateDatasetRelease({ ...datasetRelease(), nextReleaseOn }, { complete: true })).not.toThrow();
  });
  const split = (rows: unknown, title: unknown = "By industry") => ({ ...datasetRelease(), breakdowns: [{ title, rows }] });
  const lists = (...titles: string[]) => ({ ...datasetRelease(), breakdowns: titles.map((title) => ({ title, rows: [{ label: "Construction", value: 1 }] })) });
  it("takes up to 4 lists of 24 categories that need not add up to the value", () => {
    for (const count of [1, 24])
      expect(() => validateDatasetRelease(split(Array.from({ length: count }, (_, index) => ({ label: `Industry ${index}`, value: 50 }))), { complete: true })).not.toThrow();
    const jobs = { ...split([{ label: "Construction", value: -400 }, { label: "Government", value: 0 }]), unit: "jobs", value: -2700 };
    expect(() => validateDatasetRelease(jobs, { complete: true })).not.toThrow();
    // Two lists can use the same category.
    expect(() => validateDatasetRelease(lists("One", "Two", "Three", "Four"), { complete: true })).not.toThrow();
    expect(() => validateDatasetRelease(lists("", ""))).not.toThrow();
    // A draft can hold a category before staff name it.
    expect(() => validateDatasetRelease(split([{ label: "", value: 0 }, { label: "", value: 0 }], ""))).not.toThrow();
  });
  it.each([
    ["no categories", split([]), "breakdowns.0: "],
    ["more than 24 categories", split(Array.from({ length: 25 }, (_, index) => ({ label: `Industry ${index}`, value: 1 }))), "breakdowns.0: "],
    ["categories that are not a list", split({ length: 1 }), "breakdowns.0: "],
    ["no title", split([{ label: "Construction", value: 1 }], " "), "breakdowns.0.title: "],
    ["a title over 300 characters", split([{ label: "Construction", value: 1 }], "x".repeat(301)), "breakdowns.0.title: "],
    ["a category without a name", split([{ label: "", value: 1 }]), "breakdowns.0.rows.0.label: "],
    ["a name over 160 characters", split([{ label: "x".repeat(161), value: 1 }]), "breakdowns.0.rows.0.label: "],
    ["the same category twice", split([{ label: "Construction", value: 1 }, { label: "Construction ", value: 2 }]), "breakdowns.0.rows.1.label: "],
    ["a value outside the unit", split([{ label: "Construction", value: -1 }]), "breakdowns.0.rows.0.value: "],
    ["a value that is not a number", split([{ label: "Construction", value: null }]), "breakdowns.0.rows.0.value: "],
    ["an extra field on a category", split([{ label: "Construction", value: 1, unit: "jobs" }]), "breakdowns.0.rows.0.unit: Unknown field."],
    ["an empty column title", { ...datasetRelease(), breakdowns: [{ title: "By county", rowLabel: "", rows: [{ label: "Essex", value: 1 }] }] }, "breakdowns.0.rowLabel: "],
    ["an unknown order", { ...datasetRelease(), breakdowns: [{ title: "By county", order: "lowest", rows: [{ label: "Essex", value: 1 }] }] }, "breakdowns.0.order: "],
    ["a line that is not switched on", { ...datasetRelease(), breakdowns: [{ title: "By county", markValue: false, rows: [{ label: "Essex", value: 1 }] }] }, "breakdowns.0.markValue: "],
    ["an empty list of lists", lists(), "breakdowns: "],
    ["more than 4 lists", lists("1", "2", "3", "4", "5"), "breakdowns: "],
    ["one list outside a list", { ...datasetRelease(), breakdowns: { title: "By industry", rows: [] } }, "breakdowns: "],
    ["two lists with one title", lists("By industry", "By industry "), "breakdowns.1.title: "],
    ["an unknown field on the release", { ...datasetRelease(), categories: [] }, "release.categories: Unknown field."],
  ])("refuses %s and names the field", (_name, release, message) => {
    expect(() => validateDatasetRelease(release, { complete: true })).toThrow(message);
  });
  // A margin beside one kind of value: the headline, an observation, a category or a comparison.
  const comparator = (marginOfError: unknown) => ({ label: "Last year", unit: datasetRelease().unit, value: 4, marginOfError, period: datasetRelease().period,
    geography: datasetRelease().geography, adjustment: datasetRelease().adjustment, source: datasetRelease().source, comparisonNote: "" });
  const margins: [string, (margin: unknown) => object][] = [
    ["marginOfError", (marginOfError) => ({ marginOfError })],
    ["points.0.marginOfError", (marginOfError) => ({ points: [{ period: "2026-09-30", value: 4, marginOfError }] })],
    ["breakdowns.0.rows.0.marginOfError", (marginOfError) => ({ breakdowns: [{ title: "By industry", rows: [{ label: "Construction", value: 1, marginOfError }] }] })],
    ["comparators.0.marginOfError", (marginOfError) => ({ comparators: [comparator(marginOfError)] })],
  ];
  it.each(margins)("takes %s of 0 or more and refuses any other", (path, change) => {
    const check = (margin: unknown) => () => validateDatasetRelease({ ...datasetRelease(), ...change(margin) }, { complete: true });
    for (const margin of [0, 0.3, 100, undefined]) expect(check(margin)).not.toThrow();
    for (const margin of [-0.1, 101, "0.3", null, Infinity]) expect(check(margin)).toThrow(`${path}: `);
  });
  it("takes a margin of error larger than its value", () => {
    expect(() => validateDatasetRelease({ ...datasetRelease(), unit: "jobs", value: -2700, marginOfError: 5000 }, { complete: true })).not.toThrow();
  });
  it("refuses a margin of error on a missing observation", () => {
    const points = [{ period: "2026-09-01", value: null, missingReason: "Late", marginOfError: 0.1 }];
    expect(() => validateDatasetRelease({ ...datasetRelease(), points })).toThrow("points.0: A missing observation has no margin of error.");
  });
  it("keeps incomplete drafts separate from approved data", () => {
    expect(() => validateDatasetRelease(emptyDatasetRelease())).not.toThrow();
    expect(() => validateDatasetRelease(emptyDatasetRelease(), { complete: true })).toThrow();
  });
  it("keeps an empty number in a draft and refuses it at approval, and takes a typed 0", () => {
    const release = { ...datasetRelease(), breakdowns: [{ title: "By industry", rows: [{ label: "Construction", value: 1 }] }],
      comparators: [{ ...comparator(undefined), marginOfError: undefined }] };
    delete release.comparators[0].marginOfError;
    expect(() => validateDatasetRelease(release, { complete: true })).not.toThrow();
    const empty: [string, object][] = [
      ["value", { value: NaN }],
      ["breakdowns.0.rows.0.value", { breakdowns: [{ title: "By industry", rows: [{ label: "Construction", value: NaN }] }] }],
      ["comparators.0.value", { comparators: [{ ...release.comparators[0], value: NaN }] }],
    ];
    for (const [path, change] of empty) {
      const draft = { ...release, ...change };
      // The browser sends an empty number as null.
      for (const sent of [draft, JSON.parse(JSON.stringify(draft))]) {
        expect(() => validateDatasetRelease(sent)).not.toThrow();
        expect(() => validateDatasetRelease(sent, { complete: true })).toThrow(`${path}: Enter a number.`);
      }
    }
    expect(() => validateDatasetRelease({ ...release, value: 0 }, { complete: true })).not.toThrow();
    // An observation without a number would be stored as missing, so a draft refuses it too.
    expect(() => validateDatasetRelease({ ...release, points: [{ period: "2026-09-30", value: NaN }] })).toThrow("points.0.value: Enter a number.");
    expect(() => validateDatasetRelease(datasetRelease(), { complete: true })).not.toThrow();
  });
  it.each([
    ["forged approval", release => { release.approvedBy = "client"; }],
    ["forged revision", release => { release.revision = 40; }],
    ["next release on the release day", release => { release.nextReleaseOn = release.releasedOn; }],
    ["impossible next release date", release => { release.nextReleaseOn = "2027-02-30"; }],
    ["impossible date", release => { release.period.end = "2026-02-30"; }],
    ["reversed period", release => { release.period.start = "2026-10-01"; }],
    ["unbounded percentage", release => { release.value = 101; }],
    ["nonfinite number", release => { release.points[0].value = Infinity; }],
    ["unexplained gap", release => { delete release.points[1].missingReason; }],
    ["duplicate period", release => { release.points[1].period = release.points[0].period; }],
    ["too many observations", release => { release.points = Array.from({ length: 241 }, () => release.points[0]); }],
    ["script URL", release => { release.source.url = "javascript:alert(1)"; }],
    ["credential URL", release => { release.source.url = "https://user:synthetic@example.test/data"; }],
    ["display rights that a person set to denied", release => { release.reuse.display = "denied"; }],
    ["an unknown rights value", release => { release.reuse.display = "maybe"; }],
    ["license over 300 characters", release => { release.reuse.license = "x".repeat(301); }],
    ["license that is not text", release => { release.reuse.license = 1; }],
    ["unexplained correction", release => { release.changeKind = "correction"; }],
    ["missing chart text", release => { release.chartText = ""; }],
    ["unrecognized geography", release => { release.geography.level = "unknown"; }],
  ] as const)("refuses %s", (_name, change) => {
    const release: any = datasetRelease();
    change(release);
    expect(() => validateDatasetRelease(release, { complete: true })).toThrow();
  });
  it("accepts open rights details and names them in the reminder", () => {
    const release = datasetRelease();
    release.reuse = { ...release.reuse, display: "unknown", evidence: "" };
    expect(() => validateDatasetRelease(release, { complete: true })).not.toThrow();
    expect(datasetRightsReminder(release.reuse)).toBe("Not filled in yet: display rights and the permission evidence. You can add this at any time.");
    expect(datasetRightsReminder({ display: "allowed", exports: "denied", evidence: " " })).toMatch(/the permission evidence/);
    expect(datasetRightsReminder({ display: "allowed", exports: "denied", evidence: "Letter on file" })).toBeNull();
    expect(datasetRightsReminder({ display: "denied", exports: "allowed", evidence: "" })).toBeNull();
    // A release without public downloads needs no license.
    expect(datasetRightsReminder({ display: "allowed", exports: "allowed", evidence: "Letter on file", license: " " }))
      .toBe("Not filled in yet: the public download license. You can add this at any time.");
    expect(datasetRightsReminder(emptyDatasetRelease().reuse))
      .toBe("Not filled in yet: display rights, export rights, the permission evidence and the public download license. You can add this at any time.");
    expect(datasetRightsReminder({ display: "allowed", exports: "allowed", evidence: "Letter on file", license: "CC BY 4.0" })).toBeNull();
  });
  it("keeps the license optional", () => {
    const release = datasetRelease();
    expect(() => validateDatasetRelease(release, { complete: true })).not.toThrow();
    expect(() => validateDatasetRelease({ ...release, reuse: { ...release.reuse, license: "CC BY 4.0" } }, { complete: true })).not.toThrow();
  });
  it("requires compatible units and reviewed differences in comparison context", () => {
    const release = datasetRelease();
    const comparison = { label: "National rate", value: 4, unit: "percent", period: release.period,
      geography: { level: "nation", code: "US", label: "United States" }, adjustment: release.adjustment,
      source: release.source, comparisonNote: "" };
    release.comparators.push(comparison);
    expect(() => validateDatasetRelease(release, { complete: true })).toThrow(/comparisonNote/);
    comparison.comparisonNote = "This compares New Jersey with the national population in the same period.";
    expect(() => validateDatasetRelease(release, { complete: true })).not.toThrow();
    comparison.unit = "people";
    expect(() => validateDatasetRelease(release, { complete: true })).toThrow(/same unit/);
  });
  it("allows negative percentage changes and refuses release-sized text abuse", () => {
    const release = datasetRelease();
    release.unit = "percent_change"; release.value = -12;
    expect(() => validateDatasetRelease(release, { complete: true })).not.toThrow();
    release.points = Array.from({ length: 240 }, (_, index) => ({ period: "2026-01-01", value: null, missingReason: "x".repeat(1000) }));
    expect(() => validateDatasetRelease(release)).toThrow(/200 KiB/);
  });
});
