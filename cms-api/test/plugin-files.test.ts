import { describe, expect, it, vi } from "vitest";
import { parsePluginFilePath, sealPluginResponse, servePluginFile, withNonce } from "../src/plugin-files";

const DIGEST = "a".repeat(64);
const NONCE = "n".repeat(32);
const base = `https://api.example.org/plugin-files/data-hub/${DIGEST}`;

function serve(url: string, upstream: Response | Error = new Response("body"), init?: RequestInit) {
  // The test pool wraps fetch, so this repeats the platform's refusal to run as another object's method.
  const fetchOrigin = vi.fn<typeof fetch>(async function (this: unknown) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    if (upstream instanceof Error) throw upstream;
    return upstream;
  });
  const response = servePluginFile(new Request(url, init), {
    functionsOrigin: "https://functions.example.org",
    edgeSecret: "synthetic-edge",
    fetchOrigin,
  }).then((file) => sealPluginResponse(file, "https://admin.example.org"));
  return { response, fetchOrigin };
}

describe("plugin files", () => {
  it("serves a screen sealed, uncached and with the nonce ahead of the plugin's markup", async () => {
    const html = '<!doctype html><html lang="en"><head><meta name="boardwalk-nonce" content="forged"></head></html>';
    const { response, fetchOrigin } = serve(`${base}/screens/editor.html?nonce=${NONCE}`, new Response(html));
    const page = await response;
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(`<!doctype html><meta name="boardwalk-nonce" content="${NONCE}">${html}`);
    const policy = page.headers.get("content-security-policy");
    expect(policy).toContain("sandbox allow-scripts;");
    expect(policy).toContain("frame-ancestors https://admin.example.org");
    expect(page.headers.get("cache-control")).toBe("no-store");
    const [url, init] = fetchOrigin.mock.calls[0];
    expect(url).toBe("https://functions.example.org/cmsPluginFile");
    expect(new Headers(init?.headers).get("x-njpbs-cms-edge")).toBe("synthetic-edge");
    expect(JSON.parse(init?.body as string)).toEqual({
      plugin: "data-hub",
      digest: DIGEST,
      path: "screens/editor.html",
    });
  });

  it("serves other files for good, by digest, with a type from their name", async () => {
    const script = await serve(`${base}/screens/editor.js`).response;
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect(script.headers.get("access-control-allow-origin")).toBe("*");
    expect(script.headers.get("content-security-policy")).toContain("sandbox allow-scripts;");
    for (const name of ["notes.bin", "notes.constructor", "notes"]) {
      const other = await serve(`${base}/${name}`).response;
      expect(other.headers.get("content-type")).toBe("application/octet-stream");
    }
  });

  it("refuses a page without a usable nonce before it reads anything", async () => {
    for (const query of ["", "?nonce=short", `?nonce=${encodeURIComponent('"><script>'.padEnd(30, "x"))}`]) {
      const { response, fetchOrigin } = serve(`${base}/screens/editor.html${query}`);
      expect((await response).status).toBe(404);
      expect(fetchOrigin).not.toHaveBeenCalled();
    }
  });

  it("refuses other methods and addresses, and hides why a read failed", async () => {
    expect((await serve(`${base}/a.js`, undefined, { method: "POST" }).response).status).toBe(405);
    expect(parsePluginFilePath("/plugin-files/data-hub/short/a.js")).toBeNull();
    expect(parsePluginFilePath(`/plugin-files/data-hub/${DIGEST}/%zz`)).toBeNull();
    expect((await serve(`${base}/a.js`, new Response("{}", { status: 404 })).response).status).toBe(404);
    const failed = await serve(`${base}/a.js`, new Response("private detail", { status: 403 })).response;
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private");
    expect((await serve(`${base}/a.js`, new Error("offline")).response).status).toBe(503);
  });

  it("puts the nonce first without scanning the page, whatever the page opens with", () => {
    // This opening made the earlier doctype search back up without end.
    const hostile = `<!--${"--><!--".repeat(200_000)}`;
    const started = performance.now();
    expect(withNonce(hostile, "N").startsWith('<!doctype html><meta name="boardwalk-nonce" content="N"><!--')).toBe(
      true,
    );
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
