// Functions test group: unit
import { expect, it, vi } from "vitest";
import type { NoBuildPostReadOptions, NoBuildPostReply } from "../../cms-api/src/index";
import { holdLargeFiles } from "../../workers/src/held-large-files";

const path = "/search/meaning-index.json";
const one = "1".repeat(64);
const two = "2".repeat(64);
const full = (bytes: string, digest: string): NoBuildPostReply => ({
  kind: "background",
  status: 200,
  bytes,
  headers: { "x-njpbs-admission-revision": "4" },
  file: { digest, held: false },
});
const unnamed = (reply: NoBuildPostReply) => {
  delete reply.file;
  return reply;
};
const without = (digest: string): NoBuildPostReply => ({ ...full("", digest), file: { digest, held: true } });

function edge(...replies: (NoBuildPostReply | Error)[]) {
  const kept = new Map<string, Response>();
  const tasks: Promise<unknown>[] = [];
  const decide = vi.fn<Parameters<typeof holdLargeFiles>[3]>(async () => {
    const reply = replies.shift();
    if (!reply) throw new Error("No reply is left");
    if (reply instanceof Error) throw reply;
    return structuredClone(reply);
  });
  const cache = {
    match: vi.fn(async (key: RequestInfo | URL) => kept.get((key as Request).url)?.clone()),
    put: vi.fn(async (key: RequestInfo | URL, value: Response) => void kept.set((key as Request).url, value)),
  };
  const get = holdLargeFiles("https://example.org", cache, (task) => tasks.push(task), decide);
  return {
    kept,
    cache,
    decide,
    held: () => decide.mock.calls.map(([, , options]) => (options as { held?: string })?.held),
    read: async (options?: NoBuildPostReadOptions) => {
      const reply = await get(path, "GET", options);
      await Promise.all(tasks);
      return reply;
    },
    get,
  };
}

it("keeps a file once and adds its bytes to a later answer", async () => {
  const at = edge(full("T25l", one), { ...without(one), headers: { "x-njpbs-admission-revision": "5" } });
  const first = unnamed(full("T25l", one));
  expect(await at.read({ withdrawnAddresses: true })).toEqual(first);
  expect(await at.read()).toEqual({ ...first, headers: { "x-njpbs-admission-revision": "5" } });
  expect(at.held()).toEqual(["", one]);
  expect(at.decide.mock.calls[0][2]).toEqual({ withdrawnAddresses: true, held: "" });
  expect(at.cache.put).toHaveBeenCalledTimes(1);
});

it("replaces the copy when the file changed", async () => {
  const at = edge(full("T25l", one), full("VHdv", two), without(two));
  await at.read();
  expect((await at.read()).bytes).toBe("VHdv");
  expect((await at.read()).bytes).toBe("VHdv");
  expect(at.held()).toEqual(["", one, two]);
});

it("asks for the full file when the copy is damaged, gone, unreadable or slow", async () => {
  const at = edge(full("T25l", one), without(one), full("T25l", one), full("T25l", one), full("T25l", one), full("T25l", one));
  await at.read();
  const [[key, copy]] = [...at.kept];
  at.kept.set(key, new Response("T25x", copy));
  expect((await at.read()).bytes).toBe("T25l");
  at.kept.clear();
  expect((await at.read()).bytes).toBe("T25l");
  at.cache.match.mockRejectedValueOnce(new Error("Cache is unavailable"));
  expect((await at.read()).bytes).toBe("T25l");
  at.cache.match.mockReturnValueOnce(new Promise(() => {}));
  expect((await at.read()).bytes).toBe("T25l");
  expect(at.held()).toEqual(["", one, "", "", "", ""]);
});

// The cache can answer at once and still need longer than its time limit for 5 MB (#2098).
it("offers the copy before its bytes arrive, and waits for them", async () => {
  const at = edge(full("T25l", one), without(one));
  await at.read();
  const [copy] = [...at.kept.values()];
  let send!: () => void;
  const arrived = new Promise<void>((resolve) => {
    send = resolve;
  });
  const slow = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await arrived;
      controller.enqueue(new TextEncoder().encode("T25l"));
      controller.close();
    },
  });
  at.cache.match.mockResolvedValueOnce(new Response(slow, copy));
  const reply = at.read();
  await vi.waitFor(() => expect(at.decide).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 600));
  send();
  expect((await reply).bytes).toBe("T25l");
  expect(at.held()).toEqual(["", one]);
});

it("asks for the full file when the bytes of the copy never end", async () => {
  const at = edge(full("T25l", one), without(one), full("VHdv", one));
  await at.read();
  const [copy] = [...at.kept.values()];
  at.cache.match.mockResolvedValueOnce(new Response(new ReadableStream({}), copy));
  expect((await at.read()).bytes).toBe("VHdv");
  expect(at.held()).toEqual(["", one, ""]);
});

it("never serves a damaged copy, also when the second answer has no bytes", async () => {
  const at = edge(full("T25l", one), without(one), without(one));
  await at.read();
  const [[key, copy]] = [...at.kept];
  at.kept.set(key, new Response("T25x", copy));
  await expect(at.read()).rejects.toThrow("does not hold");
  expect(at.held()).toEqual(["", one, ""]);
});

it("never uses the copy without an answer that names it", async () => {
  const refused: NoBuildPostReply = { kind: "background", status: 503, bytes: "Tm8=", headers: {} };
  const at = edge(
    full("T25l", one),
    refused,
    { ...refused, status: 410 },
    { kind: "pass" },
    new Error("Public content service is unavailable"),
    without(two),
    { ...without(one), status: 503 },
  );
  await at.read();
  expect(await at.read()).toEqual(refused);
  expect(await at.read()).toEqual({ ...refused, status: 410 });
  expect(await at.read()).toEqual({ kind: "pass" });
  await expect(at.read()).rejects.toThrow("unavailable");
  await expect(at.read()).rejects.toThrow("does not hold");
  await expect(at.read()).rejects.toThrow("does not hold");
  expect(at.held()).toEqual(["", one, one, one, one, one, one]);
});

it("works with an older function and API that do not know the option", async () => {
  const old = unnamed(full("T25l", one));
  const at = edge(old, old);
  expect(await at.read()).toEqual(old);
  expect(await at.read()).toEqual(old);
  expect(at.cache.put).not.toHaveBeenCalled();
});

it("leaves every other request as it is", async () => {
  const at = edge({ kind: "pass" }, { kind: "pass" }, { kind: "pass" });
  const probe = { buildBatchId: "batch", versionId: "version" };
  await at.get("/posts/one/", "GET");
  await at.get(path, "HEAD", { withdrawnAddresses: true });
  await at.get(path, "GET", probe);
  expect(at.decide.mock.calls).toEqual([
    ["/posts/one/", "GET", undefined],
    [path, "HEAD", { withdrawnAddresses: true }],
    [path, "GET", probe],
  ]);
  expect(at.cache.match).not.toHaveBeenCalled();
});
