import { describe, expect, it, vi } from "vitest";
import { captionsResponse, CAPTIONS_CACHE } from "../workers/src/public-captions";

const media = "https://media.njpbs.org";
const file = `asset_1/${"a".repeat(64)}.vtt`;
const vtt = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\nHello\n";

function read(address: string, stored: () => Promise<Response> = async () => new Response(vtt), method = "GET", origin = media) {
  const readMedia = vi.fn(stored);
  return {
    readMedia,
    response: captionsResponse(new Request(`https://njpbs.org${address}`, { method }), origin, readMedia),
  };
}

describe("captions of a public library video", () => {
  it("serves the stored file as WebVTT on the site's own address, for a minute", async () => {
    const { readMedia, response } = read(`/captions/${file}`);
    const answer = (await response)!;
    expect(readMedia).toHaveBeenCalledWith(`${media}/cms-media/video/${file}`, "GET");
    expect([answer.status, await answer.text()]).toEqual([200, vtt]);
    expect(answer.headers.get("content-type")).toBe("text/vtt; charset=utf-8");
    expect(answer.headers.get("cache-control")).toBe(CAPTIONS_CACHE);
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("reads the media host of its environment", async () => {
    const { readMedia, response } = read(`/captions/${file}`, undefined, "GET", "https://dev-media.example.org");
    await response;
    expect(readMedia.mock.calls).toEqual([[`https://dev-media.example.org/cms-media/video/${file}`, "GET"]]);
  });

  it("answers a withdrawn file with 404, and a failed read with 503 that no cache keeps", async () => {
    for (const status of [404, 410]) {
      const answer = (await read(`/captions/${file}`, async () => new Response("page", { status })).response)!;
      expect([answer.status, await answer.text(), answer.headers.get("cache-control")]).toEqual([404, "", CAPTIONS_CACHE]);
    }
    const failures = [async () => new Response(null, { status: 500 }), async () => { throw new Error("timeout"); }];
    for (const failure of failures) {
      const answer = (await read(`/captions/${file}`, failure).response)!;
      expect([answer.status, answer.headers.get("cache-control")]).toEqual([503, "no-store"]);
    }
  });

  it("sends no body for HEAD and refuses other methods", async () => {
    const { readMedia, response } = read(`/captions/${file}`, async () => new Response(null), "HEAD");
    expect([(await response)!.status, await (await response)!.text(), readMedia.mock.calls[0][1]]).toEqual([200, "", "HEAD"]);
    const post = read(`/captions/${file}`, undefined, "POST");
    expect([(await post.response)!.status, post.readMedia.mock.calls.length]).toEqual([405, 0]);
  });

  it("leaves every other address to the site and never reads another file", async () => {
    const others = ["/captions/", `/captions/${file.replace(".vtt", ".mp4")}`, `/captions/x/${file}`,
      `/captions/asset_1/${"a".repeat(63)}.vtt`, `/captions/..%2F${file}`, `/video/${file}`];
    for (const address of others) {
      const { readMedia, response } = read(address);
      expect(await response).toBeNull();
      expect(readMedia).not.toHaveBeenCalled();
    }
  });
});
