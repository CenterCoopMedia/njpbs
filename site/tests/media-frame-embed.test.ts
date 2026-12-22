import { describe, expect, it } from "vitest";
import type { PageBlock } from "../../packages/content-core/src/content-model";
import { renderBlock, renderHtmlBlock } from "../../packages/content-core/src/content-render";
import { mediaFrame } from "../../packages/content-core/src/media-frame";
import { publishedBlockResourceError, publishedResourceIssues } from "../src/lib/published-resource-check";

const PLAYERS = [
  "https://e.infogram.com/3dd7e37d-0000-4000-8000-000000000000?src=embed",
  "https://www.podbean.com/player-v2/?from=embed&i=abcde-1234567-pb",
  "https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1",
  "https://embed.documentcloud.org/documents/1-example/?embed=1",
];
const embed = (data: Record<string, unknown>) =>
  ({ id: "one", type: "embed", order: 0, visible: true, data }) as unknown as PageBlock;

describe("chart, audio and document players", () => {
  it.each(PLAYERS)("shows %s in a sandboxed frame that the publish check accepts", (url) => {
    const html = renderBlock(embed({ url, caption: "Votes <by> town" }));
    expect(html).toContain(`src="${url.replaceAll("&", "&amp;")}"`);
    expect(html).toContain('sandbox="allow-scripts allow-same-origin');
    expect(html).toContain('embed__heading">Votes &lt;by&gt; town</h2>');
    expect(publishedResourceIssues(html, "/posts/")).toEqual([]);
    expect(publishedResourceIssues(html + "<div data-analytics-consent></div>", "/posts/")).toEqual([
      "Site analytics on a Kids or video page",
    ]);
  });

  it.each(PLAYERS)("sends staff from Custom HTML to the embed plank: %s", (url) => {
    const html = `<iframe data-media-frame src="${url}"></iframe>`;
    expect(publishedResourceIssues(renderHtmlBlock({ html }), "/posts/")[0]).toMatch(/does not work in Custom HTML/);
    expect(
      publishedBlockResourceError([{ id: "html", type: "html", order: 0, visible: true, data: { html } }]),
    ).toMatch(/embed plank instead/);
  });

  it.each([
    "https://e.infogram.com.example.org/chart",
    "https://user@e.infogram.com/chart",
    "https://infogram.com/chart",
    "https://e.infogram.com/js/dist/embed-loader-min.js",
    "https://www.podbean.com/ew/pb-abc",
    "https://w.soundcloud.com/player/?url=https%3A%2F%2Fexample.org%2F",
    "https://embed.documentcloud.org/",
  ])("does not frame %s", (url) => {
    expect(mediaFrame(url)).toBeNull();
  });

  it("takes the height from staff, then the embed code, and never starts sound", () => {
    const code = `<iframe title="Track" height="300" src="${PLAYERS[2]}&amp;auto_play=true"></iframe>`;
    expect(renderBlock(embed({ url: code }))).toContain('height="300"');
    expect(renderBlock(embed({ url: code }))).not.toContain("auto_play");
    expect(renderBlock(embed({ url: code, height: 420 }))).toContain('height="420"');
  });
});
