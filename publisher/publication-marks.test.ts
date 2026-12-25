import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readPublicationVersions, withdrawalMark, workStillSettled } from "./publication-marks";
import { readNoBuildPublicationWork } from "./pending-work";
import { documents, digest, runtime } from "../tests/no-build-cloud-contract";
import { publicationTarget } from "../functions/lib/publication-target.js";

const target = publicationTarget("production");
const commitSha = runtime.release;
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = JSON.stringify({
  type: "service_account",
  project_id: target.projectId,
  client_email: `local-test@${target.projectId}.iam.gserviceaccount.com`,
  private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
});
const NOW = Date.parse("2026-12-25T12:00:00Z");
const context = "system/publicDeployment/contexts/public";
const aggregateId = "D".repeat(20);

beforeEach(() => void vi.spyOn(Date, "now").mockReturnValue(NOW));
afterEach(() => vi.restoreAllMocks());

const fieldsOf = (value: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).map(([key, item]) => [key, wire(item)]));
function wire(value: unknown): unknown {
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(wire) } };
  if (typeof value === "object") return { mapValue: { fields: fieldsOf(value) } };
  if (typeof value === "boolean") return { booleanValue: value };
  return typeof value === "number" ? { integerValue: String(value) } : { stringValue: value };
}

/** A publication that finished: every output and preparation is verified. */
function fixture() {
  const docs = documents();
  delete docs["system/publicDeployment/noBuildPosts/current"];
  docs["system/cmsPublicationRuntime"] = {
    schemaVersion: 1,
    phase: "ready",
    commitSha,
    serializerId: target.serializerId,
  };
  docs["system/noBuildPostAdmission"].backgroundBucket = target.backgroundBucket;
  Object.assign(docs["system/publicDeployment/aggregateContexts/current"], {
    finalNamespaceOwner: true,
    preparationOperationId: aggregateId,
    namespaceOperationId: aggregateId,
  });
  docs[`cmsPublishQueue/${aggregateId}/backgroundPreparation/${digest}`] = {
    runtime,
    status: "verified",
    contextDigest: digest,
    preparedDigest: "e".repeat(64),
  };
  for (const output of ["listings", "authors", "feed", "contentApi", "sitemap", "search"])
    docs[`cmsBackgroundOutputs/${output}`] = {
      runtime,
      contextOnly: true,
      taskPath: `cmsPublishQueue/${aggregateId}/backgroundOutputs/${output}`,
      contextDigest: digest,
      status: "verified",
      receipt: { rendererSha: commitSha },
    };
  // What the three open-work queries return, by collection.
  const open: Record<string, object[]> = {};
  const metrics = { reads: 0 };
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "oauth2.googleapis.com")
      return Response.json({ access_token: "synthetic-token", token_type: "Bearer" });
    // Firestore gives a record a new update time for each write; here the content stands for it.
    const found = (name: string, path: string) => ({
      name,
      fields: fieldsOf(docs[path]),
      updateTime: `t-${JSON.stringify(docs[path])}`,
    });
    const root = `projects/${target.projectId}/databases/(default)/documents/`;
    if (url.pathname.endsWith(":batchGet")) {
      const names: string[] = JSON.parse(String(init!.body)).documents;
      metrics.reads += names.length;
      return Response.json(
        names.map((name) => {
          const path = name.slice(root.length);
          return docs[path] ? { found: found(name, path) } : { missing: name };
        }),
      );
    }
    metrics.reads++;
    if (url.pathname.endsWith(":runQuery")) {
      const collection = JSON.parse(String(init!.body)).structuredQuery.from[0].collectionId;
      return Response.json((open[collection] ?? []).map((document) => ({ document })));
    }
    const path = url.pathname.split("/documents/")[1];
    return docs[path] ? Response.json(found(`${root}${path}`, path)) : new Response(null, { status: 404 });
  });
  const full = () =>
    readNoBuildPublicationWork({ account, commitSha, serializerId: target.serializerId, target }, request);
  return { docs, open, metrics, request, full };
}

async function settledFixture() {
  const state = fixture();
  const work = await state.full();
  expect(work).toMatchObject({ needsRuntime: false, healthy: true, diagnostics: { reasons: [], oldestDueAt: null } });
  const settled = work.settled!;
  const still = async () => {
    const versions = await readPublicationVersions({ account, target, settled }, state.request);
    return workStillSettled({ account, commitSha, target, settled, versions }, state.request);
  };
  return { ...state, settled, still };
}

it("answers an idle check from one request for small records and three empty queries", async () => {
  const { metrics, still, settled } = await settledFixture();
  expect(settled.until).toBeGreaterThan(NOW);
  metrics.reads = 0;
  expect(await still()).toBe(true);
  expect(metrics.reads).toBe(Object.keys(settled.versions).length + 1 + 3);
});

it.each([
  context,
  "system/publicDeployment",
  "system/cmsPublicationRuntime",
  "system/billing",
  "system/publicDeployment/aggregateContexts/current",
  "system/publicDeployment/externalRefresh/current",
  `cmsPublishQueue/${aggregateId}`,
])("reads the work in full after a write to %s", async (path) => {
  const { docs, still } = await settledFixture();
  docs[path] = { ...docs[path], changed: true };
  expect(await still()).toBe(false);
});

it("reads the work in full when the next refresh is due and for another release", async () => {
  const { settled, still, request } = await settledFixture();
  const versions = settled.versions;
  expect(await workStillSettled({ account, commitSha: "b".repeat(40), target, settled, versions }, request)).toBe(
    false,
  );
  vi.mocked(Date.now).mockReturnValue(settled.until);
  expect(await still()).toBe(false);
});

it.each([
  ["cmsBackgroundOutputs", "cmsBackgroundOutputs/search", { status: "pending" }],
  [
    "backgroundPreparation",
    `cmsPublishQueue/${aggregateId}/backgroundPreparation/${digest}`,
    { status: "pending", contextDigest: digest },
  ],
  ["cmsPublishQueue", `cmsPublishQueue/${aggregateId}`, { homeFullBuild: { status: "reserved" } }],
])("reads the work in full when a retry reopens a record of %s", async (collection, path, value) => {
  const { open, still } = await settledFixture();
  open[collection] = [
    {
      name: `projects/${target.projectId}/databases/(default)/documents/${path}`,
      fields: fieldsOf(value),
    },
  ];
  expect(await still()).toBe(false);
});

it.each(["pending", "failed"])("does not settle while an output is %s", async (status) => {
  const { docs, full } = fixture();
  docs["cmsBackgroundOutputs/search"].status = status;
  expect((await full()).settled).toBeUndefined();
});

it("does not name a state from an incomplete answer", async () => {
  const { request } = fixture();
  const versions = await readPublicationVersions({ account, target }, request);
  expect(withdrawalMark(commitSha, versions)).toContain(commitSha);
  expect(withdrawalMark(commitSha, { ...versions, withdrawals: null })).toBeNull();
  const partial: typeof fetch = async (url, init) => {
    const response = await request(url, init);
    return String(url).endsWith(":batchGet") ? Response.json((await response.json()).slice(1)) : response;
  };
  await expect(readPublicationVersions({ account, target }, partial)).rejects.toThrow("incomplete");
});
