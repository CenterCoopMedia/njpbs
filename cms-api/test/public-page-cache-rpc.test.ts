import { createExecutionContext, env as workerEnv } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { PublicContentEntrypoint, type CmsApiEnv } from "../src/index";

const rendererSha = "a".repeat(40);
const environment: CmsApiEnv = {
  ...workerEnv,
  PREVIEW_RENDERER: undefined,
  CMS_EDGE_ORIGIN_SECRET: "synthetic-edge",
  CMS_DEPLOYMENT_ENVIRONMENT: "production",
  FIREBASE_PROJECT_ID: "njpbs-site",
  FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site.cloudfunctions.net",
};
const entrypoint = () => new PublicContentEntrypoint(createExecutionContext(), environment);
const reply = () => ({
  kind: "context-page",
  contextReceipt: { rendererSha },
  renderContext: { pageId: "contact" },
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("carries only a fresh origin lease and caps it at 60 seconds", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(reply(), {
        headers: { "x-njpbs-public-decision-valid-until": String(now + 62_000) },
      }),
    ),
  );
  expect((await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true)).decisionCacheUntil).toBe(
    now + 60_000,
  );
});
it.each([undefined, "invalid", "1", "999999999999999999999"])(
  "ignores missing or unusable origin lifetime %s",
  async (value) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { ...reply(), decisionCacheUntil: Date.now() + 60_000 },
          {
            headers: value === undefined ? {} : { "x-njpbs-public-decision-valid-until": value },
          },
        ),
      ),
    );
    expect(
      (await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true)).decisionCacheUntil,
    ).toBeUndefined();
  },
);
it("leaves the reply shape unchanged for an older Worker that does not request a lease", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(reply(), {
        headers: { "x-njpbs-public-decision-valid-until": String(Date.now() + 60_000) },
      }),
    ),
  );
  expect(await entrypoint().getNoBuildPage("/contact/", rendererSha)).toEqual(reply());
});

it("requests Page status data only for an explicit HEAD probe", async () => {
  const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () => Response.json(reply()));
  vi.stubGlobal("fetch", fetch);
  const rpc = entrypoint();
  await rpc.getNoBuildPage("/contact/", rendererSha, "HEAD");
  await rpc.getNoBuildPage("/contact/", rendererSha, "HEAD", true, false, true);
  await expect(rpc.getNoBuildPage("/contact/", rendererSha, "GET", true, false, true)).rejects.toThrow();
  const request = { mode: "no-build-page-v1", path: "/contact/", rendererSha, method: "HEAD" };
  expect(fetch.mock.calls.map(([, options]) => JSON.parse(String(options.body)))).toEqual([
    request,
    { ...request, pageStatus: true },
  ]);
});

it("marks a read that renews a stored page", async () => {
  const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () => Response.json(reply()));
  vi.stubGlobal("fetch", fetch);
  await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true, false, false, true, true);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
    mode: "no-build-page-v1",
    path: "/contact/",
    rendererSha,
    method: "GET",
    background: true,
  });
});

const digest = "d".repeat(64);
const reuseHeaders = (now: number, reuse: Record<string, string> = {}) => ({
  "x-njpbs-public-decision-valid-until": String(now + 60_000),
  "x-njpbs-public-decision-digest": digest,
  "x-njpbs-public-decision-reuse-until": String(now + 602_000),
  ...reuse,
});
it("carries the digest and at most ten minutes of reuse to a Worker that asks for them", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(reply(), { headers: reuseHeaders(now) })),
  );
  const asked = await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true, false, false, true);
  expect([asked.decisionDigest, asked.decisionReuseUntil]).toEqual([digest, now + 600_000]);
  // An older Worker compares whole replies, so it must not see the new fields.
  const older = await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true, false, false);
  expect(Object.keys(older).sort()).toEqual(["contextReceipt", "decisionCacheUntil", "kind", "renderContext"]);
});
it.each([
  ["a digest of another shape", { "x-njpbs-public-decision-digest": "short" }],
  ["a past time", { "x-njpbs-public-decision-reuse-until": "1" }],
  ["a time that is too late", { "x-njpbs-public-decision-reuse-until": String(Date.now() + 3_600_000) }],
  ["no lease", { "x-njpbs-public-decision-valid-until": "1" }],
])("ignores reuse with %s", async (_name, headers) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { ...reply(), decisionDigest: digest, decisionReuseUntil: Date.now() + 1_000 },
        { headers: reuseHeaders(Date.now(), headers) },
      ),
    ),
  );
  const value = await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true, false, false, true);
  expect([value.decisionDigest, value.decisionReuseUntil]).toEqual([undefined, undefined]);
});
it("carries the removal digest of a published Page only", async () => {
  const headers = reuseHeaders(Date.now(), { "x-njpbs-public-decision-removal-digest": "f".repeat(64) });
  const read = async (body: object) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(body, { headers })),
    );
    return (await entrypoint().getNoBuildPage("/contact/", rendererSha, "GET", true, false, false, true))
      .decisionRemovalDigest;
  };
  expect(await read({ kind: "page", receipt: { rendererSha }, published: {} })).toBe("f".repeat(64));
  expect(await read({ ...reply(), decisionRemovalDigest: "f".repeat(64) })).toBeUndefined();
});
it("tells an edit elsewhere from a real change only when the Worker asks", async () => {
  const removal = { digest: "f".repeat(64), pageId: "contact" };
  const fetching = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
    Response.json({ kind: "decision-current", current: false, renewable: true }),
  );
  vi.stubGlobal("fetch", fetching);
  expect(await entrypoint().isPublicDecisionCurrent(digest, removal)).toBe("renewable");
  expect(JSON.parse(String(fetching.mock.calls[0][1].body))).toEqual({
    mode: "public-decision-current-v1",
    digest,
    removal,
  });
  expect(await entrypoint().isPublicDecisionCurrent(digest)).toBe(false);
  fetching.mockResolvedValueOnce(Response.json({ kind: "decision-current", current: false, renewable: "yes" }));
  expect(await entrypoint().isPublicDecisionCurrent(digest, removal)).toBe(false);
});
it("asks the origin about one digest and accepts only a plain yes", async () => {
  const fetching = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  fetching.mockResolvedValueOnce(Response.json({ kind: "decision-current", current: true }));
  vi.stubGlobal("fetch", fetching);
  expect(await entrypoint().isPublicDecisionCurrent(digest)).toBe(true);
  expect(JSON.parse(String(fetching.mock.calls[0][1].body))).toEqual({ mode: "public-decision-current-v1", digest });
  for (const body of [
    { kind: "decision-current", current: false },
    { kind: "decision-current" },
    { current: true },
    null,
  ]) {
    fetching.mockResolvedValueOnce(Response.json(body));
    expect(await entrypoint().isPublicDecisionCurrent(digest)).toBe(false);
  }
  fetching.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(entrypoint().isPublicDecisionCurrent(digest)).rejects.toThrow("Public decision service is unavailable");
  await expect(entrypoint().isPublicDecisionCurrent("short")).rejects.toThrow("Public decision request was refused");
});
