import { describe, expect, it } from "vitest";
import { parseFragment, serializeOuter } from "parse5";
import { hasVideoPlayer } from "../../packages/content-core/src/video-page";
import { renderHtmlBlock } from "../../packages/content-core/src/content-render";
import { renderVideoBlock } from "../../packages/content-core/src/video-block";

describe("video page analytics exclusion", () => {
  it("excludes a rendered native video block", () => {
    const html = renderVideoBlock({
      sourceId: "video-library", assetId: "clip", title: "Clip",
      public: {
        url: `https://media.njpbs.org/cms-media/video/clip/${"a".repeat(64)}.mp4`,
        posterUrl: `https://media.njpbs.org/cms-media/video/clip/${"b".repeat(64)}.jpg`,
        width: 1920, height: 1080, mimeType: "video/mp4",
      },
    });
    expect(hasVideoPlayer(html)).toBe(true);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(true);
  });

  it("detects an unquoted Vimeo iframe source inside an HTML block", () => {
    const html = '<iframe src=https://player.vimeo.com/video/123>';
    expect(hasVideoPlayer(html)).toBe(true);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(true);
  });

  it.each([
    '<iframe src="//player.vimeo.com/video/76979871"></iframe>',
    '<iframe src=//player.vimeo.com/video/76979871></iframe>',
    '<iframe src=https://player.vimeo.com/video/76979871></iframe>',
    '<iframe title="Video"src="https://player.vimeo.com/video/76979871"></iframe>',
    '<iframe/src="https://www.youtube.com/embed/od8NMua_mEw"></iframe>',
    '<iframe src="https://youtube.com/embed/od8NMua_mEw"></iframe>',
    '<iframe src="https://m.facebook.com/plugins/video.php"></iframe>',
    '<iframe src="https://web.facebook.com/plugins/video.php"></iframe>',
    '<iframe src="https://www.tiktok.com/player/v1/6718335390845095173"></iframe>',
    '<iframe src="https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Freel%2F2038437459890192%2F"></iframe>',
    '<script src="https://www.tiktok.com/embed.js"></script>',
    '<script src="//www.instagram.com/embed.js"></script>',
    '<script src=//platform.twitter.com/widgets.js></script>',
    '<script src="https://connect.facebook.net/en_US/sdk.js"></script>',
    '<video src="/sample.mp4"></video>',
  ])("excludes analytics for page content and escaped HTML blocks: %s", html => {
    expect(hasVideoPlayer(html)).toBe(true);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(true);
  });

  it.each([
    '<iframe src="https://other-player.example/embed"></iframe>',
    '<script src="https://other-player.example/embed.js"></script>',
    '<script src="https://jaws-prod.cdn.pbs.org/js/gc.js" data-schedule-loader></script>',
  ])("applies the broad external-source rule only inside Custom HTML: %s", html => {
    expect(hasVideoPlayer(html)).toBe(false);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(true);
  });

  it.each([
    '<iframe title="Before > after" src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
    "<iframe title='a > b' data-deferred-youtube-src=\"https://www.youtube.com/embed/abcdefghijk\"></iframe>",
    '<section data-label="x > y" data-post-lead-player></section>',
    '<iframe src="https://www.youtube.com/embed/abcdefghijk" title="Caption &quot; src=&quot;https://example.org/x"></iframe>',
  ])("finds the real player source past quoted attribute text: %s", html => {
    expect(hasVideoPlayer(html)).toBe(true);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(true);
  });

  it("reads the first source attribute, as the browser does", () => {
    expect(hasVideoPlayer('<iframe src="https://www.youtube.com/embed/abcdefghijk" src="/local"></iframe>')).toBe(true);
    expect(hasVideoPlayer('<iframe src="/local" src="https://www.youtube.com/embed/abcdefghijk"></iframe>')).toBe(false);
  });

  it.each([
    '<script src="https://njpbs.org/local.js"></script>',
    '<script>console.log("local script")</script>',
    "<script>const f = document.createElement('iframe'); f.src = 'https://www.youtube.com/embed/' + id; document.body.append(f);</script>",
    '<img src="/x.png" onerror="build()">',
    '<a href="javascript:build()">Play</a>',
    '<a href=" JavaScript:build()">Play</a>',
    '<script type="module">build()</script>',
    '<!-- <script>build()</script> -->',
    '<script type="application/ld+json">{"@type":"NewsArticle"}</script>',
    '<p title="<!--">Caption</p><script>build()</script>',
    '<script title="type=application/json">build()</script>',
  ])("counts Custom HTML that can run code as a player, but not the same page content: %s", html => {
    expect(hasVideoPlayer(html)).toBe(false);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(true);
  });

  it("ignores the frame's own resize script however the frame is serialized", () => {
    const frame = renderHtmlBlock({ html: "<table><tr><td>1</td></tr></table>" });
    expect(hasVideoPlayer(frame)).toBe(false);
    expect(hasVideoPlayer(serializeOuter(parseFragment(frame).childNodes[0]))).toBe(false);
  });

  it.each([
    '<a href="https://youtube.com/embed/od8NMua_mEw">Watch</a>',
    '<p>Set one = two. JavaScript: A beginner guide.</p>',
    '<iframe src="/local-frame/"></iframe>',
    '<iframe src="//njpbs.org/local-frame/"></iframe>',
    '<iframe src="http://["></iframe>',
  ])("keeps non-player content eligible for analytics: %s", html => {
    expect(hasVideoPlayer(html)).toBe(false);
    expect(hasVideoPlayer(renderHtmlBlock({ html }))).toBe(false);
  });
});
