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
export const MAX_CSP_REPORT_BYTES = 16 * 1024;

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
      .slice(0, 20)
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
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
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
  for (const violation of cspViolations(parsed)) {
    log(JSON.stringify({ event: "csp-violation", ...violation }));
  }
  return new Response(null, { status: 204 });
}
