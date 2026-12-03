// Deletes old publisher and preview renderer images from the Cloudflare managed
// registry. Each release pushes a new image of about 1 GB, and nothing else
// deletes them. Cloudflare documents a 50 GB image storage limit for each
// account (#959).
//
// For each image name, keep:
// - the image that the container application runs now;
// - the images of the last KEEP_ROLLOUTS rollouts, so a rollback still works;
// - every image built in the last GRACE_MS, so an image that a running
//   release has pushed but not yet rolled out stays;
// - every image whose build time cannot be read;
// - the image tagged --keep-tag, which this workflow run just selected.
// Delete every other image by tag: the registry answers 204 to a delete by digest
// but keeps the image. An image without tags cannot be deleted, so it is only
// listed. Then read the tag list back, count only the images that are gone, and
// ask the registry to collect unused layers.
// --dry-run lists what it would keep and delete.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const KEEP_ROLLOUTS = 5;
export const GRACE_MS = 24 * 60 * 60 * 1000;
const REGISTRY = "https://registry.cloudflare.com";
const API = "https://api.cloudflare.com/client/v4";
const MANIFEST_TYPES = "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";
const digestPattern = /^sha256:[a-f0-9]{64}$/;

// Development reads its renderer name from CMS_DEV_PREVIEW_RENDERER, as
// scripts/lib/cms-target.mjs does; the renderer's image name is its container name.
export function imageNames(environment, devRenderer) {
  if (environment === "production") return ["njpbs-cms-publisher", "njpbs-cms-preview-renderer"];
  if (environment === "development") return ["njpbs-dev-cms-publisher", devRenderer || "njpbs-dev-cms-preview-renderer"];
  throw new Error("Target must be production or development");
}

// Returns the references ("@sha256:..." or ":tag") of the images to keep for one
// image name: the live image of each application that runs it, the targets of
// its newest rollouts, and the image each of the newest rollouts replaced (the
// serving image when those rollouts were reverted or replaced, which the
// application record may not name). Rollouts are sorted here; the API order is
// not trusted.
export function keptReferences(account, imageName, applications, keep = KEEP_ROLLOUTS) {
  const prefix = `registry.cloudflare.com/${account}/${imageName}`;
  const reference = image => (typeof image === "string" && image.startsWith(prefix) && /^[@:]/.test(image.slice(prefix.length)) ? image.slice(prefix.length) : null);
  const refs = new Set();
  for (const { application, rollouts } of applications) {
    const live = reference(application.configuration?.image);
    if (live) refs.add(live);
    const newest = [...rollouts].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const targets = newest.map(rollout => reference(rollout.target_configuration?.image)).filter(Boolean);
    for (const ref of [...new Set(targets)].slice(0, keep)) refs.add(ref);
    for (const rollout of newest.slice(0, keep)) {
      const current = reference(rollout.current_configuration?.image);
      if (current) refs.add(current);
    }
  }
  return refs;
}

// images: [{ digest, created }], created in ms or null. kept: Set of digests.
export function planPrune(images, kept, now, graceMs = GRACE_MS) {
  const remove = images.filter(image => !kept.has(image.digest) && Number.isFinite(image.created) && now - image.created > graceMs);
  const removed = new Set(remove.map(image => image.digest));
  return { keep: images.filter(image => !removed.has(image.digest)), remove };
}

function client({ account, token, request = fetch }) {
  // Every request here is safe to repeat, so one network failure or 5xx is retried.
  const call = async (url, options = {}) => {
    const send = () => request(url, { redirect: "error", signal: AbortSignal.timeout(60_000), ...options });
    const first = await send().catch(() => null);
    return first && first.status < 500 && first.status !== 429 ? first : send();
  };
  const api = async path => {
    const response = await call(`${API}/accounts/${account}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.success !== true) throw new Error(`Cloudflare API refused ${path.split("/").slice(0, 2).join("/")} (HTTP ${response.status})`);
    return body.result;
  };
  let authorization;
  const registry = async (path, options = {}) => {
    if (!authorization) {
      const response = await call(`${API}/accounts/${account}/containers/registries/registry.cloudflare.com/credentials`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ expiration_minutes: 30, permissions: ["pull", "push"] }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.result?.password !== "string" || !body.result.password) throw new Error(`Registry credential refused (HTTP ${response.status})`);
      authorization = `Basic ${Buffer.from(`v1:${body.result.password}`).toString("base64")}`;
    }
    const url = path.startsWith("/") ? `${REGISTRY}${path}` : `${REGISTRY}/v2/${account}/${path}`;
    return call(url, { ...options, headers: { Authorization: authorization, ...options.headers } });
  };
  return { api, registry, call };
}

async function listTags(registry, imageName) {
  const tags = new Set();
  let query = "n=1000";
  for (let page = 0; page < 50; page++) {
    const response = await registry(`${imageName}/tags/list?${query}`);
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`Registry tag list refused (HTTP ${response.status})`);
    const before = tags.size;
    for (const tag of (await response.json()).tags ?? []) tags.add(tag);
    // The registry's Link header repeats the query, so read only its last= value.
    const last = response.headers.get("Link")?.match(/[?&]last=([^&;>]+)/)?.[1];
    if (!last || tags.size === before) return [...tags];
    query = `n=1000&last=${last}`;
  }
  throw new Error("Registry tag list did not end after 50 pages");
}

// Returns { digest, created, layers } for a tag or digest, or null when it is gone.
async function inspect({ registry, call }, imageName, ref) {
  const response = await registry(`${imageName}/manifests/${ref}`, { headers: { Accept: MANIFEST_TYPES } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Registry manifest lookup refused (HTTP ${response.status})`);
  const digest = response.headers.get("Docker-Content-Digest");
  if (!digestPattern.test(digest ?? "")) throw new Error("Registry manifest digest missing");
  const manifest = await response.json();
  let created = null;
  if (digestPattern.test(manifest.config?.digest ?? "")) {
    let blob = await registry(`${imageName}/blobs/${manifest.config.digest}`, { redirect: "manual" });
    // A storage redirect gets no registry credential.
    if ([302, 307].includes(blob.status) && blob.headers.get("Location")) {
      const target = new URL(blob.headers.get("Location"), REGISTRY);
      blob = target.protocol === "https:" ? await call(target.href) : blob;
    }
    if (blob.ok) created = Date.parse((await blob.json()).created ?? "") || null;
  }
  return { digest, created, layers: manifest.layers ?? [] };
}

// Images share layers, so count each layer once.
const gigabytes = images => ([...new Map(images.flatMap(image => image.layers).map(layer => [layer.digest, layer.size ?? 0])).values()]
  .reduce((sum, size) => sum + size, 0) / 1e9).toFixed(1);

// Deletes each image by its tags. Returns the images that the tag list no longer names.
async function deleteImages({ registry }, imageName, images, log) {
  for (const image of images) {
    try {
      for (const ref of image.refs.filter(ref => !digestPattern.test(ref))) {
        const response = await registry(`${imageName}/manifests/${ref}`, { method: "DELETE", headers: { Accept: MANIFEST_TYPES } });
        if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      log(`  delete of ${image.digest.slice(0, 19)} failed, ${error.message}`);
    }
  }
  const listed = new Set(await listTags(registry, imageName));
  return images.filter(image => !image.refs.some(ref => listed.has(ref)));
}

// Asks the registry to collect unused layers, following its cursor to the end.
// Returns the number of layers it reports as removed. One page took over a minute.
async function collectLayers(registry) {
  let removed = 0, last = "";
  for (let page = 0; page < 50; page++) {
    const response = await registry(`/v2/gc/layers${last && `?last=${encodeURIComponent(last)}`}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    removed += body.deleted?.length ?? 0;
    if (!body.last || body.last === last) return removed;
    last = body.last;
  }
  throw new Error("no end after 50 pages");
}

async function pool(items, size, task) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await task(items[index]); }
  }));
  return results;
}

export async function pruneImages({ account, token, environment, devRenderer, dryRun, keepTag, now = Date.now(), request = fetch, log = console.log }) {
  const cf = client({ account, token, request });
  const applications = await cf.api("containers/applications");
  let failed = false, deleted = 0;
  for (const imageName of imageNames(environment, devRenderer)) {
    try {
      const running = await Promise.all(applications
        .filter(application => application.configuration?.image?.startsWith(`registry.cloudflare.com/${account}/${imageName}`))
        .map(async application => ({ application, rollouts: await cf.api(`containers/applications/${application.id}/rollouts`) })));
      // Without the live image the plan could delete it. Stop for this name.
      if (!running.length) throw new Error("no container application runs this image");
      const kept = new Map(); // digest -> why it stays
      // Only this run's selection needs protecting: the release CLI runs one
      // production release at a time under its runner and journal locks, and a
      // replacement closes the previous release before it dispatches this workflow.
      const selected = keepTag && await inspect(cf, imageName, keepTag);
      if (selected) kept.set(selected.digest, "selected by this run");
      for (const ref of keptReferences(account, imageName, running)) {
        const image = await inspect(cf, imageName, ref.slice(1));
        const live = running.some(({ application }) => application.configuration.image.endsWith(ref));
        if (image) kept.set(image.digest, live || kept.get(image.digest) === "live" ? "live" : "recent rollout");
        else if (live) throw new Error("the live image is not in the registry");
      }
      const tags = await listTags(cf.registry, imageName);
      const byDigest = new Map();
      // An image that cannot be read stays; the others are still pruned.
      await pool(tags, 8, async tag => {
        const image = await inspect(cf, imageName, tag).catch(error => { failed = true; log(`  ${tag.slice(0, 19)} stays, ${error.message}`); });
        if (image) byDigest.set(image.digest, { ...image, refs: [...(byDigest.get(image.digest)?.refs ?? []), tag] });
      });
      const images = [...byDigest.values()];
      const plan = planPrune(images, kept, now);
      const untagged = plan.remove.filter(image => image.refs.every(ref => digestPattern.test(ref)));
      const remove = plan.remove.filter(image => !untagged.includes(image));
      const { keep } = plan;
      log(`${imageName}: ${images.length} images (${gigabytes(images)} GB), keep ${keep.length} (${gigabytes(keep)} GB), ${dryRun ? "would delete" : "delete"} ${remove.length}${untagged.length ? `, not deletable ${untagged.length}` : ""}`);
      const line = image => `${image.digest.slice(0, 19)} ${gigabytes([image])} GB, built ${image.created ? new Date(image.created).toISOString().slice(0, 16) : "unknown"}`;
      for (const image of untagged) log(`  not deletable by the registry (no tag) ${line(image)}`);
      if (dryRun) {
        for (const image of keep) log(`  keep ${line(image)}, ${kept.get(image.digest) ?? (image.created ? "built in the last 24 hours" : "unknown build time")}`);
        for (const image of remove) log(`  would delete ${line(image)}`);
        continue;
      }
      const gone = new Set(await deleteImages(cf, imageName, remove, log));
      const left = images.filter(image => !gone.has(image));
      deleted += gone.size;
      log(`${imageName}: ${gone.size} of ${remove.length} deletions confirmed by the tag list, ${left.length} images left (${gigabytes(left)} GB)`);
      if (gone.size < remove.length) failed = true;
    } catch (error) {
      failed = true;
      log(`${imageName}: skipped, ${error.message}`);
    }
  }
  // A manifest delete leaves its layers until the registry collects them. Ask
  // on every run, so a refused request is retried by the next run.
  if (!dryRun) {
    log(`Confirmed ${deleted} deleted images`);
    try {
      log(`Layer collection removed ${await collectLayers(cf.registry)} layers`);
    } catch (error) {
      failed = true;
      log(`Layer collection failed, ${error.message}`);
    }
  }
  return !failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const value = name => args[args.indexOf(name) + 1];
  const account = args.includes("--metadata") ? JSON.parse(readFileSync(value("--metadata"), "utf8")).variables?.CLOUDFLARE_ACCOUNT_ID : value("--account");
  if (!/^[a-f0-9]{32}$/.test(account ?? "") || !process.env.CLOUDFLARE_API_TOKEN) {
    console.error("Usage: CLOUDFLARE_API_TOKEN=... prune-container-images.mjs --target production|development (--account <id> | --metadata <file>) [--keep-tag <tag>] [--dry-run]");
    process.exit(64);
  }
  pruneImages({ account, token: process.env.CLOUDFLARE_API_TOKEN, environment: value("--target"), devRenderer: process.env.CMS_DEV_PREVIEW_RENDERER, dryRun: args.includes("--dry-run"),
    keepTag: args.includes("--keep-tag") ? value("--keep-tag") : undefined })
    .then(ok => { process.exitCode = ok ? 0 : 1; })
    .catch(error => { console.error(`Image prune failed: ${error.message}`); process.exitCode = 1; });
}
