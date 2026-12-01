import { describe, expect, it } from "vitest";
import headers from "../public/_headers?raw";
import { CSP_REPORT_PATH, handleCspReport, MAX_CSP_REPORT_BYTES } from "../worker/csp-report";
import { CSP_REPORT_URL, SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";

const post = (body: string, type: string) =>
  new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`, { method: "POST", headers: { "Content-Type": type }, body });

async function collect(request: Request) {
  const lines: string[] = [];
  const res = await handleCspReport(request, (line) => lines.push(line));
  return { status: res.status, logged: lines.map((line) => JSON.parse(line)), cors: res.headers.get("Access-Control-Allow-Origin") };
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
    const { status, logged, cors } = await collect(post(body, "application/reports+json"));
    expect(status).toBe(204);
    expect(cors).toBe("*");
    expect(logged).toEqual([{ event: "csp-violation", directive: "script-src-elem",
      blocked: "https://cdn.example.com", page: "njpbs.org/news/", disposition: "report" }]);
  });

  it("answers the cross-origin preflight the Reporting API sends first", async () => {
    const res = await handleCspReport(new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`, { method: "OPTIONS",
      headers: { Origin: "https://njpbs.org", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } }), () => {});
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("content-type");
  });

  it("logs every report of a burst, each carrying the full policy", async () => {
    // Each report repeats originalPolicy; the live policy is about 1.7 KB.
    const report = { type: "csp-violation", body: { documentURL: "https://njpbs.org/", blockedURL: "https://x.example/a.js",
      effectiveDirective: "script-src-elem", disposition: "report", originalPolicy: SECURITY_HEADER_BASELINE["content-security-policy-report-only"] } };
    // Chromium can send more than 100 reports in one batch.
    const { status, logged } = await collect(post(JSON.stringify(Array(101).fill(report)), "application/reports+json"));
    expect(status).toBe(204);
    expect(logged).toHaveLength(101);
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
      .toMatchObject({ status: 413, logged: [] });
    expect(await collect(post("{not json", "application/csp-report"))).toMatchObject({ status: 400, logged: [] });
    expect(await collect(new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`))).toMatchObject({ status: 405, logged: [] });
  });

  it("is the endpoint that static and Worker responses report to", () => {
    expect(new URL(CSP_REPORT_URL).pathname).toBe(CSP_REPORT_PATH);
    expect(headers).toContain(`Reporting-Endpoints: csp="${CSP_REPORT_URL}"`);
    const directives = `; report-uri ${CSP_REPORT_URL}; report-to csp`;
    const staticPolicy = headers.split("\n").find((line) => line.trim().startsWith("Content-Security-Policy-Report-Only:"));
    expect(staticPolicy?.trimEnd().endsWith(directives)).toBe(true);
    expect(SECURITY_HEADER_BASELINE["reporting-endpoints"]).toBe(`csp="${CSP_REPORT_URL}"`);
    expect(SECURITY_HEADER_BASELINE["content-security-policy-report-only"].endsWith(directives)).toBe(true);
  });
});
