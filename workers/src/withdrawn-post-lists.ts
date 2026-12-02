import type { ReadAbsence } from "./public-absence";

const NAMED_POST = /\/posts\/([^/"'<>?#\s\\]+)/g;
/** One entry of each list format. Formats without an entry here are only checked. */
const ENTRIES: [RegExp, RegExp][] = [
  [/^\/(?:posts|authors)(?:\/|$)/, /<li(?: [^>]*)?>\s*<article[\s\S]*?<\/article>\s*<\/li>|<article class="featured-post"[\s\S]*?<\/article>/g],
  [/^\/feeds\/news\.xml$/, /<item>[\s\S]*?<\/item>/g],
  [/^\/sitemap[^/]*\.xml$/, /<url>[\s\S]*?<\/url>/g],
];

export function namesWithdrawnPost(text: string, withdrawn: ReadonlySet<string>): boolean {
  return [...text.matchAll(NAMED_POST)].some(match => withdrawn.has(match[1]));
}

async function textOf(bytes: ArrayBuffer): Promise<string> {
  const [first, second] = new Uint8Array(bytes);
  // Pagefind fragments are gzip files.
  const body = first === 0x1f && second === 0x8b
    ? new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip")) : bytes;
  return new Response(body).text();
}

/** A list copy from the last build without its withdrawn Posts. Null when a
 * withdrawn Post cannot be removed from this format. A republished Post stays
 * in the durable catalog, so its current owner decides; an unreadable owner
 * keeps the withdrawal. */
export async function withoutWithdrawnPosts(path: string, response: Response,
  readWithdrawnSlugs: () => Promise<ReadonlySet<string>>, readAbsence?: ReadAbsence): Promise<Response | null> {
  if (response.status !== 200 || !response.body) return response;
  const [bytes, catalog] = await Promise.all([response.arrayBuffer(), readWithdrawnSlugs()]);
  const text = await textOf(bytes);
  const named = [...new Set([...text.matchAll(NAMED_POST)].map(match => match[1]))].filter(slug => catalog.has(slug));
  const absent = await Promise.all(named.map(slug => readAbsence ? readAbsence(`/posts/${slug}/`).catch(() => true) : true));
  const withdrawn = new Set(named.filter((_, index) => absent[index]));
  if (!withdrawn.size) return new Response(bytes, response);
  const entry = ENTRIES.find(([paths]) => paths.test(path))?.[1];
  const rest = entry && text.replace(entry, item => namesWithdrawnPost(item, withdrawn) ? "" : item);
  if (!rest || namesWithdrawnPost(rest, withdrawn)) return null;
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "etag", "last-modified"]) headers.delete(name);
  return new Response(rest, { status: 200, headers });
}
