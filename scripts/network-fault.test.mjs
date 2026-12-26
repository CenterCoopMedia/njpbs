import assert from "node:assert/strict";
import test from "node:test";
import { faultText, networkFault, repeatNetworkFault } from "./lib/network-fault.mjs";
import { PROVIDER_ATTEMPTS } from "./lib/provider-call.mjs";

// The end of the renderer deploy of Nov. 25, 2026, account and worker names replaced.
const push = `Image does not exist remotely, pushing: registry.cloudflare.com/example/example-dev-renderer:b03eaed5
The push refers to repository [registry.cloudflare.com/example/example-dev-renderer]
5f70bf18a086: Pushing  410.2MB/1.2GB
write tcp 192.0.2.1:41234->192.0.2.2:443: write: connection reset by peer

✘ [ERROR] Docker command exited with code: 1

🪵  Logs were written to "/home/example/.config/.wrangler/logs/wrangler.log"`;

// The push of Dec. 26, 2026 that the registry did not answer, account, image and digest replaced.
const unansweredPush = `ba9876543210: Pushed
failed commit on ref "layer-sha256:${"ab".repeat(32)}": failed to do request: Put "https://registry.cloudflare.com/v2/example/example-dev-renderer/blobs/uploads/example": net/http: timeout awaiting response headers

✘ [ERROR] Docker command exited with code: 1

🪵  Logs were written to "/home/example/.config/.wrangler/logs/wrangler.log"`;

test("a lost connection is repeated and each repeat is printed", async () => {
  const failures = [
    Object.assign(new Error("containers push exited 1"), { output: push }),
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    }),
    new DOMException("The operation was aborted due to timeout", "TimeoutError"),
    new Error("Cloudflare HTTP 503: null"),
    // The answers that providerCall also retries (provider-call.mjs).
    new Error("HTTP 408"),
    new Error("HTTP 425"),
    new Error("failed to copy: unexpected EOF"),
    new Error("net/http: TLS handshake timeout"),
    Object.assign(new Error("containers push exited 1"), { output: unansweredPush }),
    new Error("net/http: request canceled (Client.Timeout exceeded while awaiting headers)"),
    new Error("failed to do request: context deadline exceeded"),
    // A Google client (Firestore, gRPC) names a dropped or slow service by its status.
    new Error("Media discovery backfill failed: 14 UNAVAILABLE: No connection established"),
    new Error("4 DEADLINE_EXCEEDED: Deadline exceeded after 60.001s"),
  ];
  const lines = [];
  for (const error of failures) {
    let calls = 0;
    assert.equal(
      await repeatNetworkFault(
        "push",
        () => {
          if (calls++ === 0) throw error;
          return "done";
        },
        { wait: () => {}, log: (line) => lines.push(line) },
      ),
      "done",
    );
    assert.equal(calls, 2);
  }
  assert.equal(lines.length, failures.length);
  assert.match(lines[0], /^push: write tcp .*connection reset by peer\nRepeat 1/);
  assert.ok(lines.every((line) => line.endsWith("Repeat 1 in 10 s")));
});

test("a refused credential, a build error and a wrong request end at once", async () => {
  for (const text of [
    "✘ [ERROR] Authentication error [code: 10000]",
    "Cloudflare HTTP 403: []",
    "unauthorized: authentication required",
    "denied: requested access to the resource is denied",
    'ERROR: failed to solve: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1',
    "SyntaxError: Unexpected end of JSON input",
    "Cloudflare HTTP 400: []",
  ]) {
    let calls = 0;
    await assert.rejects(
      repeatNetworkFault(
        "deploy",
        () => {
          calls += 1;
          throw new Error(text);
        },
        { wait: () => assert.fail(text), log: () => {} },
      ),
    );
    assert.equal(calls, 1);
  }
});

test("only the end of the output decides", () => {
  assert.equal(networkFault(`npm warn ECONNRESET\n${"compiled\n".repeat(12)}Error: build failed`), null);
  assert.match(
    networkFault(faultText(Object.assign(new Error("exited 1"), { output: push }))),
    /connection reset by peer/,
  );
});

test("repeated 503 answers end after the provider attempts are exhausted", async () => {
  let calls = 0;
  const waits = [];
  await assert.rejects(
    repeatNetworkFault(
      "Cloudflare /containers",
      () => {
        calls++;
        throw new Error("Cloudflare HTTP 503: null");
      },
      {
        wait: () => {
          waits.push(calls);
        },
        log: () => {},
      },
    ),
    {
      name: "NetworkRetriesExhausted",
      message: `Cloudflare /containers after ${PROVIDER_ATTEMPTS} failed attempts (HTTP 503)\nLast provider line: Cloudflare HTTP 503: null`,
    },
  );
  assert.equal(calls, PROVIDER_ATTEMPTS);
  assert.deepEqual(waits, [1, 2, 3, 4]);
});

test("a provider read needed for recovery can wait through repeated 503 answers", async () => {
  let calls = 0;
  assert.equal(
    await repeatNetworkFault(
      "Cloudflare /containers",
      () => {
        if (++calls <= PROVIDER_ATTEMPTS) throw new Error("HTTP 503");
        return "reverted";
      },
      { untilAnswered: true, wait: () => {}, log: () => {} },
    ),
    "reverted",
  );
  assert.equal(calls, PROVIDER_ATTEMPTS + 1);
});

test("a child that exhausted its network retries does not restart the parent step", async () => {
  const output =
    "Cloudflare HTTP 503: null\nNetworkRetriesExhausted: Cloudflare /containers after 5 failed attempts (HTTP 503)\n    at repeatNetworkFault (network-fault.mjs:40:7)";
  const error = Object.assign(new Error("deploy-cms-renderer.mjs exited 1"), { output });
  await assert.rejects(
    repeatNetworkFault(
      "renderer",
      () => {
        throw error;
      },
      { wait: () => assert.fail("repeated"), log: () => {} },
    ),
    error,
  );
});
