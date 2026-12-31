import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

it.each([
  ["election-results-sources", "onElectionResultsSourcePoll", { schedule: "0 8,20 * * *", timeZone: "America/New_York" }],
  ["source-video-replacement", "onSourceVideoReplacementTick", { schedule: "every 1 minutes", retryConfig: { retryCount: 0 } }],
])("%s exports the schedule of %s through the Firebase SDK", (file, name, expected) => {
  expect(require(`../../functions/${file}.js`)[name].__endpoint.scheduleTrigger).toMatchObject(expected);
});
