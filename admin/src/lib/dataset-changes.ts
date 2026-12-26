import { formatDatasetMargin, formatDatasetValue } from "../../../packages/content-core/src/data-figure-render";
import {
  isTableRelease,
  type AnyDatasetRelease,
  type DatasetPoint,
  type DatasetRelease,
  type DatasetTableRelease,
  type DatasetUnit,
} from "../../../packages/content-core/src/datasets";

export interface DatasetChange {
  field: string;
  /** Empty when the version has no such value. */
  before: string;
  after: string;
}

/**
 * The correction that makes the latest release show an earlier version. Everything that readers see comes from the
 * earlier version. The next dates are plans, not data, so they stay. Permission belongs to the source, so what staff
 * recorded last for the same source stays too: an earlier version must not open a file that was closed after it.
 */
export function putBackRelease<Release extends AnyDatasetRelease>(
  latest: Pick<AnyDatasetRelease, "nextReviewOn" | "nextReleaseOn" | "source" | "reuse">,
  earlier: Release,
  changeNote: string,
): Release {
  const { nextReviewOn, nextReleaseOn } = latest;
  return {
    ...earlier,
    nextReviewOn,
    nextReleaseOn: nextReleaseOn && nextReleaseOn > earlier.releasedOn ? nextReleaseOn : undefined,
    reuse: latest.source.url === earlier.source.url ? latest.reuse : earlier.reuse,
    changeKind: "correction",
    changeNote,
  };
}

export function measured(value: number | null, unit: DatasetUnit, margin?: number): string {
  // A draft can hold an empty number.
  if (value === null || Number.isNaN(value)) return "";
  return formatDatasetValue(value, unit) + (margin === undefined ? "" : ` ± ${formatDatasetMargin(margin, unit)}`);
}

export function observed(point: DatasetPoint, unit: DatasetUnit): string {
  return point.value === null
    ? `Missing: ${point.missingReason ?? ""}`
    : measured(point.value, unit, point.marginOfError);
}

/** The public fields of a measure. A stored release fits too, and the comparison leaves out its private fields. */
export type PublicMeasure = Omit<DatasetRelease, "nextReviewOn" | "reuse"> & {
  reuse: Omit<DatasetRelease["reuse"], "evidence">;
};

/** The fields of a measure alone. A table lists its own fields, and its rows are compared by code (`tableNumberChanges`). */
function addMeasure(
  release: PublicMeasure,
  add: (name: string, text: string | undefined) => void,
  addPeriod: (prefix: string, value: DatasetRelease["period"]) => void,
  addSource: (prefix: string, value: DatasetRelease["source"]) => void,
) {
  const { unit } = release;
  for (const point of release.points) add(`Observation ${point.period}`, observed(point, unit));
  for (const list of release.breakdowns ?? []) {
    add(`${list.title}: column title`, list.rowLabel);
    add(`${list.title}: order of the bars`, list.order && "highest value first");
    add(`${list.title}: line on the chart`, list.markValue && "value of this release");
    for (const row of list.rows) add(`${list.title}: ${row.label}`, measured(row.value, unit, row.marginOfError));
  }
  for (const item of release.comparators) {
    const prefix = `${item.label}: `;
    add(`${prefix}value`, measured(item.value, item.unit, item.marginOfError));
    add(`${prefix}unit`, item.unit.replaceAll("_", " "));
    addPeriod(prefix, item.period);
    add(`${prefix}place`, `${item.geography.label} (${item.geography.level} ${item.geography.code})`);
    add(`${prefix}adjustment`, item.adjustment.replaceAll("_", " "));
    addSource(prefix, item.source);
    add(`${prefix}note`, item.comparisonNote);
  }
  add("Chart text", release.chartText);
}
function addTable(release: DatasetTableRelease, add: (name: string, text: string | undefined) => void) {
  add("Row title", release.rowLabel);
  add("Group title", release.groupLabel);
  add("Name of the total", release.total?.name);
  release.columns.forEach((column, index) => {
    add(`Column ${index + 1}`, `${column.label} (${column.unit.replaceAll("_", " ")})`);
    if (release.total) add(`Total, ${column.label}`, measured(release.total.values[index], column.unit));
    for (const group of release.groups ?? [])
      add(`${group.name}, ${column.label}`, measured(group.values[index], column.unit));
  });
}

/** Every public or permission field as a name and a text, in the order of the form. Names are unique. */
function shownFields(release: PublicMeasure | DatasetTableRelease): Map<string, string> {
  const { period, geography, source, reuse } = release;
  const rows = new Map<string, string>();
  const add = (name: string, text: string | undefined) => {
    let key = name;
    for (let copy = 2; rows.has(key); copy += 1) key = `${name} (${copy})`;
    rows.set(key, text?.trim() ?? "");
  };
  const addPeriod = (prefix: string, value: DatasetRelease["period"]) => {
    add(`${prefix}period`, value.label);
    add(`${prefix}period dates`, [value.start, value.end].filter(Boolean).join(" to "));
  };
  const addSource = (prefix: string, value: DatasetRelease["source"]) => {
    add(`${prefix}source`, [value.publisher, value.title].filter(Boolean).join(", "));
    add(`${prefix}source address`, value.url);
    add(`${prefix}source series`, value.seriesId);
  };
  if (isTableRelease(release)) add("Table title", release.label);
  else {
    add("Measure label", release.label);
    add("Value", measured(release.value, release.unit, release.marginOfError));
    add("Unit", release.unit.replaceAll("_", " "));
    add("Adjustment", release.adjustment.replaceAll("_", " "));
  }
  addPeriod("Reporting ", period);
  add("Place", geography.label);
  add("Place code", `${geography.level} ${geography.code}`);
  addSource("Data ", source);
  add("Released on", release.releasedOn);
  add("Verified on", release.verifiedOn);
  add("Next release date", release.nextReleaseOn);
  if (isTableRelease(release)) addTable(release, add);
  else addMeasure(release, add, addPeriod, addSource);
  add("Method note", release.methodNote);
  add("Display rights", reuse.display);
  add("Export rights", reuse.exports);
  add("Public credit or reuse note", reuse.note);
  add("Public download license", reuse.license);
  return rows;
}

/**
 * What readers would see change between two versions of one release, in the order of the form. Without an earlier
 * version, that is every public field.
 */
export function datasetChanges(
  from: PublicMeasure | DatasetTableRelease | null,
  to: PublicMeasure | DatasetTableRelease,
): DatasetChange[] {
  const before = from ? shownFields(from) : new Map<string, string>();
  // A new release takes this public note off the page. The person who corrects a release again writes the next note.
  if (from?.changeKind === "correction" && to.changeKind === "new_release")
    before.set("Correction note", from.changeNote);
  const after = shownFields(to);
  if (!from && to.changeKind === "correction" && to.changeNote.trim()) after.set("Correction note", to.changeNote);
  return [...new Set([...after.keys(), ...before.keys()])]
    .map((field) => ({ field, before: before.get(field) ?? "", after: after.get(field) ?? "" }))
    .filter((change) => change.before !== change.after);
}
