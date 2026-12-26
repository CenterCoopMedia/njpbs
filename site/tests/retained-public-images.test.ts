// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertRetainedPreviewImages,
  freezeRetainedPublicImages,
  installRetainedPublicImages,
} from "../scripts/retained-public-images";
import { resolveCmsResponsiveImage } from "../src/lib/cms-responsive-image";

let directory: string;
const identity = { buildBatchId: `post-background-${"1".repeat(20)}-${"a".repeat(64)}`, commitSha: "b".repeat(40) };
const urls = ["https://media.njpbs.org/cms-media/fixture/original.webp", "https://njpbs.org/brand/spotlight/watch.jpg"];
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "retained-images-"));
  await writeFile(
    path.join(directory, "input.json"),
    JSON.stringify({
      posts: [
        {
          slug: "offline-post",
          blocks: [
            { id: "signup", type: "newsletter_signup", visible: true, data: { newsletterIds: ["cms", "brand"] } },
          ],
          assets: {
            unused: {
              url: "https://media.njpbs.org/cms-media/fixture/unused-body.webp",
              mimeType: "image/webp",
              width: 640,
              height: 360,
            },
          },
        },
      ],
      recordCards: urls.map((url, index) => ({
        kind: "newsletter",
        id: index ? "brand" : "cms",
        newsletter: {
          card: { signupUrl: "https://example.test/join", imageAssetId: index ? "brand" : "cms" },
          image: { url, mimeType: index ? "image/jpeg" : "image/webp", width: 640, height: 360 },
        },
      })),
    }),
  );
  for (const file of ["launch-media-manager.json", "spotlight-news.json", "schedule.json"])
    await writeFile(path.join(directory, file), "{}");
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});
const online = () =>
  vi.fn(
    async (url: string | URL | Request) =>
      new Response(String(url).endsWith(".jpg") ? "brand-bytes" : "cms-bytes", {
        headers: { "content-type": String(url).endsWith(".jpg") ? "image/jpeg" : "image/webp" },
      }),
  );

it("freezes a Post's remote CMS image and brand JPG and replays the original bytes without the provider", async () => {
  const provider = online();
  const files = await freezeRetainedPublicImages(directory, identity, provider);
  expect(files).toHaveLength(3);
  expect(provider.mock.calls.map(([url]) => url)).toEqual([...urls].sort());
  const network = vi.fn(async () => {
    throw new Error("No network in retained replay");
  });
  vi.stubGlobal("fetch", network);
  const restore = await installRetainedPublicImages(path.join(directory, "remote-images.json"), identity);
  try {
    expect(await (await fetch(new Request(urls[0]))).text()).toBe("cms-bytes");
    expect(await (await fetch(urls[1])).text()).toBe("brand-bytes");
    await expect(fetch("https://media.njpbs.org/cms-media/fixture/not-retained.webp")).rejects.toThrow(
      "missing from retained input",
    );
    expect(network).not.toHaveBeenCalled();
  } finally {
    restore();
  }
  expect(globalThis.fetch).toBe(network);
});

it("rejects changed bytes and another source before installing a fetch adapter", async () => {
  await freezeRetainedPublicImages(directory, identity, online());
  const manifestPath = path.join(directory, "remote-images.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  await expect(installRetainedPublicImages(manifestPath, { ...identity, commitSha: "c".repeat(40) })).rejects.toThrow(
    "identity differs",
  );
  await writeFile(path.join(directory, manifest.images[0].file), "wrong bytes");
  await expect(installRetainedPublicImages(manifestPath, identity)).rejects.toThrow(/file|bytes differ/);
});

it("refuses redirects outside the public image allowlist without fetching their destination", async () => {
  const provider = vi.fn(
    async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/metadata" } }),
  );
  await expect(freezeRetainedPublicImages(directory, identity, provider)).rejects.toThrow("outside the allowlist");
  expect(provider).toHaveBeenCalledOnce();
});

it("refuses credential-bearing or mutable image URLs instead of falling through to the network", async () => {
  await freezeRetainedPublicImages(directory, identity, online());
  const network = vi.fn(async () => new Response("must not fetch"));
  vi.stubGlobal("fetch", network);
  const restore = await installRetainedPublicImages(path.join(directory, "remote-images.json"), identity);
  try {
    await expect(fetch(`${urls[0]}?token=synthetic-token`)).rejects.toThrow("Invalid retained public image URL");
    expect(network).not.toHaveBeenCalled();
  } finally {
    restore();
  }
  const input = JSON.parse(await readFile(path.join(directory, "input.json"), "utf8"));
  input.recordCards[0].newsletter.image.url = `${urls[0]}?token=synthetic-token`;
  await writeFile(path.join(directory, "input.json"), JSON.stringify(input));
  const provider = online();
  await expect(freezeRetainedPublicImages(directory, identity, provider)).rejects.toThrow(
    "credentials or mutable arguments",
  );
  expect(provider).not.toHaveBeenCalled();
});

it("rejects non-image responses before committing the image catalog", async () => {
  await expect(
    freezeRetainedPublicImages(
      directory,
      identity,
      vi.fn(async () => new Response("error body", { headers: { "content-type": "text/plain" } })),
    ),
  ).rejects.toThrow("MIME type differs");
  await expect(readFile(path.join(directory, "remote-images.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("excludes unused Post originals even when their count exceeds the optimizer catalog bound", async () => {
  await writeFile(
    path.join(directory, "input.json"),
    JSON.stringify({
      posts: [
        {
          blocks: [],
          assets: Object.fromEntries(
            Array.from({ length: 300 }, (_, index) => [
              String(index),
              {
                url: `https://media.njpbs.org/cms-media/fixture/unused-${index}.webp`,
                mimeType: "image/webp",
                width: 640,
                height: 360,
              },
            ]),
          ),
        },
      ],
    }),
  );
  const provider = online();
  expect(await freezeRetainedPublicImages(directory, identity, provider)).toEqual(["remote-images.json"]);
  expect(provider).not.toHaveBeenCalled();
});

it("gives the next image a fresh deadline after a completed image's signal expires", async () => {
  const controllers: AbortController[] = [];
  const deadlines = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });
  const provider = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new Error("Previous image deadline was reused");
    const response = new Response("complete-image", { headers: { "content-type": "image/webp" } });
    if (provider.mock.calls.length === 1) controllers[0].abort();
    return response;
  });
  try {
    await freezeRetainedPublicImages(directory, identity, provider);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(deadlines).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls[0][1]?.signal).not.toBe(provider.mock.calls[1][1]?.signal);
    expect(deadlines).toHaveBeenCalledWith(120_000);
  } finally {
    deadlines.mockRestore();
  }
});

describe("one page over a limit", () => {
  const MiB = 1024 * 1024;
  const file = (name: string) => `https://media.njpbs.org/cms-media/fixture/${name}/${"a".repeat(64)}`;
  const picture = (name: string, extra = {}) => ({
    url: `${file(name)}.jpg`,
    mimeType: "image/jpeg",
    width: 4000,
    height: 3000,
    ...extra,
  });
  const small = (name: string) => ({
    thumbnails: [
      [480, 360],
      [960, 720],
      [1600, 1200],
    ].map(([width, height]) => ({
      url: file(name).replace(/\/([a-f0-9]{64})$/, `/thumbs/$1-w${width}.webp`),
      width,
      height,
    })),
  });
  const page = (path: string, assets: Record<string, unknown>) => ({
    path,
    blocks: Object.keys(assets).map((id) => ({
      id: `block-${id}`,
      type: "image",
      visible: true,
      data: { assetId: id, alt: "" },
    })),
    assets,
  });
  const bundle = async (value: Record<string, unknown>) => {
    const input = { posts: [], recordCards: [], receipt: identity, ...value };
    await writeFile(path.join(directory, "input.json"), JSON.stringify(input));
    return input as never;
  };
  const provider = (sizes: Record<string, number>) =>
    vi.fn(async (url: string | URL | Request) => {
      const name = Object.keys(sizes).find((key) => String(url).includes(`/fixture/${key}/`))!;
      return new Response(new Uint8Array(sizes[name]).fill(name.charCodeAt(0)), {
        headers: { "content-type": String(url).endsWith(".webp") ? "image/webp" : "image/jpeg" },
      });
    });

  it("leaves out the pictures over the total, names their page, and keeps the rest and the programs", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const names = ["a", "b", "c", "d"];
    const input = await bundle({
      pages: [
        page("/gallery/", Object.fromEntries(names.map((name) => [name, picture(name)]))),
        page("/about/", { e: picture("e") }),
      ],
      programs: [{ path: "/programs/example/", keyArt: picture("p") }],
    });
    const sizes = { ...Object.fromEntries(names.map((name) => [name, 24 * MiB])), e: MiB, p: 2 * MiB };
    await freezeRetainedPublicImages(directory, identity, provider(sizes));
    const lines = log.mock.calls.map(([line]) => JSON.parse(String(line)));
    log.mockRestore();
    expect(lines).toEqual([
      {
        event: "public_image_not_copied",
        reason: "all pictures together are over 96 MiB",
        image: `${file("d")}.jpg`,
        shownOn: ["/gallery/"],
      },
    ]);
    await assertRetainedPreviewImages(directory, input);

    const restore = await installRetainedPublicImages(path.join(directory, "remote-images.json"), identity);
    const optimizer = vi.fn(async () => ({ src: "/_astro/file.jpg", srcSet: { attribute: "" } }));
    try {
      const left = await resolveCmsResponsiveImage(picture("d", small("d")), "content", optimizer);
      expect(optimizer).not.toHaveBeenCalled();
      expect(left).toMatchObject({ url: `${file("d")}.jpg`, srcset: expect.stringContaining("-w960.webp 960w") });
      expect((await resolveCmsResponsiveImage(picture("e"), "content", optimizer)).url).toBe("/_astro/file.jpg");
    } finally {
      restore();
    }
    expect((await resolveCmsResponsiveImage(picture("d"), "content", optimizer)).url).toBe("/_astro/file.jpg");
  });

  it("leaves out a picture over 25 MiB and the pictures after the first 256", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const names = Array.from({ length: 258 }, (_, index) => `n${index}`);
    await bundle({ pages: [page("/gallery/", Object.fromEntries(names.map((name) => [name, picture(name)])))] });
    const sizes = Object.fromEntries(names.map((name, index) => [name, index ? 10 : 25 * MiB + 1]));
    await freezeRetainedPublicImages(directory, identity, provider(sizes));
    const lines = log.mock.calls.map(([line]) => JSON.parse(String(line)));
    log.mockRestore();
    expect(lines.map(({ image, reason }) => [image, reason])).toEqual([
      [`${file("n0")}.jpg`, "the picture is over 25 MiB"],
      [`${file("n257")}.jpg`, "more than 256 pictures"],
    ]);
  });

  it("reads a large overflow roster and still refuses an unlisted picture", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pages = Array.from({ length: 23 }, (_, pageIndex) => {
      const photos = Array.from({ length: 100 }, (_, index) => {
        const name = `gallery-${pageIndex}-photo-${index}`;
        return [name, picture(name)];
      });
      return page(`/gallery-${pageIndex}/`, Object.fromEntries(photos));
    });
    const input = await bundle({ pages });
    const fetchImage = vi.fn(async () => new Response("test jpeg", { headers: { "content-type": "image/jpeg" } }));
    try {
      await freezeRetainedPublicImages(directory, identity, fetchImage);
    } finally {
      log.mockRestore();
    }
    expect(fetchImage).toHaveBeenCalledTimes(256);
    const manifestPath = path.join(directory, "remote-images.json");
    const bytes = await readFile(manifestPath);
    expect(bytes.length).toBeGreaterThan(256 * 1024);
    await assertRetainedPreviewImages(directory, input);

    const manifest = JSON.parse(bytes.toString("utf8"));
    manifest.uncopied.pop();
    await writeFile(manifestPath, JSON.stringify(manifest));
    await expect(assertRetainedPreviewImages(directory, input)).rejects.toThrow("Preview media catalog is incomplete");
  });
});
