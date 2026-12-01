// Sends report-only CSP violations to the report Worker's /csp collector
// (site/worker/csp-report.ts). PublicSiteLayout renders this only on pages that
// are not child-directed, the same gate as analytics and the report dialog, so
// the security headers carry no report-uri or report-to. Violations before this
// script loads are not sent.

export const CSP_REPORT_URL = "https://report.njpbs.org/csp";
// One page view sends at most this many violations.
export const MAX_PAGE_CSP_REPORTS = 20;

export interface CspReport {
  directive: string;
  blocked: string;
  page: string;
  disposition: string;
}

// A URL reduced to its origin; keywords such as "inline" or "eval" pass through.
export function blockedSource(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value.slice(0, 40);
  }
}

export function installCspViolationReports(
  win: Window,
  send: (url: string, body: string) => void = (url, body) => { win.navigator.sendBeacon(url, body); },
): void {
  let queued: CspReport[] = [];
  let taken = 0;
  let timer: number | undefined;
  const flush = () => {
    win.clearTimeout(timer);
    if (!queued.length) return;
    send(CSP_REPORT_URL, JSON.stringify(queued));
    queued = [];
  };
  win.document.addEventListener("securitypolicyviolation", (event) => {
    if (taken >= MAX_PAGE_CSP_REPORTS) return;
    taken++;
    queued.push({
      directive: event.effectiveDirective,
      blocked: blockedSource(event.blockedURI),
      page: `${win.location.origin}${win.location.pathname}`,
      disposition: event.disposition,
    });
    win.clearTimeout(timer);
    timer = win.setTimeout(flush, 2000);
  });
  win.addEventListener("pagehide", flush);
}
