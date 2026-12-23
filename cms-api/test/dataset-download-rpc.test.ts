import { createExecutionContext, env as workerEnv } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { PublicContentEntrypoint, type CmsApiEnv } from "../src/index";
import { downloadableProjection } from "../../tests/fixtures/dataset-download";

const origin = "https://us-central1-njpbs-site-dev.cloudfunctions.net";
const environment = (): CmsApiEnv => ({
  ...workerEnv,
  PREVIEW_RENDERER: undefined,
  CMS_EDGE_ORIGIN_SECRET: "fixture-edge",
  CMS_DEPLOYMENT_ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: "njpbs-site-dev",
  FUNCTIONS_ORIGIN: origin,
  ADMIN_ORIGIN: "https://dev-admin.example.org",
});
const entry = () => new PublicContentEntrypoint(createExecutionContext(), environment());
const request = { datasetId: "synthetic-rate", releaseId: "september-2026", revision: 2, format: "csv" as const };
const read = () => entry().getDatasetDownload(request, "development");
afterEach(() => vi.unstubAllGlobals());

it("relays one dataset download read and returns only a matching downloadable projection", async () => {
  let reply = (): Response => Response.json({ kind: "download", projection: downloadableProjection() });
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    expect(url).toBe(origin + "/cmsGetPublicPage");
    expect(options.redirect).toBe("manual");
    expect(new Headers(options.headers).get("x-njpbs-cms-edge")).toBe("fixture-edge");
    expect(JSON.parse(String(options.body))).toEqual({ mode: "dataset-download-v1", request });
    return reply();
  });
  expect(await read()).toEqual({ kind: "download", projection: downloadableProjection() });
  reply = () => Response.json({ kind: "gone" });
  expect(await read()).toEqual({ kind: "gone" });
  reply = () => Response.json({ kind: "missing" });
  expect(await read()).toEqual({ kind: "missing" });
  const other = downloadableProjection();
  other.revision = 3;
  reply = () => Response.json({ kind: "download", projection: other });
  await expect(read()).rejects.toThrow("Invalid dataset download reply");
  const unlicensed = downloadableProjection();
  delete unlicensed.release.reuse.license;
  reply = () => Response.json({ kind: "download", projection: unlicensed });
  expect(await read()).toEqual({ kind: "download", projection: unlicensed });
  const closed = downloadableProjection();
  closed.release.reuse.exports = "denied";
  reply = () => Response.json({ kind: "download", projection: closed });
  await expect(read()).rejects.toThrow("Invalid dataset download reply");
  reply = () => new Response(null, { status: 503 });
  await expect(read()).rejects.toThrow("unavailable");
});

it("refuses malformed requests, expired budgets and a mismatched owner before a network read", async () => {
  vi.stubGlobal("fetch", () => {
    throw new Error("Unexpected network request");
  });
  await expect(entry().getDatasetDownload({ ...request, releaseId: "latest" }, "development")).rejects.toThrow(
    "request was refused",
  );
  await expect(entry().getDatasetDownload({ ...request, releaseId: null }, "development")).rejects.toThrow(
    "request was refused",
  );
  await expect(entry().getDatasetDownload(request, "development", 0)).rejects.toThrow("request was refused");
  await expect(entry().getDatasetDownload(request, "production")).rejects.toThrow("request was refused");
});
