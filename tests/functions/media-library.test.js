// Functions test group: unit
import { describe, expect, it } from "vitest";
import mediaContract from "../../functions/lib/media-contract.js";
import mediaLibrary from "../../functions/lib/media-library.js";

const { mediaProjection } = mediaContract;

const {
  MAX_MEDIA_ASSET_IDS,
  MAX_MEDIA_LIBRARY_PAGE_SIZE,
  MEDIA_LIBRARY_PAGE_SIZE,
  MediaLibraryValidationError,
  formatMediaEtag,
  mediaAssetSummary,
  mediaDisplayUrl,
  mediaIndexText,
  parseMediaListRequest,
  parseMediaIfMatch,
  selectMediaLibrary,
} = mediaLibrary;

const assets = [
  {
    id: "studio-one",
    name: "Studio control room",
    originalName: "studio.png",
    category: "news",
    tags: ["studio", "control room"],
    description: "The main NJ PBS control room.",
    altText: "Monitors in the control room",
    license: "NJ PBS owned",
    credit: "NJ PBS",
    mimeType: "image/png",
    kind: "image",
    sizeBytes: 1024,
    width: 1200,
    height: 800,
    url: "https://media.njpbs.org/cms-media/news/studio-one/hash.png",
    lifecycle: "active",
    version: 2,
    createdAt: "2026-08-12T12:00:00.000Z",
    createdBy: "editor-1",
    updatedAt: "2026-08-13T12:00:00.000Z",
    updatedBy: "editor-2",
  },
  {
    id: "annual-report",
    name: "Annual report",
    originalName: "annual-report.pdf",
    category: "development",
    tags: ["annual", "report"],
    description: "The 2025 annual report.",
    altText: null,
    license: "NJ PBS owned",
    credit: null,
    mimeType: "application/pdf",
    kind: "document",
    sizeBytes: 2048,
    width: null,
    height: null,
    url: "https://media.njpbs.org/cms-media/development/annual-report/hash.pdf",
    lifecycle: "active",
    version: 1,
    createdAt: "2026-08-11T12:00:00.000Z",
    createdBy: "editor-1",
    updatedAt: "2026-08-11T12:00:00.000Z",
    updatedBy: "editor-1",
  },
  {
    id: "studio-two",
    name: "Studio portrait",
    originalName: "portrait.jpg",
    category: "arts",
    tags: ["portrait"],
    description: "A guest portrait.",
    altText: "A guest in the studio",
    license: "Editorial use",
    credit: "Staff photographer",
    mimeType: "image/jpeg",
    kind: "image",
    sizeBytes: 512,
    width: 600,
    height: 900,
    url: "https://media.njpbs.org/cms-media/arts/studio-two/hash.jpg",
    lifecycle: "active",
    version: 3,
    createdAt: "2026-08-10T12:00:00.000Z",
    createdBy: "editor-2",
    updatedAt: "2026-08-12T12:00:00.000Z",
    updatedBy: "editor-2",
  },
];

describe("media library contract", () => {
  it("matches inclusive UTC days, known orientation and measured voiceover duration", () => {
    const records = [
      { ...assets[0], updatedAt: "2026-08-12T20:00:00-04:00", metadataUpdateRequested: true },
      { ...assets[1], updatedAt: "2026-08-13T23:59:59.999Z", metadataUpdateRequested: true },
      { ...assets[2], updatedAt: "2026-08-14T00:00:00Z", metadataUpdateRequested: true },
      { ...assets[0], id: "voiceover", kind: "audio", voiceover: { duration_seconds: 20 } },
      { ...assets[0], id: "unmeasured", kind: "audio" },
    ];
    const list = query => selectMediaLibrary(records, parseMediaListRequest(query)).records.map(row => row.id);
    const sameDay = { updatedFrom: "2026-08-13", updatedTo: "2026-08-13", metadataUpdateRequested: true };
    expect(list(sameDay).sort()).toEqual(["annual-report", "studio-one"]);
    expect(list({ ...sameDay, aspect: "landscape" })).toEqual(["studio-one"]);
    expect(list({ kinds: ["audio"], minDuration: 20, maxDuration: 20 })).toEqual(["voiceover"]);
    expect(list({ kinds: ["audio"], maxDuration: 19 })).toEqual([]);
    for (const query of [{ updatedFrom: "2026-02-30" }, { updatedFrom: "2026-02-02", updatedTo: "2026-02-01" },
      { minDuration: 10 }, { kinds: ["audio"], maxDuration: 2.5 }, { kinds: ["document"], aspect: "landscape" },
      { metadataUpdateRequested: false }, { assetIds: ["studio-one"], metadataUpdateRequested: true }]) {
      expect(() => parseMediaListRequest(query)).toThrow(MediaLibraryValidationError);
    }
  });

  it("projects who maintains a file, apart from who uploaded it (#381)", () => {
    const summary = mediaAssetSummary(assets[0].id, { ...assets[0], createdBy: "uploader", steward: "Archive team" });
    expect(summary).toMatchObject({ steward: "Archive team", createdBy: "uploader" });
    expect(mediaAssetSummary(summary.id, summary, { fromSummary: true })).toEqual(summary);
    expect(mediaAssetSummary(assets[0].id, assets[0])).not.toHaveProperty("steward");
  });

  it("projects where a photo was shot, finds it by town and county, and leaves other records alone (#832)", () => {
    const placed = mediaAssetSummary(assets[0].id, { ...assets[0], shootLocation: "Montclair Township, Essex County" });
    expect(mediaAssetSummary(placed.id, placed, { fromSummary: true })).toEqual(placed);
    const plain = mediaAssetSummary(assets[0].id, assets[0]);
    expect(plain).not.toHaveProperty("shootLocation");
    expect(mediaIndexText(placed)).toContain("montclair township, essex county");
    expect(mediaProjection({ ...assets[0], shootLocation: "Montclair Township, Essex County" })).not.toHaveProperty("shootLocation");
  });

  it("projects a valid image focal point and drops a malformed one (#1490)", () => {
    const summary = mediaAssetSummary(assets[0].id, { ...assets[0], focalPoint: { x: 0.25, y: 1 } });
    expect(summary.focalPoint).toEqual({ x: 0.25, y: 1 });
    expect(mediaAssetSummary(summary.id, summary, { fromSummary: true })).toEqual(summary);
    expect(mediaAssetSummary(assets[0].id, assets[0])).not.toHaveProperty("focalPoint");
    for (const focalPoint of [{ x: 0.5 }, { x: 2, y: 0.5 }, { x: 0.5, y: 0.5, z: 0 }, null, "center"]) {
      expect(mediaAssetSummary(assets[0].id, { ...assets[0], focalPoint })).not.toHaveProperty("focalPoint");
    }
  });

  it("names a failed background thumbnail through a second list projection and nothing else of the job", () => {
    const raw = { ...assets[0], thumbnailStatus: "failed",
      thumbnailJob: { state: "failed", contentHash: "d".repeat(64), attempts: 5, lastError: "TimeoutError" } };
    const summary = mediaAssetSummary(raw.id, raw);
    expect(summary.thumbnailFailed).toBe(true);
    expect(summary).not.toHaveProperty("thumbnailJob");
    expect(summary).not.toHaveProperty("thumbnailStatus");
    expect(mediaAssetSummary(summary.id, summary, { fromSummary: true })).toEqual(summary);
    expect(mediaAssetSummary(raw.id, { ...raw, thumbnailStatus: "retryable" })).not.toHaveProperty("thumbnailFailed");
  });

  it("projects original availability and opaque approval tokens through a second list projection", () => {
    const contentHash = "b".repeat(64);
    const master = { retained: true, contentHash, key: `masters/bb/${contentHash}.jpg`,
      mimeType: "image/jpeg", sizeBytes: 8_000_000, width: 6000, height: 4000 };
    const raw = { ...assets[0], source: "upload", master, contentHash, storageKey: "private" };
    const summary = mediaAssetSummary(raw.id, raw);
    expect(summary.originalAvailable).toBe(true);
    expect(summary.originalFormat).toBe("JPG");
    expect(summary.approvalVersions.original).toMatch(/^[a-f0-9]{64}$/);
    expect(summary.approvalVersions.viewingCopy).toMatch(/^[a-f0-9]{64}$/);
    expect(summary.approvalVersions.viewingCopy).not.toBe(summary.approvalVersions.original);
    expect(JSON.stringify(summary)).not.toContain(contentHash);
    expect(mediaAssetSummary(summary.id, summary, { fromSummary: true })).toEqual(summary);
    const pngHash = "c".repeat(64);
    const png = { ...master, contentHash: pngHash, key: `masters/cc/${pngHash}.png`, mimeType: "image/png" };
    expect(mediaAssetSummary(raw.id, { ...raw, master: png }).originalFormat).toBe("PNG");
    expect(mediaAssetSummary(summary.id, { ...summary, originalFormat: "masters/x" })).not.toHaveProperty("originalFormat");
    expect(summary).not.toHaveProperty("master");
    expect(summary).not.toHaveProperty("storageKey");
    expect(summary).not.toHaveProperty("contentHash");
    expect(JSON.stringify(summary)).not.toContain("masters/");
    for (const invalid of [null, { ...master, retained: false }, { ...master, key: "wrong" }]) {
      expect(mediaAssetSummary(raw.id, { ...raw, master: invalid, originalAvailable: true }))
        .not.toHaveProperty("originalAvailable");
    }
    const builtIn = mediaAssetSummary(raw.id, { ...raw, source: "site_seed" });
    expect(builtIn).not.toHaveProperty("originalAvailable");
    expect(builtIn.approvalVersions).toEqual({ original: null, viewingCopy: null });
  });
  it("keeps uploaded audio out of Images and admits it only to Audio or exact-id reads", () => {
    const audio = { ...assets[0], id: "interview", kind: "audio", mimeType: "audio/wav", width: null, height: null };
    expect(mediaAssetSummary(audio.id, audio)?.kind).toBe("audio");
    expect(selectMediaLibrary([...assets, audio], parseMediaListRequest({})).records.map(asset => asset.id).sort())
      .toEqual(["annual-report", "studio-one", "studio-two"]);
    expect(selectMediaLibrary([...assets, audio], parseMediaListRequest({ kinds: ["audio"] })).records).toEqual([audio]);
    expect(selectMediaLibrary([audio], parseMediaListRequest({ assetIds: ["interview"] })).records).toEqual([audio]);
  });
  it("parses a strict bounded request with a fixed server page size", () => {
    expect(
      parseMediaListRequest({
        q: "  Studio  ",
        assetIds: ["studio-two", "studio-one", "studio-two"],
        categories: ["arts", "news", "arts"],
        kinds: ["image"],
        sort: "name",
        direction: "asc",
        page: 3,
      }),
    ).toEqual({
      q: "Studio",
      assetIds: ["studio-two", "studio-one"],
      categories: ["arts", "news"],
      kinds: ["image"],
      sort: "name",
      direction: "asc",
      page: 3,
    });
    expect(MEDIA_LIBRARY_PAGE_SIZE).toBe(30);
    expect(parseMediaListRequest({ pageSize: MAX_MEDIA_LIBRARY_PAGE_SIZE })).toMatchObject({
      page: 1,
      pageSize: MAX_MEDIA_LIBRARY_PAGE_SIZE,
    });
    expect(parseMediaListRequest({})).not.toHaveProperty("pageSize");
  });

  it("rejects unknown, malformed, repeated, and oversized request properties", () => {
    const invalid = [
      null,
      { unknown: true },
      { q: ["studio"] },
      { q: "x".repeat(201) },
      { assetIds: "studio-one" },
      { assetIds: [""] },
      { assetIds: ["studio/one"] },
      {
        assetIds: Array.from(
          { length: MAX_MEDIA_ASSET_IDS + 1 },
          (_, index) => `asset-${index}`,
        ),
      },
      { categories: "news" },
      { categories: Array.from({ length: 21 }, (_, index) => `desk-${index}`) },
      { categories: ["News/local"] },
      { kinds: ["video"] },
      { sort: "contentHash" },
      { direction: "sideways" },
      { page: 0 },
      { pageSize: 0 },
      { pageSize: 1.5 },
      { pageSize: MAX_MEDIA_LIBRARY_PAGE_SIZE + 1 },
      { profilePhotoScope: true },
      { profilePhotoScope: "other" },
    ];
    for (const body of invalid) {
      expect(() => parseMediaListRequest(body), JSON.stringify(body)).toThrow(
        MediaLibraryValidationError,
      );
    }
  });

  it("admits the explicit self profile-photo scope", () => {
    expect(
      parseMediaListRequest({
        categories: ["staff-profile"],
        kinds: ["image"],
        profilePhotoScope: "self",
      }),
    ).toMatchObject({
      categories: ["staff-profile"],
      kinds: ["image"],
      profilePhotoScope: "self",
    });
  });

  it("projects only the explicit private-library response fields", () => {
    const summary = mediaAssetSummary("studio-one", {
      ...assets[0],
      id: "spoofed",
      contentHash: "secret-hash",
      storageKey: "cms-media/news/secret.png",
      source: "upload",
      recoveryCount: 4,
    });

    expect(summary).toEqual({
      ...assets[0],
      altTextGenerated: false,
      metadataUpdateRequested: false,
      categories: ["news"],
      source: "upload",
      approvalVersions: { original: null, viewingCopy: null },
      etag: formatMediaEtag("studio-one", 2),
    });
    expect(summary).not.toHaveProperty("contentHash");
    expect(summary).not.toHaveProperty("storageKey");
    expect(summary).toHaveProperty("source", "upload");
    expect(summary).not.toHaveProperty("thumbnails");
    const withThumbnail = mediaAssetSummary("studio-one", {
      ...assets[0],
      thumbnails: [{
        width: 480,
        height: 270,
        storageKey: "cms-media/news/studio-one/thumbs/hash-w480.webp",
        url: "https://media.njpbs.org/cms-media/news/studio-one/thumbs/hash-w480.webp",
      }],
    });
    expect(withThumbnail.thumbnails).toEqual([{
      width: 480,
      height: 270,
      url: "https://media.njpbs.org/cms-media/news/studio-one/thumbs/hash-w480.webp",
    }]);
    // cmsListMedia projects its reader's summaries again at the response boundary.
    expect(mediaAssetSummary("studio-one", withThumbnail)).toEqual(withThumbnail);
    expect(mediaDisplayUrl(withThumbnail, 104, 104)).toBe(withThumbnail.thumbnails[0].url);
    expect(mediaDisplayUrl(withThumbnail, 2000)).toBe(withThumbnail.url);
    expect(mediaDisplayUrl({
      ...withThumbnail,
      thumbnails: [{ url: "https://media.njpbs.org/wide.webp", width: 480, height: 40 }],
    }, 104, 104)).toBe(withThumbnail.url);
    expect(mediaDisplayUrl({ ...assets[0], thumbnails: [{ url: "http://evil.test/a.webp", width: 480, height: 270 }] }, 104))
      .toBe(assets[0].url);
    expect(mediaAssetSummary("studio-one", { ...withThumbnail, animated: true }).animated).toBe(true);
    expect(mediaAssetSummary("studio-one", { ...withThumbnail, animated: false }).animated).toBe(false);
    expect(
      mediaAssetSummary("gone", { ...assets[0], lifecycle: "tombstoned" }),
    ).toBeNull();
    expect(mediaAssetSummary("bad", { ...assets[0], version: "2" })).toBeNull();
    expect(
      mediaAssetSummary("bad-categories", {
        ...assets[0],
        categories: ["arts", "arts"],
      }),
    ).toBeNull();
    expect(
      mediaAssetSummary("no-license", { ...assets[0], license: null }),
    ).toHaveProperty("license", null);
    expect(
      mediaAssetSummary("blank-license", { ...assets[0], license: " " }),
    ).toHaveProperty("license", null);
    expect(mediaAssetSummary("bad-license", { ...assets[0], license: 7 })).toBeNull();
  });

  it("filters, counts, and searches every descriptive category assignment", () => {
    const assigned = {
      ...assets[0],
      categories: ["news", "arts"],
    };
    const query = parseMediaListRequest({
      q: "Arts desk",
      categories: ["arts"],
    });

    expect(
      selectMediaLibrary([assigned], query, 30, { arts: "Arts desk" }),
    ).toMatchObject({
      records: [assigned],
      total: 1,
      categoryCounts: { arts: 1, news: 1 },
    });
  });

  it("searches editorial fields, calculates faceted counts, and clamps paging", () => {
    const query = parseMediaListRequest({
      q: "studio",
      categories: ["news"],
      kinds: ["image"],
      sort: "name",
      direction: "asc",
      page: 99,
    });
    const selected = selectMediaLibrary(assets, query, 1);

    expect(selected.records.map((asset) => asset.id)).toEqual(["studio-one"]);
    expect(selected).toMatchObject({
      total: 1,
      allCount: 3,
      page: 1,
      pageCount: 1,
      categoryCounts: { arts: 1, news: 1 },
      kindCounts: { image: 1, document: 0 },
    });
  });

  it("finds an exact asset id first so a saved image can hydrate", () => {
    const distractor = {
      ...assets[2],
      id: "newer-image",
      name: "A newer image",
      description: "Related to studio-one",
      updatedAt: "2026-08-14T12:00:00.000Z",
    };
    const query = parseMediaListRequest({
      q: "studio-one",
      kinds: ["image"],
      sort: "updatedAt",
      direction: "desc",
      page: 1,
    });

    const selected = selectMediaLibrary([...assets, distractor], query, 1);

    expect(selected.records.map((asset) => asset.id)).toEqual(["studio-one"]);
  });

  it("binds a strong If-Match value to one asset and version", () => {
    const etag = formatMediaEtag("studio-one", 2);
    expect(etag).toMatch(/^"media\.[A-Za-z0-9_-]+\.2"$/);
    expect(parseMediaIfMatch(etag, "studio-one")).toBe(2);
    expect(parseMediaIfMatch(etag, "annual-report")).toBeNull();
    expect(parseMediaIfMatch(`W/${etag}`, "studio-one")).toBeNull();
    expect(parseMediaIfMatch("*", "studio-one")).toBeNull();
    expect(parseMediaIfMatch(`${etag}, ${etag}`, "studio-one")).toBeNull();
  });
});
