import type { NoBuildPostReadOptions, NoBuildPostReply } from "../../cms-api/src/index";

/** Large files that the edge keeps. A path here costs one more cache read for each decision. */
const HELD_PATHS = new Set(["/search/meaning-index.json"]);
const KEEP_SECONDS = 24 * 60 * 60;
const CACHE_READ_MS = 500;
const DIGEST_HEADER = "x-njpbs-held-digest";
const TEXT_HEADER = "x-njpbs-held-text-sha256";

type Decide = (path: string, method: string, options?: NoBuildPostReadOptions) => Promise<NoBuildPostReply>;

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Keeps the bytes of a large file at the edge, so they travel once for each version (#2098).
 *
 * The function still answers every decision: withdrawals, release and context are checked there each
 * time. It leaves out only the bytes, and only when it names the digest of this copy. A copy is never
 * used without that answer, and a copy that is missing or damaged is not offered, so the reply is full.
 */
export function holdLargeFiles(
  origin: string,
  cache: Pick<Cache, "match" | "put">,
  waitUntil: (task: Promise<unknown>) => void,
  decide: Decide,
): Decide {
  const read = async (key: Request): Promise<{ digest: string; bytes: string } | null> => {
    const kept = await cache.match(key);
    const digest = kept?.headers.get(DIGEST_HEADER);
    if (!kept || !digest) return null;
    const bytes = await kept.text();
    return (await sha256(bytes)) === kept.headers.get(TEXT_HEADER) ? { digest, bytes } : null;
  };
  const keep = async (key: Request, digest: string, bytes: string): Promise<void> => {
    await cache.put(
      key,
      new Response(bytes, {
        headers: {
          "Cache-Control": `public, max-age=${KEEP_SECONDS}`,
          "Content-Type": "text/plain",
          [DIGEST_HEADER]: digest,
          [TEXT_HEADER]: await sha256(bytes),
        },
      }),
    );
  };
  return async (path, method, options) => {
    if (method !== "GET" || !HELD_PATHS.has(path) || (options && "buildBatchId" in options))
      return decide(path, method, options);
    const key = new Request(`${origin}${path}?__held-file`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const copy = await Promise.race([
      read(key).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CACHE_READ_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    const { file, ...reply } = await decide(path, method, { ...options, held: copy?.digest ?? "" });
    if (!file) return reply;
    if (file.held) {
      if (reply.kind !== "background" || reply.status !== 200 || !copy || copy.digest !== file.digest)
        throw new Error("The function named a file that the edge does not hold");
      return { ...reply, bytes: copy.bytes };
    }
    if (reply.kind === "background" && reply.status === 200 && reply.bytes && file.digest !== copy?.digest)
      waitUntil(keep(key, file.digest, reply.bytes).catch(() => undefined));
    return reply;
  };
}
