import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { hasPendingPreviewWork } from "../../preview-renderer/pending-work";
import { startCmsPreviewSerializerService } from "../../site/scripts/cms-preview-serializer-service";
import { processCmsPreview } from "../../site/scripts/process-cms-preview";
import { createPublicArtifactInventoryReceipt } from "../../site/src/lib/public-artifact-inventory";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

// One preview from the click of a person to the state that they see. The request, the wake
// decision, the queue, the journal, the renderer service and the status are the real ones,
// on the emulator. Only the public context, the templates and the storage are stand-ins.
const require = createRequire(import.meta.url);
const { createCmsPreviewHandler, createCmsPreviewStatusHandler } = require("../../functions/preview.js");
const db = isolatedFirestore("preview-interruption");
const host = process.env.FIRESTORE_EMULATOR_HOST;
const rendererSha = "a".repeat(40);
const serializerId = "cloud-preview";
const account = JSON.stringify({
  type: "service_account",
  project_id: "njpbs-site",
  client_email: "preview@njpbs-site.iam.gserviceaccount.com",
  private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }),
});
const actor = { uid: "staff", principal: { id: "staff", grants: [{ role: "admin" }] } };
const handlers = {
  firestore: db,
  requirePrincipalFn: async () => actor,
  assertBillingEnabledFn: async () => true,
  getTransport: () => "serializer",
  serializerReady: true,
  getRendererSha: () => rendererSha,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
};

async function post(handler: (req: unknown, res: unknown) => Promise<void>, body: unknown) {
  const response = {
    code: 0,
    body: {} as Record<string, unknown>,
    headers: new Headers(),
    status(code: number) { this.code = code; return this; },
    set(name: string, value: string) { this.headers.set(name, value); },
    json(value: Record<string, unknown>) { this.body = value; return this; },
  };
  await handler({ method: "POST", headers: {}, body }, response);
  return response;
}
/** A person selects Preview for the saved version. */
async function clickPreview() {
  const { code, body, headers } = await post(createCmsPreviewHandler(handlers),
    { collection: "cmsPages", pageId: "contact", sourceVersion: 7 });
  expect(code).toBe(202);
  return { ...body, wake: headers.get("x-njpbs-preview-wake") } as { queueId: string; status: string; reused?: boolean; wake: string | null };
}
/** What the preview tab of that person reads. */
const seen = async (queueId: string) => (await post(createCmsPreviewStatusHandler(handlers), { queueId })).body;

/** The check of the renderer Worker, for a wake after a click and for its minute recovery. */
const hasWork = () => hasPendingPreviewWork({ account, rendererSha, serializerId }, async (input, init) => {
  const url = String(input);
  if (url.startsWith("https://oauth2.googleapis.com/")) return Response.json({ access_token: "synthetic", token_type: "Bearer" });
  const answer = await fetch(url.replace("https://firestore.googleapis.com", `http://${host}`)
    .replace("projects/njpbs-site/", `projects/${db.projectId}/`),
  { ...init, headers: { ...init?.headers, Authorization: "Bearer owner" } });
  return new Response((await answer.text()).replaceAll(`projects/${db.projectId}/`, "projects/njpbs-site/"), { status: answer.status });
});

const directories: string[] = [];
const containers: { stop(): void }[] = [];
// The storage outlives a container. Its files do not.
let frozen: Map<string, Buffer>;
let uploaded: string[];
let publicContext: unknown;

type Steps = NonNullable<Parameters<typeof processCmsPreview>[0]["dependencies"]>;
async function startContainer(steps: Partial<Steps> = {}, signal?: AbortSignal) {
  const stateDirectory = await mkdtemp(path.join(tmpdir(), "njpbs-preview-container-"));
  directories.push(stateDirectory);
  const claims: string[] = [];
  const inputs: string[] = [];
  const assertSource = async () => undefined;
  const service = startCmsPreviewSerializerService({
    firestore: db, serializerId, rendererSha, stateDirectory, accessKeyId: "fixture", secretAccessKey: "fixture",
    dependencies: {
      assertSource,
      process: (options) => {
        claims.push(options.claim.claimToken);
        return processCmsPreview({
          ...options,
          signal,
          inputStorage: {
            read: async (queueId) => frozen.get(queueId) ?? null,
            freeze: async (queueId, payload) => {
              if (!frozen.has(queueId)) frozen.set(queueId, payload);
              return frozen.get(queueId)!;
            },
          },
          dependencies: {
            assertSource,
            readPublicContext: async () => ({ publicContext, publication: {} }) as never,
            prepare: async () => ({ files: new Map() }) as never,
            ...steps,
            build: async (environment, output) => {
              inputs.push(await readFile(environment.CMS_PREVIEW_INPUT_PATH, "utf8"));
              await steps.build?.(environment, output);
            },
          },
        });
      },
      upload: async () => { uploaded.push(claims.at(-1)!); },
      cleanup: async (_directory, queueId) => { frozen.delete(queueId); },
    },
  });
  void service.then((running) => containers.push(running), () => undefined);
  return { service, claims, inputs };
}
// The stage lines of the renderer log are not part of this proof.
beforeAll(() => { vi.spyOn(console, "log").mockImplementation(() => undefined); });
const never = () => new Promise<never>(() => undefined);

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${host}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/cmsPreviewRuntime").set({ schemaVersion: 1, phase: "ready", rendererSha, serializerId });
  await db.doc("cmsPages/contact").set({ title: "Saved", description: "Saved page", template: "genericPage", status: "draft", version: 7,
    blocks: [{ id: "divider", type: "divider", order: 0, visible: true, data: {} }] });
  frozen = new Map();
  uploaded = [];
  const at = { seconds: 1_788_667_200, nanoseconds: 0, toMillis: () => 1_788_667_200_000 };
  const empty = { pages: [], posts: [], programs: [], authors: [], settings: [] };
  publicContext = { schemaVersion: 3, ...empty, receipt: createPublicArtifactInventoryReceipt({ ...empty, reservation: {
    schemaVersion: 1, buildBatchId: "live-build", generation: 1, status: "reserved", commitSha: "b".repeat(40),
    reservedAgainstGeneration: 0, reservedAgainstDeploymentId: null, reservedAgainstCommitSha: null, cutoffAt: at, reservedAt: at } }) };
});
afterEach(async () => {
  for (const container of containers.splice(0)) container.stop();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

it("starts a cold renderer from the click, and an open renderer takes the next preview by itself", async () => {
  expect(await hasWork()).toBe(false);
  const first = await clickPreview();
  expect(first).toMatchObject({ status: "pending", wake: rendererSha });
  expect(await seen(first.queueId)).toMatchObject({ status: "pending", previewUrl: null });
  expect(await hasWork()).toBe(true);

  let finish!: () => void;
  const container = await startContainer({ build: () => new Promise<void>((resolve) => { finish = resolve; }) });
  await vi.waitFor(async () => expect(container.inputs).toHaveLength(1), { timeout: 5_000 });
  expect(await seen(first.queueId)).toMatchObject({ status: "building", previewUrl: null });
  finish();
  await vi.waitFor(async () => expect(await seen(first.queueId)).toMatchObject({
    status: "ready", sourceVersion: 7, previewUrl: `https://preview.njpbs.org/p/${first.queueId}/` }), { timeout: 5_000 });

  await db.doc("cmsPages/contact").update({ version: 8 });
  const next = (await post(createCmsPreviewHandler(handlers), { collection: "cmsPages", pageId: "contact", sourceVersion: 8 })).body;
  await vi.waitFor(() => expect(container.inputs).toHaveLength(2), { timeout: 5_000 });
  finish();
  await vi.waitFor(async () => expect(await seen(String(next.queueId))).toMatchObject({ status: "ready", sourceVersion: 8 }), { timeout: 5_000 });
  expect(await hasWork()).toBe(false);
});

it.each(["before its claim", "while it renders"])("a renderer that dies %s leaves the preview in progress, and the next one completes it", async (moment) => {
  const { queueId } = await clickPreview();
  const lost = await startContainer(moment === "while it renders" ? { build: never } : { claim: never });
  await vi.waitFor(() => expect(moment === "while it renders" ? lost.inputs : lost.claims).toHaveLength(1), { timeout: 5_000 });
  const during = moment === "while it renders" ? "building" : "pending";
  expect(await seen(queueId)).toMatchObject({ status: during, previewUrl: null });

  // A second click joins the same preview and wakes a renderer at once. Without it, the minute check finds the work.
  expect(await clickPreview()).toMatchObject({ queueId, status: during, reused: true, wake: rendererSha });
  expect(await hasWork()).toBe(true);
  // A later save does not change what the person asked to see.
  await db.doc("cmsPages/contact").update({ version: 8, title: "Later" });
  const next = await startContainer();
  await vi.waitFor(async () => expect(await seen(queueId)).toMatchObject({ status: "ready", sourceVersion: 7 }), { timeout: 5_000 });
  expect(next.claims).toEqual(lost.claims);
  expect(uploaded).toEqual(lost.claims);
  expect(JSON.parse(next.inputs[0]).snapshot).toMatchObject({ title: "Saved", version: 7 });
  if (lost.inputs.length) expect(next.inputs).toEqual(lost.inputs);
  await vi.waitFor(async () => expect(await hasWork()).toBe(false), { timeout: 5_000 });
});

it("a renderer that must stop during its work does not call the preview failed", async () => {
  const { queueId } = await clickPreview();
  const stopping = new AbortController();
  const stopped = await startContainer({ readPublicContext: async (onRefreshing) => {
    await onRefreshing?.();
    return new Promise((_resolve, reject) => stopping.signal.addEventListener("abort", () => reject(stopping.signal.reason)));
  } }, stopping.signal);
  await vi.waitFor(async () => expect(await seen(queueId)).toMatchObject({ status: "building", contextRefreshing: true }), { timeout: 5_000 });
  const { closed } = await stopped.service;
  const end = expect(closed).rejects.toThrow("Preview runtime is stopping");
  stopping.abort(new Error("Preview runtime is stopping"));
  await end;
  expect(await seen(queueId)).toMatchObject({ status: "building", contextRefreshing: true });
  expect(await hasWork()).toBe(true);

  const next = await startContainer();
  await vi.waitFor(async () => expect(await seen(queueId)).toMatchObject({ status: "ready", sourceVersion: 7 }), { timeout: 5_000 });
  expect(await seen(queueId)).not.toHaveProperty("contextRefreshing", true);
  expect(next.claims).toEqual(stopped.claims);
});

it("a failed render is shown as failed, and the next click starts a new preview of the same version", async () => {
  const first = await clickPreview();
  let broken = true;
  await startContainer({ build: async () => { if (broken) throw new Error("private renderer detail"); } });
  await vi.waitFor(async () => expect(await seen(first.queueId)).toMatchObject({ status: "failed", previewUrl: null }), { timeout: 5_000 });
  expect(JSON.stringify(await seen(first.queueId))).not.toContain("private renderer detail");
  broken = false;
  const retry = await clickPreview();
  expect(retry).toMatchObject({ status: "pending", wake: rendererSha });
  expect(retry.queueId).not.toBe(first.queueId);
  await vi.waitFor(async () => expect(await seen(retry.queueId)).toMatchObject({ status: "ready", sourceVersion: 7 }), { timeout: 5_000 });
  expect(await seen(first.queueId)).toMatchObject({ status: "failed" });
});
