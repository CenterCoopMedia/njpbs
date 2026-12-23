import { describe, expect, it, vi } from "vitest";
import searchMedia from "../../functions/search-media.js";
import sourceMediaSearch from "../../functions/lib/source-media-search.js";

const { createCmsSearchMediaHandler } = searchMedia;
const { videoSearchMatch } = sourceMediaSearch;
const videos = { id: "video-library", label: "Videos", access: "active_staff", prefix: "station/" };
const originals = { id: "archive-originals", label: "Archive originals", access: "archive", prefix: "original/" };
const working = { id: "archive-working", label: "Archive working files", access: "archive", prefix: "working/" };

function asset(source, id, name = "county meeting", overrides = {}) {
  return { id, data: () => ({
    sourceId: source.id, name, nameSort: name, originalName: `${name}.mp4`,
    lifecycle: "active", kind: "video", mimeType: "video/mp4", sizeBytes: 1024,
    preview: "browser", rightsStatus: "pending", version: 1, tags: [],
    updatedAtSort: "2026-09-14T16:00:00.000Z",
    objectKey: `${source.prefix}${id}.mp4`, objectVersionId: "private-version", ...overrides,
  }) };
}

function compare(left, right) {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function fixture(input) {
  const documents = input;
  const cursors = new Map();
  const reads = [];
  const gets = [];
  const failedSources = new Set();
  const log = { warn: vi.fn(), error: vi.fn() };
  const actor = {
    uid: "editor-1", approvedActive: true,
    principal: { id: "editor-1", grants: [{ tier: "contributor" }] },
  };
  const firestore = {
    collection(collection) {
      if (collection === "mediaDiscoveryCursors") {
        return { doc: id => ({
          async create(data) { cursors.set(id, data); },
          async get() { return { data: () => cursors.get(id) }; },
        }) };
      }
      if (collection === "mediaCategories") {
        return { doc: id => ({ async get() {
          return { exists: true, data: () => ({ id, active: true, label: "Archive", order: 1, version: 1 }) };
        } }) };
      }
      expect(collection).toBe("mediaSourceAssets");
      const conditions = [];
      const doc = id => ({ id });
      const order = [];
      let after;
      let limit;
      const query = {
        doc,
        where(...condition) { conditions.push(condition); return this; },
        orderBy(...field) { order.push(field); return this; },
        startAfter(...position) { after = position; return this; },
        limit(count) { limit = count; return this; },
        async get() {
          const sourceId = conditions.find(([field]) => field === "sourceId")[2];
          reads.push({ sourceId, limit, after });
          if (failedSources.has(sourceId)) throw new Error("Fixture source read failed");
          expect(order).toEqual([["updatedAtSort", "desc"], ["__name__", "desc"]]);
          const candidates = documents.filter(document => conditions.every(([field, op, value]) => {
            expect(op).toBe("==");
            return document.data()[field] === value;
          })).sort((a, b) => compare(b.data().updatedAtSort, a.data().updatedAtSort) || compare(b.id, a.id));
          const next = after ? candidates.filter(document =>
            (compare(document.data().updatedAtSort, after[0]) || compare(document.id, after[1])) < 0) : candidates;
          return { docs: next.slice(0, limit ?? next.length) };
        },
      };
      return query;
    },
    async getAll(...refs) {
      gets.push(refs.map(ref => ref.id));
      return refs.map(ref => {
        const document = documents.find(candidate => candidate.id === ref.id);
        return document ? { id: ref.id, exists: true, data: document.data } : { id: ref.id, exists: false };
      });
    },
  };
  const handler = createCmsSearchMediaHandler({
    firestore, log, documentIdField: "__name__", requirePrincipalFn: async () => actor,
    registryFn: () => new Map([videos, working, originals].map(source => [source.id, source])),
  });
  async function request(body) {
    const res = {
      set: vi.fn(), status(code) { this.code = code; return this; }, json(value) { this.body = value; },
    };
    await handler({ method: "POST", body, headers: { "content-type": "application/json" } }, res);
    return res;
  }
  return { request, actor, reads, gets, failedSources, documents, cursors };
}

describe("cross-source media search", () => {
  it("reports only authorized coverage and excludes inactive and out-of-prefix assets", async () => {
    const { request, actor, reads } = fixture([
      asset(videos, "valid"), asset(videos, "wrong-prefix", "county meeting", { objectKey: "unrelated/private.mp4" }),
      asset(videos, "trashed", "county meeting", { lifecycle: "trashed" }),
      asset(originals, "archive"), asset(working, "work"), asset(videos, "different-name", "news"),
    ]);
    actor.principal.grants = [{ tier: "viewer" }];
    const result = await request({ kinds: ["video"], q: "county" });
    expect(result.set).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(result.code).toBe(200);
    expect(result.body).toEqual({
      success: true, nextCursor: null,
      records: [{ id: "valid", sourceId: videos.id, kind: "video", name: "county meeting", thumbnail: null }],
      sources: [{ id: videos.id, label: videos.label, fields: ["name", "tags", "description", "shootLocation"], status: "searched", total: 1 }],
    });
    expect(reads).toEqual([{ sourceId: videos.id, limit: undefined, after: undefined }]);
    actor.approvedActive = false;
    expect(await request({ kinds: ["video"], q: "county" })).toMatchObject({ code: 403, body: { error: expect.any(String) } });
    expect(reads).toHaveLength(1);
  });

  it("ranks name, then tag, then description matches across sources, ties in document id order", async () => {
    const { request } = fixture([
      asset(videos, "described", "Night shot", { description: "Lights over the harbor." }),
      asset(originals, "old-name", "Harbor at dawn", { updatedAtSort: "2026-09-01T00:00:00.000Z" }),
      asset(working, "tagged", "Ferry crossing", { tags: ["Harbor"] }),
      asset(videos, "new-name", "Harbor at dusk", { updatedAtSort: "2026-10-01T00:00:00.000Z" }),
      asset(videos, "inside", "Harborside"),
    ]);
    const result = await request({ kinds: ["video"], q: "harbors" });
    expect(result.body.records.map(record => record.id)).toEqual(["inside", "new-name", "old-name", "tagged", "described"]);
  });

  it("finds a video by the town or county where it was shot, and says so (#832)", async () => {
    const { request } = fixture([
      asset(videos, "placed", "Council budget", { shootLocation: "Montclair Township, Essex County" }),
      asset(videos, "other", "Council roads"),
    ]);
    for (const q of ["montclair", "essex county", "council essex"]) {
      const { records } = (await request({ kinds: ["video"], q })).body;
      expect(records.map(record => record.id)).toEqual(["placed"]);
    }
    expect(videoSearchMatch("essex")({ name: "Council budget", shootLocation: "Montclair Township, Essex County" }))
      .toMatchObject({ field: "shootLocation" });
  });

  it("matches normalized stored text and splits search words at separating punctuation", async () => {
    const { request } = fixture([
      asset(videos, "wide", "Ｃｏｕｎｔｙ meeting, harbor"), asset(videos, "other", "County roads"),
    ]);
    for (const q of ["county, harbor.", "county/harbor", "(county)harbor", "county—harbor"]) {
      expect((await request({ kinds: ["video"], q })).body.records.map(record => record.id)).toEqual(["wide"]);
    }
  });

  it("keeps the first page's order after edits and leaves out a record deleted since", async () => {
    const { request, documents } = fixture([asset(videos, "a"), asset(videos, "b"), asset(videos, "c"), asset(videos, "d")]);
    const first = await request({ kinds: ["video"], q: "county", limit: 1 });
    expect(first.body.records.map(record => record.id)).toEqual(["a"]);
    const replace = (id, value) => { documents[documents.findIndex(document => document.id === id)] = value; };
    replace("d", asset(videos, "d", "County county", { updatedAtSort: "2026-12-01T00:00:00.000Z", tags: ["county"] }));
    replace("b", asset(videos, "b", "Harbor"));
    replace("c", asset(videos, "c", "county meeting", { lifecycle: "deleted" }));
    const second = await request({ kinds: ["video"], q: "county", limit: 3, cursor: first.body.nextCursor });
    expect(second.body.records.map(record => record.id)).toEqual(["b", "d"]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("stores at most 5,000 ranked ids in one continuation document", async () => {
    const { request, cursors } = fixture(Array.from({ length: 5_002 }, (_, i) => asset(videos, String(i).padStart(5, "0"))));
    const first = await request({ kinds: ["video"], q: "county", limit: 1 });
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const [{ after }] = cursors.values();
    expect([after.ids.length, after.ids[0], after.ids.at(-1)]).toEqual([5_000, "video/00000", "video/04999"]);
  });

  it("matches every word of a search of up to 200 characters", async () => {
    const { request } = fixture([asset(videos, "a", "county meeting")]);
    const long = `${"county ".repeat(27)}`;
    expect((await request({ kinds: ["video"], q: `${long}meeting` })).body.records).toHaveLength(1);
    expect((await request({ kinds: ["video"], q: `${long}harbor` })).body.records).toHaveLength(0);
    expect((await request({ kinds: ["video"], q: `${long}${"meeting ".repeat(3)}` })).code).toBe(400);
  });

  it("requires a list of known kinds", async () => {
    const { request, reads } = fixture([asset(videos, "a")]);
    for (const kinds of [undefined, [], ["video", "plugin"], "video"]) {
      expect((await request({ q: "county", kinds })).code).toBe(400);
    }
    expect(reads).toHaveLength(0);
  });

  it("rejects a continuation when the caller, query or authorized source set changes", async () => {
    const { request, actor, reads } = fixture([asset(videos, "a"), asset(originals, "b")]);
    const first = await request({ kinds: ["video"], q: "county", limit: 1 });
    const body = { kinds: ["video"], q: "county", limit: 1, cursor: first.body.nextCursor };
    expect((await request({ ...body, q: "different" })).code).toBe(409);
    actor.uid = "editor-2";
    expect((await request(body)).code).toBe(409);
    actor.uid = "editor-1";
    actor.principal.grants = [{ tier: "viewer" }];
    expect((await request(body)).code).toBe(409);
    expect(reads).toHaveLength(3);
  });

  it("matches every word in any order and field, and nothing for text no record holds", async () => {
    const { request } = fixture([
      asset(videos, "dusk", "Dusk harbor"), asset(videos, "tagged", "Ferry crossing", { tags: ["Harbor"] }),
      asset(videos, "described", "Night shot", { description: "Lights over the harbor." }),
    ]);
    const multi = await request({ kinds: ["video"], q: "fer harbor", limit: 5 });
    expect(multi.body.records.map(record => record.id)).toEqual(["tagged"]);
    expect(multi.body.nextCursor).toBeNull();
    const none = await request({ kinds: ["video"], q: "!!" });
    expect(none.body).toMatchObject({ success: true, records: [], nextCursor: null });
  });
});
