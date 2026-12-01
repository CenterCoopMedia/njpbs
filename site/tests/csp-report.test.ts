import { describe, expect, it } from "vitest";
import headers from "../public/_headers?raw";
import { CSP_REPORT_PATH, handleCspReport, MAX_CSP_REPORT_BYTES } from "../worker/csp-report";

const post = (body: string, type: string) =>
  new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`, { method: "POST", headers: { "Content-Type": type }, body });

async function collect(request: Request) {
  const lines: string[] = [];
  const res = await handleCspReport(request, (line) => lines.push(line));
  return { status: res.status, logged: lines.map((line) => JSON.parse(line)) };
}

describe("CSP violation collector", () => {
  it("logs a Reporting API violation as directive, blocked origin and page path only", async () => {
    // Shape from the Reporting API spec: an array of reports, type csp-violation.
    const body = JSON.stringify([
      { type: "csp-violation", age: 1, url: "https://njpbs.org/news/?q=private", user_agent: "UA", body: {
        documentURL: "https://njpbs.org/news/?q=private#top", blockedURL: "https://cdn.example.com/x.js?token=secret",
        effectiveDirective: "script-src-elem", disposition: "report", sample: "private sample", statusCode: 200 } },
      { type: "deprecation", body: { id: "x" } },
    ]);
    const { status, logged } = await collect(post(body, "application/reports+json"));
    expect(status).toBe(204);
    expect(logged).toEqual([{ event: "csp-violation", directive: "script-src-elem",
      blocked: "https://cdn.example.com", page: "njpbs.org/news/", disposition: "report" }]);
  });

  it("logs a report-uri violation, keeping keyword sources such as inline", async () => {
    const body = JSON.stringify({ "csp-report": { "document-uri": "https://njpbs.org/", "blocked-uri": "inline",
      "violated-directive": "script-src-elem", "effective-directive": "script-src-elem", disposition: "report" } });
    const { status, logged } = await collect(post(body, "application/csp-report"));
    expect(status).toBe(204);
    expect(logged).toEqual([{ event: "csp-violation", directive: "script-src-elem", blocked: "inline",
      page: "njpbs.org/", disposition: "report" }]);
  });

  it("refuses an oversized, malformed or non-POST request without logging", async () => {
    expect(await collect(post("x".repeat(MAX_CSP_REPORT_BYTES + 1), "application/reports+json")))
      .toEqual({ status: 413, logged: [] });
    expect(await collect(post("{not json", "application/csp-report"))).toEqual({ status: 400, logged: [] });
    expect(await collect(new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`))).toEqual({ status: 405, logged: [] });
  });

  it("is the endpoint the site's report-only policy reports to", () => {
    const endpoint = `https://report.njpbs.org${CSP_REPORT_PATH}`;
    expect(headers).toContain(`Reporting-Endpoints: csp="${endpoint}"`);
    expect(headers).toMatch(new RegExp(`Content-Security-Policy-Report-Only: .*; report-uri ${endpoint}; report-to csp$`, "m"));
  });
});
