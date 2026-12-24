// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardImage } from "../../packages/content-core/src/cms-image-variants";
import { portraitImage } from "../src/lib/author-portrait-display";
import { projectAuthorPhoto } from "../src/lib/cms-authors-projection";
import { resolveCmsPostAssets, resolveCmsResponsiveImage } from "../src/lib/cms-responsive-image";

const hash = "a".repeat(64);
const directory = "https://media.njpbs.org/cms-media/general/asset-one/";
const url = `${directory}${hash}.webp`;
const file = (width: number, height: number) => ({ url: `${directory}thumbs/${hash}-w${width}.webp`, width, height });
const photo = {
  url,
  mimeType: "image/webp",
  width: 6000,
  height: 4000,
  thumbnails: [file(480, 320), file(960, 640), file(1600, 1067)],
};
const frames = [
  { media: "(max-width: 640px)", width: "calc(100vw - 2rem)", height: 256 },
  { width: "22rem", height: 560 },
];

describe("cardImage", () => {
  it("names the recorded small files and never a large original", () => {
    expect(cardImage(photo, frames)).toEqual({
      src: file(960, 640).url,
      srcset: photo.thumbnails.map((item) => `${item.url} ${item.width}w`).join(", "),
      // A frame of 560 px by 22rem shows the middle of an 840 px wide picture.
      sizes: "(max-width: 640px) max(calc(100vw - 2rem), 384px), max(22rem, 840px)",
      width: 6000,
      height: 4000,
    });
  });

  it("offers an original under 960 px, because no larger small file exists", () => {
    const small = { ...photo, width: 900, height: 600, thumbnails: [file(480, 320)] };
    expect(cardImage(small, frames)).toMatchObject({ src: url, srcset: `${file(480, 320).url} 480w, ${url} 900w` });
  });

  it("does not offer an original of 960 px or more when a small file is missing", () => {
    const partial = { ...photo, thumbnails: [file(480, 320)] };
    expect(cardImage(partial, frames)).toMatchObject({ src: file(480, 320).url, srcset: `${file(480, 320).url} 480w` });
  });

  it("keeps the original of a photo that has no small file", () => {
    expect(cardImage({ ...photo, thumbnails: [] }, frames)).toEqual({ src: url, width: 6000, height: 4000 });
  });
});

describe("staff photos", () => {
  it("carry their small files from the published profile to the page", () => {
    const projected = projectAuthorPhoto({ ...photo, assetId: "asset-one", focalPoint: { x: 0.5, y: 0.5 } })!;
    expect(projected.thumbnails).toEqual(photo.thumbnails);
    expect(portraitImage(projected, frames).src).toBe(file(960, 640).url);
  });

  it("use the one display address of a bundle without small files", () => {
    const { thumbnails, ...retained } = photo;
    const displayUrl = thumbnails[1].url;
    expect(portraitImage({ ...retained, displayUrl }, frames)).toEqual({ src: displayUrl, width: 6000, height: 4000 });
  });
});

describe("photos in Post blocks", () => {
  const unchanged = async ({ src }: { src: string }) => ({ src, srcSet: { attribute: "" } });
  const asset = { id: "asset-one", ...photo };

  it("use small files for a card and keep the original for a content photo", async () => {
    const grid = await resolveCmsResponsiveImage(asset, "grid", unchanged);
    expect(grid.url).toBe(file(960, 640).url);
    expect(grid.srcset).not.toContain(`${url} `);
    const content = await resolveCmsResponsiveImage(asset, "content", unchanged, "45rem");
    expect(content).toMatchObject({ url, sizes: "45rem" });
    expect(content.srcset).toMatch(new RegExp(`${hash}-w480\\.webp 480w, .*${hash}\\.webp 6000w$`));
  });

  const image = { assetId: "asset-one", alt: "A photo" };
  const small = file(960, 640).url;
  it.each([
    ["a photo in the text", { type: "image", data: image }, url],
    ["a gallery of two", { type: "image_gallery", data: { images: [image, image] } }, url],
    ["a scroll story", { type: "scroll_story", data: { steps: [{ text: "Step", ...image }] } }, url],
    ["a gallery of three", { type: "image_gallery", data: { images: [image, image, image] } }, small],
    ["a card", { type: "card_grid", data: { cards: [{ title: "Card", imageAssetId: "asset-one" }] } }, small],
  ])("have the size of their place: %s", async (_name, block, src) => {
    const blocks = [{ id: "photo", visible: true, ...block }] as never;
    const [shown] = [...(await resolveCmsPostAssets(blocks, { "asset-one": asset })).values()];
    expect(shown.url).toBe(src);
    // 84rem is the widest Post layout, so no full-width photo is enlarged.
    expect(shown.sizes === "min(calc(100vw - 2rem), 84rem)").toBe(src === url);
  });
});

/** Image tags that may take an address from data without cardImage or portraitImage. */
const OTHER_ADDRESSES: Record<string, string> = {
  "components/InteractiveDataPost.astro hero.url": "lead photo with cmsImageSources",
  "components/MultimediaFeaturePost.astro hero.url": "lead photo with cmsImageSources",
  "components/SpecialReportPost.astro hero.url": "lead photo with cmsImageSources",
  "components/PostPage.astro hero.url": "lead photo with cmsImageSources",
  "components/StoryListBox.astro item.image.url": "projectStoryList already names a small file",
  "components/ProgramPage.astro art.url": "the one main picture of a Program page",
  "components/PublicSubpage.astro card.image": "an address without recorded files",
  "components/UnderwritingSlot.astro shown.url": "sponsor art at its supplied size",
  "components/record-cards/EventCard.astro event.image.url": "Event records do not carry small files here",
  "components/record-cards/NewsletterCard.astro image.url": "Newsletter records do not carry small files here",
  "components/record-cards/ProgramCard.astro program.art.url": "Program records do not carry small files here",
  "components/record-cards/SponsorCard.astro sponsor.logoUrl": "a logo",
  "islands/NJHero.astro fallbackSrc": "a file of this site",
  "pages/404.astro card.image": "a file of this site",
  "pages/_design-system.astro asset.path": "a file of this site",
  "pages/events/[...slug].astro event.image.url": "the one main picture of an Event page",
  "pages/programs/[...index].astro image.url": "Program records do not carry small files here",
  "pages/watch/programs/[...slug].astro program.image ? pbsImageAtWidth(program.image, 960) : pbsArtworkFallback":
    "PBS makes the 960 px file",
  "pages/watch/programs/[...slug].astro episode.image ? pbsImageAtWidth(episode.image, 960) : pbsArtworkFallback":
    "PBS makes the 960 px file",
};

it("lets no new image tag take an original address (#2241)", () => {
  const root = new URL("../src/", import.meta.url);
  const found = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".astro"))
    .flatMap((path) =>
      [...readFileSync(new URL(encodeURI(path), root), "utf8").matchAll(/<img\b[^>]*?\ssrc=\{([^}]+)\}/g)].map(
        (match) => `${path} ${match[1]}`,
      ),
    );
  expect([...new Set(found)].sort()).toEqual(Object.keys(OTHER_ADDRESSES).sort());
});
