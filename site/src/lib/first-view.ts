// The end of a page's first view: the site header and the page masthead (#1667).
//
// On a slow connection Chrome can paint a page before the HTML parser reaches the end of
// the masthead. A centered masthead then moves when its later markup arrives: the Post
// video lead grew from 249 to 306 px when its summary arrived and its top moved up 29 px.
// PublicSiteLayout puts `<link rel="expect" href="#first-view-end" blocking="render">` in
// the head, so Chrome holds the first paint until the parser reaches this marker. Chrome
// releases the paint at the marker's start tag, so the marker is an empty element placed
// after the masthead, not an id on the masthead itself. Browsers without `rel=expect` paint
// as before.
//
// The layout sends the link only when the rendered page contains the marker. A link whose
// element never arrives holds the first paint until the whole document is parsed. Without a
// page marker, the layout's own marker after the site header is the target.
export const FIRST_VIEW_END_ID = "first-view-end";
export const SITE_HEAD_END_ID = "site-head-end";

/** The id the head's render-blocking `rel=expect` link names for this rendered page. */
export function firstViewEndId(pageContent: string): string {
  return pageContent.includes(`id="${FIRST_VIEW_END_ID}"`) ? FIRST_VIEW_END_ID : SITE_HEAD_END_ID;
}
