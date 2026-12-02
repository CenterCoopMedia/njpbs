import assert from "node:assert/strict";
import { test } from "node:test";
import { GRACE_MS, keptReferences, planPrune, pruneImages } from "./prune-container-images.mjs";

const account = "0123456789abcdef0123456789abcdef";
const image = (name, ref) => `registry.cloudflare.com/${account}/${name}${ref}`;
const digest = n => `sha256:${String(n).repeat(64).slice(0, 64)}`;

test("keeps the live image and the newest five rollout targets of that image name only", () => {
  const rollouts = [1, 2, 3, 4, 5, 6, 7].map(n => ({
    created_at: `2026-11-0${n}T00:00:00Z`,
    target_configuration: { image: image("njpbs-cms-publisher", `@${digest(n)}`) },
  }));
  // A repeated target counts once, and API order is not trusted.
  rollouts.push({ created_at: "2026-11-08T00:00:00Z", target_configuration: { image: image("njpbs-cms-publisher", `@${digest(7)}`) } });
  rollouts.push({ created_at: "2026-11-09T00:00:00Z", target_configuration: { image: image("njpbs-cms-publisher-other", ":abc") } });
  const application = { configuration: { image: image("njpbs-cms-publisher", `@${digest(1)}`) } };
  const refs = keptReferences(account, "njpbs-cms-publisher", [{ application, rollouts: rollouts.reverse() }]);
  assert.deepEqual([...refs].sort(), [1, 3, 4, 5, 6, 7].map(n => `@${digest(n)}`).sort());
});

test("keeps the image that the newest rollouts replaced when they did not complete", () => {
  const serving = image("njpbs-cms-publisher", `@${digest(9)}`);
  const rollouts = [1, 2, 3, 4, 5, 6].map(n => ({
    created_at: `2026-11-0${n}T00:00:00Z`, status: "reverted",
    current_configuration: { image: serving },
    target_configuration: { image: image("njpbs-cms-publisher", `@${digest(n)}`) },
  }));
  const application = { configuration: { image: image("njpbs-cms-publisher", `@${digest(1)}`) } };
  const refs = keptReferences(account, "njpbs-cms-publisher", [{ application, rollouts }]);
  assert.ok(refs.has(`@${digest(9)}`));
});

test("deletes only old images that are not kept, and keeps images with no build time", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const old = now - GRACE_MS - 1, fresh = now - GRACE_MS + 1;
  const images = [
    { digest: digest(1), created: old },
    { digest: digest(2), created: old },
    { digest: digest(3), created: fresh },
    { digest: digest(4), created: null },
  ];
  const { keep, remove } = planPrune(images, new Set([digest(1)]), now);
  assert.deepEqual(remove.map(i => i.digest), [digest(2)]);
  assert.deepEqual(keep.map(i => i.digest), [digest(1), digest(3), digest(4)]);
});

// Registry behavior read from registry.cloudflare.com on Dec. 2, 2026: a delete by
// digest answers 204 but does nothing, with or without a tag, and a delete by tag
// removes the tag and its digest entry from the tag list.
function fakeCloudflare({ stuck = [], dropOnce = [], broken = [], untagged = [] } = {}) {
  const name = "njpbs-cms-publisher";
  const tags = new Map([1, 2, 3, 4].map(n => [`tag${n}`, digest(n)]));
  const dropped = new Set();
  const answer = (body, status = 200, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
  const request = async (url, { method = "GET" } = {}) => {
    const { pathname: path, searchParams } = new URL(url);
    if (path.endsWith("/applications")) return answer({ success: true, result: [
      { id: "a", configuration: { image: image(name, `@${digest(1)}`) } }, { id: "b", configuration: { image: image("njpbs-cms-preview-renderer", `@${digest(1)}`) } }] });
    if (path.endsWith("/rollouts")) return answer({ success: true, result: [] });
    if (path.endsWith("/credentials")) return answer({ result: { password: "test" } });
    if (path === "/v2/gc/layers") return answer(searchParams.get("last") ? { deleted: ["LAYER_2"], last: "" } : { deleted: ["LAYER_1"], last: "sha256:1" });
    const [, repository, kind, ref] = path.match(/^\/v2\/[a-f0-9]+\/([^/]+)\/(manifests|blobs|tags)\/(.+)$/);
    if (repository !== name && kind === "tags") return answer({ tags: [] });
    if (kind === "tags") return answer({ tags: [...tags.keys(), ...new Set(tags.values()), ...untagged] });
    if (kind === "blobs") return answer({ created: "2026-01-01T00:00:00Z" });
    if (method === "DELETE") {
      if (broken.includes(ref)) throw new TypeError("fetch failed");
      if (dropOnce.includes(ref) && !dropped.has(ref)) { dropped.add(ref); throw new TypeError("fetch failed"); }
      if (!stuck.includes(ref)) tags.delete(ref);
      return answer(null, 204);
    }
    const found = tags.get(ref) ?? ([...tags.values(), ...untagged].includes(ref) ? ref : repository === name ? null : digest(1));
    return found ? answer({ config: { digest: found }, layers: [{ digest: found, size: 1e9 }] }, 200, { "Docker-Content-Digest": found }) : answer({}, 404);
  };
  return { request, tags };
}

async function prune(options) {
  const cloudflare = fakeCloudflare(options);
  const lines = [];
  const ok = await pruneImages({ account, token: "t", environment: "production", now: Date.parse("2026-12-01T00:00:00Z"), request: cloudflare.request, log: line => lines.push(line) });
  return { ok, left: [...cloudflare.tags.keys()], output: lines.join("\n") };
}

test("removes every old image from the registry and retries one network failure", async () => {
  const { ok, left, output } = await prune({ dropOnce: ["tag2"] });
  assert.deepEqual([ok, left], [true, ["tag1"]]);
  assert.match(output, /Confirmed 3 deleted images\nLayer collection removed 2 layers/);
});

test("counts only deletions the registry confirms, and a failed image does not skip the rest", async () => {
  const { ok, left, output } = await prune({ stuck: ["tag3"], broken: ["tag2"] });
  assert.deepEqual([ok, left], [false, ["tag1", "tag2", "tag3"]]);
  assert.match(output, /Confirmed 1 deleted images/);
});

test("lists an untagged image as not deletable without failing the run", async () => {
  const { ok, left, output } = await prune({ untagged: [digest(5)] });
  assert.deepEqual([ok, left], [true, ["tag1"]]);
  assert.match(output, /not deletable by the registry \(no tag\) sha256:555555555555/);
  assert.match(output, /Confirmed 3 deleted images/);
});
