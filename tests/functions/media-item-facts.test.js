// Functions test group: unit
import { expect, it } from "vitest";
import resolver from "../../functions/lib/media-asset-resolver.js";

const { mediaItemFacts } = resolver;
const image = { backend: "r2", id: "image-1" };

it("gives a list row the smallest stored picture of an image", () => {
  const thumbnails = [{ url: "https://example.org/960.jpg", width: 960 }, { url: "https://example.org/480.jpg", width: 480 }];
  expect(mediaItemFacts(image, { name: "Council", kind: "image", thumbnails })).toEqual({
    itemName: "Council", itemKind: "image", itemThumbnail: "https://example.org/480.jpg",
  });
  expect(thumbnails[0].width).toBe(960);
});

it("gives no picture for an image without one, or for a video", () => {
  expect(mediaItemFacts(image, { name: "Council", kind: "image" }).itemThumbnail).toBeNull();
  expect(mediaItemFacts({ backend: "s3", sourceId: "video-library", id: "video-1" }, { name: "Clip" })).toEqual({
    itemName: "Clip", itemKind: "video", itemThumbnail: null,
  });
});
