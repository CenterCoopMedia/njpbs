import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { buildBulkMetadataPlan, emptyBulkMetadataDraft, hasBulkMetadataIntent, pendingBulkResults } from "../src/lib/source-media-bulk";
import { MAX_BULK_IMAGES, buildImageBulkPlan, type BulkMetadataDraft } from "../src/lib/source-media-bulk";
import type { MediaAssetSummary } from "../src/lib/functions";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";

function video(id: string, extra: Partial<SourceMediaAssetSummary> = {}): SourceMediaAssetSummary {
  return { id, sourceId: "video-library", name: `Video ${id}`, originalName: `${id}.mp4`, description: `Description ${id}`, credit: `Credit ${id}`, license: null, tags: ["Original"], rightsStatus: "pending", version: 4, kind: "video", mimeType: "video/mp4", sizeBytes: 1024, preview: "browser", createdAt: null, updatedAt: null, ...extra };
}
function tagPlan(mode: "add" | "remove" | "replace" | "clear", value: string, assets = [video("a"), video("b")]) {
  return buildBulkMetadataPlan("video-library", assets, { ...emptyBulkMetadataDraft(), tags: { mode, value } });
}
describe("bulk metadata planning", () => {
  it("defaults to preserving every video's distinct metadata", () => {
    const draft = emptyBulkMetadataDraft();
    assert.equal(hasBulkMetadataIntent(draft), false);
    const plan = buildBulkMetadataPlan("video-library", [video("a"), video("b")], draft);
    assert.deepEqual(plan.errors, []);
    assert.deepEqual(plan.entries.map(entry => entry.changes), [{}, {}]);
    assert.deepEqual(pendingBulkResults(plan).map(row => row.status), ["unchanged", "unchanged"]);
  });
  it("adds tags per file without replacing existing tags or unrelated metadata", () => {
    const assets = [video("a", { tags: ["Original", "Interview"] }), video("b", { tags: ["B-roll"] })];
    const before = JSON.stringify(assets);
    const plan = tagPlan("add", "Interview, Newark\n Newark, Budget", assets);
    assert.deepEqual(plan.entries.map(entry => entry.changes), [{ tags: ["Original", "Interview", "Newark", "Budget"] }, { tags: ["B-roll", "Interview", "Newark", "Budget"] }]);
    assert.equal(JSON.stringify(assets), before);
    assert.deepEqual(plan.errors, []);
  });
  it("preserves exact tag spelling and case", () => {
    assert.deepEqual(tagPlan("add", "original").entries[0].changes, { tags: ["Original", "original"] });
    assert.deepEqual(tagPlan("remove", "original").entries[0].changes, {});
  });
  it("removes only the requested tags", () => {
    const plan = tagPlan("remove", "Original", [video("a", { tags: ["Original", "Keep"] }), video("b", { tags: ["Keep"] })]);
    assert.deepEqual(plan.entries.map(entry => entry.changes), [{ tags: ["Keep"] }, {}]);
  });
  it("replaces or clears tags only with an explicit operation", () => {
    assert.deepEqual(tagPlan("replace", "Replacement").entries[0].changes, { tags: ["Replacement"] });
    assert.deepEqual(tagPlan("clear", "ignored").entries[0].changes, { tags: [] });
  });
  it("does not save a no-op or reorder-only tag edit", () => {
    assert.deepEqual(tagPlan("add", "Original").entries[0].changes, {});
    assert.deepEqual(tagPlan("replace", "Second, Original", [video("a", { tags: ["Original", "Second"] })]).entries[0].changes, {});
  });
  it("requires explicit clear rather than interpreting a blank replacement as deletion", () => {
    assert.ok(tagPlan("replace", " , \n ").errors.length);
    const draft = emptyBulkMetadataDraft();
    draft.description = { mode: "set", value: " " };
    assert.ok(buildBulkMetadataPlan("video-library", [video("a")], draft).errors.length);
    draft.description.mode = "clear";
    assert.deepEqual(buildBulkMetadataPlan("video-library", [video("a")], draft).entries[0].changes, { description: "" });
  });
  it("patches only chosen text and rights fields and skips already matching values", () => {
    const draft = emptyBulkMetadataDraft();
    draft.credit = { mode: "set", value: "  NJ PBS  " };
    draft.license = { mode: "clear", value: "unused" };
    draft.rightsStatus = "complete";
    const plan = buildBulkMetadataPlan("video-library", [video("a", { license: "Old" }), video("b", { credit: "NJ PBS", rightsStatus: "complete" })], draft);
    assert.deepEqual(plan.entries.map(entry => entry.changes), [{ credit: "NJ PBS", license: "", rightsStatus: "complete" }, {}]);
    assert.equal(hasBulkMetadataIntent(draft), true);
  });
  it("rejects overlong fields without silently truncating", () => {
    assert.ok(tagPlan("add", "x".repeat(81)).errors.length);
    for (const field of ["description", "credit", "license"] as const) {
      const draft = emptyBulkMetadataDraft();
      draft[field] = { mode: "set", value: "x".repeat(field === "description" ? 2001 : 501) };
      assert.ok(buildBulkMetadataPlan("video-library", [video("a")], draft).errors.length);
    }
  });
  it("validates each resulting tag set, not just the added tags", () => {
    const assets = [video("a", { tags: Array.from({ length: 30 }, (_, i) => `tag${i}`) }), video("b")];
    assert.match(tagPlan("add", "New", assets).errors[0], /Video a.*30 tags/);
    assert.deepEqual(tagPlan("add", "tag0", [assets[0]]).errors, []);
    assert.deepEqual(tagPlan("remove", "tag0", [assets[0]]).errors, []);
  });
  it("rejects empty, oversized, duplicate, cross-source and invalid-revision selections", () => {
    const draft = emptyBulkMetadataDraft();
    for (const assets of [[], Array.from({ length: 101 }, (_, i) => video(String(i))), [video("a"), video("a")], [video("a", { sourceId: "other" })], [video("a", { version: 0 })], [video("a", { version: 1.5 })]]) {
      assert.ok(buildBulkMetadataPlan("video-library", assets, draft).errors.length);
    }
    assert.deepEqual(buildBulkMetadataPlan("video-library", Array.from({ length: 100 }, (_, i) => video(String(i))), draft).errors, []);
  });
});

function image(id: string, extra: Partial<MediaAssetSummary> = {}): MediaAssetSummary {
  return {
    id, name: `Image ${id}`, originalName: `${id}.jpg`, category: "news", categories: ["news"], tags: ["Original"],
    description: null, altText: null, license: null, credit: null, mimeType: "image/jpeg", kind: "image", sizeBytes: 2048,
    width: 1200, height: 800, url: `https://media.example/${id}.jpg`, lifecycle: "active", version: 3, etag: `"media-${id}-v3"`,
    createdAt: null, createdBy: null, updatedAt: null, updatedBy: null, ...extra,
  };
}
function editTags(add: string[], remove: string[]): BulkMetadataDraft {
  return { ...emptyBulkMetadataDraft(), tags: { mode: "edit", value: "", add, remove } };
}
const canEditAll = () => true;

describe("bulk tag editing from the inspector", () => {
  it("edit mode adds tags everywhere and removes them only where present", () => {
    const assets = [video("a", { tags: ["Original", "Budget"] }), video("b", { tags: ["B-roll"] })];
    const plan = buildBulkMetadataPlan("video-library", assets, editTags(["Newark"], ["Budget"]));
    assert.deepEqual(plan.errors, []);
    assert.deepEqual(plan.entries.map(entry => entry.changes), [{ tags: ["Original", "Newark"] }, { tags: ["B-roll", "Newark"] }]);
    const images = buildImageBulkPlan([image("a", { tags: ["Original", "Budget"] }), image("b", { tags: ["B-roll"] })], editTags(["Newark"], ["Budget"]), canEditAll);
    assert.deepEqual(images.errors, []);
    assert.deepEqual(images.entries.map(entry => entry.changes), [{ tags: ["Original", "Newark"] }, { tags: ["B-roll", "Newark"] }]);
    // An edit with nothing to add or remove is no tag change at all.
    assert.equal(hasBulkMetadataIntent(editTags([], [])), false);
    assert.deepEqual(buildBulkMetadataPlan("video-library", assets, editTags([], [])).entries.map(entry => entry.changes), [{}, {}]);
  });
  it("video edit mode removes only the exact spelling; the image plan removes any case variant and keeps an item's own spelling when adding one it already holds in another case", () => {
    const videos = buildBulkMetadataPlan("video-library", [video("a", { tags: ["Interview", "interview"] })], editTags([], ["interview"]));
    assert.deepEqual(videos.entries[0].changes, { tags: ["Interview"] });
    const images = buildImageBulkPlan([
      image("a", { tags: ["INTERVIEW", "Newark"] }),
      image("b", { tags: ["Budget"] }),
    ], editTags(["budget", "Trenton"], ["interview"]), canEditAll);
    assert.deepEqual(images.entries.map(entry => entry.changes), [{ tags: ["Newark", "budget", "Trenton"] }, { tags: ["Budget", "Trenton"] }]);
  });
  it("the image plan limits each result to 20 tags of 40 characters and drops case duplicates", () => {
    const full = image("a", { tags: Array.from({ length: 20 }, (_, i) => `tag${i}`) });
    assert.deepEqual(buildImageBulkPlan([full, image("b")], editTags(["New"], []), canEditAll).errors, ["Image a: this change would exceed 20 tags."]);
    assert.deepEqual(buildImageBulkPlan([full], editTags(["TAG0"], []), canEditAll).errors, []);
    assert.deepEqual(buildImageBulkPlan([image("a")], editTags(["x".repeat(41)], []), canEditAll).errors, ["Keep each tag under 41 characters."]);
    const dupes = buildImageBulkPlan([image("a", { tags: ["Newark", "newark"] })], editTags(["Budget"], []), canEditAll);
    assert.deepEqual(dupes.entries[0].changes, { tags: ["Newark", "Budget"] });
    const added = buildImageBulkPlan([image("a")], { ...emptyBulkMetadataDraft(), tags: { mode: "add", value: "Budget, budget\nNewark" } }, canEditAll);
    assert.deepEqual(added.entries[0].changes, { tags: ["Original", "Budget", "Newark"] });
  });
  it("the image plan checks the image field limits and clears a field to null", () => {
    for (const [field, limit] of [["description", 2000], ["credit", 300], ["license", 120]] as const) {
      const draft = emptyBulkMetadataDraft();
      draft[field] = { mode: "set", value: "x".repeat(limit + 1) };
      assert.equal(buildImageBulkPlan([image("a")], draft, canEditAll).errors.length, 1);
      draft[field] = { mode: "set", value: "x".repeat(limit) };
      assert.deepEqual(buildImageBulkPlan([image("a")], draft, canEditAll).errors, []);
    }
    const draft = emptyBulkMetadataDraft();
    draft.credit = { mode: "set", value: " NJ PBS " };
    draft.license = { mode: "clear", value: "" };
    draft.rightsStatus = "complete";
    const plan = buildImageBulkPlan([image("a", { license: "CC BY" }), image("b", { credit: "NJ PBS" })], draft, canEditAll);
    assert.deepEqual(plan.entries.map(entry => entry.changes), [{ credit: "NJ PBS", license: null }, {}]);
  });
  it("sets or clears where it was shot on photos and videos, never on a PDF or audio file, and refuses coordinates (#832)", () => {
    const shot = (mode: "set" | "clear", value = "") => ({ ...emptyBulkMetadataDraft(), shootLocation: { mode, value } });
    const place = "Newark City, Essex County";
    const files = [image("a"), image("b", { shootLocation: place }), image("c", { kind: "document" }), image("d", { kind: "audio" })];
    assert.equal(hasBulkMetadataIntent(shot("clear")), true);
    assert.deepEqual(buildImageBulkPlan(files, shot("set", ` ${place} `), canEditAll).entries.map(entry => entry.changes), [{ shootLocation: place }, {}, {}, {}]);
    assert.deepEqual(buildImageBulkPlan(files, shot("clear"), canEditAll).entries.map(entry => entry.changes), [{}, { shootLocation: null }, {}, {}]);
    const videos = [video("a"), video("b", { shootLocation: place })];
    assert.deepEqual(buildBulkMetadataPlan("video-library", videos, shot("set", place)).entries.map(entry => entry.changes), [{ shootLocation: place }, {}]);
    assert.deepEqual(buildBulkMetadataPlan("video-library", videos, shot("clear")).entries.map(entry => entry.changes), [{}, { shootLocation: "" }]);
    for (const refused of ["40.73, -74.17", " ", "x".repeat(201)]) {
      assert.equal(buildImageBulkPlan(files, shot("set", refused), canEditAll).errors.length, 1);
      assert.equal(buildBulkMetadataPlan("video-library", videos, shot("set", refused)).errors.length, 1);
    }
  });
  it("the image plan leaves out images the role cannot edit and names them", () => {
    const plan = buildImageBulkPlan([image("a"), image("b", { category: "sports" })], editTags(["New"], []), asset => asset.category !== "sports");
    assert.deepEqual(plan.errors, []);
    assert.deepEqual(plan.entries.map(entry => entry.asset.id), ["a"]);
    assert.deepEqual(plan.excluded.map(row => [row.asset.name, row.reason]), [["Image b", "Your role cannot edit this image."]]);
    assert.deepEqual(buildImageBulkPlan([image("b")], editTags(["New"], []), () => false).errors, ["Your role cannot edit any of the selected images."]);
  });
  it("the image plan refuses more than MAX_BULK_IMAGES before any write", () => {
    assert.equal(MAX_BULK_IMAGES, 100);
    const many = Array.from({ length: 101 }, (_, i) => image(String(i)));
    const plan = buildImageBulkPlan(many, editTags(["New"], []), canEditAll);
    assert.deepEqual(plan.errors, ["Select 1–100 images."]);
    assert.deepEqual(buildImageBulkPlan(many.slice(0, 100), editTags(["New"], []), canEditAll).errors, []);
    for (const assets of [[], [image("a"), image("a")], [image("a", { version: 0 })], [image("a", { etag: "" })]]) {
      assert.equal(buildImageBulkPlan(assets, editTags(["New"], []), canEditAll).errors.length, 1);
    }
  });
});
