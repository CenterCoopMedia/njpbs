import { describe, expect, it, vi } from "vitest";
import { feedImage, feedImageSource } from "../packages/content-core/src/feed-image";
import { ReleaseRateRefusal } from "../cms-api/src/public-release-rate-control";
import { createFeedImageReader, FEED_IMAGE_CACHE } from "../workers/src/public-feed-image";

const origin = "https://njpbs.org";
const file = `news-photos/asset_1/${"a".repeat(64)}.webp`;
const source = `https://media.njpbs.org/cms-media/${file}`;
const path = `/feeds/images/${file}.jpg`;
const SHORT = "public, max-age=60";

function harness({
  media = async () => new Response("webp", { headers: { "content-type": "image/webp" } }),
  convert = async () => new Response("jpeg", { headers: { "content-type": "image/jpeg" } }),
  admission = async () => {},
  binding = true,
}: {
  media?: (url: string, method: string) => Promise<Response>;
  convert?: () => Promise<Response>;
  admission?: () => Promise<void>;
  binding?: boolean;
} = {}) {
  const stored = new Map<string, Response>();
  // On the real site a copy comes back with the zone's Browser Cache TTL.
  const match = async (key: Request) => {
    const copy = stored.get(key.url)?.clone();
    copy?.headers.set("cache-control", "public, max-age=31536000");
    return copy;
  };
  const cache = { match, put: async (key: Request, value: Response) => void stored.set(key.url, value) };
  const tasks: Promise<unknown>[] = [];
  const readMedia = vi.fn(media);
  const admit = vi.fn(admission);
  const transform = vi.fn();
  const output = vi.fn(async () => {
    const response = await convert();
    return { response: () => response, contentType: () => response.headers.get("content-type"), image: () => response.body };
  });
  const chain = { transform: (options: unknown) => (transform(options), chain), output };
  const images = binding ? { input: () => chain } : undefined;
  const serve = createFeedImageReader({
    origin, cache, admit, readMedia, images: images as never, waitUntil: task => tasks.push(task),
  } as unknown as Parameters<typeof createFeedImageReader>[0]);
  const get = async (address = path, method = "GET") => {
    const response = await serve(new Request(`${origin}${address}`, { method }));
    await Promise.all(tasks);
    return response!;
  };
  return { admit, get, output, readMedia, serve, stored, transform };
}

describe("feed image addresses (#1184)", () => {
  it("leads from the stored file to one JPEG address and back", () => {
    expect(feedImage({ url: source, width: 3000, height: 2001 }, `${origin}/`)).toEqual({
      url: origin + path, mimeType: "image/jpeg", width: 1200, height: 800,
    });
    expect(feedImage({ url: source, width: 764, height: 430 }, origin)).toMatchObject({ width: 764, height: 430 });
    expect(feedImageSource(path)).toBe(source);
  });
  it("names the stored file itself for other files and a small JPEG", () => {
    const jpeg = source.replace(".webp", ".jpg");
    expect(feedImage({ url: jpeg, width: 1200, height: 675 }, origin)).toBeNull();
    expect(feedImage({ url: jpeg, width: 1201, height: 675 }, origin)).not.toBeNull();
    for (const url of [
      source.replace(".webp", ".gif"),
      source.replace("news-photos", "spotlight"),
      source.replace("media.njpbs.org", "media.example.org"),
      `${source}?width=1`,
    ])
      expect(feedImage({ url, width: 3000, height: 2000 }, origin)).toBeNull();
  });
});

describe("feed image reader (#1184)", () => {
  it("converts a stored file once and serves the edge copy with the same browser time", async () => {
    const { admit, get, output, readMedia, transform } = harness();
    for (const method of ["GET", "GET", "HEAD"]) {
      const response = await get(path, method);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/jpeg");
      expect(response.headers.get("content-length")).toBe("4");
      expect(response.headers.get("cache-control")).toBe(FEED_IMAGE_CACHE);
      expect(await response.text()).toBe(method === "HEAD" ? "" : "jpeg");
    }
    expect(output).toHaveBeenCalledTimes(1);
    expect(output).toHaveBeenCalledWith({ format: "image/jpeg", quality: 82 });
    expect(transform).toHaveBeenCalledWith(expect.objectContaining({ width: 1200, fit: "scale-down" }));
    expect(admit).toHaveBeenCalledTimes(1);
    expect(readMedia.mock.calls.every(([url]) => url === source)).toBe(true);
  });
  it("stops the edge copy as soon as the stored file is gone", async () => {
    let status = 200;
    const { get, output } = harness({ media: async () => new Response(status === 200 ? "webp" : null, { status }) });
    expect((await get()).status).toBe(200);
    status = 404;
    const gone = await get();
    expect(gone.status).toBe(404);
    expect(gone.headers.get("cache-control")).toBe(SHORT);
    expect(output).toHaveBeenCalledTimes(1);
  });
  it("answers 404 with no conversion when no such file is stored", async () => {
    const { admit, get, output } = harness({ media: async () => new Response(null, { status: 404 }) });
    expect((await get()).status).toBe(404);
    expect(admit).not.toHaveBeenCalled();
    expect(output).not.toHaveBeenCalled();
  });
  it.each([
    `${path}?width=99`,
    path.replace("a".repeat(64), "a".repeat(63)),
    path.replace("news-photos", "spotlight"),
    path.replace(".webp.jpg", ".webp"),
    path.replace(".webp", ".gif"),
    "/feeds/images/",
  ])("answers 404 without a read of the file for %s", async address => {
    const { get, readMedia } = harness();
    expect((await get(address)).status).toBe(404);
    expect(readMedia).not.toHaveBeenCalled();
  });
  it.each([
    ["the conversion fails", { convert: async () => { throw new Error("9422"); } }],
    ["the conversion gives no bytes", { convert: async () => new Response(null, { headers: { "content-type": "image/jpeg" } }) }],
    ["the conversion gives another type", { convert: async () => new Response("x", { headers: { "content-type": "image/webp" } }) }],
    ["the picture stops in the middle", { convert: async () => new Response(
      new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(3)); controller.error(new Error("cut")); } }),
      { headers: { "content-type": "image/jpeg" } }) }],
    ["the Worker has no Images binding", { binding: false }],
    ["the media host fails", { media: async () => new Response(null, { status: 503 }) }],
    ["the media host does not answer", { media: async () => { throw new Error("timeout"); } }],
    ["the file is too large", { media: async () => new Response("webp", { headers: { "content-length": "20000001" } }) }],
  ] as [string, Parameters<typeof harness>[0]][])("leads to the stored file when %s", async (_name, options) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { get, stored } = harness(options);
    const response = await get();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(source);
    expect(response.headers.get("cache-control")).toBe(SHORT);
    expect(stored.size).toBe(0);
  });
  it("starts no conversion above the request rate, refuses other methods and leaves other addresses alone", async () => {
    const limited = harness({ admission: async () => { throw new ReleaseRateRefusal(429); } });
    expect((await limited.get()).status).toBe(429);
    expect(limited.output).not.toHaveBeenCalled();
    const { get, serve } = harness();
    expect((await get(path, "POST")).status).toBe(405);
    expect(await serve(new Request(`${origin}/feeds/news.xml`))).toBeNull();
    expect(await serve(new Request(`https://other.example${path}`))).toBeNull();
  });
});
