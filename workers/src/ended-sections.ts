import { sectionHasEnded } from "../../packages/content-core/src/section-hide";

/**
 * Drop sections past their hide time from HTML that was rendered earlier: a
 * built page, or the kept copy served in an outage (#2305). A reply that names
 * the digest of its exact bytes was rendered for this request window, where the
 * Page projection has already dropped them, so it passes through unchanged.
 */
export function withoutEndedSections(response: Response, now = Date.now()): Response {
  if (
    response.status !== 200 ||
    !response.body ||
    response.headers.has("x-njpbs-html-sha256") ||
    !response.headers.get("content-type")?.startsWith("text/html")
  ) {
    return response;
  }
  return new HTMLRewriter()
    .on("[data-hide-after]", {
      element(element) {
        if (sectionHasEnded({ hideAfter: element.getAttribute("data-hide-after") ?? undefined }, now)) element.remove();
      },
    })
    .transform(response);
}
