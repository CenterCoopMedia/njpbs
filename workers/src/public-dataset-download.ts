import {
  datasetDownloadCsv, datasetDownloadJson, isDatasetDownloadPath, parseDatasetDownloadUrl, type DatasetDownloadReply,
} from "../../packages/content-core/src/dataset-downloads";
import type { DatasetDownloadRequest } from "../../packages/content-core/src/datasets";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { withUnavailableReason } from "./public-unavailable-reason";

/**
 * A file named by revision never changes, but archiving the dataset or a correction that removes export rights or the
 * license withdraws it, and nothing purges the edge. One hour bounds how long any copy outlives a withdrawal.
 * Latest and the current revision of a release follow approvals and corrections within a minute.
 */
export const DATASET_DOWNLOAD_IMMUTABLE = "public, max-age=3600, immutable";
export const DATASET_DOWNLOAD_CURRENT = "public, max-age=60";

/**
 * Serves /api/v1/datasets/<datasetId>/<releaseId|latest>.json|.csv (#1179) from the edge cache. A miss reads the
 * approved projection once through the CMS API (three Firestore documents) and caches the answer, a 404 or 410 included.
 */
export function createDatasetDownloadReader({ origin, cache, read, waitUntil }: {
  origin: string;
  cache: Pick<Cache, "match" | "put">;
  read(request: DatasetDownloadRequest): Promise<DatasetDownloadReply>;
  waitUntil(task: Promise<unknown>): void;
}) {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.origin !== origin || !isDatasetDownloadPath(url.pathname)) return null;
    const base = { ...SECURITY_HEADER_BASELINE, "Access-Control-Allow-Origin": "*", "X-Robots-Tag": "noindex" };
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response(null, { status: 405, headers: { ...base, Allow: "GET, HEAD", "Cache-Control": "no-store" } });
    }
    const head = (response: Response) => request.method === "HEAD" ? new Response(null, response) : response;
    const wanted = parseDatasetDownloadUrl(url);
    if (!wanted) return head(new Response(null, { status: 404, headers: { ...base, "Cache-Control": DATASET_DOWNLOAD_CURRENT } }));
    const key = new Request(`${origin}/__dataset-download/v1${url.pathname}${url.search}`);
    const cached = await cache.match(key).catch(() => undefined);
    if (cached) return head(cached);
    let reply: DatasetDownloadReply;
    try {
      reply = await read(wanted);
    } catch {
      return withUnavailableReason(new Response(null, { status: 503, headers: { ...base, "Cache-Control": "no-store" } }), "dataset-download-failed");
    }
    const control = wanted.revision === null ? DATASET_DOWNLOAD_CURRENT : DATASET_DOWNLOAD_IMMUTABLE;
    let response: Response;
    if (reply.kind === "download") {
      const { projection } = reply;
      const name = `${projection.datasetId}-${projection.releaseId}-revision-${projection.revision}.${wanted.format}`;
      response = new Response(wanted.format === "json" ? datasetDownloadJson(projection) : datasetDownloadCsv(projection), { headers: { ...base,
        "Content-Type": wanted.format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": control } });
    } else {
      // A missing or withdrawn file can appear or return with the next approval, so it is never immutable.
      response = new Response(null, { status: reply.kind === "gone" ? 410 : 404, headers: { ...base, "Cache-Control": DATASET_DOWNLOAD_CURRENT } });
    }
    waitUntil(cache.put(key, response.clone()).catch(() => undefined));
    return head(response);
  };
}
