// Sends report-only CSP violations to the report Worker's /csp collector
// (site/worker/csp-report.ts). Base.astro emits these exact bytes first in <head>
// on pages that are not child-directed (PublicSiteLayout's gate, the same as
// analytics and the report dialog), so the security headers name no reporting
// endpoint. Both policies allow the script by hash, so it keeps running after
// enforcement. It sends only from the public site's own hosts, never from
// previews, development or local builds. One page view sends at most 20
// violations; the blocked URL is reduced to its origin and the page to its path.
export const CSP_VIOLATION_SCRIPT = `(function () {
  var host = location.hostname;
  if (host !== 'njpbs.org' && host !== 'www.njpbs.org') return;
  var queued = [], taken = 0, timer;
  function flush() {
    clearTimeout(timer);
    if (!queued.length) return;
    try { navigator.sendBeacon('https://report.njpbs.org/csp', JSON.stringify(queued)); } catch (_) { /* Reports are best effort. */ }
    queued = [];
  }
  document.addEventListener('securitypolicyviolation', function (event) {
    if (taken >= 20) return;
    taken++;
    var blocked = event.blockedURI;
    try { blocked = new URL(blocked).origin; } catch (_) { blocked = String(blocked).slice(0, 40); }
    queued.push({ directive: event.effectiveDirective, blocked: blocked,
      page: location.origin + location.pathname, disposition: event.disposition });
    clearTimeout(timer);
    timer = setTimeout(flush, 2000);
  });
  addEventListener('pagehide', flush);
})();`;

export const CSP_VIOLATION_SCRIPT_HASH = "sha256-LIPSgHO6mKxLgT7gJoHAjGSFB9+zzwM9XLntBgB6SuM=";
