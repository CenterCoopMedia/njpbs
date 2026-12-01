import { describe, expect, it } from "vitest";
import headers from "../public/_headers?raw";
import { CSP_REPORT_PATH, handleCspReport, MAX_CSP_LOG_LINES, MAX_CSP_REPORT_BYTES } from "../worker/csp-report";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { CSP_REPORT_URL, MAX_PAGE_CSP_REPORTS, installCspViolationReports } from "../src/lib/csp-violation-reports";

const post = (body: string) =>
  new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`, { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body });

async function collect(request: Request) {
  const lines: string[] = [];
  const res = await handleCspReport(request, (line) => lines.push(line));
  return { status: res.status, logged: lines.map((line) => JSON.parse(line)) };
}

// A window with the parts the listener uses; events are dispatched by the test.
function fakeWindow() {
  const document = new EventTarget();
  const win = Object.assign(new EventTarget(), {
    document,
    location: { origin: "https://njpbs.org", pathname: "/news/" },
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const sent: { url: string; body: unknown }[] = [];
  installCspViolationReports(win as unknown as Window, (url, body) => sent.push({ url, body: JSON.parse(body) }));
  const violate = (blockedURI: string) => document.dispatchEvent(Object.assign(new Event("securitypolicyviolation"),
    { effectiveDirective: "script-src-elem", blockedURI, disposition: "report" }));
  const leave = () => win.dispatchEvent(new Event("pagehide"));
  return { sent, violate, leave };
}

describe("CSP violation reports from the page", () => {
  it("sends the directive, the blocked origin and the page path, without query or sample", () => {
    const page = fakeWindow();
    page.violate("https://cdn.example.com/x.js?token=secret");
    page.violate("inline");
    page.leave();
    expect(page.sent).toEqual([{ url: CSP_REPORT_URL, body: [
      { directive: "script-src-elem", blocked: "https://cdn.example.com", page: "https://njpbs.org/news/", disposition: "report" },
      { directive: "script-src-elem", blocked: "inline", page: "https://njpbs.org/news/", disposition: "report" },
    ] }]);
  });

  it("sends at most a fixed number of violations per page view", () => {
    const page = fakeWindow();
    for (let i = 0; i < MAX_PAGE_CSP_REPORTS + 5; i++) page.violate("inline");
    page.leave();
    page.violate("inline");
    page.leave();
    expect(page.sent.flatMap((beacon) => beacon.body as unknown[])).toHaveLength(MAX_PAGE_CSP_REPORTS);
  });

  it("is the collector's endpoint, and no security header asks browsers to report", () => {
    expect(new URL(CSP_REPORT_URL).pathname).toBe(CSP_REPORT_PATH);
    // Header reporting would also run on child-directed pages, outside the layout gate.
    expect(headers).not.toMatch(/report-uri|report-to|reporting-endpoints/i);
    expect(JSON.stringify(SECURITY_HEADER_BASELINE)).not.toMatch(/report-uri|report-to|reporting-endpoints/i);
  });
});

describe("CSP violation collector", () => {
  it("logs directive, blocked origin and page path only, reducing what the page sent", async () => {
    const body = JSON.stringify([{ directive: "script-src-elem", blocked: "https://cdn.example.com/x.js?token=secret",
      page: "https://njpbs.org/news/?q=private#top", disposition: "report", sample: "private sample" }]);
    const { status, logged } = await collect(post(body));
    expect(status).toBe(204);
    expect(logged).toEqual([{ event: "csp-violation", directive: "script-src-elem",
      blocked: "https://cdn.example.com", page: "njpbs.org/news/", disposition: "report", count: 1 }]);
  });

  it("logs identical reports as one counted line", async () => {
    const report = { directive: "script-src-elem", blocked: "inline", page: "https://njpbs.org/", disposition: "report" };
    const { logged } = await collect(post(JSON.stringify(Array(20).fill(report))));
    expect(logged).toEqual([{ event: "csp-violation", directive: "script-src-elem", blocked: "inline",
      page: "njpbs.org/", disposition: "report", count: 20 }]);
  });

  it("bounds the log lines of one request however many distinct reports it carries", async () => {
    const reports = Array.from({ length: 150 }, (_, i) => ({ directive: "script-src-elem", blocked: "inline", page: `https://njpbs.org/p${i}` }));
    const { status, logged } = await collect(post(JSON.stringify(reports)));
    expect(status).toBe(204);
    expect(logged).toHaveLength(MAX_CSP_LOG_LINES + 1);
    expect(logged.at(-1)).toEqual({ event: "csp-violation-overflow", distinct: 150 - MAX_CSP_LOG_LINES, reports: 150 - MAX_CSP_LOG_LINES });
  });

  it("refuses an oversized, malformed or non-POST request without logging", async () => {
    expect(await collect(post("x".repeat(MAX_CSP_REPORT_BYTES + 1)))).toMatchObject({ status: 413, logged: [] });
    expect(await collect(post("{not json"))).toMatchObject({ status: 400, logged: [] });
    expect(await collect(new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`))).toMatchObject({ status: 405, logged: [] });
  });
});
