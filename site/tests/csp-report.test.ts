import { createHash } from "node:crypto";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import headers from "../public/_headers?raw";
import { CSP_REPORT_PATH, handleCspReport, MAX_CSP_LOG_LINES, MAX_CSP_REPORT_BYTES } from "../worker/csp-report";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { CSP_VIOLATION_SCRIPT, CSP_VIOLATION_SCRIPT_HASH } from "../../packages/content-core/src/csp-violation-script";
import { POSTS_INDEX_SCRIPT, POSTS_INDEX_SCRIPT_HASH } from "../../packages/content-core/src/posts-index-script";
import { SCHEDULE_SCRIPT, SCHEDULE_SCRIPT_HASH } from "../../packages/content-core/src/schedule-script";

const post = (body: string) =>
  new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body,
  });

async function collect(request: Request) {
  const lines: string[] = [];
  const res = await handleCspReport(request, (line) => lines.push(line));
  return { status: res.status, logged: lines.map((line) => JSON.parse(line)) };
}

// A page on `host` running the inline script; beacons are recorded, not sent.
function page(host: string) {
  const window = new Window({ url: `https://${host}/news/?q=private` });
  const sent: { url: string; body: unknown }[] = [];
  Object.defineProperty(window.navigator, "sendBeacon", {
    value: (url: string, body: string) => sent.push({ url, body: JSON.parse(body) }),
  });
  window.eval(CSP_VIOLATION_SCRIPT);
  const violate = (blockedURI: string) =>
    window.document.dispatchEvent(
      Object.assign(new window.Event("securitypolicyviolation"), {
        effectiveDirective: "script-src-elem",
        blockedURI,
        disposition: "report",
      }),
    );
  const leave = () => window.dispatchEvent(new window.Event("pagehide"));
  return { window, sent, violate, leave };
}

describe("CSP violation reports from the page", () => {
  it("sends the directive, the blocked origin and the page path, without query or sample", async () => {
    const view = page("njpbs.org");
    view.violate("https://cdn.example.com/x.js?token=secret");
    view.violate("inline");
    view.leave();
    expect(view.sent).toEqual([
      {
        url: `https://report.njpbs.org${CSP_REPORT_PATH}`,
        body: [
          {
            directive: "script-src-elem",
            blocked: "https://cdn.example.com",
            page: "https://njpbs.org/news/",
            disposition: "report",
          },
          { directive: "script-src-elem", blocked: "inline", page: "https://njpbs.org/news/", disposition: "report" },
        ],
      },
    ]);
    await view.window.happyDOM.close();
  });

  it("sends at most 20 violations per page view", async () => {
    const view = page("www.njpbs.org");
    for (let i = 0; i < 25; i++) view.violate("inline");
    view.leave();
    view.violate("inline");
    view.leave();
    expect(view.sent.flatMap((beacon) => beacon.body as unknown[])).toHaveLength(20);
    await view.window.happyDOM.close();
  });

  it.each(["preview.njpbs.org", "dev-public.example.org", "localhost"])("sends nothing from %s", async (host) => {
    const view = page(host);
    view.violate("inline");
    view.leave();
    expect(view.sent).toEqual([]);
    await view.window.happyDOM.close();
  });

  it("is allowed by hash in both policies, which ask browsers for no reports", () => {
    expect(`sha256-${createHash("sha256").update(CSP_VIOLATION_SCRIPT).digest("base64")}`).toBe(
      CSP_VIOLATION_SCRIPT_HASH,
    );
    const policies = [headers, SECURITY_HEADER_BASELINE["content-security-policy-report-only"]];
    for (const policy of policies) expect(policy).toContain(`'${CSP_VIOLATION_SCRIPT_HASH}'`);
    // Header reporting would also run on child-directed pages, outside the layout gate.
    expect(headers).not.toMatch(/report-uri|report-to|reporting-endpoints/i);
    expect(JSON.stringify(SECURITY_HEADER_BASELINE)).not.toMatch(/report-uri|report-to|reporting-endpoints/i);
  });
});

describe("CSP violation collector", () => {
  it("logs directive, blocked origin and page path only, reducing what the page sent", async () => {
    const body = JSON.stringify([
      {
        directive: "script-src-elem",
        blocked: "https://cdn.example.com/x.js?token=secret",
        page: "https://njpbs.org/news/?q=private#top",
        disposition: "report",
        sample: "private sample",
      },
    ]);
    const { status, logged } = await collect(post(body));
    expect(status).toBe(204);
    expect(logged).toEqual([
      {
        event: "csp-violation",
        directive: "script-src-elem",
        blocked: "https://cdn.example.com",
        page: "njpbs.org/news/",
        disposition: "report",
        count: 1,
      },
    ]);
  });

  it("logs identical reports as one counted line", async () => {
    const report = {
      directive: "script-src-elem",
      blocked: "inline",
      page: "https://njpbs.org/",
      disposition: "report",
    };
    const { logged } = await collect(post(JSON.stringify(Array(20).fill(report))));
    expect(logged).toEqual([
      {
        event: "csp-violation",
        directive: "script-src-elem",
        blocked: "inline",
        page: "njpbs.org/",
        disposition: "report",
        count: 20,
      },
    ]);
  });

  it("discards unknown directives and dispositions in a batch with a valid violation", async () => {
    const valid = {
      directive: "style-src-attr",
      blocked: "inline",
      page: "https://njpbs.org/",
      disposition: "enforce",
    };
    const { status, logged } = await collect(
      post(
        JSON.stringify([
          { ...valid, directive: "reader-provided text" },
          { ...valid, disposition: "reader-provided text" },
          { ...valid, disposition: undefined },
          valid,
        ]),
      ),
    );
    expect(status).toBe(204);
    expect(logged).toEqual([
      {
        event: "csp-violation",
        directive: "style-src-attr",
        blocked: "inline",
        page: "njpbs.org/",
        disposition: "enforce",
        count: 1,
      },
    ]);
  });

  it("keeps recognized browser categories and drops arbitrary blocked text", async () => {
    const report = { directive: "script-src-elem", page: "https://njpbs.org/", disposition: "report" };
    const { logged } = await collect(
      post(
        JSON.stringify([
          { ...report, blocked: "local item label" },
          { ...report, blocked: "custom-label:local item label" },
          { ...report, blocked: "data:text/javascript,0" },
          { ...report, blocked: "data" },
          { ...report, blocked: "chrome-extension" },
          { ...report, blocked: "wasm-eval" },
        ]),
      ),
    );
    expect(logged.map((line) => [line.blocked, line.count])).toEqual([
      ["", 2],
      ["data:", 1],
      ["data", 1],
      ["chrome-extension", 1],
      ["wasm-eval", 1],
    ]);
  });

  it("bounds the log lines of one request however many distinct reports it carries", async () => {
    const reports = Array.from({ length: 150 }, (_, i) => ({
      directive: "script-src-elem",
      blocked: "inline",
      page: `https://njpbs.org/p${i}`,
      disposition: "report",
    }));
    const { status, logged } = await collect(post(JSON.stringify(reports)));
    expect(status).toBe(204);
    expect(logged).toHaveLength(MAX_CSP_LOG_LINES + 1);
    expect(logged.at(-1)).toEqual({
      event: "csp-violation-overflow",
      distinct: 150 - MAX_CSP_LOG_LINES,
      reports: 150 - MAX_CSP_LOG_LINES,
    });
  });

  it("refuses an oversized, malformed or non-POST request without logging", async () => {
    expect(await collect(post("x".repeat(MAX_CSP_REPORT_BYTES + 1)))).toMatchObject({ status: 413, logged: [] });
    expect(await collect(post("{not json"))).toMatchObject({ status: 400, logged: [] });
    expect(await collect(new Request(`https://report.njpbs.org${CSP_REPORT_PATH}`))).toMatchObject({
      status: 405,
      logged: [],
    });
  });
});

describe("Posts index script", () => {
  const marked = (search: string) => {
    const section = {
      dataset: {},
      attributes: new Map<string, string>(),
      setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
      },
    };
    new Function("location", "document", POSTS_INDEX_SCRIPT)({ search }, { currentScript: { parentElement: section } });
    return section.attributes.has("data-underwriting-shown");
  };

  it("marks every view but a single tag, with category taking precedence", () => {
    expect([
      marked(""),
      marked("?category=News"),
      marked("?by=staff"),
      marked("?tag="),
      marked("?category=News&tag=Education"),
    ]).toEqual([true, true, true, true, true]);
    expect([marked("?tag=Education"), marked("?by=staff&tag=Education")]).toEqual([false, false]);
  });

  it("is allowed by hash in both policies", () => {
    expect(`sha256-${createHash("sha256").update(POSTS_INDEX_SCRIPT).digest("base64")}`).toBe(POSTS_INDEX_SCRIPT_HASH);
    for (const policy of [headers, SECURITY_HEADER_BASELINE["content-security-policy-report-only"]])
      expect(policy).toContain(`'${POSTS_INDEX_SCRIPT_HASH}'`);
  });
});

describe("schedule script", () => {
  it("is allowed by hash in both policies", () => {
    expect(`sha256-${createHash("sha256").update(SCHEDULE_SCRIPT).digest("base64")}`).toBe(SCHEDULE_SCRIPT_HASH);
    for (const policy of [headers, SECURITY_HEADER_BASELINE["content-security-policy-report-only"]])
      expect(policy).toContain(`'${SCHEDULE_SCRIPT_HASH}'`);
  });
});
