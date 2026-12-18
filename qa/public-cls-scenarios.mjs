const section = "/posts/?category=News";
// The public-cls fixture's first booking ends at this instant and the next one
// starts at it (site/tests/fixtures/public-cls/content.config.ts). A browser
// clock past it stands for cached HTML served after the boundary.
const boundary = Date.parse("2098-01-01T00:00:00.000Z");
const storySteps = [
  [".reader-text-size__toggle", null, "[data-reader-text-size-picker][open] .reader-text-size__panel"],
  ["label[title='Large text size']", null, "html[data-reader-text-size='large']"],
];

export const viewports = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
export const phases = ["load", "scroll", "click"];

// Record the largest observed phase score at each width. The phone Watch
// click measured 0.000071 on the live schedule link, rounded up here.
// A scenario's name labels its result; it defaults to its path.
export const scenarios = [
  { path: "/", steps: [["main a[href='/about/']", "/about/"]], baseline: [0, 0] },
  { path: "/api/", steps: [["main a[href='#addresses']", null, "#addresses"]], baseline: [0, 0] },
  { path: "/posts/", steps: [[`.post-index-card a[href='${section}']`, section]], baseline: [0, 0] },
  // The text size picker is a footer disclosure at every width.
  { path: "/posts/registered-fixture/", steps: storySteps, baseline: [0, 0] },
  { path: "/njspotlight/spotlight-community-reporting/", steps: storySteps, baseline: [0, 0] },
  // Cached Home HTML opened after the boundary, and a story left open across it.
  { name: "/ after a flight boundary", path: "/", clock: { at: boundary + 60_000 },
    steps: [["main a[href='/about/']", "/about/"]], baseline: [0, 0] },
  { name: "/posts/registered-fixture/ across a flight boundary", path: "/posts/registered-fixture/",
    clock: { at: boundary - 60_000, cross: 120_000 }, steps: storySteps, baseline: [0, 0] },
  // The Reading layout's related links and its video summary link (#364).
  { path: "/posts/reading-related-fixture/",
    steps: [[".related-links a[href='/posts/more-community-reporting/']", "/posts/more-community-reporting/"]],
    baseline: [0, 0] },
  { path: "/posts/reading-video-fixture/", steps: [["a[href='#post-summary']", null, "#post-summary:target"]],
    baseline: [0, 0] },
  { path: "/programs/program-one/", steps: [[".program__actions a[href='/watch/']", "/watch/"]], baseline: [0, 0] },
  { path: section, booking: true, steps: [["[data-post-index-clear]", "/posts/"]], baseline: [0, 0] },
  { path: "/data-hub/", steps: [["#featured-finding [data-focus-metric]", null, "#v7-focus-dialog[open]"]], baseline: [0, 0] },
  { path: "/watch/", steps: [["main a[href='/live/']", "/live/"]], baseline: [0, 0.0001] },
  { path: "/watch/programs/river-stories/river-crossing/", preserveClickBox: true,
    steps: [["[data-video-poster]", null, "iframe.video-page__player"]], baseline: [0, 0] },
].map(scenario => ({ name: scenario.path, ...scenario }));
