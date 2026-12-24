// Functions test group: unit
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  PublicWorkerActivationOperatorError,
  assertProductionFirestoreRouting,
  assertProductionWorkerSubdomainDisabled,
  assertUploadOnlyProductionTrigger,
  projectActivationOperatorResult,
  parseApplyArguments,
  reportActivation,
  requestCloudflareJson,
  requestPublicPublicationReceipt,
  RefusedRequestError,
  UnansweredRequestError,
  runPublicWorkerActivationOperator,
  runRunnerActivation,
} from "../../site/scripts/activate-public-worker-candidate";

const ACCOUNT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const WORKER_NAME = "njpbs-production";
const WORKER_TAG = "d".repeat(32);
const TRIGGER_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const DEPLOYMENT_ID = "33333333-3333-4333-8333-333333333333";
const PREDECESSOR_DEPLOYMENT_ID =
  "44444444-4444-4444-8444-444444444444";
const COMMIT_SHA = "a".repeat(40);
const TOKEN = "t".repeat(40);
const timestamp = {
  toMillis: () => Date.parse("2026-08-27T20:00:00.000Z"),
};

const publication = {
  schemaVersion: 1 as const,
  digestAlgorithm: "sha256" as const,
  buildBatchId: "build-one",
  generation: 10,
  commitSha: COMMIT_SHA,
  artifactDigest: "b".repeat(64),
  artifactReceiptDigest: "c".repeat(64),
  mediaManifestDigest: "d".repeat(64),
};
const publicationBytes = `${JSON.stringify(publication, null, 2)}\n`;
const prepared = {
  ...publication,
  publicationReceiptDigest: createHash("sha256")
    .update(publicationBytes)
    .digest("hex"),
  artifactFileCount: 100,
  artifactBytes: 1_000_000,
};

function workersResponse() {
  return {
    success: true,
    result: [
      { id: WORKER_NAME, tag: WORKER_TAG },
      { id: "another-worker", tag: "e".repeat(32) },
    ],
  };
}

function triggersResponse(overrides = {}) {
  return {
    success: true,
    result: [{
      trigger_uuid: TRIGGER_ID,
      external_script_id: WORKER_TAG,
      trigger_name: "Deploy default branch",
      deploy_command: "npx wrangler versions upload --config workers/wrangler.jsonc",
      root_directory: "/",
      branch_includes: ["production"],
      branch_excludes: [],
      ...overrides,
    }],
  };
}

function deploymentStatus({
  deploymentId = DEPLOYMENT_ID,
  versionId = VERSION_ID,
} = {}) {
  return {
    id: deploymentId,
    source: "api",
    strategy: "percentage",
    annotations: { "workers/triggered_by": "deployment" },
    versions: [{ version_id: versionId, percentage: 100 }],
    created_on: "2026-08-27T20:01:00.000Z",
  };
}

function deploymentsResponse(options = {}) {
  return {
    success: true,
    result: { deployments: [deploymentStatus(options)] },
  };
}

function disabledSubdomainResponse(overrides = {}) {
  return {
    success: true,
    result: {
      enabled: false,
      previews_enabled: false,
      ...overrides,
    },
  };
}

function lease() {
  return {
    schemaVersion: 1,
    buildBatchId: prepared.buildBatchId,
    generation: prepared.generation,
    commitSha: prepared.commitSha,
    leaseToken: "lease-one",
    leaseAcquiredAt: timestamp,
    predecessorGeneration: 9,
    predecessorDeploymentId: PREDECESSOR_DEPLOYMENT_ID,
    predecessorCommitSha: "f".repeat(40),
  };
}

function candidate(overrides = {}) {
  return {
    schemaVersion: 1,
    buildBatchId: prepared.buildBatchId,
    generation: prepared.generation,
    commitSha: prepared.commitSha,
    workerName: WORKER_NAME,
    workerVersionId: VERSION_ID,
    workerVersionTag: `cms-g10-${prepared.artifactDigest.slice(0, 16)}`,
    versionCreatedOn: "2026-08-27T20:00:00.000Z",
    artifactDigest: prepared.artifactDigest,
    artifactReceiptDigest: prepared.artifactReceiptDigest,
    publicationReceiptDigest: prepared.publicationReceiptDigest,
    mediaManifestDigest: prepared.mediaManifestDigest,
    artifactFileCount: prepared.artifactFileCount,
    artifactBytes: prepared.artifactBytes,
    wranglerVersion: "4.123.0",
    recordedAt: timestamp,
    ...overrides,
  };
}

function acquired(overrides = {}) {
  return {
    outcome: "acquired" as const,
    idempotent: false,
    lease: lease(),
    candidate: candidate(),
    ...overrides,
  };
}

function requestQueue(responses: unknown[]) {
  const requestJson = vi.fn();
  for (const response of responses) {
    if (response instanceof Error) requestJson.mockRejectedValueOnce(response);
    else requestJson.mockResolvedValueOnce(response);
  }
  return requestJson;
}

function successfulSettlement(evidence: { action: string }) {
  return {
    outcome: evidence.action === "activate" ? "deployed" : evidence.action === "terminal-failure" ? "failed" : "reconciling",
    idempotent: false,
    receipt: {
      buildBatchId: prepared.buildBatchId,
      generation: prepared.generation,
      commitSha: prepared.commitSha,
      ...(evidence.action === "activate"
        ? { deploymentId: DEPLOYMENT_ID, versionId: VERSION_ID }
        : { leaseToken: "lease-one" }),
    },
  };
}

function operator(overrides: Record<string, unknown> = {}) {
  const requestJson = requestQueue([
    workersResponse(),
    triggersResponse(),
    triggersResponse(),
    disabledSubdomainResponse(), disabledSubdomainResponse(),
    { success: true, result: deploymentStatus() },
    deploymentsResponse(),
    triggersResponse(),
  ]);
  const acquireLeaseFn = vi.fn(async () => acquired());
  const settleOutcomeFn = vi.fn(async ({ evidence }) =>
    successfulSettlement(evidence));
  const requestPublication = vi.fn(async () => publicationBytes);
  const input = {
    firestore: {},
    cloudflareApiToken: TOKEN,
    preparedArtifact: prepared,
    requestJson,
    requestPublication,
    acquireLeaseFn,
    settleOutcomeFn,
    claimWriteFn: vi.fn(async () => "claimed" as const),
    writeRecordedFn: vi.fn(async () => "sent" as const),
    ...overrides,
  };
  return {
    input,
    requestJson: input.requestJson as typeof requestJson,
    requestPublication: input.requestPublication as typeof requestPublication,
    acquireLeaseFn: input.acquireLeaseFn as typeof acquireLeaseFn,
    settleOutcomeFn: input.settleOutcomeFn as typeof settleOutcomeFn,
  };
}

describe("upload-only production trigger gate", () => {
  it("accepts only the pinned upload-only production trigger", () => {
    expect(assertUploadOnlyProductionTrigger(triggersResponse(), WORKER_TAG))
      .toBe(TRIGGER_ID);

    for (const response of [
      triggersResponse({ deploy_command: "npx wrangler versions upload" }),
      triggersResponse({ deploy_command: "npx wrangler deploy" }),
      triggersResponse({ branch_includes: ["main"] }),
      triggersResponse({ branch_excludes: ["production"] }),
      triggersResponse({ external_script_id: "f".repeat(32) }),
      { success: true, result: [] },
      {
        success: true,
        result: [triggersResponse().result[0], triggersResponse().result[0]],
      },
    ]) {
      expect(() => assertUploadOnlyProductionTrigger(response, WORKER_TAG))
        .toThrow(PublicWorkerActivationOperatorError);
    }
  });

  it("accepts only a disabled production Worker subdomain", () => {
    expect(() => assertProductionWorkerSubdomainDisabled(
      disabledSubdomainResponse(),
    )).not.toThrow();

    for (const response of [
      disabledSubdomainResponse({ enabled: true }),
      disabledSubdomainResponse({ previews_enabled: true }),
      { success: false, result: { enabled: false, previews_enabled: false } },
    ]) {
      expect(() => assertProductionWorkerSubdomainDisabled(response))
        .toThrow(PublicWorkerActivationOperatorError);
    }
  });
});

describe("public Worker activation operator", () => {
  it("requests the exact public receipt with GET", async () => {
    const fetchMock = vi.fn(async () => new Response(publicationBytes, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-njpbs-publication-origin": "njpbs-production",
      },
    }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await expect(requestPublicPublicationReceipt(
        "https://njpbs.org/_publication.json?candidate=build-one",
      )).resolves.toBe(publicationBytes);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(fetchMock).toHaveBeenCalledWith(
      "https://njpbs.org/_publication.json?candidate=build-one",
      expect.objectContaining({
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "Cache-Control": "no-cache",
        },
      }),
    );
  });

  it("refuses a receipt that does not prove the production Worker origin", async () => {
    for (const origin of [null, "github-pages", "NJPBS-production"]) {
      const headers: Record<string, string> = {
        "content-type": "application/json; charset=utf-8",
      };
      if (origin !== null) headers["x-njpbs-publication-origin"] = origin;
      vi.stubGlobal("fetch", vi.fn(async () =>
        new Response(publicationBytes, { headers })
      ));

      await expect(requestPublicPublicationReceipt(
        "https://njpbs.org/_publication.json?candidate=build-one",
      )).rejects.toThrow(/receipt response is invalid/i);
      vi.unstubAllGlobals();
    }
  });

  it("activates one exact new lease and verifies its public receipt", async () => {
    const fixture = operator();
    const result = await runPublicWorkerActivationOperator(fixture.input);

    expect(result.outcome).toBe("deployed");
    expect(fixture.acquireLeaseFn).toHaveBeenCalledWith({
      firestore: {},
      buildBatchId: prepared.buildBatchId,
      commitSha: prepared.commitSha,
    });
    expect(fixture.requestJson).toHaveBeenCalledTimes(8);
    expect(fixture.requestJson.mock.calls.map(([request]) => request.url))
      .toEqual([
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/builds/workers/${WORKER_TAG}/triggers`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/builds/workers/${WORKER_TAG}/triggers`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/subdomain`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/subdomain`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/deployments`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/deployments`,
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/builds/workers/${WORKER_TAG}/triggers`,
      ]);
    expect(fixture.requestJson.mock.calls[3][0]).toMatchObject({
      method: "POST",
      token: TOKEN,
      body: { enabled: false, previews_enabled: false },
    });
    expect(fixture.requestJson.mock.calls[4][0]).toMatchObject({ method: "GET", token: TOKEN });
    const deploymentRequest = fixture.requestJson.mock.calls[5][0];
    expect(deploymentRequest).toMatchObject({
      method: "POST",
      token: TOKEN,
      body: {
        strategy: "percentage",
        versions: [{ version_id: VERSION_ID, percentage: 100 }],
      },
    });
    for (const [{ url, token }] of fixture.requestJson.mock.calls) {
      expect(url).not.toContain(TOKEN);
      expect(token).toBe(TOKEN);
    }
    expect(fixture.requestPublication).toHaveBeenCalledWith(
      `https://njpbs.org/_publication.json?candidate=${prepared.buildBatchId}&version=${VERSION_ID}`,
    );
    expect(fixture.settleOutcomeFn).toHaveBeenCalledTimes(1);
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({
      action: "activate",
      buildBatchId: prepared.buildBatchId,
      deploymentId: DEPLOYMENT_ID,
      versionId: VERSION_ID,
      commitSha: COMMIT_SHA,
    });
  });

  it("refuses the current auto-deploy trigger before it acquires a lease", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse({ deploy_command: "npx wrangler deploy" }),
      ]),
    });

    await expect(runPublicWorkerActivationOperator(fixture.input))
      .rejects.toThrow(/upload-only/i);
    expect(fixture.acquireLeaseFn).not.toHaveBeenCalled();
    expect(fixture.settleOutcomeFn).not.toHaveBeenCalled();
  });

  it.each(["busy", "superseded"])(
    "returns %s without changing Cloudflare traffic",
    async (outcome) => {
      const fixture = operator({
        requestJson: requestQueue([workersResponse(), triggersResponse()]),
        acquireLeaseFn: vi.fn(async () => ({ outcome, idempotent: false })),
      });

      expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
        .toBe(outcome);
      expect(fixture.requestJson).toHaveBeenCalledTimes(2);
      expect(fixture.requestPublication).not.toHaveBeenCalled();
      expect(fixture.settleOutcomeFn).not.toHaveBeenCalled();
    },
  );

  it("fences under the lease when the provider trigger changes before deploy", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse(),
        triggersResponse({ deploy_command: "npx wrangler deploy" }),
      ]),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.requestJson.mock.calls.some(
      ([request]) => request.method === "POST",
    )).toBe(false);
    expect(fixture.requestPublication).not.toHaveBeenCalled();
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({
      action: "reconcile",
    });
  });

  it("observes an exact retry without creating another deployment", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse(),
        deploymentsResponse(),
        triggersResponse(),
      ]),
      acquireLeaseFn: vi.fn(async () => acquired({ idempotent: true })),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("deployed");
    expect(fixture.requestJson).toHaveBeenCalledTimes(4);
    expect(fixture.requestJson.mock.calls.some(
      ([request]) => request.method === "POST",
    )).toBe(false);
  });

  it("fences a retry whose candidate is not authoritatively active", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse(),
        deploymentsResponse({
          deploymentId: PREDECESSOR_DEPLOYMENT_ID,
          versionId: "55555555-5555-4555-8555-555555555555",
        }),
      ]),
      acquireLeaseFn: vi.fn(async () => acquired({ idempotent: true })),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.requestJson.mock.calls.some(
      ([request]) => request.method === "POST",
    )).toBe(false);
    expect(fixture.requestPublication).not.toHaveBeenCalled();
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({
      action: "reconcile",
    });
  });

  const predecessorServes = () => deploymentsResponse({
    deploymentId: PREDECESSOR_DEPLOYMENT_ID,
    versionId: "55555555-5555-4555-8555-555555555555",
  });
  const writes = (requestJson: ReturnType<typeof vi.fn>) => requestJson.mock.calls.filter(
    ([request]) => request.method === "POST" && request.url.endsWith("/deployments"),
  ).length;

  it("writes from the attempt that acquired the lease only, also while that write is paused", async () => {
    const started = Promise.withResolvers<void>(), answer = Promise.withResolvers<unknown>();
    const queue = requestQueue([workersResponse(), triggersResponse(), triggersResponse(), disabledSubdomainResponse(), disabledSubdomainResponse(),
      null, deploymentsResponse(), triggersResponse()]);
    const first = operator({ requestJson: vi.fn(async (request: { method: string; url: string }) => {
      const next = await queue(request);
      if (request.method !== "POST" || !request.url.endsWith("/deployments")) return next;
      started.resolve();
      return answer.promise;
    }) });
    const running = runPublicWorkerActivationOperator(first.input);
    await started.promise;
    for (const list of [predecessorServes(), new Error("refused")]) {
      const retry = operator({
        requestJson: requestQueue([workersResponse(), triggersResponse(), list]),
        acquireLeaseFn: vi.fn(async () => acquired({ idempotent: true })),
      });
      expect((await runPublicWorkerActivationOperator(retry.input)).outcome).toBe("reconciling");
      expect(writes(retry.requestJson)).toBe(0);
    }
    answer.resolve({ success: true, result: deploymentStatus() });
    expect((await running).outcome).toBe("deployed");
    expect(writes(first.requestJson)).toBe(1);
  });

  it.each([
    ["another attempt settled it", async () => ({ outcome: "superseded" as const, idempotent: true })],
    ["another lease replaced it", async () => { const next = acquired(); return { ...next, lease: { ...next.lease, leaseToken: "77777777-7777-4777-8777-777777777777" } }; }],
    ["the lease read fails", async () => { throw new Error("unread"); }],
  ])("writes nothing after waiting when %s", async (_name, later) => {
    const fixture = operator({
      acquireLeaseFn: vi.fn<() => Promise<unknown>>(later).mockResolvedValueOnce(acquired()),
      requestJson: requestQueue([workersResponse(), triggersResponse(), triggersResponse(), disabledSubdomainResponse(), disabledSubdomainResponse()]),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome).toBe("reconciling");
    expect(writes(fixture.requestJson)).toBe(0);
  });

  it("sends a refused write again and never a lost one", async () => {
    const run = async (answers: unknown[]) => {
      const fixture = operator({
        requestJson: requestQueue([workersResponse(), triggersResponse(), triggersResponse(), disabledSubdomainResponse(), disabledSubdomainResponse(), ...answers]),
      });
      const { outcome } = await runPublicWorkerActivationOperator(fixture.input);
      return { outcome, writes: writes(fixture.requestJson) };
    };
    const answered = { success: true, result: deploymentStatus() };

    await expect(run([new RefusedRequestError("HTTP 429"), answered, deploymentsResponse(), triggersResponse()]))
      .resolves.toEqual({ outcome: "deployed", writes: 2 });
    await expect(run([new UnansweredRequestError("lost"), deploymentsResponse(), triggersResponse()]))
      .resolves.toEqual({ outcome: "deployed", writes: 1 });
    await expect(run([new UnansweredRequestError("lost"), predecessorServes()]))
      .resolves.toEqual({ outcome: "reconciling", writes: 1 });
  });

  it.each([
    ["a structured management rejection", { success: false, errors: [{ code: 10000 }] }, "failed", "terminal-failure"],
    ["a response without rejection evidence", { message: "unavailable" }, "reconciling", "reconcile"],
    ["a contradictory response", { success: false, errors: [{ code: 10000 }], result: deploymentStatus() }, "reconciling", "reconcile"],
  ] as const)("projects %s to the appropriate lease outcome", async (_label, body, outcome, action) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status: 403 })));
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/deployments`;
      const refusal = await requestCloudflareJson({ url, method: "POST", token: TOKEN }).catch(error => error);
      const fixture = operator({
        requestJson: requestQueue([workersResponse(), triggersResponse(), triggersResponse(),
          disabledSubdomainResponse(), disabledSubdomainResponse(), refusal, predecessorServes()]),
      });
      await expect(runPublicWorkerActivationOperator(fixture.input)).resolves.toMatchObject({ outcome });
      expect(fixture.settleOutcomeFn).toHaveBeenCalledTimes(1);
      expect(fixture.settleOutcomeFn).toHaveBeenCalledWith(expect.objectContaining({
        lease: acquired().lease,
        evidence: action === "terminal-failure"
          ? { action, buildBatchId: prepared.buildBatchId, outcome: "fail", deploymentRefused: true }
          : { action },
      }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["two failed writes", 2, "failed", ["terminal-failure", "terminal-failure", "terminal-failure"]],
    ["no successful write", 6, "reconciling", [...Array(6).fill("terminal-failure"), "reconcile"]],
  ] as const)("keeps an explicit refusal through %s to Firestore", async (_label, failures, outcome, actions) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 403 })));
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/deployments`;
      const refusal = await requestCloudflareJson({ url, method: "POST", token: TOKEN }).catch(error => error);
      const fixture = operator({
        requestJson: requestQueue([workersResponse(), triggersResponse(), triggersResponse(),
          disabledSubdomainResponse(), disabledSubdomainResponse(), refusal, predecessorServes()]),
      });
      for (let index = 0; index < failures; index++) {
        fixture.settleOutcomeFn.mockRejectedValueOnce(new Error("Firestore is unavailable"));
      }
      const result = runPublicWorkerActivationOperator(fixture.input);
      await vi.runAllTimersAsync();
      await expect(result).resolves.toMatchObject({ outcome });
      expect(fixture.settleOutcomeFn.mock.calls.map(([{ evidence }]) => evidence.action)).toEqual(actions);
      // The refused write itself is never sent again.
      expect(fixture.requestJson.mock.calls.filter(([request]) =>
        request.method === "POST" && request.url.endsWith("/deployments"))).toHaveLength(1);
    } finally {
      log.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("asks a lost read again, sends a write once, and stops on a refusal", async () => {
    const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts`;
    const lost = () => Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ask = async (method: "GET" | "POST", answers: (() => Promise<Response>)[]) => {
      const fetchMock = vi.fn(() => answers.shift()!());
      vi.stubGlobal("fetch", fetchMock);
      const result = await requestCloudflareJson({ url, method, token: TOKEN }).catch(error => error);
      return { result, sent: fetchMock.mock.calls.length };
    };
    try {
      const ok = async () => Response.json({ success: true });
      await expect(ask("GET", [lost, async () => new Response("", { status: 503 }), ok]))
        .resolves.toEqual({ result: { success: true }, sent: 3 });
      expect(log.mock.calls.flat().join("\n")).toMatch(/ECONNRESET[^]*HTTP 503/);
      expect(log.mock.calls.flat().join("\n")).not.toContain(TOKEN);
      const write = await ask("POST", [lost]);
      expect(write.sent).toBe(1);
      expect(write.result).toBeInstanceOf(UnansweredRequestError);
      expect(write.result).not.toBeInstanceOf(RefusedRequestError);
      const refused = async (status: number) => (await ask("POST", [async () => new Response("", { status })])).result;
      expect(await refused(429)).toBeInstanceOf(RefusedRequestError);
      expect(await refused(503)).not.toBeInstanceOf(RefusedRequestError);
      expect((await ask("GET", [async () => new Response("", { status: 403 })])).sent).toBe(1);
      const redirected = await ask("GET", [() => Promise.reject(new TypeError("fetch failed", { cause: new Error("unexpected redirect") }))]);
      expect(redirected.sent).toBe(1);
    } finally {
      vi.unstubAllGlobals();
      log.mockRestore();
    }
  });

  it("trusts exact active evidence after an ambiguous POST response", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse(),
        triggersResponse(),
        disabledSubdomainResponse(), disabledSubdomainResponse(),
        new Error("connection reset"),
        deploymentsResponse(),
        triggersResponse(),
      ]),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("deployed");
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence.action)
      .toBe("activate");
  });

  it("sends no deployment write when the subdomain still reads enabled after its disable was answered", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse(),
        triggersResponse(),
        disabledSubdomainResponse(),
        { success: true, result: { enabled: true, previews_enabled: false } },
      ]),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.requestJson.mock.calls.map(([request]) => request.url)
      .filter(url => url.endsWith("/deployments"))).toEqual([]);
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({ action: "reconcile" });
  });

  it("fences an exact version when the public receipt does not match", async () => {
    const fixture = operator({
      requestPublication: vi.fn(async () => `${publicationBytes}changed`),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({
      action: "reconcile",
    });
  });

  it("fences when the production trigger changes before settlement", async () => {
    const fixture = operator({
      requestJson: requestQueue([
        workersResponse(),
        triggersResponse(),
        triggersResponse(),
        disabledSubdomainResponse(), disabledSubdomainResponse(),
        { success: true, result: deploymentStatus() },
        deploymentsResponse(),
        triggersResponse({ deploy_command: "npx wrangler deploy" }),
      ]),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({
      action: "reconcile",
    });
  });

  it("fences before traffic when the stored candidate differs from the artifact", async () => {
    const fixture = operator({
      acquireLeaseFn: vi.fn(async () => acquired({
        candidate: candidate({ artifactDigest: "f".repeat(64) }),
      })),
      requestJson: requestQueue([workersResponse(), triggersResponse()]),
    });

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.requestJson).toHaveBeenCalledTimes(2);
    expect(fixture.requestPublication).not.toHaveBeenCalled();
    expect(fixture.settleOutcomeFn.mock.calls[0][0].evidence).toEqual({
      action: "reconcile",
    });
  });

  it("attempts a reconciliation fence when active settlement fails", async () => {
    const fixture = operator();
    fixture.settleOutcomeFn
      .mockRejectedValueOnce(new Error("ambiguous Firestore response"))
      .mockResolvedValueOnce(successfulSettlement({ action: "reconcile" }));

    expect((await runPublicWorkerActivationOperator(fixture.input)).outcome)
      .toBe("reconciling");
    expect(fixture.settleOutcomeFn).toHaveBeenCalledTimes(2);
    expect(fixture.settleOutcomeFn.mock.calls[1][0].evidence).toEqual({
      action: "reconcile",
    });
  });
});

describe("activation operator output and credential boundary", () => {
  it("refuses Firestore emulator routing at the production command boundary", () => {
    expect(() => assertProductionFirestoreRouting({
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:8180",
    })).toThrow(/emulator route is not allowed/i);
    expect(() => assertProductionFirestoreRouting({
      FIRESTORE_EMULATOR_HOST: "",
    })).toThrow(/emulator route is not allowed/i);
    expect(() => assertProductionFirestoreRouting({})).not.toThrow();
  });

  it("projects only bounded public receipt fields", () => {
    expect(projectActivationOperatorResult({
      outcome: "deployed",
      idempotent: false,
      receipt: {
        buildBatchId: prepared.buildBatchId,
        generation: prepared.generation,
        commitSha: prepared.commitSha,
        deploymentId: DEPLOYMENT_ID,
        versionId: VERSION_ID,
        secret: TOKEN,
      },
    })).toEqual({
      outcome: "deployed",
      idempotent: false,
      buildBatchId: prepared.buildBatchId,
      generation: prepared.generation,
      commitSha: prepared.commitSha,
      deploymentId: DEPLOYMENT_ID,
      versionId: VERSION_ID,
    });
  });
  it("ends a settled release as failed when the new release does not show a Post", () => {
    const written: string[] = [];
    const error = vi.spyOn(process.stderr, "write").mockImplementation(text => { written.push(String(text)); return true; });
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const before = process.exitCode;
    try {
      const deployed = { outcome: "deployed", idempotent: false };
      reportActivation(deployed, true, [], "production");
      expect(process.exitCode).toBe(before);
      reportActivation({ ...deployed, failedPosts: [{ postId: "p1", slug: "story", reason: "status expected 200, found 503" }] }, true, [], "production");
      expect(process.exitCode).toBe(3);
      expect(written.join("")).toContain("- story (p1): status expected 200, found 503");
      expect(written.join("")).toContain("its record is settled");
    } finally { process.exitCode = before; error.mockRestore(); output.mockRestore(); }
  });

  it("bounds explicit predecessor restore and preserves the ordinary apply command", () => {
    expect(parseApplyArguments(["--apply", "/tmp/prepared-worker.json"]))
      .toEqual({ preparedArtifactPath: "/tmp/prepared-worker.json", cloudflare: false });
    expect(parseApplyArguments(["--apply", "/tmp/prepared-worker.json", "--cloudflare"]))
      .toEqual({ preparedArtifactPath: "/tmp/prepared-worker.json", cloudflare: true });
    expect(parseApplyArguments(["--restore-predecessor", "cms-current", "cms-previous"]))
      .toEqual({ buildBatchId: "cms-current", predecessorBuildBatchId: "cms-previous" });
    for (const args of [["--restore-predecessor", "cms-current"], ["--restore-predecessor", "../escape", "cms-previous"],
      ["--restore-predecessor", "__reserved__", "cms-previous"], ["--restore-predecessor", "cms-current", "cms-previous", "extra"],
      ["--apply", "relative.json"], ["--apply", "/tmp/prepared.json", "extra"]]) {
      expect(() => parseApplyArguments(args)).toThrow(PublicWorkerActivationOperatorError);
    }
    expect(() => projectActivationOperatorResult({ outcome: "failed", idempotent: true,
      receipt: { restoredPredecessor: { secret: TOKEN } } })).toThrow();
  });

  it("keeps credentials out of argv, environment variables, and logs", () => {
    const source = readFileSync(
      new URL(
        "../../site/scripts/activate-public-worker-candidate.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("assertProductionFirestoreRouting(process.env)");
    expect(source.indexOf("assertProductionFirestoreRouting(process.env)"))
      .toBeLessThan(source.indexOf('readFileSync(3, "utf8")'));
    expect(source).not.toContain("process.env.CLOUDFLARE");
    expect(source).not.toContain("process.env.GOOGLE");
    expect(source).not.toContain("console.log(cloudflareApiToken");
    expect(source).not.toContain("console.log(serviceAccount");
    expect(source).toContain("readFileSync(3");
    expect(source).toContain("readFileSync(4");
  });
});

describe("a release that superseded a reconciling lease (#1072)", () => {
  const superseded = { buildBatchId: "build-one", generation: 1, commitSha: "a".repeat(40),
    reconcilingAt: "2026-12-03T18:00:00.000Z" };
  it("names that lease in its result after a later attempt", async () => {
    const results = [{ outcome: "reconciling", idempotent: false, supersededReconciling: superseded },
      { outcome: "deployed", idempotent: true, receipt: { buildBatchId: "build-two" } }];
    let clock = 0;
    const result = await runRunnerActivation({ activate: async () => results.shift() as never,
      sleep: async ms => { clock += ms as number; }, now: () => clock, log: () => {} });
    expect(projectActivationOperatorResult(result)).toEqual({ outcome: "deployed", idempotent: true,
      buildBatchId: "build-two", supersededReconciling: superseded });
  });

  it("names that lease when a retry after a busy journal took over", async () => {
    const job = { queueId: "OLDJOB", commitSha: "a".repeat(40), createdAt: "2026-12-03T18:00:00.000Z" };
    const results = [{ outcome: "busy", idempotent: false, journal: job },
      { outcome: "reconciling", idempotent: false, supersededReconciling: superseded },
      { outcome: "deployed", idempotent: true, receipt: { buildBatchId: "build-two" } }];
    let clock = 0;
    const result = await runRunnerActivation({ activate: async () => results.shift() as never,
      sleep: async ms => { clock += ms as number; }, now: () => clock, log: () => {} });
    expect(result).toMatchObject({ outcome: "deployed", supersededReconciling: superseded });
  });
});

describe("the runner's lease while the publisher's journal holds a release job (#1047)", () => {
  const job = { queueId: "OLDJOB", commitSha: "a".repeat(40), createdAt: "2026-12-02T20:00:00.000Z" };
  it("asks again while the journal is busy, logging the job's age, then takes the lease", async () => {
    const results = [{ outcome: "busy", idempotent: false, journal: job }, { outcome: "busy", idempotent: false, journal: job },
      { outcome: "deployed", idempotent: false }];
    const lines: string[] = [];
    let clock = Date.parse(job.createdAt) + 5_000;
    const result = await runRunnerActivation({ activate: async () => results.shift() as never,
      sleep: async ms => { clock += ms as number; }, now: () => clock, log: line => lines.push(line) });
    expect(result).toMatchObject({ outcome: "deployed" });
    expect(lines).toEqual([
      "The lease waits: the publisher's journal holds job OLDJOB of " + "a".repeat(40) + ", 5 s old",
      "The lease waits: the publisher's journal holds job OLDJOB of " + "a".repeat(40) + ", 35 s old",
    ]);
  });

  it("stops at its bound with the journal still busy, and never waits on another batch's lease", async () => {
    let clock = 0;
    const busy = await runRunnerActivation({ activate: async () => ({ outcome: "busy", idempotent: false, journal: job }),
      sleep: async ms => { clock += ms as number; }, now: () => clock, log: () => {} });
    expect(busy).toMatchObject({ outcome: "busy", journal: job });
    expect(clock).toBe(600_000);
    let calls = 0;
    expect(await runRunnerActivation({ activate: async () => { calls += 1; return { outcome: "busy", idempotent: false }; },
      sleep: async () => { throw new Error("another batch's lease is not waited on"); } })).toMatchObject({ outcome: "busy" });
    expect(calls).toBe(1);
  });
});
