// Contract test of the Functions removal at the Cloud Functions and Cloud Scheduler APIs (#754).
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { removeLeftoverFunctions } from "../../scripts/lib/remove-leftover-functions.mjs";

const registry = JSON.parse(readFileSync(new URL("../../config/release-surfaces.json", import.meta.url), "utf8"));
const exported = new Set(registry.functions.find(row => row.entrypoint === "functions/index.js").exports.map(e => e.name));
const released = "a83aed8924b63d2e4d078e62cf5b7eaac1f0141f", previous = "ec7f48a199b53b42e7aa66d43f83c7fdf7963561";
// The previous Functions commit exported three Functions that this source removed (as #701 and #730 did).
const removed = ["cmsListVideoOrientationExports", "cmsNightlyFavoritesSweep", "cmsRequestVideoOrientationExport"];
const exportsAt = async sha => sha === released ? exported : sha === previous ? new Set([...exported, ...removed]) : null;
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = JSON.stringify({ type: "service_account", project_id: "njpbs-site", client_email: "deploy@example.test",
  token_uri: "https://oauth2.example.test/token", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
const resource = name => `projects/njpbs-site/locations/us-central1/functions/${name}`;

// One fake Google: a Functions list that deletes change, delete operations that finish on their second read,
// and Scheduler jobs. `refuse` names Functions whose delete operation ends in an error; `foreign` adds Functions
// that another tool made under a leftover name (no CMS_ADMIN_BUILD_REVISION).
function provider({ revision = released, extra = removed, refuse = [], schedulerDown = false, foreign = [] } = {}) {
  const live = new Map();
  for (const name of exported) live.set(name, { name: resource(name), serviceConfig: { environmentVariables: { CMS_ADMIN_BUILD_REVISION: revision } } });
  for (const name of extra) live.set(name, { name: resource(name), serviceConfig: { environmentVariables: { CMS_ADMIN_BUILD_REVISION: previous } },
    ...(name === "cmsNightlyFavoritesSweep" ? { labels: { "deployment-scheduled": "true" } } : {}) });
  live.set("billingKillSwitch", { name: resource("billingKillSwitch"), serviceConfig: {} });
  for (const name of foreign) live.set(`${name}@europe-west1`, { name: `projects/njpbs-site/locations/europe-west1/functions/${name}`, serviceConfig: {} });
  const calls = [], operations = new Map();
  const json = body => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const http = async (url, init = {}) => {
    const method = init.method ?? "GET", u = new URL(url);
    calls.push(`${method} ${u.host}${u.pathname}`);
    if (u.host === "oauth2.example.test") return json({ access_token: "google-test-token" });
    if (u.host === "cloudfunctions.googleapis.com") {
      if (method === "GET" && u.pathname.endsWith("/locations/-/functions")) return json({ functions: [...live.values()] });
      const fn = /\/v2\/(projects\/[^/]+\/locations\/[^/]+\/functions\/([^/]+))$/.exec(u.pathname);
      if (method === "DELETE" && fn) {
        const name = `projects/njpbs-site/locations/us-central1/operations/delete-${fn[2]}`;
        operations.set(name, { function: fn[2], reads: 0 });
        return json({ name, done: false });
      }
      const name = u.pathname.replace("/v2/", ""), op = operations.get(name);
      if (method === "GET" && op) {
        if (++op.reads < 2) return json({ name, done: false });
        if (refuse.includes(op.function)) return json({ name, done: true, error: { code: 9, message: "Function is in use" } });
        live.delete(op.function);
        return json({ name, done: true, response: {} });
      }
    }
    if (u.host === "cloudscheduler.googleapis.com" && method === "DELETE") return schedulerDown ? new Response("down", { status: 503 }) : json({});
    return new Response("not recorded", { status: 404 });
  };
  return { http, calls, live };
}
const remove = (fake, lines = []) => removeLeftoverFunctions({ project: "njpbs-site", environment: "production", registry, exported, exportsAt,
  functionsSha: released, account, http: fake.http, wait: async () => {}, say: line => lines.push(line) });
const deletes = calls => calls.filter(call => call.startsWith("DELETE ")).map(call => call.split("/").at(-1));

test("deletes the Functions that left the source, with the Scheduler job of a scheduled one, and reads back that they are gone", async () => {
  const fake = provider(), lines = [];
  assert.deepEqual(await remove(fake, lines), removed);
  assert.deepEqual(deletes(fake.calls).sort(), [...removed, "firebase-schedule-cmsNightlyFavoritesSweep-us-central1"].sort());
  assert.ok(fake.calls.includes("DELETE cloudscheduler.googleapis.com/v1/projects/njpbs-site/locations/us-central1/jobs/firebase-schedule-cmsNightlyFavoritesSweep-us-central1"));
  assert.ok(fake.live.has("billingKillSwitch"), "a Function with its own registry row is not the release's to delete");
  assert.ok([...exported].every(name => fake.live.has(name)), "every export stays");
  assert.equal(fake.calls.filter(call => call.endsWith("/locations/-/functions")).length, 2, "one list before, one readback after");
  assert.deepEqual(lines, [`Removed Functions: ${removed.join(", ")}`]);
});

test("a release that removes no export deletes nothing", async () => {
  const fake = provider({ extra: [] }), lines = [];
  assert.deepEqual(await remove(fake, lines), []);
  assert.deepEqual(deletes(fake.calls), []);
  assert.deepEqual(lines, ["Removed Functions: none"]);
});

test("a delete that fails stops the step, names the Function, and the others are still deleted", async () => {
  const fake = provider({ refuse: ["cmsRequestVideoOrientationExport"] }), lines = [];
  await assert.rejects(remove(fake, lines),
    /^Error: cmsRequestVideoOrientationExport: Function is in use; still live after the deletes: cmsRequestVideoOrientationExport$/);
  assert.deepEqual(lines, ["Removed Functions: cmsListVideoOrientationExports, cmsNightlyFavoritesSweep"]);
  assert.ok(fake.live.has("cmsRequestVideoOrientationExport"));
});

test("Functions that are not at the deployed commit are left alone", async () => {
  const fake = provider({ revision: previous });
  await assert.rejects(remove(fake), new RegExp(`^Error: The live Functions are at ${previous}, not ${released}; nothing deleted$`));
  assert.deepEqual(deletes(fake.calls), []);
});

test("a Scheduler delete that fails keeps its Function, so the next run finds both again", async () => {
  const fake = provider({ schedulerDown: true });
  await assert.rejects(remove(fake), /^Error: cmsNightlyFavoritesSweep: Scheduler job of cmsNightlyFavoritesSweep: HTTP 503; still live after the deletes: cmsNightlyFavoritesSweep$/);
  assert.ok(fake.live.has("cmsNightlyFavoritesSweep"));
  assert.ok(!fake.calls.some(call => call.endsWith("/functions/cmsNightlyFavoritesSweep") && call.startsWith("DELETE")));
});

test("a Function that another tool made under a leftover name is named and kept", async () => {
  const fake = provider({ foreign: ["cmsListVideoOrientationExports"] }), lines = [];
  await assert.rejects(remove(fake, lines), /^Error: cmsListVideoOrientationExports: projects\/njpbs-site\/locations\/europe-west1\/functions\/cmsListVideoOrientationExports has no CMS_ADMIN_BUILD_REVISION, so this deploy did not make it; not deleted; still live after the deletes: cmsListVideoOrientationExports$/);
  assert.ok(fake.live.has("cmsListVideoOrientationExports@europe-west1"));
  assert.deepEqual(deletes(fake.calls).filter(name => name === "cmsListVideoOrientationExports"), ["cmsListVideoOrientationExports"], "only the us-central1 Function this deploy made");
});
