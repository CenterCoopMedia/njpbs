import { describe, expect, it } from "vitest";
import {
  projectPublishedProgramIndexRead,
  projectPublishedProgramRead,
  projectPublishedRecordRead,
} from "../src/lib/published-record-render";
import { now, recordAsset, recordDocument, recordRead, rendererSha } from "./fixtures/published-records/fixtures";

describe("compiled Program/Event immutable inputs", () => {
  it.each(["programs", "events"] as const)(
    "projects %s details, aliases and index with exact context",
    async (family) => {
      const read = recordRead(family);
      const document = read.documents[0];
      const canonical = `/${family}/${document.published.metadata.slug}/`;
      const alias = `/${family}/${document.published.metadata.previousSlugs[0]}/`;
      for (const path of [
        canonical,
        alias,
        `/${family}/`,
        ...(family === "programs"
          ? ["/shows/", canonical.replace("programs", "shows"), alias.replace("programs", "shows")]
          : []),
      ]) {
        const content = await projectPublishedRecordRead(read, path, rendererSha, now);
        expect(content?.target.pagePath).toBe(path);
        expect(content?.target.contextDigest).toBe(read.sourceSeal.contextDigest);
        expect(JSON.stringify(content)).not.toContain("PRIVATE");
        expect(Object.isFrozen(content)).toBe(true);
      }
      expect(await projectPublishedRecordRead(read, `/${family}/unknown/`, rendererSha, now)).toBeNull();
    },
  );
  it.each(["programs", "events"] as const)(
    "omits all withdrawn %s aliases and retains an empty index",
    async (family) => {
      const read = recordRead(family, rendererSha, "withdrawn");
      const document = read.documents[0];
      const bases = family === "programs" ? ["programs", "shows"] : ["events"];
      for (const base of bases) {
        for (const slug of [document.published.metadata.slug, ...document.published.metadata.previousSlugs]) {
          expect(await projectPublishedRecordRead(read, `/${base}/${slug}/`, rendererSha, now)).toBeNull();
        }
        const content = await projectPublishedRecordRead(read, `/${base}/`, rendererSha, now);
        expect(content?.programs).toEqual([]);
        expect(content?.events).toEqual([]);
        expect(content?.target.documentId).toBeNull();
        expect(content?.target.sourceVersion).toBeNull();
      }
    },
  );
  it.each(["programs", "events"] as const)("keeps a genuinely empty %s family renderable", async (family) => {
    const content = await projectPublishedRecordRead(
      recordRead(family, rendererSha, "empty"),
      `/${family}/`,
      rendererSha,
      now,
    );
    expect(content?.programs).toEqual([]);
    expect(content?.events).toEqual([]);
    expect(content?.target.renderedAt).toBe(now.toISOString());
  });
  it("refuses wrong, incomplete, duplicated and colliding family snapshots", async () => {
    const read = recordRead("programs");
    await expect(
      projectPublishedRecordRead({ ...read, complete: false }, "/programs/", rendererSha, now),
    ).rejects.toThrow();
    await expect(
      projectPublishedRecordRead(
        { ...read, documents: [...read.documents, read.documents[0]] },
        "/programs/",
        rendererSha,
        now,
      ),
    ).rejects.toThrow();
    const other = recordDocument("program", "program-two");
    other.published.metadata.previousSlugs = [read.documents[0].published.metadata.slug];
    await expect(
      projectPublishedRecordRead({ ...read, documents: [...read.documents, other] }, "/programs/", rendererSha, now),
    ).rejects.toThrow();
    await expect(projectPublishedRecordRead(read, "/events/", rendererSha, now)).rejects.toThrow();
  });
  it("rejects source/context races and unsafe media/URLs", async () => {
    const read = recordRead("programs");
    await expect(projectPublishedRecordRead(read, "/programs/", "b".repeat(40), now)).rejects.toThrow();
    await expect(
      projectPublishedRecordRead(
        { ...read, sourceSeal: { ...read.sourceSeal, contextDigest: "f".repeat(64) } },
        "/programs/",
        rendererSha,
        now,
      ),
    ).rejects.toThrow();
    const metadata = read.documents[0].published.metadata;
    if (!("watchUrl" in metadata)) throw new Error("Expected Program fixture");
    metadata.watchUrl = "https://evil.example/watch";
    await expect(projectPublishedRecordRead(read, "/programs/", rendererSha, now)).rejects.toThrow();
    const events = recordRead("events");
    events.assets[0].url = "javascript:alert(1)";
    await expect(projectPublishedRecordRead(events, "/events/", rendererSha, now)).rejects.toThrow();
  });
  it("renders one edited Program with the prepared key art only when the build described it exactly", async () => {
    const { id: assetId, ...art } = recordAsset("jpeg");
    const file = (format: string) => `/_astro/art.${format}`;
    const keyArt = {
      programId: "program-one",
      sourceVersion: 6,
      original: { assetId, ...art },
      content: {
        ...art,
        url: file("jpeg"),
        srcset: `${file("jpeg")} 960w`,
        sizes: "100vw",
        sources: [
          { type: "image/avif", srcset: `${file("avif")} 960w` },
          { type: "image/webp", srcset: `${file("webp")} 960w` },
        ],
      },
    };
    const read = {
      ...recordRead("programs", rendererSha, "mixed", "jpeg"),
      kind: "published-program",
      programKeyArt: keyArt,
    };
    const path = "/programs/current-program-one/";
    const project = (value: unknown, route = path) => projectPublishedProgramRead(value, route, rendererSha, now);
    expect((await project(read)).programKeyArt).toEqual(keyArt.content);
    for (const original of [
      { assetId: "other" },
      { url: `${art.url}?v=2` },
      { mimeType: "image/png" },
      { width: 961 },
      { height: 541 },
      { credit: "New" },
    ]) {
      const other = { ...keyArt, original: { ...keyArt.original, ...original } };
      expect((await project({ ...read, programKeyArt: other })).programKeyArt).toEqual(art);
    }
    expect((await project({ ...read, programKeyArt: { ...keyArt, sourceVersion: 8 } })).programKeyArt).toEqual(art);
    expect((await project({ ...read, programKeyArt: undefined })).programKeyArt).toEqual(art);
    await expect(project(read, "/programs/")).rejects.toThrow();
    // The build suppresses this logo on this page, so it lists no art for it.
    const logo = "8ba39d8d-adc2-47d9-af5f-c07dcdf3f10b",
      suppressed = structuredClone({ ...read, programKeyArt: undefined });
    Object.assign(suppressed.documents[0].published.metadata, { slug: "state-of-the-arts", keyArtAssetId: logo });
    suppressed.assets[0].id = logo;
    expect((await project(suppressed, "/programs/state-of-the-arts/")).programKeyArt).toBeNull();
    await expect(
      project({ ...read, documents: [...read.documents, recordDocument("program", "program-two")] }),
    ).rejects.toThrow();

    // The list takes the same description, and shows the original image where the description differs or is missing.
    const list = (value: object) =>
      projectPublishedProgramIndexRead(
        { ...read, programKeyArt: undefined, kind: "published-program-index", ...value },
        rendererSha,
        now,
      );
    const prepared = await list({
      documents: [...read.documents, recordDocument("program", "program-two")],
      programGridArt: [keyArt],
    });
    expect(prepared.target).toMatchObject({ pagePath: "/programs/", documentId: null });
    expect(prepared.programs.map((program) => program.programId)).toEqual(["program-one", "program-two"]);
    expect(prepared.programGridArt?.[0]).toEqual({ programId: "program-one", image: keyArt.content });
    for (const programGridArt of [[], [{ ...keyArt, original: { ...keyArt.original, assetId: "other" } }]])
      expect((await list({ programGridArt })).programGridArt).toEqual([{ programId: "program-one", image: art }]);
    expect((await list({ ...suppressed, kind: "published-program-index", programGridArt: [] })).programGridArt).toEqual(
      [],
    );
    await expect(list({ programGridArt: undefined })).rejects.toThrow();
    await expect(list({ kind: "published-program", programGridArt: [] })).rejects.toThrow();
  });
});
