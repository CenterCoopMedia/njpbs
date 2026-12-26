import { beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import type { DataFigureData } from "../../packages/content-core/src/data-figure";
import {
  createDatasetFigureResolver,
  isDatasetFigures,
  renderDatasetFigure,
  type DatasetFigures,
} from "../../packages/content-core/src/dataset-figures";
import {
  publicTableRelease,
  tableRowSlug,
  type DatasetTableRelease,
  type PublicTableRelease,
} from "../../packages/content-core/src/datasets";
import { renderBlock } from "../../packages/content-core/src/content-render";
import { exactRow } from "../../packages/content-core/src/lookup-search";
import { installTableLookupControls } from "../../packages/content-core/src/table-lookup-controls";
import { shortTableValue } from "../../packages/content-core/src/table-lookup-value";
import { datasetTable } from "../../tests/fixtures/dataset-table.js";

const require = createRequire(import.meta.url);
const compatibility = require("../../functions/lib/data-figure-compatibility.js");
const dependencies = require("../../functions/lib/dataset-dependencies.js");

const datasetId = "tax-by-town";
const data: DataFigureData = { datasetId, version: { mode: "latestApproved" }, display: "expanded" };
const release = () => datasetTable() as DatasetTableRelease;
function projection(change: Partial<DatasetTableRelease> = {}): PublicTableRelease {
  return publicTableRelease({
    datasetId,
    releaseId: "year-2025",
    revision: 1,
    digest: "a".repeat(64),
    approvedAt: "2026-02-03T14:00:00.000Z",
    release: { ...release(), ...change },
  });
}
function figures(table = projection()): DatasetFigures {
  const { releaseId, revision, digest } = table;
  return { figures: [{ blockId: "tax", datasetId, releaseId, revision, digest }], releases: [table] };
}
const draw = (table = projection(), options?: DataFigureData["options"]) =>
  renderDatasetFigure("tax", options ? { ...data, options } : data, table);

const text = (selector: string) =>
  Array.from(document.querySelectorAll(selector), (element) => element.textContent?.trim());
const card = () =>
  Array.from(document.querySelectorAll<HTMLTableRowElement>(".table-lookup__card tr"), (row) =>
    Array.from(row.cells, (cell) => cell.textContent),
  );
const caption = () => document.querySelector(".table-lookup__card caption")!.textContent;
const status = () => document.querySelector(".lookup-search p")!.textContent;
const field = () => document.querySelector<HTMLInputElement>(".lookup-search input")!;
function find(query: string) {
  field().value = query;
  document.querySelector<HTMLButtonElement>(".lookup-search button")!.click();
}

describe("a table dataset as a figure", () => {
  it("has every number in a closed list, under the figures of its county", () => {
    document.body.innerHTML = draw();
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
    expect(text(".table-lookup__list summary, summary")[0]).toBe("Full list by county (3)");
    expect(text(".table-lookup__list tr").slice(1)).toEqual([
      "New Jersey$10,569.58$405,153",
      "Atlantic County$5,500$180,000",
      "Absecon City$6,047.98$171,986",
      "Washington Township$5,000Not given",
      "Warren County$9,000$260,000",
      "Washington Township$10,168.73$247,444",
    ]);
    // Every reader gets the same page: the card starts with the state only.
    expect(caption()).toBe("Your town beside New Jersey");
    expect(card()).toEqual([
      ["", "Town", "County", "New Jersey"],
      ["Average tax", "–", "–", "$10,570"],
      ["Average value", "–", "–", "$405,153"],
    ]);
    expect(text(".cms-data-figure__source")).toEqual(["Source: Example agency, Synthetic tax table"]);
  });

  it("follows the choices of the block and links the files of the revision", () => {
    const reuse = { ...release().reuse, exports: "allowed", license: "Public domain" } as const;
    document.body.innerHTML = draw(projection({ reuse }), { heading: "Find your bill", introduction: "In 2025." });
    expect(text("h2")).toEqual(["Find your bill"]);
    expect(text(".cms-data-figure__context span")).toEqual(["Synthetic tax by town", "2025", "New Jersey"]);
    expect(text(".cms-data-figure__introduction")).toEqual(["In 2025."]);
    expect(Array.from(document.querySelectorAll("a[download]"), (link) => link.getAttribute("href"))).toEqual([
      `/api/v1/datasets/${datasetId}/year-2025.csv?revision=1`,
      `/api/v1/datasets/${datasetId}/year-2025.json?revision=1`,
    ]);
    document.body.innerHTML = draw(projection({ reuse }), { method: false, downloads: false });
    expect(document.querySelectorAll("a[download]")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Synthetic averages.");
    document.body.innerHTML = draw(projection({ reuse: { ...reuse, exports: "denied" } }));
    expect(document.querySelectorAll("a[download]")).toHaveLength(0);
  });

  it("escapes the text of the source", () => {
    const [first, ...others] = datasetTable().rows;
    const name = 'Absecon & "City"';
    const rows = [{ ...first, name, slug: tableRowSlug(name, first.group) }, ...others];
    document.body.innerHTML = draw(projection({ label: "<b>Tax</b>", methodNote: "<script>1</script>", rows }));
    expect(document.querySelector("b, script")).toBeNull();
    expect(text("tr[data-row] th")[0]).toBe(name);
  });

  it("shows a table without groups and without a total", () => {
    const { upload, ...plain } = datasetTable() as Partial<ReturnType<typeof datasetTable>>;
    for (const field of ["groups", "groupLabel", "total"] as const) delete plain[field];
    const rows = plain
      .rows!.slice(0, 2)
      .map(({ id, name, values }) => ({ id, name, values, slug: tableRowSlug(name) }));
    const release = { ...plain, rows, upload: { id: upload!.id, name: upload!.name, values: upload!.values } };
    const table = publicTableRelease({ ...projection(), release: release as DatasetTableRelease });
    document.body.innerHTML = draw(table);
    expect(text("summary")[0]).toBe("Full list (2)");
    expect(document.querySelector(".table-lookup__group")).toBeNull();
    installTableLookupControls(document, { address: false });
    find("absecon");
    expect(caption()).toBe("Absecon City");
    expect(card()[1]).toEqual(["Average tax", "$6,048"]);
  });

  it("refuses a table that does not match the block", () => {
    expect(renderDatasetFigure("tax", { ...data, datasetId: "other" }, projection())).toContain("unavailable");
    expect(renderDatasetFigure("tax", data, null)).toContain("unavailable");
  });

  it("is frozen with the page and drawn from the frozen release", () => {
    expect(isDatasetFigures(figures())).toBe(true);
    expect(isDatasetFigures({ ...figures(), releases: [{ ...projection(), changeNote: "private" }] })).toBe(false);
    const block = { id: "tax", type: "data_figure" as const, order: 0, visible: true, data };
    const html = renderBlock(block, { resolveDataFigure: createDatasetFigureResolver(figures()) });
    expect(html).toContain('class="cms-data-figure table-lookup"');
    expect(() =>
      dependencies.validateFrozenDatasetFigures({ blocks: [block], datasetFigures: figures() }),
    ).not.toThrow();
  });

  it("needs a public reader that knows tables", () => {
    const snapshot = { datasetFigures: figures() };
    expect(compatibility.supportsDataFigures({ dataFigureVersion: 1 }, snapshot)).toBe(false);
    expect(compatibility.supportsDataFigures({ dataFigureVersion: 2 }, snapshot)).toBe(true);
    expect(compatibility.supportsDataFigures({ dataFigureVersion: 1 }, { datasetFigures: { releases: [{}] } })).toBe(
      true,
    );
    const state = { visible: true, datasetFiguresDigest: "a".repeat(64) };
    // An older reader cannot replace the one that shows a published table.
    expect(compatibility.candidateSupportsOwnedDataFigures(state, snapshot, { dataFigureVersion: 1 })).toBe(false);
    expect(compatibility.candidateSupportsOwnedDataFigures(state, snapshot, { dataFigureVersion: 2 })).toBe(true);
  });

  it("writes large dollar amounts short in the card only", () => {
    expect(
      ["$999.49", "$1,000.50", "$12,402,109,000", "$999,960,000", "-$4,200.75", "12.5%", "1,204", "Not given"].map(
        shortTableValue,
      ),
    ).toEqual(["$999.49", "$1,001", "$12.4 billion", "$1 billion", "-$4,201", "12.5%", "1,204", "Not given"]);
  });
});

describe("the search of a table", () => {
  beforeEach(() => {
    history.replaceState(null, "", "/data-hub/");
    document.body.innerHTML = draw();
  });

  it("puts a town beside its county and the state, and keeps it in the address", () => {
    installTableLookupControls(document);
    expect(
      Array.from(document.querySelectorAll("datalist option"), (option) => option.getAttribute("value") ?? ""),
    ).toEqual([
      "Absecon City, Atlantic County",
      "Washington Township, Atlantic County",
      "Washington Township, Warren County",
    ]);
    find("washington township, warren county");
    expect(caption()).toBe("Washington Township, Warren County");
    expect(card().slice(1)).toEqual([
      ["Average tax", "$10,169", "$9,000", "$10,570"],
      ["Average value", "$247,444", "$260,000", "$405,153"],
    ]);
    expect(status()).toBe("Showing Washington Township, Warren County.");
    expect(location.search).toBe("?town=washington-township-warren");
  });

  it("takes a part of a name when only one town has it", () => {
    installTableLookupControls(document);
    find("absec");
    expect(field().value).toBe("Absecon City, Atlantic County");
    expect(caption()).toBe("Absecon City, Atlantic County");
    find("washington");
    expect(status()).toBe("2 names have “washington”. Choose one from the list.");
    find("Nowhere");
    expect(status()).toBe("No name has “nowhere”. Check the spelling.");
    // The numbers on the page still belong to the name above them.
    expect(caption()).toBe("Absecon City, Atlantic County");
    expect(location.search).toBe("?town=absecon-city-atlantic");
  });

  it("never picks between two towns that read the same", () => {
    const table = datasetTable();
    const rename = (group: string) => (group === "Warren" ? "Atlantic County" : group);
    const rows = table.rows.map((row) => ({
      ...row,
      group: rename(row.group),
      slug: tableRowSlug(row.name, rename(row.group)),
    }));
    const groups = table.groups.map((group) => ({ ...group, name: rename(group.name) }));
    document.body.innerHTML = draw(projection({ rows, groups }));
    // Two counties would both read "Atlantic County", so each keeps the name of the source.
    expect(text(".table-lookup__group th").slice(1)).toEqual(["Atlantic", "Atlantic County"]);
    installTableLookupControls(document);
    find("washington township, atlantic county");
    expect(card()[1]).toEqual(["Average tax", "$10,169", "$9,000", "$10,570"]);

    const row = (id: string) => ({ id, label: "Washington Township" });
    expect(exactRow([row("a"), row("b")], "washington township")).toBeUndefined();
    expect(exactRow([row("a")], "washington township")).toEqual(row("a"));
  });

  it("opens the town in the address, and says when it knows no such town", () => {
    history.replaceState(null, "", "/data-hub/?page=2&town=washington-township-atlantic");
    installTableLookupControls(document);
    expect(field().value).toBe("Washington Township, Atlantic County");
    expect(card()[2]).toEqual(["Average value", "Not given", "$180,000", "$405,153"]);
    find("absecon");
    expect(location.search).toBe("?page=2&town=absecon-city-atlantic");

    history.replaceState(null, "", "/data-hub/?town=%3Cb%3E");
    document.body.innerHTML = draw();
    installTableLookupControls(document);
    expect(caption()).toBe("Your town beside New Jersey");
    expect(status()).toBe("The address of this page has no match here. Type a name.");
  });

  it("keeps the staff preview out of the address and connects each table once", () => {
    history.replaceState(null, "", "/admin/?town=absecon-city-atlantic");
    installTableLookupControls(document, { address: false });
    installTableLookupControls(document, { address: false });
    expect(caption()).toBe("Your town beside New Jersey");
    find("Washington Township, Warren County");
    expect(caption()).toBe("Washington Township, Warren County");
    expect(location.search).toBe("?town=absecon-city-atlantic");
    expect(document.querySelectorAll("datalist option")).toHaveLength(3);
  });
});
