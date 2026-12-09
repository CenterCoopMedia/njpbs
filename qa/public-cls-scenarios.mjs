const section = "/posts/?category=News";

export const viewports = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
export const phases = ["load", "scroll", "click"];

// Record the largest observed phase score at each width. The phone Watch
// click measured 0.000071 on the live schedule link, rounded up here.
export const scenarios = [
  { path: "/", steps: [["main a[href='/about/']", "/about/"]], baseline: [0, 0] },
  { path: "/api/", steps: [["main a[href='#addresses']", null, "#addresses"]], baseline: [0, 0] },
  { path: "/posts/", steps: [[`.post-index-card a[href='${section}']`, section]], baseline: [0, 0] },
  // The text size picker is a header disclosure, inside the menu on phones.
  { path: "/posts/registered-fixture/", steps: [
    [".nav-toggle[aria-expanded='false']", null, "#primary-nav[data-open]", "Enter", true],
    [".reader-text-size__toggle", null, "[data-reader-text-size-picker][open] .reader-text-size__panel", "Enter"],
    ["label[title='Large text size']", null, "html[data-reader-text-size='large']"],
  ], baseline: [0, 0] },
  { path: "/programs/program-one/", steps: [[".program__actions a[href='/watch/']", "/watch/"]], baseline: [0, 0] },
  { path: section, booking: true, steps: [["[data-post-index-clear]", "/posts/"]], baseline: [0, 0] },
  { path: "/data-hub/", steps: [["#featured-finding [data-focus-metric]", null, "#v7-focus-dialog[open]"]], baseline: [0, 0] },
  { path: "/watch/", steps: [["main a[href='/live/']", "/live/"]], baseline: [0, 0.0001] },
  { path: "/watch/programs/river-stories/river-crossing/", preserveClickBox: true,
    steps: [["[data-video-poster]", null, "iframe.video-page__player"]], baseline: [0, 0] },
];
