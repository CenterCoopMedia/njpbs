// @vitest-environment node
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

const entry = fileURLToPath(new URL("../../workers/src/public-no-build-entry.ts", import.meta.url));
const stubs: Record<string, string> = {
  "./durable-record-withdrawals": "export const publicRecordFamily=()=>null,readDurableRecordAuthority=async()=>null;",
  "./no-build-page-worker":
    "export const isPageScheduleExportPath=()=>false,createNoBuildPageWorker=d=>({fetch:async r=>d.scheduleProof?new Response(JSON.stringify(await d.getDecision(new URL(r.url).pathname,r.method))):null});",
  "./durable-page-withdrawals": "export const readDurablePageWithdrawal=async()=>null;",
  "./transitional-post-read-worker": "export const createTransitionalPostReadWorker=()=>({fetch:async()=>null});",
  "../../site/.public-post-renderer/server/entry.mjs":
    "export const rendererSha='a'.repeat(40),renderPublishedPost=()=>{},renderPublishedPostIndex=()=>{},renderPublishedPage=()=>{},renderPublicPageContext=()=>{},renderPublishedRecordFamily=()=>{};",
  "./durable-post-withdrawals":
    "export const readDurablePostWithdrawal=async()=>null,readDurableWithdrawnSlugs=async()=>new Set();",
  "./no-build-code-post-worker": "export const createNoBuildCodePostWorker=()=>({fetch:async()=>null});",
  "./public-content-last-good": "export const createPublicContentLastGood=()=>undefined;",
  "./public-content-baseline": "export const createContentBaselineAssetReader=({fetchAsset})=>fetchAsset;",
};

afterEach(() => vi.unstubAllGlobals());

it("answers rollback proof reads only on development", async () => {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    plugins: [
      {
        name: "entry-adapters",
        setup(plugin) {
          plugin.onResolve({ filter: /^\.{1,2}\// }, (args) =>
            args.importer === entry && stubs[args.path] ? { path: args.path, namespace: "entry-adapter" } : undefined,
          );
          plugin.onLoad({ filter: /.*/, namespace: "entry-adapter" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const encoded = Buffer.from(result.outputFiles[0].contents).toString("base64");
  const { default: worker } = (await import(/* @vite-ignore */ `data:text/javascript;base64,${encoded}`)) as {
    default: { fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> };
  };
  vi.stubGlobal("caches", { default: {} });
  const version = "11111111-2222-3333-4444-555555555555";
  const getNoBuildPage = vi.fn(async (...args: unknown[]) => ({ scheduleProof: args[4] }));
  const read = (origin: string, environment?: string, path = "/_publication.json?cms-context=code", method = "HEAD") =>
    worker.fetch(
      new Request(`${origin}${path}`, {
        method,
        headers: { "x-njpbs-rollback-probe": version, "cache-control": "no-cache, no-store" },
      }),
      {
        ASSETS: { fetch: () => new Response("fixture") },
        CMS_API: { getNoBuildPage },
        CF_VERSION_METADATA: { id: version },
        NO_BUILD_PAGE_RENDERER_SHA: "a".repeat(40),
        PUBLICATION_ENVIRONMENT: environment,
      },
      { waitUntil: vi.fn() },
    );

  const code = await read("https://dev-public.example.org", "development");
  expect(code.status).toBe(200);
  expect(code.headers.get("x-njpbs-worker-version")).toBe(version);

  const schedule = await read("https://dev-public.example.org", "development", "/_schedule-sources.json", "GET");
  expect(schedule.status).toBe(200);
  expect(schedule.headers.get("x-njpbs-worker-version")).toBe(version);
  expect(await schedule.json()).toEqual({ scheduleProof: true });
  expect(getNoBuildPage).toHaveBeenCalledWith(
    "/_schedule-sources.json",
    "a".repeat(40),
    "GET",
    true,
    true,
    undefined,
    true,
    // A reader waits for this read, so it carries no renewal mark.
    undefined,
  );

  getNoBuildPage.mockClear();
  const production = await read("https://njpbs.org", undefined, "/_schedule-sources.json", "GET");
  expect(production.headers.get("x-njpbs-worker-version")).toBeNull();
  expect(getNoBuildPage.mock.calls.map((args) => args[4])).not.toContain(true);
});
