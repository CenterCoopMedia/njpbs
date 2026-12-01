// Collects Content-Security-Policy violation reports for the report-only policy in
// site/public/_headers. Browsers POST them here without CORS: the Reporting API
// sends `application/reports+json` (an array of reports) and the older report-uri
// sends `application/csp-report` (one `csp-report` object). Each violation becomes
// one JSON log line in Workers Logs; nothing is stored. Only the directive, the
// blocked origin and the page path are logged, never a full URL, query or sample,
// so the logs hold no reader data. docs/security-headers-policy.md says how the
// lines feed the switch to an enforced policy.

import { readCappedText } from "./report-intake";

export const CSP_REPORT_PATH = "/csp";
// A browser batch repeats the whole policy in each report, so a burst of a few
// dozen violations runs past 64 KiB. This byte cap is the only bound on a batch:
// every report in an accepted batch is logged.
export const MAX_CSP_REPORT_BYTES = 256 * 1024;

// The Reporting API posts cross-origin with application/reports+json, which needs
// a CORS preflight. Reports carry no credentials and the collector only logs, so
// any origin may send (dev and preview hosts report too).
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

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

// Both formats, reduced to the same fields. Anything else gives no violations.
export function cspViolations(body: unknown): CspViolation[] {
  if (Array.isArray(body)) {
    return body
      .filter((report) => report?.type === "csp-violation" && report.body && typeof report.body === "object")
      .map(({ body: b }) => ({
        directive: text(b.effectiveDirective),
        blocked: originOf(b.blockedURL),
        page: pageOf(b.documentURL),
        disposition: text(b.disposition),
      }));
  }
  const legacy = (body as { "csp-report"?: Record<string, unknown> } | null)?.["csp-report"];
  if (!legacy || typeof legacy !== "object") return [];
  return [{
    directive: text(legacy["effective-directive"] ?? legacy["violated-directive"]),
    blocked: originOf(legacy["blocked-uri"]),
    page: pageOf(legacy["document-uri"]),
    disposition: text(legacy.disposition),
  }];
}

export async function handleCspReport(
  request: Request,
  log: (line: string) => void,
): Promise<Response> {
  const answer = (status: number, headers: Record<string, string> = {}) =>
    new Response(null, { status, headers: { ...CORS, ...headers } });
  if (request.method === "OPTIONS") return answer(204);
  if (request.method !== "POST") return answer(405, { Allow: "POST, OPTIONS" });
  let capped;
  try {
    capped = await readCappedText(request, MAX_CSP_REPORT_BYTES);
  } catch {
    return answer(400);
  }
  if ("tooLarge" in capped) return answer(413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(capped.text);
  } catch {
    return answer(400);
  }
  for (const violation of cspViolations(parsed)) {
    log(JSON.stringify({ event: "csp-violation", ...violation }));
  }
  return answer(204);
}
