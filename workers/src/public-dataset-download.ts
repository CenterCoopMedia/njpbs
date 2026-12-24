/**
 * Dataset admission belongs immediately after the edge-cache lookup: only a miss can start billed authority work, while
 * malformed paths and cache hits must remain local. Requiring the caller's admission here keeps every reader fail-closed.
 */
import {
  datasetDownloadCsv,
  datasetDownloadJson,
  datasetListJson,
  DATASET_LIST_PATH,
  isDatasetDownloadPath,
  parseDatasetDownloadUrl,
  type DatasetDownloadReply,
} from "../../packages/content-core/src/dataset-downloads";
import type { DatasetDownloadRequest, DatasetListEntry } from "../../packages/content-core/src/datasets";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { ingressRateRefusal } from "./public-release-rate-control";
import { withUnavailableReason } from "./public-unavailable-reason";

/**
 * A file named by revision never changes, but archiving the dataset or a correction that denies export rights
 * withdraws it, and nothing purges the edge. One hour bounds how long any copy outlives a withdrawal.
 * Latest and the current revision of a release follow approvals and corrections within a minute.
 */
export const DATASET_DOWNLOAD_IMMUTABLE = "public, max-age=3600, immutable";
export const DATASET_DOWNLOAD_CURRENT = "public, max-age=60";
/** One read of the list costs three documents for each dataset, so it is kept longer than one file. */
export const DATASET_LIST_CACHE = "public, max-age=300";

/**
 * Serves /api/v1/datasets/<datasetId>/<releaseId|latest>.json|.csv (#1179) and the list at /api/v1/datasets.json from
 * the edge cache. Every attacker-selected
 * cache miss is admitted before it can read the approved projection through the CMS API; malformed paths and cache hits
 * do not spend admission or CMS capacity. The answer, including a 404 or 410, is cached after an admitted read.
 */
export function createDatasetDownloadReader({
  origin,
  cache,
  admit,
  read,
  list,
  waitUntil,
}: {
  origin: string;
  cache: Pick<Cache, "match" | "put">;
  admit(request: Request): Promise<void>;
  read(request: DatasetDownloadRequest): Promise<DatasetDownloadReply>;
  list(): Promise<DatasetListEntry[]>;
  waitUntil(task: Promise<unknown>): void;
}) {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    const listed = url.pathname === DATASET_LIST_PATH;
    if (url.origin !== origin || !(listed || isDatasetDownloadPath(url.pathname))) return null;
    const base = { ...SECURITY_HEADER_BASELINE, "Access-Control-Allow-Origin": "*", "X-Robots-Tag": "noindex" };
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response(null, { status: 405, headers: { ...base, Allow: "GET, HEAD", "Cache-Control": "no-store" } });
    }
    const head = (response: Response) => (request.method === "HEAD" ? new Response(null, response) : response);
    const wanted = listed ? null : parseDatasetDownloadUrl(url);
    // The list takes no query, so it has one cache key.
    if (listed ? url.search : !wanted)
      return head(new Response(null, { status: 404, headers: { ...base, "Cache-Control": DATASET_DOWNLOAD_CURRENT } }));
    const key = new Request(`${origin}/__dataset-download/v1${url.pathname}${url.search}`);
    const cached = await cache.match(key).catch(() => undefined);
    if (cached) return head(cached);
    try {
      await admit(request);
    } catch (error) {
      const refusal = ingressRateRefusal(error);
      for (const [name, value] of Object.entries(base)) refusal.headers.set(name, value);
      return head(refusal);
    }
    let reply: DatasetDownloadReply;
    try {
      if (!wanted) {
        const response = new Response(datasetListJson(await list(), origin), {
          headers: {
            ...base,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": DATASET_LIST_CACHE,
          },
        });
        waitUntil(cache.put(key, response.clone()).catch(() => undefined));
        return head(response);
      }
      reply = await read(wanted);
    } catch {
      return withUnavailableReason(
        new Response(null, { status: 503, headers: { ...base, "Cache-Control": "no-store" } }),
        "dataset-download-failed",
      );
    }
    const control = wanted.revision === null ? DATASET_DOWNLOAD_CURRENT : DATASET_DOWNLOAD_IMMUTABLE;
    let response: Response;
    if (reply.kind === "download") {
      const { projection } = reply;
      const name = `${projection.datasetId}-${projection.releaseId}-revision-${projection.revision}.${wanted.format}`;
      response = new Response(
        wanted.format === "json" ? datasetDownloadJson(projection) : datasetDownloadCsv(projection),
        {
          headers: {
            ...base,
            "Content-Type": wanted.format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${name}"`,
            "Cache-Control": control,
          },
        },
      );
    } else {
      // A missing or withdrawn file can appear or return with the next approval, so it is never immutable.
      response = new Response(null, {
        status: reply.kind === "gone" ? 410 : 404,
        headers: { ...base, "Cache-Control": DATASET_DOWNLOAD_CURRENT },
      });
    }
    waitUntil(cache.put(key, response.clone()).catch(() => undefined));
    return head(response);
  };
}
