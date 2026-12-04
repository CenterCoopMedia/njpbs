import assert from "node:assert/strict";
import test from "node:test";
import { faultText, networkFault, repeatNetworkFault } from "./lib/network-fault.mjs";

// The end of the renderer deploy of Nov. 25, 2026, account and worker names replaced.
const push = `Image does not exist remotely, pushing: registry.cloudflare.com/example/example-dev-renderer:b03eaed5
The push refers to repository [registry.cloudflare.com/example/example-dev-renderer]
5f70bf18a086: Pushing  410.2MB/1.2GB
write tcp 192.0.2.1:41234->192.0.2.2:443: write: connection reset by peer

✘ [ERROR] Docker command exited with code: 1

🪵  Logs were written to "/home/example/.config/.wrangler/logs/wrangler.log"`;

test("a lost connection is repeated and each repeat is printed", async () => {
  const failures = [Object.assign(new Error("containers push exited 1"), { output: push }),
    Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) }),
    new DOMException("The operation was aborted due to timeout", "TimeoutError"), new Error("Cloudflare HTTP 503: null"),
    // The answers that providerCall also retries (provider-call.mjs).
    new Error("HTTP 408"), new Error("HTTP 425"),
    new Error("failed to copy: unexpected EOF"), new Error("net/http: TLS handshake timeout"),
    // A Google client (Firestore, gRPC) names a dropped or slow service by its status.
    new Error("Media discovery backfill failed: 14 UNAVAILABLE: No connection established"),
    new Error("4 DEADLINE_EXCEEDED: Deadline exceeded after 60.001s")];
  const count = failures.length, lines = [];
  assert.equal(await repeatNetworkFault("push", () => { if (failures.length) throw failures.shift(); return "done"; },
    { wait: () => {}, log: line => lines.push(line) }), "done");
  assert.equal(lines.length, count);
  assert.match(lines[0], /^push: write tcp .*connection reset by peer\nRepeat 1/);
});

test("a refused credential, a build error and a wrong request end at once", async () => {
  for (const text of ["✘ [ERROR] Authentication error [code: 10000]", "Cloudflare HTTP 403: []", "unauthorized: authentication required", "denied: requested access to the resource is denied",
    "ERROR: failed to solve: process \"/bin/sh -c npm ci\" did not complete successfully: exit code: 1", "SyntaxError: Unexpected end of JSON input", "Cloudflare HTTP 400: []"]) {
    let calls = 0;
    await assert.rejects(repeatNetworkFault("deploy", () => { calls += 1; throw new Error(text); }, { wait: () => assert.fail(text), log: () => {} }));
    assert.equal(calls, 1);
  }
});

test("only the end of the output decides", () => {
  assert.equal(networkFault(`npm warn ECONNRESET\n${"compiled\n".repeat(12)}Error: build failed`), null);
  assert.match(networkFault(faultText(Object.assign(new Error("exited 1"), { output: push }))), /connection reset by peer/);
});

// #1211: a provider that answers 503 on every call ends the repeat at its limit, with a named state.
test("a fault that never clears ends at the limit and names what it saw", async () => {
  let clock = 0, calls = 0;
  const waits = [];
  await assert.rejects(repeatNetworkFault("Cloudflare /containers", () => { calls += 1; throw new Error("Cloudflare HTTP 503: null"); },
    { now: () => clock, wait: () => { waits.push(clock); clock += 10_000; }, log: () => {}, limitMs: 60_000 }),
  error => error.name === "WaitExpired" && error.message === "Cloudflare /containers: network faults did not clear after 1 min; stopped waiting");
  assert.equal(calls, 7);
  assert.ok(clock <= 60_000, `waited ${clock} ms`);
  assert.deepEqual(waits, [0, 10_000, 20_000, 30_000, 40_000, 50_000]);
});

test("an expired inner wait is not repeated as a network fault", async () => {
  const { WaitExpired } = await import("./lib/wait-deadline.mjs");
  let calls = 0;
  await assert.rejects(repeatNetworkFault("deploy", () => { calls += 1; throw new WaitExpired("index: HTTP 503 after 30 min; stopped waiting"); },
    { wait: () => assert.fail("repeated"), log: () => {} }), { name: "WaitExpired" });
  assert.equal(calls, 1);
});

test("an expired wait in a child process's output is not repeated, though the output names a 503", async () => {
  const output = "Cloudflare HTTP 503: null\nWaitExpired: Cloudflare /containers: network faults did not clear after 15 min; stopped waiting\n    at check (wait-deadline.mjs:25:7)";
  let calls = 0;
  await assert.rejects(repeatNetworkFault("preview-renderer", () => { calls += 1; throw Object.assign(new Error("deploy-cms-renderer.mjs exited 1"), { output }); },
    { wait: () => assert.fail("repeated"), log: () => {} }), /exited 1/);
  assert.equal(calls, 1);
});
