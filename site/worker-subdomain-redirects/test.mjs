import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import worker from "./njpbs-subdomain-redirects.js";

const PATH = "/show/one-on-one/?x=1&y=a%20b";
const SITE = "https://njpbs.org";
const EXPECTED = {
  "live.njpbs.org": `${SITE}/live/?x=1&y=a%20b`,
  "give.njpbs.org": `${SITE}/give/?x=1&y=a%20b`,
  "donate.njpbs.org": `${SITE}/give/?x=1&y=a%20b`,
  "passport.njpbs.org": `${SITE}/passport/?x=1&y=a%20b`,
  "schedule.njpbs.org": `${SITE}/schedule/?x=1&y=a%20b`,
  "kids.njpbs.org": `${SITE}/kids/?x=1&y=a%20b`,
  "support.njpbs.org": `${SITE}/support/?x=1&y=a%20b`,
  "video.njpbs.org": `https://watch.njpbs.org${PATH}`,
};
const read = async (address) => {
  const response = await worker.fetch(new Request(address));
  return [response.status, response.headers.get("location")];
};

test("each subdomain leads to its page", async () => {
  for (const [host, location] of Object.entries(EXPECTED))
    for (const scheme of ["https", "http"]) assert.deepEqual(await read(`${scheme}://${host}${PATH}`), [302, location]);
});

test("video keeps the path and stays on the portal", async () => {
  assert.deepEqual(await read("https://video.njpbs.org/"), [302, "https://watch.njpbs.org/"]);
  assert.deepEqual(await read("http://VIDEO.njpbs.org:80/video/a-b-1/"), [302, "https://watch.njpbs.org/video/a-b-1/"]);
  const [, location] = await read("https://video.njpbs.org//example.org/x");
  assert.equal(new URL(location).hostname, "watch.njpbs.org");
});

test("the routes are these eight subdomains, without the PBS portal", async () => {
  const { routes } = JSON.parse(await readFile(new URL("./wrangler.json", import.meta.url), "utf8"));
  assert.deepEqual(
    routes.map((route) => route.pattern).sort(),
    Object.keys(EXPECTED)
      .map((host) => `${host}/*`)
      .sort(),
  );
});
