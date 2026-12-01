import type { Miniflare, WorkerOptions } from "miniflare";
import { asyncR2Bucket as bucket, asyncR2Worker as worker } from "../../scripts/lib/async-r2.mjs";

// Tests reach R2 only through these async calls; scripts/lib/async-r2.mjs says why (#573, #921).

/** The first entry of a Miniflare's workers; `forward` names the test's own worker. */
export const asyncR2Worker = worker as (buckets: Record<string, string>, forward?: string) => WorkerOptions;
/** An R2 bucket whose every call is an async dispatchFetch. */
export const asyncR2Bucket = bucket as (runtime: Miniflare, binding: string) => R2Bucket;
