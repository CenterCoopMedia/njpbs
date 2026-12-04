import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { bridgeFixture } from "../helpers/cms-reader-bridge.js";
import { createCmsReaderBridge } from "../../cms-api/src/cms-reader-bridge";
import { BRIDGE_ATTEMPTS, BRIDGE_PROOFS, createCmsReaderReplayTransport, dryRunCmsReaderBridge,
  proveCmsReaderBridge, installCmsReaderBridge, prepareInstalledCmsReaderConsumers,
  CONVERTED_STAGE, parseCmsReaderBridgeRequest,
} from "../../scripts/lib/cms-reader-bridge-install.mjs";
const require = createRequire(import.meta.url);
const api = require("../../functions/lib/cms-preview-pair.js");
const { createVersionedCmsReaderHandler, readerIdentities } = require("../../functions/lib/cms-versioned-reader.js");
const db = isolatedFirestore("cms-reader-bridge-install");
const actor = { uid: "staff", principal: { id: "staff", grants: [{ role: "admin" }] } };
let fixture: ReturnType<typeof bridgeFixture>, server: Server | undefined, networkCalls: number;
const readLiveState = async () => (await db.doc("system/bridgeFixtureAuthority").get()).data();
const assertStateInTransaction = async ({ transaction }: { transaction: any }) => api.digest((await transaction.get(db.doc("system/bridgeFixtureAuthority"))).data());
const readProviders = async () => Object.fromEntries(Object.entries(fixture.request.readers).map(([key, reader]) => [key, reader.providerIdentities]));
const common = () => ({ firestore: db, request: fixture.request, readLiveState, readProviders,
  readRetainedCases: async () => structuredClone(fixture.request.cases), assertStateInTransaction });
beforeEach(async () => {
  fixture = bridgeFixture(); networkCalls = 0;
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/bridgeFixtureAuthority").set(fixture.state);
});
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; }
});
async function actualHttpTransport() {
  const functions = Object.fromEntries([1, 2].map(version => {
    const endpoint = async (req: { body: { fixtureCase: string } }, res: any) => {
      const row = fixture.request.cases.find(row => row.body.fixtureCase === req.body.fixtureCase)!;
      return res.status(200).json({ fixtureCase: row.body.fixtureCase, immutableSource: row.sourcePairDigest ?? row.pairDigest });
    };
    return [version, createVersionedCmsReaderHandler({ firestore: db, readers: fixture.request.readers, version,
      handlers: { cmsGetPublicPage: endpoint, cmsGetPublishedSettings: endpoint, cmsPreviewStatus: endpoint, cmsReadPairCurrentCodeV2: endpoint },
      authenticate: async () => actor, edge: { readSecret: () => "fixture-edge", logger: { warn() {}, error() {} } } })];
  }));
  let origin: string;
  const direct: typeof fetch = (url, init) => fetch(`${origin}${new URL(String(url)).pathname}`, init);
  const gateway = createCmsReaderBridge({ targets: [1, 2].map(version => ({ version: version as 1 | 2,
    functionsUrl: `https://us-central1-njpbs-site.cloudfunctions.net/readerV${version}`,
    gatewayReaderDigest: readerIdentities(fixture.request.readers).cmsApi })), projectId: "njpbs-site",
    readEdgeSecret: () => "fixture-edge", verifyToken: async () => ({ uid: "staff" }), request: direct });
  server = createServer(async (incoming, outgoing) => {
    networkCalls++;
    try {
      const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks), path = incoming.url!;
      if (path.startsWith("/api/cms/")) {
        const response = await gateway(new Request(`https://api.example.org${path}`, { method: "POST",
          headers: incoming.headers as Record<string, string>, body: bytes }), {
          requestId: "33333333-3333-4333-8333-333333333333", clientIp: "203.0.113.9" });
        if (!response) throw new Error("Unknown fixture route");
        outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
      } else {
        const version = Number(path.at(-1));
        const req = { method: incoming.method, headers: incoming.headers, is: () => true, body: JSON.parse(bytes.toString()) };
        const res = { statusCode: 200, headersSent: false, set(key: string, value: string) { outgoing.setHeader(key, value); return res; },
          status(code: number) { res.statusCode = code; return res; }, json(value: unknown) {
            res.headersSent = true; outgoing.statusCode = res.statusCode; outgoing.setHeader("content-type", "application/json"); outgoing.end(JSON.stringify(value)); return res;
          } };
        await functions[version](req, res);
      }
    } catch { outgoing.writeHead(503); outgoing.end(); }
  });
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing fixture server");
  origin = `http://127.0.0.1:${address.port}`;
  return createCmsReaderReplayTransport({ projectId: db.projectId, targets: { functions: { 1: `${origin}/readerV1`, 2: `${origin}/readerV2` },
    cmsApi: { 1: `${origin}/api/cms/v1/reader`, 2: `${origin}/api/cms/v2/reader` } },
    readStaffToken: async () => "fixture-staff", readEdgeSecret: async () => "fixture-edge", allowLocalEmulator: true });
}
function receiptWriter() {
  return vi.fn(async (_db: any, input: any) => {
    const reader = fixture.request.readers[input.component as "functions" | "cmsApi"];
    const receipt = { schemaVersion: 2, component: input.component, state: "complete", lastComplete: reader };
    await db.doc(`${api.READER_RECEIPTS}/${input.component}`).set(receipt); return receipt;
  });
}
const candidates = { functions: { component: "functions" }, cmsApi: { component: "cmsApi" } };
it("malformed operator requests keep their request refusal code without reading any source", async () => {
  for (const request of [null, undefined, 1, "invalid", [], {},
    { ...fixture.request, stage: "unknown" }, { ...fixture.request, stage: CONVERTED_STAGE }]) {
    await expect(Promise.resolve().then(() => parseCmsReaderBridgeRequest(request)))
      .rejects.toMatchObject({ name: "CmsReaderBridgeError", code: "bridge-request-invalid" });
  }
  const proofs = require("../../functions/lib/cms-reader-bridge-proof.js");
  for (const proof of [null, undefined]) expect(() => proofs.parseInstalledCmsReaderProof({ schemaVersion: 2, proof,
    readerDigests: {} }, fixture.request.operationId)).toThrow("Installed CMS reader proof is unavailable");
  expect(networkCalls).toBe(0); expect((await db.collection(BRIDGE_ATTEMPTS).get()).empty).toBe(true);
});
it("dry-run is read-only and refuses an incomplete roster or moved authority", async () => {
  const result = await dryRunCmsReaderBridge(common()); expect(result).toMatchObject({ writes: 0, cases: 36, httpAttempts: 76 });
  expect((await db.collection(BRIDGE_ATTEMPTS).get()).empty).toBe(true);
  await expect(dryRunCmsReaderBridge({ ...common(), request: { ...fixture.request, cases: fixture.request.cases.slice(1) } })).rejects.toThrow();
  await expect(dryRunCmsReaderBridge({ ...common(), request: { ...fixture.request, cases: fixture.request.cases.map(row => ({ ...row,
    expected: { ...row.expected, status: 404 } })) } })).rejects.toThrow();
  await db.doc("system/bridgeFixtureAuthority").update({ publicSelectorDigest: "0".repeat(64) });
  await expect(dryRunCmsReaderBridge(common())).rejects.toThrow(); expect(networkCalls).toBe(0);
});
it("replays both actual HTTP paths on both envelope versions over the exhaustive retained request roster, then installs through the owned receipt seam", async () => {
  const proof = await proveCmsReaderBridge({ ...common(), transport: await actualHttpTransport() });
  expect(proof.results).toHaveLength(72);
  expect((await db.doc(`${BRIDGE_ATTEMPTS}/${fixture.request.operationId}`).get()).data()!.state).toBe("complete");
  const commitReader = receiptWriter();
  const record = await installCmsReaderBridge({ ...common(), commitReader, candidates });
  expect(commitReader).toHaveBeenCalledTimes(2);
  expect((await db.doc(`${BRIDGE_PROOFS}/${fixture.request.operationId}`).get()).data()).toEqual(record);
  const before = networkCalls;
  expect(await proveCmsReaderBridge({ ...common(), transport: async () => { throw new Error("Retry made a network call"); } })).toEqual(proof);
  // Completed retries read their original result even after later authority.
  await db.doc("system/bridgeFixtureAuthority").update({ publicSelectorDigest: "0".repeat(64) });
  expect(await installCmsReaderBridge({ ...common(), commitReader, candidates, now: () => Date.now() + 600_000 })).toEqual(record);
  expect(commitReader).toHaveBeenCalledTimes(2); expect(networkCalls).toBe(before);
});
it("reserves an uncertain attempt before HTTP and never repeats a lost session response or logs its error", async () => {
  const real = await actualHttpTransport(); let calls = 0;
  const transport = async (input: any) => { calls++; await real(input); throw new Error("private fixture response must not be recorded"); };
  await expect(proveCmsReaderBridge({ ...common(), transport })).rejects.toMatchObject({ code: "bridge-attempt-uncertain" });
  await expect(proveCmsReaderBridge({ ...common(), transport })).rejects.toMatchObject({ code: "bridge-attempt-uncertain" });
  expect(calls).toBe(1);
  const attempt = (await db.doc(`${BRIDGE_ATTEMPTS}/${fixture.request.operationId}`).get()).data();
  expect(JSON.stringify(attempt)).not.toContain("private fixture response"); expect(attempt!.state).toBe("uncertain");
  fixture.request = { ...fixture.request, operationId: "reader-recover-lost" };
  await proveCmsReaderBridge({ ...common(), transport: real });
  const record = await installCmsReaderBridge({ ...common(), commitReader: receiptWriter(), candidates });
  const { cmsReaderBridgeProofKey } = require("../../functions/lib/cms-reader-bridge-proof.js");
  expect((await db.doc(`${BRIDGE_PROOFS}/${cmsReaderBridgeProofKey(fixture.request.readers)}`).get()).data()).toEqual(record);
});
it.each(["fixture", "provider", "bytes"])("refuses a changed %s instead of recording compatibility", async kind => {
  const real = await actualHttpTransport();
  const changes = kind === "fixture" ? { readRetainedCases: async () => [] } : kind === "provider"
    ? { readProviders: async () => ({ functions: { deploymentId: "changed" }, cmsApi: fixture.request.readers.cmsApi.providerIdentities }) }
    : { transport: async (input: any) => { const result = await real(input); return input.envelope.action === "request"
      ? { ...result, bytes: Buffer.from("{}") } : result; } };
  await expect(proveCmsReaderBridge({ ...common(), transport: real, ...changes })).rejects.toThrow();
  expect((await db.collection(BRIDGE_PROOFS).get()).empty).toBe(true);
  expect((await db.collection(api.READER_RECEIPTS).get()).empty).toBe(true);
});
it("the installed-consumer guard rechecks receipts and live authority in the caller's original transaction", async () => {
  await proveCmsReaderBridge({ ...common(), transport: await actualHttpTransport() });
  await installCmsReaderBridge({ ...common(), commitReader: receiptWriter(), candidates });
  const guard = await prepareInstalledCmsReaderConsumers({ firestore: db, operationId: fixture.request.operationId, readProviders, assertStateInTransaction });
  expect(await db.runTransaction(transaction => guard.assertCurrentInTransaction({ transaction }), { readOnly: true })).toBe(guard.digest);
  await db.doc("system/bridgeFixtureAuthority").update({ publicSelectorDigest: "0".repeat(64) });
  await expect(db.runTransaction(transaction => guard.assertCurrentInTransaction({ transaction }), { readOnly: true })).rejects.toThrow();
});
it("an expired uninstalled proof recovers under a new explicit attempt and retains the same stable reader binding on later refresh", async () => {
  const transport = await actualHttpTransport(), commitReader = receiptWriter();
  await proveCmsReaderBridge({ ...common(), transport });
  await expect(installCmsReaderBridge({ ...common(), commitReader, candidates, now: () => Date.now() + 300_001 })).rejects.toMatchObject({ code: "bridge-proof-unavailable-or-expired" });
  expect(commitReader).not.toHaveBeenCalled();
  fixture.request = { ...fixture.request, operationId: "reader-recover-expired" };
  await proveCmsReaderBridge({ ...common(), transport });
  const original = await installCmsReaderBridge({ ...common(), commitReader, candidates });
  fixture.request = { ...fixture.request, operationId: "reader-refresh" };
  await proveCmsReaderBridge({ ...common(), transport });
  const refreshed = await installCmsReaderBridge({ ...common(), commitReader, candidates });
  expect(refreshed.proof.operationId).toBe("reader-refresh");
  const { cmsReaderBridgeProofKey } = require("../../functions/lib/cms-reader-bridge-proof.js");
  expect((await db.doc(`${BRIDGE_PROOFS}/${cmsReaderBridgeProofKey(fixture.request.readers)}`).get()).data()).toEqual(original);
});
