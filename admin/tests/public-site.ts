/**
 * The public site as every Admin test sees it: one fixed release with no CMS routes. A test that needs a route answers
 * the file itself. Live answers would make a result depend on what is published now, and each run would load njpbs.org.
 */
export const publicIdentity = { schemaVersion: 1, buildBatchId: "visual-gallery", generation: 1, commitSha: "a".repeat(40) };

/** The body of a public status read, or undefined for another address. A page check gets no receipt, as for a page that the site does not name. */
export function publicStatusBody({ origin, pathname, search }: URL, routes: object[] = []): object | undefined {
  if (origin !== "https://njpbs.org") return undefined;
  if (pathname === "/_publication.json") return publicIdentity;
  if (pathname === "/_content-status.json") return { ...publicIdentity, collections: ["cmsPages", "cmsPosts"], routes };
  return search === "?cms-page-status=1" ? {} : undefined;
}
