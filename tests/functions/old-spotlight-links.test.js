import { beforeEach, expect, it } from "vitest";
import { oldLinks, scanOldSpotlightLinks } from "../../scripts/scan-old-spotlight-links.mjs";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const firestore = isolatedFirestore("old-spotlight-links");
const old = "https://www.njspotlightnews.org";

beforeEach(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  await clearEmulatorFirestore(
    `http://${host}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
    { method: "DELETE" },
  );
});

it("knows a link to the old site in each form, and no other text", () => {
  const found = (text) => [...oldLinks(text)].map(({ host, kind }) => `${host} ${kind}`);
  expect(
    found(`<a href="${old}/2024/05/rail-road/">One</a> and NJSpotlight.com, http://njspotlightnews.org/feed/`),
  ).toEqual(["www.njspotlightnews.org page", "njspotlight.com home", "njspotlightnews.org feed"]);
  expect(found(`${old}/?post_type=njt_video&amp;p=123 and ${old}/?s=water`)).toEqual([
    "www.njspotlightnews.org page",
    "www.njspotlightnews.org home",
  ]);
  expect(found(`${old}/wp-content/uploads/sites/123/2024/05/rail.jpg`)).toEqual(["www.njspotlightnews.org file"]);
  expect(found(`https://share.example/?u=${encodeURIComponent(`${old}/2024/05/rail-road/`)}`)).toEqual([
    "www.njspotlightnews.org page",
  ]);
  expect(found("See @njspotlight.com and https://mynjspotlight.com")).toEqual([]);
});

it("counts the old links by place and changes nothing", async () => {
  const documents = {
    "cmsPosts/one": {
      slug: "one",
      published: { blocks: [{ data: { url: `${old}/a/` } }, { data: { url: `${old}/b/` } }] },
    },
    "cmsPosts/two": { slug: "two", published: { blocks: [{ data: { url: `${old}/c/` } }] } },
    "cmsSettings/site-navigation": { items: [{ label: "News", href: old }] },
    // The import keeps the old address of each story here.
    "spotlightArchiveStories/wp-1": { slug: "three", record: { permalink: `${old}/d/` } },
    "cmsDatasets/towns/releases/r1/revisions/1": { release: { source: { url: `${old}/wp-content/uploads/a.pdf` } } },
    "cmsVersionHistory/x": { before: `${old}/e/` },
  };
  for (const [path, data] of Object.entries(documents)) await firestore.doc(path).set(data);
  const host = "www.njspotlightnews.org";
  expect(await scanOldSpotlightLinks(firestore)).toEqual({
    documents: 5,
    links: 5,
    rows: [
      {
        place: "cmsDatasets releases",
        field: "release.source.url",
        host,
        kind: "file",
        links: 1,
        documents: 1,
        examples: ["cmsDatasets/towns/releases/r1/revisions/1"],
      },
      {
        place: "cmsPosts",
        field: "published.blocks[].data.url",
        host,
        kind: "page",
        links: 3,
        documents: 2,
        examples: ["one", "two"],
      },
      {
        place: "cmsSettings/site-navigation",
        field: "items[].href",
        host,
        kind: "home",
        links: 1,
        documents: 1,
        examples: ["site-navigation"],
      },
    ],
  });
  for (const [path, data] of Object.entries(documents)) expect((await firestore.doc(path).get()).data()).toEqual(data);
});
