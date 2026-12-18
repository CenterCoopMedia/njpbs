// Functions test group: unit
import { expect, it, vi } from "vitest";
import content from "../../functions/public-content.js";
import cache from "../../functions/lib/public-decision-cache.js";

const rendererSha = "a".repeat(40);
/** A validator whose Post version is `state.version`, and reads that end when the test releases them. */
function fixture() {
  const state = { version: 1 };
  const snapshot = () => ({ exists: true, updateTime: { seconds: state.version, nanoseconds: 0 }, data: () => ({ state: "idle" }) });
  const firestore = { doc: path => ({ path }), getAll: async (...refs) => refs.map(snapshot) };
  const reads = [];
  const readNoBuildPostFn = vi.fn(() => new Promise((resolve, reject) => { reads.push({ resolve, reject }); }));
  const handler = content.createCmsGetPublicPageHandler({ firestore, readNoBuildPostFn,
    decisionCache: cache.createPublicDecisionCache(), log: { error() {}, warn() {} } });
  const call = async path => {
    const response = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; }, send(body) { this.body = JSON.parse(body); return this; } };
    await handler({ method: "POST", headers: {}, body: { mode: "no-build-post-v1", path, rendererSha } }, response);
    return response;
  };
  return { state, reads, readNoBuildPostFn, call };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 10));

it("gives equal requests and both receipt paths one rebuild", async () => {
  const { reads, readNoBuildPostFn, call } = fixture();
  const calls = [call("/_publication.json"), call("/_publication.json"), call("/_content-status.json")];
  await settled();
  expect(readNoBuildPostFn).toHaveBeenCalledTimes(1);
  reads[0].resolve({ kind: "receipts", catalog: { posts: ["first"] } });
  for (const response of await Promise.all(calls)) expect(response.body.catalog.posts).toEqual(["first"]);
});

it("starts a new rebuild for a request that arrives after a withdrawal", async () => {
  const { state, reads, readNoBuildPostFn, call } = fixture();
  const before = call("/_publication.json");
  await settled();
  state.version = 2;
  const after = call("/_publication.json");
  await settled();
  expect(readNoBuildPostFn).toHaveBeenCalledTimes(2);
  reads[1].resolve({ kind: "receipts", catalog: { posts: [] } });
  expect((await after).body.catalog.posts).toEqual([]);
  reads[0].resolve({ kind: "receipts", catalog: { posts: ["withdrawn"] } });
  await before;
  // The old rebuild ended last. Its stored decision has the old validator key and never serves.
  const next = call("/_publication.json");
  await settled();
  expect(readNoBuildPostFn).toHaveBeenCalledTimes(3);
  reads[2].resolve({ kind: "receipts", catalog: { posts: [] } });
  expect((await next).body.catalog.posts).toEqual([]);
});

it("does not share a decision that can depend on the path, and a failed rebuild does not stay", async () => {
  const { reads, readNoBuildPostFn, call } = fixture();
  const first = call("/_publication.json"), second = call("/_content-status.json");
  await settled();
  reads[0].resolve({ kind: "static", staticFile: "one" });
  await settled();
  expect(readNoBuildPostFn).toHaveBeenCalledTimes(2);
  reads[1].resolve({ kind: "static", staticFile: "two" });
  expect([(await first).body.staticFile, (await second).body.staticFile]).toEqual(["one", "two"]);
  const failed = [call("/_publication.json"), call("/_publication.json")];
  await settled();
  reads[2].reject(new Error("unavailable"));
  expect((await Promise.all(failed)).map(response => response.statusCode)).toEqual([503, 503]);
  const retry = call("/_publication.json");
  await settled();
  expect(readNoBuildPostFn).toHaveBeenCalledTimes(4);
  reads[3].resolve({ kind: "receipts", catalog: { posts: [] } });
  expect((await retry).statusCode).toBe(200);
});
