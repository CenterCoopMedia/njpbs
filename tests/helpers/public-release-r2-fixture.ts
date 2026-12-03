import { Miniflare } from "miniflare";
import { asyncR2Bucket, asyncR2Worker } from "./async-r2";

/** Local R2 in its own Miniflare, reached only through async dispatchFetch calls. */
export async function publicReleaseR2Fixture(name: string) {
  const runtime = new Miniflare({ workers: [asyncR2Worker({ CONTENT: name })] });
  return { runtime, store: asyncR2Bucket(runtime, "CONTENT") };
}
