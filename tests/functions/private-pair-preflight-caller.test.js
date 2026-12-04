import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { isolatedFirestore } from "../helpers/emulator-firestore.js";
import { createPrivatePairPreflightCaller, preflightDigest, PRIVATE_PREFLIGHT_ATTEMPTS } from "../../scripts/lib/private-pair-preflight-caller.mjs";

const db = isolatedFirestore("private-pair-preflight-caller");
const accountId = "a".repeat(32);
const workerVersion = "22222222-2222-4222-8222-222222222222";
const identity = { pairId: "preview-candidate", rendererSha: "a".repeat(40), serializerId: "preview-candidate" };
const credentials = { api: "fixture-api-token", session: "fixture-session-token", preview: "fixture-preview-token", exchange: "fixture-exchanged-token" };
const result = { ready: true, ...identity, workerVersion };

function fixture({ exchangeUrl, respond, health, assertTargetCurrent, clock, signal } = {}) {
  const plan = { schemaVersion: 1, operationId: `probe-${randomUUID()}`, kind: "preview", accountId,
    workerName: "njpbs-preview-candidate", workerVersion, identity, installedTargetDigest: "b".repeat(64) };
  const ref = db.collection(PRIVATE_PREFLIGHT_ATTEMPTS).doc(plan.operationId);
  const phases = [];
  const envelope = value => Response.json({ success: true, result: value });
  let worker;
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(url);
    const phase = pathname.endsWith("/subdomain/edge-preview") ? "session" : pathname.endsWith("/edge-preview") ? "upload"
      : pathname === "/exchange" ? "exchange" : pathname === "/__private_pair_preflight" ? "invoke" : "inventory";
    phases.push(phase);
    if (phase !== "inventory") expect((await ref.get()).data().steps[phase].state).toBe("started");
    expect(init.redirect).toBe("error");
    const response = await respond?.(phase);
    if (response) return response;
    if (phase === "inventory") return envelope({ subdomain: "owned-account" });
    if (phase === "session") return envelope({ token: credentials.session, ...(exchangeUrl ? { exchange_url: exchangeUrl } : {}) });
    if (phase === "exchange") {
      expect(init.headers?.Authorization).toBeUndefined();
      return Response.json({ token: credentials.exchange });
    }
    if (phase === "upload") {
      const metadata = JSON.parse(init.body.get("metadata"));
      expect(metadata.bindings).toEqual([{ name: "PAIR_PREFLIGHT", type: "service", service: plan.workerName }]);
      expect(init.body.get("wrangler-session-config")).toBe(JSON.stringify({ workers_dev: true, minimal_mode: true }));
      expect(init.headers["cf-preview-upload-config-token"]).toBe(exchangeUrl ? credentials.exchange : credentials.session);
      const source = await init.body.get("probe.mjs").text();
      worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)).default;
      return envelope({ preview_token: credentials.preview });
    }
    expect(init.headers["cf-workers-preview-token"]).toBe(credentials.preview);
    expect(init.headers.Authorization).toBeUndefined();
    return worker.fetch(new Request(url, init), { PAIR_PREFLIGHT: { preflight: async value => {
      expect(value).toEqual(identity);
      return { ...result, ...health, ignored: "not-in-receipt" };
    } } });
  };
  const options = { firestore: db, plan, readToken: async () => credentials.api,
    assertTargetCurrent: assertTargetCurrent ?? (async () => plan.installedTargetDigest), fetchImpl, clock, signal };
  return { plan, ref, phases, options, caller: createPrivatePairPreflightCaller(options) };
}

it("executes one Preview service-binding probe, journals its phases and reuses the receipt", async () => {
  const { caller, plan, ref, phases } = fixture();
  expect(await caller(identity)).toEqual(result);
  const record = (await ref.get()).data();
  expect(record).toMatchObject({ state: "complete", result });
  expect(record.requestDigest).toBe(preflightDigest({ plan, callerSourceDigest: record.callerSourceDigest,
    callerConfigurationDigest: record.callerConfigurationDigest }));
  expect(Object.values(record.steps).every(value => value.state === "complete")).toBe(true);
  for (const credential of Object.values(credentials)) expect(JSON.stringify(record)).not.toContain(credential);
  expect(await caller(identity)).toEqual(result);
  expect(phases).toEqual(["inventory", "session", "upload", "invoke"]);
});

it("exchanges a same-account Preview token without sending the API credential", async () => {
  const { caller, phases } = fixture({ exchangeUrl: "https://exchange.owned-account.workers.dev/exchange" });
  expect(await caller(identity)).toEqual(result);
  expect(phases).toEqual(["inventory", "session", "exchange", "upload", "invoke"]);
});

it("refuses an untrusted Preview exchange host before making a request to it", async () => {
  const { caller, phases } = fixture({ exchangeUrl: "https://untrusted.invalid/exchange" });
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-response-invalid" });
  expect(phases).toEqual(["inventory", "session"]);
});

it.each(["session", "upload", "invoke"])("never repeats a %s dispatch after a lost response", async failure => {
  const { caller, ref, phases } = fixture({ respond: phase => {
    if (phase === failure) throw new Error("fixture provider detail");
  } });
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-request-uncertain", uncertain: true, message: "Private pair preflight refused" });
  expect((await ref.get()).data().state).toBe("uncertain");
  const count = phases.length;
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-attempt-uncertain" });
  expect(phases).toHaveLength(count);
  expect(phases.filter(phase => phase === failure)).toHaveLength(1);
});

it.each([302, 503])("does not follow or retry provider HTTP %s", async status => {
  const { caller, phases } = fixture({ respond: phase => phase === "upload"
    ? new Response("provider detail", { status, headers: { location: "https://untrusted.invalid/" } })
    : undefined });
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-http-refused", uncertain: true });
  expect(phases.filter(phase => phase === "upload")).toHaveLength(1);
});

it("refuses an unbound or changed target before session creation and rechecks it around RPC", async () => {
  const { options } = fixture();
  expect(() => createPrivatePairPreflightCaller({ ...options, assertTargetCurrent: undefined })).toThrow("Private pair preflight refused");
  const changed = fixture({ assertTargetCurrent: async () => "c".repeat(64) });
  await expect(changed.caller(identity)).rejects.toMatchObject({ code: "preflight-target-changed" });
  expect(changed.phases).toHaveLength(0);
  expect((await changed.ref.get()).exists).toBe(false);
  let reads = 0;
  const drifting = fixture({ assertTargetCurrent: async () => ++reads === 1 ? "b".repeat(64) : "c".repeat(64) });
  await expect(drifting.caller(identity)).rejects.toMatchObject({ code: "preflight-target-changed" });
  expect(drifting.phases).not.toContain("invoke");
});

it("rejects a changed identity, non-ready health or a mismatched worker version", async () => {
  const { caller, phases } = fixture();
  await expect(caller({ ...identity, rendererSha: "c".repeat(40) })).rejects.toMatchObject({ code: "preflight-input-invalid" });
  expect(phases).toHaveLength(0);
  for (const health of [{ ready: false, reason: "billing-disabled" }, { workerVersion: "33333333-3333-4333-8333-333333333333" }]) {
    const bad = fixture({ health });
    await expect(bad.caller(identity)).rejects.toThrow("Private pair preflight refused");
    const record = (await bad.ref.get()).data();
    expect(record).toMatchObject({ state: "failed", refusalCode: "private-preflight-not-ready" });
    if (health.ready === false) expect(record.refusalHealth).toEqual({ ready: false, pairId: identity.pairId, reason: "billing-disabled" });
    const count = bad.phases.length;
    await expect(bad.caller(identity)).rejects.toMatchObject({ code: "private-preflight-not-ready", uncertain: false,
      ...(health.ready === false ? { refusalHealth: record.refusalHealth } : {}) });
    expect(bad.phases).toHaveLength(count);
  }
});

it("allows one concurrent mutation grant and refuses changed reuse of its operation ID", async () => {
  const { caller, options, plan, phases } = fixture();
  const results = await Promise.allSettled([caller(identity), caller(identity)]);
  expect(results.filter(value => value.status === "fulfilled")).toHaveLength(1);
  expect(phases.filter(phase => phase === "session")).toHaveLength(1);
  const altered = createPrivatePairPreflightCaller({ ...options, plan: { ...plan, workerVersion: "33333333-3333-4333-8333-333333333333" } });
  await expect(altered(identity)).rejects.toMatchObject({ code: "preflight-attempt-conflict" });
});

it("keeps the original completion time, refuses stale results and strips private provider errors", async () => {
  let now = Date.now();
  const { caller, ref } = fixture({ clock: () => now });
  await caller(identity);
  const completedAt = (await ref.get()).data().completedAt;
  now += 300_001;
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-receipt-expired" });
  expect((await ref.get()).data().completedAt).toBe(completedAt);
  const failing = fixture({ assertTargetCurrent: async () => { throw new Error("fixture private detail"); } });
  await expect(failing.caller(identity)).rejects.toMatchObject({ code: "preflight-target-unavailable", message: "Private pair preflight refused" });
});

it("cancels before starting and after a journaled session without sending an upload", async () => {
  const early = fixture({ signal: AbortSignal.abort() });
  await expect(early.caller(identity)).rejects.toMatchObject({ code: "preflight-cancelled", uncertain: false });
  expect((await early.ref.get()).exists).toBe(false);
  expect(early.phases).toHaveLength(0);
  const controller = new AbortController();
  const late = fixture({ signal: controller.signal, respond: phase => { if (phase === "session") controller.abort(); } });
  await expect(late.caller(identity)).rejects.toThrow("Private pair preflight refused");
  expect(late.phases).not.toContain("upload");
  expect((await late.ref.get()).data().state).not.toBe("complete");
});

it("refuses target drift after the actual RPC and leaves no successful receipt", async () => {
  let reads = 0;
  const { caller, ref, phases } = fixture({ assertTargetCurrent: async () => ++reads < 3 ? "b".repeat(64) : "c".repeat(64) });
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-target-changed" });
  expect(phases.filter(phase => phase === "invoke")).toHaveLength(1);
  expect((await ref.get()).data().state).toBe("failed");
});

it("rechecks the target when replaying a completed receipt without dispatching another probe", async () => {
  let changed = false;
  const { caller, ref, phases } = fixture({ assertTargetCurrent: async () => changed ? "c".repeat(64) : "b".repeat(64) });
  await caller(identity);
  const count = phases.length;
  changed = true;
  await expect(caller(identity)).rejects.toMatchObject({ code: "preflight-target-changed" });
  expect(phases).toHaveLength(count);
  expect((await ref.get()).data().state).toBe("complete");
});
