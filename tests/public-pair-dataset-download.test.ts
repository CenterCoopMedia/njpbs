import { afterEach, expect, it, vi } from "vitest";
import ingress, { type PublicReleaseIngressEnvironment } from "../workers/src/public-release-ingress-worker";
import devGateway from "../workers/src/staff-site-dev-worker";
import { datasetDownloadHref, type DatasetDownloadReply } from "../packages/content-core/src/dataset-downloads";
import type { DatasetDownloadRequest } from "../packages/content-core/src/datasets";
import { originFor } from "../packages/content-core/src/public-release-routing";
import { downloadableProjection } from "./fixtures/dataset-download";
import { releasePair, releaseSelector } from "./helpers/private-public-release-pair.js";

vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
afterEach(() => vi.unstubAllGlobals());

function edgeCache() {
  const stored = new Map<string, Response>();
  vi.stubGlobal("caches", { default: {
    match: async (request: Request) => stored.get(request.url)?.clone(),
    put: async (request: Request, response: Response) => { stored.set(request.url, response); },
  } });
  return stored;
}

function releaseIngress(environment: "development" | "production", lookup: () => DatasetDownloadReply) {
  const projection = downloadableProjection();
  const path = datasetDownloadHref(projection, "json");
  const origin = originFor(environment);
  const figureRequest = "/sample-figure/";
  const slot = { serve: vi.fn(async () => ({ kind: "response" as const,
    response: new Response(`<figure><a href="${path}" download>JSON</a></figure>`, { headers: { "content-type": "text/html" } }) })) };
  const getDatasetDownload = vi.fn(async (wanted: DatasetDownloadRequest, owner: string, budget: number) => {
    expect(owner).toBe(environment);
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThanOrEqual(3_000);
    expect(wanted).toEqual({ datasetId: projection.datasetId, releaseId: projection.releaseId, revision: 2, format: "json" });
    return lookup();
  });
  const env = {
    PUBLIC_PAIR_INGRESS_ENABLED: "true",
    PUBLIC_PAIR_IDENTITIES_JSON: JSON.stringify([releasePair(), releasePair("b", "b".repeat(40))].map(pair => ({ ...pair, environment }))),
    PAIR_CONTENT: {}, PAIR_SLOT_OLD: slot, PAIR_SLOT_NEW: slot,
    CMS_API: {
      consumeReleaseViewer: async () => ({ status: 200 }),
      consumeReleaseAuthority: async () => ({ status: 200 }),
      getReleaseSelector: async () => ({ environment, selector: releaseSelector(), readStartedAt: Date.now() }),
      getDatasetDownload,
    },
  } as unknown as PublicReleaseIngressEnvironment;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => { pending.push(task); } } as ExecutionContext;
  const fetch = async (request: Request) => {
    // Supply the platform metadata that Node's Fetch API and the service stub lack.
    const headers = new Headers(request.headers);
    headers.set("cf-connecting-ip", "203.0.113.42");
    const edgeRequest = Object.assign(new Request(request, { headers }), { cf: {} });
    const response = await ingress.fetch(edgeRequest, env, ctx);
    await Promise.all(pending);
    return response;
  };
  const request = (pathname: string, headers?: HeadersInit) => new Request(`${origin}${pathname}`, { headers });
  return { fetch, request, figureRequest, path, slot, getDatasetDownload, projection };
}

it("downloads the exact development figure revision through the admitted development gateway", async () => {
  edgeCache();
  const dev = releaseIngress("development", () => ({ kind: "download", projection: dev.projection }));
  const prod = releaseIngress("production", () => ({ kind: "missing" }));
  const env = { DEV_ACCESS_AUDIENCE: "fixture", DEV_PUBLIC: { fetch: dev.fetch },
    DEV_STAFF_ACCESS: { getSiteEnvironment: async () => "development", validateAccess: async () => 204 } };
  const gatewayFetch = (path: string) => devGateway.fetch(dev.request(path, {
    cookie: "__Host-njpbs-staff=header.payload.signature",
  }), env as unknown as Parameters<typeof devGateway.fetch>[1]);
  const figure = await gatewayFetch(dev.figureRequest);
  expect(figure.status).toBe(200);
  const href = /href="([^"]+)"/.exec(await figure.text())?.[1];
  expect(href).toBe(dev.path);
  const download = await gatewayFetch(href!);
  expect(download.status).toBe(200);
  expect(download.headers.get("cache-control")).toBe("private, no-store");
  expect(await download.json()).toMatchObject({ revision: 2, datasetId: dev.projection.datasetId });
  expect(dev.slot.serve).toHaveBeenCalledOnce();
  expect(dev.getDatasetDownload).toHaveBeenCalledOnce();
  expect((await prod.fetch(prod.request(href!))).status).toBe(404);
  expect((await dev.fetch(prod.request(href!))).status).toBe(404);
  expect(dev.getDatasetDownload).toHaveBeenCalledOnce();
});

it("serves a public figure's approved file and stops serving new copies after withdrawal", async () => {
  const cache = edgeCache();
  let withdrawn = false;
  const pub = releaseIngress("production", () => withdrawn ? { kind: "gone" } : { kind: "download", projection: pub.projection });
  const figure = await pub.fetch(pub.request(pub.figureRequest));
  expect(figure.status).toBe(200);
  const href = /href="([^"]+)"/.exec(await figure.text())?.[1];
  expect(href).toBe(pub.path);
  const download = await pub.fetch(pub.request(href!));
  expect(download.status).toBe(200);
  expect(download.headers.get("cache-control")).toBe("public, max-age=3600, immutable");
  expect(download.headers.get("content-disposition")).toContain("-revision-2.json");
  expect((await pub.fetch(pub.request(href!))).status).toBe(200);
  expect(pub.getDatasetDownload).toHaveBeenCalledOnce();

  withdrawn = true;
  cache.clear();
  const gone = await pub.fetch(pub.request(href!));
  expect(gone.status).toBe(410);
  expect(gone.headers.get("cache-control")).toBe("public, max-age=60");
  expect(pub.slot.serve).toHaveBeenCalledOnce();
  expect(pub.getDatasetDownload).toHaveBeenCalledTimes(2);
});
