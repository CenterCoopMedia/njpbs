/** A copy from the edge cache with the time that a browser may keep it. `cache.match` answers with the zone's "Browser
 * Cache TTL" (one day) in place of a shorter stored time, so a reader would keep a withdrawn file for a day (#2104). */
export function edgeCopy(copy: Response, cacheControl: string): Response {
  const response = new Response(copy.body, copy);
  response.headers.set("Cache-Control", cacheControl);
  return response;
}
