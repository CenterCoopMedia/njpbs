import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { getImage } from "astro:assets";
import { resolveCmsResponsiveImage } from "../lib/cms-responsive-image";
import { isIncorrectProgramArtwork } from "../lib/program-artwork";

export const prerender = true;

/** The art each Program page shows, for a reader that renders an edited Program before the next full build. */
export const GET: APIRoute = async () => {
  const programs = [];
  for (const { data: program } of await getCollection("cmsPrograms")) {
    const art = program.keyArt;
    if (!art || isIncorrectProgramArtwork(program.path, art)) continue;
    const { url, mimeType, width, height, credit, srcset, sizes, sources } = await resolveCmsResponsiveImage(
      art,
      "content",
      getImage,
    );
    programs.push({
      programId: program.programId,
      sourceVersion: program.sourceVersion,
      original: {
        assetId: art.assetId,
        url: art.url,
        mimeType: art.mimeType,
        width: art.width,
        height: art.height,
        credit: art.credit,
      },
      content: { url, mimeType, width, height, credit, srcset, sizes, sources },
    });
  }
  return new Response(`${JSON.stringify({ schemaVersion: 1, programs })}\n`, {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};
