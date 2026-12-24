import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { isDatasetList } from "../packages/content-core/src/datasets";
import { datasetRelease } from "./fixtures/dataset-release";

const require = createRequire(import.meta.url);
const { readDatasetDownload, readDatasetList } = require("../functions/lib/dataset-download-reader.js");
const { digest } = require("../functions/lib/dataset-dependencies.js");
const { writeApprovedRelease } = require("../functions/lib/dataset-release-approval.js");

/** Documents by path; each read is counted. */
function store(docs: Record<string, unknown>, uses: Record<string, unknown>[] = []) {
  const reads: string[] = [];
  const doc = (path: string): unknown => ({ path, get: async () => { reads.push(path); return { data: () => docs[path] }; },
    collection: (name: string) => ({ doc: (id: string) => doc(`${path}/${name}/${id}`) }) });
  const query = (rows: Record<string, unknown>[]): unknown => ({
    where: (field: string, _is: string, value: unknown) => query(rows.filter((row) => row[field] === value)),
    limit: () => query(rows), get: async () => ({ empty: !rows.length }) });
  return { firestore: { doc, collection: () => query(uses) }, reads };
}
function approved(reuse: Record<string, string>, archived = false, earlier: Record<string, string> = reuse, shown: number[] = [], marked: number[] = []) {
  const at = (rights: Record<string, string>) => ({ ...datasetRelease(), reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "Example agency", ...rights } });
  const revision = (n: number, release: ReturnType<typeof at>) => ({ datasetId: "rate", releaseId: "sep", revision: n, digest: digest(release), release,
    approvedAt: "2026-10-20T14:00:00.000Z", ...(marked.includes(n) ? { shownPublicly: true } : {}) });
  const first = at(earlier), second = { ...at(reuse), changeKind: "correction", changeNote: "Corrected." };
  return store({
    "cmsDatasets/rate": { approvedReleaseId: "sep", archived, publishedUseCount: shown.length },
    "cmsDatasets/rate/releases/sep": { approvedRevision: 2, approvedDigest: digest(second) },
    "cmsDatasets/rate/releases/sep/revisions/1": revision(1, first),
    "cmsDatasets/rate/releases/sep/revisions/2": revision(2, second),
  }, shown.map((n) => ({ datasetId: "rate", releaseId: "sep", revision: n })));
}
const request = (releaseId: string | null, revision: number | null = null) => ({ datasetId: "rate", releaseId, revision, format: "csv" });

describe("dataset download reader", () => {
  it("reads the latest approved revision in three documents, without private fields", async () => {
    const { firestore, reads } = approved({ license: "CC BY 4.0" });
    const reply = await readDatasetDownload({ firestore, request: request(null) });
    expect(reply.kind).toBe("download");
    expect(reply.projection).toMatchObject({ datasetId: "rate", releaseId: "sep", revision: 2 });
    expect(reply.projection.release.reuse).toEqual({ display: "allowed", exports: "allowed", note: "Example agency", license: "CC BY 4.0" });
    expect(reply.projection.release).not.toHaveProperty("nextReviewOn");
    expect(new Set(reads).size).toBe(3);
    expect(reads).toHaveLength(3);
  });
  it("publishes the next release date, not the review date, and drops an empty one", () => {
    const { approvedRevisionProjection } = require("../functions/lib/dataset-dependencies.js");
    const read = (nextReleaseOn: string) => {
      const release = { ...datasetRelease(), nextReviewOn: "2026-11-01", nextReleaseOn };
      return approvedRevisionProjection({ datasetId: "rate", releaseId: "sep", revision: 1, digest: digest(release), release,
        approvedAt: "2026-10-20T14:00:00.000Z" }, { datasetId: "rate", releaseId: "sep", revision: 1 }).release;
    };
    expect(read("2026-11-20")).toMatchObject({ nextReleaseOn: "2026-11-20" });
    expect(read("2026-11-20")).not.toHaveProperty("nextReviewOn");
    expect(read("")).not.toHaveProperty("nextReleaseOn");
  });
  it("serves an earlier approved revision that published figures still link, in four reads", async () => {
    const licensed = { license: "CC BY 4.0" };
    expect((await readDatasetDownload({ ...approved(licensed), request: request("sep", 2) })).projection.revision).toBe(2);
    const { firestore, reads } = approved(licensed);
    const earlier = await readDatasetDownload({ firestore, request: request("sep", 1) });
    expect(earlier.projection).toMatchObject({ releaseId: "sep", revision: 1 });
    expect(earlier.projection.release.changeKind).toBe("new_release");
    expect(new Set(reads).size).toBe(4);
    expect(await readDatasetDownload({ ...approved(licensed), request: request("sep", 3) })).toEqual({ kind: "missing" });
    expect(await readDatasetDownload({ ...approved(licensed), request: request("other") })).toEqual({ kind: "missing" });
    expect(await readDatasetDownload({ ...store({}), request: request(null) })).toEqual({ kind: "missing" });
  });
  it("lets the current revision withdraw every revision, and withdraws a named revision without rights", async () => {
    expect(await readDatasetDownload({ ...approved({ exports: "denied" }, false, {}), request: request("sep", 1) })).toEqual({ kind: "gone" });
    expect(await readDatasetDownload({ ...approved({}, false, { exports: "denied" }), request: request("sep", 1) })).toEqual({ kind: "gone" });
  });
  it("withdraws a file when the dataset is archived or export rights are denied, not when the license is empty", async () => {
    expect(await readDatasetDownload({ ...approved({ license: "CC BY 4.0" }, true), request: request(null) })).toEqual({ kind: "gone" });
    expect((await readDatasetDownload({ ...approved({ exports: "denied" }, false, {}, [2]), request: request(null) })).kind).toBe("gone");
    expect(await readDatasetDownload({ ...approved({ license: "CC BY 4.0", exports: "denied" }), request: request("sep", 2) })).toEqual({ kind: "gone" });
  });
  it.each([{ license: "" }, {}, { exports: "unknown", license: "CC BY 4.0" }] as Record<string, string>[])(
  "opens a revision that may have had no publisher only after a published figure shows it (%o)", async (rights) => {
    const read = async (shown: number[], marked: number[], revision: number | null) =>
      (await readDatasetDownload({ ...approved(rights, false, rights, shown, marked), request: request(revision && "sep", revision) })).kind;
    expect(await read([], [], null)).toBe("gone");
    expect(await read([2], [], null)).toBe("download");
    // Another revision on a page does not open an earlier one that no figure showed.
    expect(await read([2], [], 1)).toBe("gone");
    // After a correction the page still has the earlier revision, and both addresses are open.
    expect(await read([1], [1, 2], null)).toBe("download");
    expect(await read([1], [1, 2], 1)).toBe("download");
    expect(await read([2], [1, 2], 1)).toBe("download");
    // A correction that no figure shows does not close the address of a revision that one showed.
    expect(await read([1], [1], null)).toBe("gone");
    expect(await read([1], [1], 1)).toBe("download");
    // Without a published use, all are closed again.
    expect(await read([], [1, 2], null)).toBe("gone");
  });
  it("refuses a malformed request and a revision that fails its digest", async () => {
    await expect(readDatasetDownload({ ...approved({}), request: { ...request(null), format: "xml" } })).rejects.toMatchObject({ invalidRequest: true });
    const tampered = store({
      "cmsDatasets/rate": { approvedReleaseId: "sep" },
      "cmsDatasets/rate/releases/sep": { approvedRevision: 2, approvedDigest: "b".repeat(64) },
      "cmsDatasets/rate/releases/sep/revisions/2": { datasetId: "rate", releaseId: "sep", revision: 2, digest: "b".repeat(64), release: datasetRelease() },
    });
    await expect(readDatasetDownload({ ...tampered, request: request(null) })).rejects.toThrow("needs repair");
  });
  it("refuses a release ID that would collide with the latest file, before any read", async () => {
    const transaction = { get: () => { throw new Error("Unexpected read"); } };
    await expect(writeApprovedRelease({ firestore: {}, transaction, datasetRef: { id: "rate" }, release: datasetRelease(), releaseId: "latest" }))
      .rejects.toMatchObject({ status: 400 });
  });
  it("lists only datasets on a public page whose latest file is open, by title, and leaves out a damaged one", async () => {
    const docs: Record<string, Record<string, unknown>> = {};
    const add = (id: string, label: string, exports: string, record: Record<string, unknown> = {}) => {
      const release = { ...datasetRelease(), label, nextReviewOn: "2026-11-01", reuse: { display: "allowed", exports, evidence: "Private", note: "Example agency" } };
      docs[`cmsDatasets/${id}`] = { title: "Staff title", approvedReleaseId: "sep", archived: false, publishedUseCount: 1, ...record };
      docs[`cmsDatasets/${id}/releases/sep`] = { approvedRevision: 1, approvedDigest: digest(release) };
      docs[`cmsDatasets/${id}/releases/sep/revisions/1`] = { datasetId: id, releaseId: "sep", revision: 1, digest: digest(release), release, approvedAt: "2026-10-20T14:00:00.000Z" };
    };
    add("b", "Rent", "unknown");
    add("a", "Jobs", "allowed");
    add("denied", "Denied", "denied");
    add("archived", "Archived", "allowed", { archived: true });
    add("unused", "Unused", "allowed", { publishedUseCount: 0 });
    add("damaged", "Damaged", "allowed");
    // Its page shows another release, so its latest file is closed.
    add("pinned", "Pinned", "allowed");
    docs["cmsDatasets/damaged/releases/sep"].approvedDigest = "x";
    const { firestore } = store(docs, ["a", "b"].map((datasetId) => ({ datasetId, releaseId: "sep", revision: 1 })));
    const collection = (name: string) => name === "cmsDatasetUses" ? firestore.collection() : ({ where: (field: string, operator: string, value: number) => ({ limit: (limit: number) => ({ get: async () => {
      expect([name, operator, limit]).toEqual(["cmsDatasets", ">", 201]);
      const found = Object.entries(docs).filter(([path, doc]) => path.split("/").length === 2 && Number(doc[field] ?? 0) > value).map(([path]) => ({ id: path.split("/")[1] }));
      return { size: found.length, docs: found };
    } }) }) });
    const error = vi.fn();
    const { datasets } = await readDatasetList({ firestore: { ...firestore, collection }, log: { error } });
    expect(datasets.map((item: { id: string }) => item.id)).toEqual(["a", "b"]);
    expect(isDatasetList(datasets)).toBe(true);
    expect(datasets[0]).toMatchObject({ title: "Jobs", license: null, source: { url: datasetRelease().source.url } });
    expect(JSON.stringify(datasets)).not.toMatch(/Staff title|Private|nextReviewOn/);
    expect(error).toHaveBeenCalledExactlyOnceWith("A dataset is missing from the public list", { datasetId: "damaged", errorMessage: expect.any(String) });
    // A store that does not answer fails the whole list.
    const failing = { doc: () => { throw new Error("offline"); }, collection };
    await expect(readDatasetList({ firestore: failing, log: { error } })).rejects.toThrow("offline");
  });
});
