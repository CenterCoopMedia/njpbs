/** Every reader gets the same bytes of a public page. The renderers get no request, so a consent or analytics cookie
 * and a referral query cannot change them, and one stored copy serves all readers. Only a query that names a CMS check
 * (`cms-…`) and a request with credentials read the origin. */
export function readsPublicCopy(request: Request): boolean {
  const names = [...new URL(request.url).searchParams.keys()];
  return !names.some((name) => name.startsWith("cms-")) && !request.headers.has("authorization");
}
