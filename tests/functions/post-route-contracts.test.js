import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { postRouteContracts, CAPABILITY_PATH } = require("../../functions/lib/no-build-post-ownership.js");

function fakeRead() {
  const reads = [];
  const firestore = { doc: (path) => ({ path }) };
  const transaction = {
    get: async (ref) => {
      reads.push(ref.path);
      return { data: () => undefined };
    },
  };
  return { reads, contractFor: postRouteContracts({ firestore, transaction }) };
}

const labeled = { slug: "trenton-budget", spotlightNews: true };

it("reads no renderer contract for unlabeled Posts", async () => {
  const { reads, contractFor } = fakeRead();
  expect(await contractFor({ slug: "trenton-budget" })).toBeNull();
  expect(await contractFor([undefined, { slug: "a", spotlightNews: true, spotlightArchive: true }])).toBeNull();
  expect(reads).toEqual([]);
});

it("reads the renderer contract once for every labeled Post in one operation", async () => {
  const { reads, contractFor } = fakeRead();
  expect(await contractFor(labeled)).toBeNull();
  expect(await contractFor([{ slug: "other" }, labeled])).toBeNull();
  expect(reads).toEqual([CAPABILITY_PATH]);
});
