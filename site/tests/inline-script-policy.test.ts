import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import headers from "../public/_headers?raw";
import * as hashes from "../../packages/content-core/src/inline-script-hashes";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import {
  ANALYTICS_DEFAULT_SNIPPET,
  MAILCHIMP_CONSENT_SNIPPET,
  WISEPOPS_CONSENT_SNIPPET,
} from "../src/lib/analytics-consent-head";
import { FONT_CACHE_SCRIPT, PAGE_START_SCRIPT, READER_START_SCRIPT } from "../src/lib/page-start-scripts";

const layout = readFileSync(join(process.cwd(), "src/layouts/PublicSiteLayout.astro"), "utf8");
// Astro emits the text of an is:inline script byte for byte.
const [headerMenu, ...others] = [...layout.matchAll(/<script is:inline>([\s\S]*?)<\/script>/g)].map(
  (match) => match[1],
);

describe("inline scripts and the security policy", () => {
  it.each([
    ["PAGE_START_SCRIPT_HASH", PAGE_START_SCRIPT],
    ["READER_START_SCRIPT_HASH", READER_START_SCRIPT],
    ["HEADER_MENU_SCRIPT_HASH", headerMenu],
    ["ANALYTICS_DEFAULT_SCRIPT_HASH", ANALYTICS_DEFAULT_SNIPPET],
    ["MAILCHIMP_CONSENT_SCRIPT_HASH", MAILCHIMP_CONSENT_SNIPPET],
    ["WISEPOPS_CONSENT_SCRIPT_HASH", WISEPOPS_CONSENT_SNIPPET],
  ] as const)("%s matches the script, and both policies allow it", (name, script) => {
    expect(hashes[name]).toBe(`sha256-${createHash("sha256").update(script).digest("base64")}`);
    for (const policy of [headers, SECURITY_HEADER_BASELINE["content-security-policy-report-only"]])
      expect(policy).toContain(`'${hashes[name]}'`);
  });

  it("leaves only the header menu inline in the public layout, because it sets the header before the first paint", () => {
    expect(headerMenu).toContain("data-nav-collapsed");
    expect(others).toEqual([]);
  });
});

describe("the font preload script", () => {
  const run = (stored: string | null, saver: boolean) => {
    const preloads: string[] = [];
    const document = {
      documentElement: { hasAttribute: () => saver },
      createElement: () => ({}),
      head: { appendChild: (link: { href: string }) => preloads.push(link.href) },
    };
    new Function("document", "localStorage", "addEventListener", FONT_CACHE_SCRIPT)(
      document,
      { getItem: () => stored },
      () => undefined,
    );
    return preloads;
  };
  const bold = "/brand/fonts/PBSSans-Bold.woff2";

  it("preloads only the known fonts that an earlier page loaded", () => {
    expect(run(null, false)).toEqual([]);
    expect(run(JSON.stringify([bold, "https://other.example/x.woff2"]), false)).toEqual([bold]);
  });

  it("preloads nothing in data saver mode", () => {
    expect(run(JSON.stringify([bold]), true)).toEqual([]);
  });
});
