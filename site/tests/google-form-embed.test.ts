import { describe, expect, it } from "vitest";
import headers from "../public/_headers?raw";
import { parseBlocks } from "../../packages/content-core/src/content-model";
import { renderBlock, renderHtmlBlock } from "../../packages/content-core/src/content-render";
import { googleForm, googleFormLinkError } from "../../packages/content-core/src/google-form";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { PREVIEW_SECURITY_HEADERS } from "../../workers/src/preview-worker";
import { publishedBlockResourceError, publishedResourceIssues } from "../src/lib/published-resource-check";

const ID = "1FAIpQLSexample_form-id0000000000000000000000000000000000";
const HREF = `https://docs.google.com/forms/d/e/${ID}/viewform`;
const SRC = `${HREF}?embedded=true`;
const CODE = `<iframe src="${SRC}" width="640" height="1834" frameborder="0" onload="alert(1)">Loading…</iframe>`;
const block = (data: Record<string, unknown>) => {
  const parsed = parseBlocks([{ id: "form", type: "embed", order: 0, visible: true, data }]);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.blocks[0];
};

describe("Google Form embeds", () => {
  it.each([HREF, `${HREF}?usp=sf_link`, `${HREF}?usp=pp_url&entry.1=<script>`, SRC, CODE, HREF.slice(8)])(
    "rebuilds the form address from its ID: %s",
    (url) => {
      expect(googleForm(url)).toMatchObject({ src: SRC, href: HREF });
      expect(googleFormLinkError(url)).toBeNull();
      const html = renderBlock(block({ url }));
      expect(html).toContain(`src="${SRC}"`);
      expect(html).toContain(`<a href="${HREF}" target="_blank" rel="noopener">Open the form in a new tab</a>`);
      expect(html).toContain('loading="lazy"');
      expect(html).not.toMatch(/onload|entry\.1|usp=|<script/);
    },
  );

  it.each([
    HREF.replace("https:", "http:"),
    HREF.replace("docs.google.com", "docs.google.com.example.test"),
    HREF.replace("docs.google.com", "docs.google.com:8443"),
    HREF.replace("https://", "https://user:password@"),
    HREF.replace("viewform", "formResponse"),
    `${HREF}/../../../../../document/d/abc`,
    `https://docs.google.com/forms/d/${ID}/edit`,
    `https://docs.google.com/document/d/${ID}/pub?embedded=true`,
    `https://docs.google.com/spreadsheets/d/e/${ID}/pubhtml`,
    "https://docs.google.com/forms/d/e/short/viewform",
    "https://forms.gle/abcdEFGH12345678",
  ])("frames no other address: %s", (url) => {
    expect(googleForm(url)).toBeNull();
    expect(renderBlock(block({ url }))).not.toContain("<iframe");
  });

  it("says which link to paste and refuses to publish the wrong one", () => {
    const short = "https://forms.gle/abcdEFGH12345678";
    expect(googleFormLinkError(short)).toMatch(/short link.*https:\/\/docs\.google\.com\/forms\/d\/e\//);
    expect(googleFormLinkError(`https://docs.google.com/forms/d/${ID}/edit`)).toMatch(/not a published form/);
    expect(googleFormLinkError("https://example.org/")).toBeNull();
    expect(publishedBlockResourceError([block({ url: short })])).toMatch(/^Video or embed plank 1: This is a short/);
    expect(publishedBlockResourceError([block({ url: CODE })])).toBeNull();
    expect(publishedBlockResourceError([block({ url: "https://example.org/" })])).toBeNull();
  });

  it("names the form and escapes its title", () => {
    const html = renderBlock(block({ url: HREF, caption: "Nominate <a neighbor>" }), { generatedHeadingLevel: 3 });
    expect(html).toContain('<h3 class="google-form__heading">Nominate &lt;a neighbor&gt;</h3>');
    expect(html).toContain('title="Nominate &lt;a neighbor&gt; - Google Form"');
    expect(renderBlock(block({ url: HREF }))).toContain('title="Google Form"');
  });

  it.each([
    [{ url: HREF }, 1200, 1500],
    [{ url: CODE }, 1834, 2293],
    [{ url: CODE, height: 900 }, 900, 1125],
    [{ url: CODE, height: 900, mobileHeight: 1600 }, 900, 1600],
    [{ url: CODE.replace("1834", "90000") }, 4096, 5120],
  ])("holds the form's room before it loads: %j", (data, height, narrow) => {
    const html = renderBlock(block(data));
    expect(html).toContain(`height="${height}"`);
    expect(html).toContain(`--google-form-height:${height}px;--google-form-narrow-height:${narrow}px`);
  });

  it("admits only the Embed block's frame and keeps site analytics off its page", () => {
    const html = renderBlock(block({ url: HREF }));
    expect(publishedResourceIssues(html, "/posts/")).toEqual([]);
    expect(publishedResourceIssues(html + "<div data-analytics-consent></div>", "/posts/")).toEqual([
      "Site analytics on a Kids or video page",
    ]);
    const refused = ["Unreviewed iframe resource host: docs.google.com"];
    const marked = CODE.replace("<iframe", "<iframe data-google-form");
    for (const code of [CODE, marked]) {
      expect(publishedResourceIssues(renderHtmlBlock({ html: code }), "/posts/")).toEqual(refused);
      expect(
        publishedBlockResourceError([{ id: "html", type: "html", order: 0, visible: true, data: { html: code } }]),
      ).toContain(refused[0]);
    }
    expect(
      publishedResourceIssues('<iframe data-google-form src="https://docs.google.com/document/d/a/pub"></iframe>', "/"),
    ).toEqual(refused);
  });

  it("limits every frame policy to Google Forms", () => {
    const policy = "content-security-policy-report-only";
    for (const source of [headers, SECURITY_HEADER_BASELINE[policy], PREVIEW_SECURITY_HEADERS[policy]]) {
      const frames = /frame-src ([^;]+)/.exec(source)![1].split(/\s+/);
      expect(
        frames.filter((origin) => origin.includes("google")).map((origin) => origin.replace("https://", "")),
      ).toEqual(["docs.google.com/forms/"]);
    }
  });
});
