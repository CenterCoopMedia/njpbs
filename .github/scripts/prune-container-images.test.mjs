import assert from "node:assert/strict";
import { test } from "node:test";
import { GRACE_MS, keptReferences, planPrune } from "./prune-container-images.mjs";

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
