// Collects report-only Content-Security-Policy violations. Pages that are not
// child-directed send them with sendBeacon
// (packages/content-core/src/csp-violation-script.ts):
// a text/plain JSON array of { directive, blocked, page, disposition }, so no CORS
// preflight. Each distinct violation in a request becomes one JSON log line in
// Workers Logs with its count; nothing is stored. Only the directive, the blocked
// origin and the page path are logged, never a full URL, query or sample, so the
// logs hold no reader data. docs/security-headers-policy.md says how the lines
// feed the switch to an enforced policy.

import { readCappedText } from "./report-intake";

export const CSP_REPORT_PATH = "/csp";
// A page sends at most 20 short reports.
export const MAX_CSP_REPORT_BYTES = 16 * 1024;
// The endpoint is public and has no rate limit, so one request logs at most this
// many lines: identical reports share a line with a count, and distinct ones past
// the cap are counted in one overflow line.
export const MAX_CSP_LOG_LINES = 20;

export interface CspViolation {
  directive: string;
  blocked: string;
  page: string;
  disposition: string;
}

// A URL reduced to its origin; keywords such as "inline" or "eval" pass through.
function originOf(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value);
    return url.origin === "null" ? `${url.protocol}` : url.origin;
  } catch {
    return value.slice(0, 40);
  }
}

function pageOf(value: unknown): string {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return `${url.host}${url.pathname}`.slice(0, 200);
  } catch {
    return "";
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 60) : "";
}

// Reduced again here: the sender is any browser. Anything else gives no violations.
export function cspViolations(body: unknown): CspViolation[] {
  if (!Array.isArray(body)) return [];
  return body
    .filter((report) => report && typeof report === "object")
    .map((report) => ({
      directive: text(report.directive),
      blocked: originOf(report.blocked),
      page: pageOf(report.page),
      disposition: text(report.disposition),
    }));
}

export async function handleCspReport(
  request: Request,
  log: (line: string) => void,
): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let capped;
  try {
    capped = await readCappedText(request, MAX_CSP_REPORT_BYTES);
  } catch {
    return new Response(null, { status: 400 });
  }
  if ("tooLarge" in capped) return new Response(null, { status: 413 });
  let parsed: unknown;
  try {
    parsed = JSON.parse(capped.text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const counts = new Map<string, number>();
  for (const violation of cspViolations(parsed)) {
    const key = JSON.stringify(violation);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let lines = 0, overflowDistinct = 0, overflowReports = 0;
  for (const [key, count] of counts) {
    if (lines < MAX_CSP_LOG_LINES) {
      log(JSON.stringify({ event: "csp-violation", ...JSON.parse(key), count }));
      lines++;
    } else {
      overflowDistinct++;
      overflowReports += count;
    }
  }
  if (overflowDistinct) log(JSON.stringify({ event: "csp-violation-overflow", distinct: overflowDistinct, reports: overflowReports }));
  return new Response(null, { status: 204 });
}
