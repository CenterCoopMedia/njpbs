/** Names that a newsletter, an advertisement or a social site adds to a link. No page reads them. The list comes from
 * the public requests of 48 hours in December 2026. */
const TRACKING_NAME =
  /^(?:utm_[a-z_]+|gclid|gbraid|wbraid|gad_source|gad_campaignid|fbclid|msclkid|mc_cid|mc_eid|ct|trk|clcn|vgo_ee|_ga|_gl|__twitter_impression)$/;

/** The chosen row of a table lookup (`LOOKUP_PARAMETER` in content-core). Only the browser reads it: the page is the same
 * for every town. */
const BROWSER_NAME = /^town$/;

/** Such a request gets the same bytes as the plain address, so one stored copy serves both. A cookie changes nothing in
 * a public page. A name that is not in the list can choose other content (`/posts/?category=…`, `?live-blog=updates`)
 * or ask for a new answer (`cms-…`), so that request neither reads nor writes the stored copy. */
export function readsPublicCopy(request: Request): boolean {
  if (request.headers.has("authorization")) return false;
  return [...new URL(request.url).searchParams.keys()].every(
    (name) => TRACKING_NAME.test(name) || BROWSER_NAME.test(name),
  );
}
