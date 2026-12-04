import { resolveHomeNewscastPacket } from "../../../packages/content-core/src/home-newscast-published";
import { readPublicVideoCatalog } from "./public-video-catalog";

export function externalRssProvider(value: { newscast?: unknown; videoCatalog?: unknown }, now: Date) {
  return {
    newscast: value.newscast ? resolveHomeNewscastPacket(value.newscast, now.toISOString()).episode : null,
    videoCatalog: readPublicVideoCatalog(value.videoCatalog, now),
  };
}

export type ExternalRssProvider = ReturnType<typeof externalRssProvider>;
