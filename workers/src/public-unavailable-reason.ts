/** Names the public reader exit that produced a 503. Values are fixed codes,
 * never runtime data: no paths, ids, slugs, versions or error text. */
export const UNAVAILABLE_REASON_HEADER = "x-njpbs-unavailable-reason";

export type UnavailableReason =
  | "unattributed"
  | "proof-version-mismatch"
  | "proof-serve-failed"
  | "withdrawal-check-stalled"
  | "last-good-withdrawal-unknown"
  | "last-good-record-withdrawal-unknown"
  | "tombstone-authority-retry"
  | "tombstone-recheck-failed"
  | "tombstone-render-failed"
  | "code-context-unverifiable"
  | "code-context-unqualified"
  | "code-context-withdrawal-unconfirmed"
  | "code-context-withdrawal-unknown"
  | "post-static-gone"
  | "post-decision-pending"
  | "post-assets-unavailable"
  | "post-withdrawal-unknown"
  | "post-refused"
  | "post-withdrawal-retry"
  | "post-retry-purged"
  | "post-decision-expired"
  | "post-withdrawn-unrendered"
  | "record-withdrawal-unknown"
  | "post-pilot-disabled"
  | "post-pilot-identity-changed"
  | "post-pilot-render-failed"
  | "post-reader-failed"
  | "listing-origin-unavailable"
  | "list-withdrawal-unknown"
  | "declared-withdrawal-invalid"
  | "list-names-withdrawn-post"
  | "code-post-unavailable"
  | "code-post-withdrawn-unrendered"
  | "code-post-withdrawal-unknown"
  | "code-post-render-failed"
  | "page-fallback-withdrawal-unknown"
  | "page-withdrawal-unknown"
  | "page-schedule-proof"
  | "page-assets-unavailable"
  | "live-blog-page-unavailable"
  | "live-blog-page-not-html"
  | "live-blog-page-empty"
  | "live-blog-page-too-large"
  | "live-blog-feed-failed"
  | "author-profile-pending"
  | "spotlight-archive-unavailable"
  | "captions-read-failed"
  | "dataset-download-failed"
  | "plugin-embed-failed";

function withHeader(response: Response, reason: UnavailableReason): Response {
  try {
    response.headers.set(UNAVAILABLE_REASON_HEADER, reason);
    return response;
  } catch {
    // Assets and fetch() responses have immutable headers.
    const copy = new Response(response.body, response);
    copy.headers.set(UNAVAILABLE_REASON_HEADER, reason);
    return copy;
  }
}

/** Sets the fixed reason on a 503; any other status passes through unchanged. */
export function withUnavailableReason(response: Response, reason: UnavailableReason): Response {
  return response.status === 503 ? withHeader(response, reason) : response;
}

/** The shared public exit: a 503 without a named reason says so. */
export function attributeUnavailable(response: Response): Response {
  return response.status === 503 && !response.headers.has(UNAVAILABLE_REASON_HEADER)
    ? withHeader(response, "unattributed")
    : response;
}
