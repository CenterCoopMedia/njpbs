import { describe, expect, it, vi } from "vitest";
import { ReleaseRateRefusal } from "../cms-api/src/public-release-rate-control";
import { fillPluginEmbed, isPluginEmbedRequest, parsePluginEmbedUrl, type PluginEmbedReply } from "../packages/content-core/src/plugin-embed";
import { createPluginEmbedReader } from "../workers/src/public-plugin-embed";
import { downloadableProjection } from "./fixtures/dataset-download";

const origin = "https://njpbs.org";
const address = "/plugin-embeds/data-hub/electricity-price/synthetic-rate/";
function harness(reply: () => Promise<PluginEmbedReply>, admission: () => Promise<void> = async () => {}) {
  const stored = new Map<string, Response>();
  const cache = { match: async (key: Request) => {
    const copy = stored.get(key.url)?.clone();
    // The zone's Browser Cache TTL, as in the dataset downloads (#2104).
    copy?.headers.set("cache-control", "public, max-age=86400");
    return copy;
  }, put: async (key: Request, value: Response) => { stored.set(key.url, value); } };
  const tasks: Promise<unknown>[] = [];
  const admit = vi.fn(admission);
  const read = vi.fn(reply);
  const serve = createPluginEmbedReader({ origin, cache, admit, read, waitUntil: task => tasks.push(task) });
  const get = async (path: string, method = "GET") => {
    const response = await serve(new Request(`${origin}${path}`, { method }));
    await Promise.all(tasks);
    return response;
  };
  return { admit, get, read };
}
/** No script, no network, no form, and no origin, so no njpbs.org cookie or storage. */
function expectSealed(response: Response) {
  const policy = response.headers.get("content-security-policy")!.split("; ");
  expect(policy).toContain("sandbox");
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("connect-src 'none'");
  expect(policy).toContain("form-action 'none'");
  expect(policy.some(part => part.startsWith("script-src"))).toBe(false);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.has("set-cookie")).toBe(false);
}

describe("the address of a plugin embed", () => {
  it("has one spelling and never leaves the embed's own folder", () => {
    const parse = (path: string) => parsePluginEmbedUrl(new URL(path, origin));
    expect(parse(address)).toEqual({ plugin: "data-hub", embed: "electricity-price", datasetId: "synthetic-rate", file: null });
    expect(parse(`${address}img/map.v2.png`)).toMatchObject({ file: "img/map.v2.png" });
    for (const path of [address.slice(0, -1), `${address}?x=1`, "/plugin-embeds/", "/plugin-embeds/Data/x/y/", "/plugin-embeds/a//b/",
      `${address}app.js`, `${address}page.html`, `${address}data.json`, `${address}.hidden.css`, `${address}a//b.css`, `${address}%2e%2e%2fa.css`, `${address}a%2Fb.css`, `${address}noextension`])
      expect(parse(path), path).toBeNull();
    const request = { plugin: "data-hub", embed: "x", datasetId: "y", file: null };
    expect(isPluginEmbedRequest(request)).toBe(true);
    for (const change of [{ file: "../a.css" }, { file: "a/../../b.css" }, { file: "/a.css" }, { file: undefined }, { plugin: "../x" }, { datasetId: "a/b" }, { digest: "a" }])
      expect(isPluginEmbedRequest({ ...request, ...change })).toBe(false);
  });
});

describe("approved values in an embed's page", () => {
  const fill = (html: string, projection = downloadableProjection()) => fillPluginEmbed(html, "rate", projection);
  it("writes text, numbers, list items and the two built-in values", () => {
    expect(fill("<p>{{rate:label}} {{rate:value}} {{rate:points.0.value}} {{rate:period.label}} {{rate:$approvedOn}} {{rate:$revision}}</p>"))
      .toBe("<p>Synthetic employment rate 4.2 4.1 September 2026 2026-10-20 2</p>");
    const late = downloadableProjection();
    late.approvedAt = "2026-10-21T02:00:00.000Z";
    expect(fill("{{rate:$approvedOn}}", late)).toBe("2026-10-20");
  });
  it("escapes values, and does not read a value as another token", () => {
    const projection = downloadableProjection();
    projection.release.label = `<img src=x onerror="a()">'&{{rate:value}}`;
    expect(fill('<p title="{{rate:label}}">', projection)).toBe('<p title="&lt;img src=x onerror=&quot;a()&quot;&gt;&#39;&amp;{{rate:value}}">');
  });
  it("gives no page when a token has no public text or number", () => {
    for (const token of ["{{rate:points.1.value}}", "{{rate:period}}", "{{rate:reuse.evidence}}", "{{rate:nextReviewOn}}", "{{other:value}}", "{{rate:label.length}}", "{{rate:constructor.name}}", "{{rate:$digest}}"])
      expect(fill(`<p>${token}</p>`), token).toBeNull();
  });
});

describe("serving a plugin embed", () => {
  it("serves the plugin's page sealed, from one read, for a minute", async () => {
    const { admit, get, read } = harness(async () => ({ kind: "page", html: "<!doctype html><p>4.2</p>" }));
    for (const method of ["GET", "GET", "HEAD"]) {
      const response = (await get(address, method))!;
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("public, max-age=60");
      expect(await response.text()).toBe(method === "HEAD" ? "" : "<!doctype html><p>4.2</p>");
      expectSealed(response);
    }
    expect(read).toHaveBeenCalledTimes(1);
    expect(admit).toHaveBeenCalledTimes(1);
  });
  it("draws the approved data itself when there is no plugin page", async () => {
    const projection = downloadableProjection();
    projection.release.label = "Rate <script>alert(1)</script>";
    const response = (await harness(async () => ({ kind: "figure", projection })).get(address))!;
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Rate &lt;script&gt;");
    expect(html).not.toContain("<script");
    expect(html).toContain("September 2026. Approved October 20, 2026.");
    expect(html).toContain("<svg");
    // Every value is also text, with the reason for a missing one.
    for (const text of ["August 31, 2026", "Not reported", "<td>4.1%</td>"]) expect(html).toContain(text);
    expectSealed(response);
  });
  it("shows two observations as numbers and keeps the categories in the table, because the frame has a fixed height", async () => {
    const projection = downloadableProjection();
    projection.release.points = projection.release.points.filter(({ value }) => value !== null).slice(-2);
    projection.release.breakdowns = [{ title: "By county", rowLabel: "County", rows: [{ label: "Essex", value: 4.4 }] }];
    const html = await (await harness(async () => ({ kind: "figure", projection })).get(address))!.text();
    expect(html).toContain('<div class="cms-data-figure__numbers"><dl>');
    expect(html).not.toContain("<svg");
    expect(html).not.toContain('class="cms-data-figure__bar');
    expect(html).toContain('<th scope="row">Essex</th><td>4.4%</td>');
  });
  it("serves a style, image or font with its type and with the same seal", async () => {
    const { get } = harness(async () => ({ kind: "file", base64: btoa("p{color:red}") }));
    const css = (await get(`${address}number.css`))!;
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(css.headers.get("access-control-allow-origin")).toBe("*");
    expect(await css.text()).toBe("p{color:red}");
    expectSealed(css);
  });
  it("shows a plain notice with the seal for every refusal", async () => {
    const page: PluginEmbedReply = { kind: "page", html: "x" };
    const limited = harness(async () => page, async () => { throw new ReleaseRateRefusal(429, 7); });
    const cases: [Response | null, number, string][] = [
      [await harness(async () => ({ kind: "missing" })).get(address), 404, "public, max-age=60"],
      [await harness(async () => ({ kind: "gone" })).get(address), 410, "public, max-age=60"],
      [await harness(async () => { throw new Error("offline"); }).get(address), 503, "no-store"],
      [await harness(async () => page).get(`${address}app.js`), 404, "public, max-age=60"],
      [await harness(async () => page).get(address, "POST"), 405, "no-store"],
      [await limited.get(address), 429, "no-store"],
    ];
    for (const [response, status, cache] of cases) {
      expect(response!.status).toBe(status);
      expect(response!.headers.get("cache-control")).toBe(cache);
      expect(await response!.text()).toContain("This figure is unavailable.");
      expectSealed(response!);
    }
    expect(cases[5][0]!.headers.get("retry-after")).toBe("7");
    expect(limited.read).not.toHaveBeenCalled();
  });
  it("does not keep a failed read, and leaves other addresses alone", async () => {
    let online = false;
    const { get, read } = harness(async () => { if (!online) throw new Error("offline"); return { kind: "page", html: "back" }; });
    expect((await get(address))!.status).toBe(503);
    online = true;
    expect(await (await get(address))!.text()).toBe("back");
    expect(read).toHaveBeenCalledTimes(2);
    expect(await get("/data-hub/")).toBeNull();
  });
});
