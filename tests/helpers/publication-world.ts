// One local copy of every part that reads the database for a publication: the staff save, the Firestore triggers,
// the publisher Worker, its container and the public site Worker.
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isolatedFirestore } from "./emulator-firestore.js";
import { wakes } from "./publication-services";
import { countedRest, countRead, onCommits, readsAs, uncounted } from "./database-reads.js";
import { backgroundStorageFixture } from "../functions/background-storage-fixture";
import save from "../../functions/save.js";
import lifecycle from "../../functions/lifecycle-transition.js";
import publicContent from "../../functions/public-content.js";
import decisions from "../../functions/lib/public-decision-cache.js";
import deployment from "../../functions/lib/public-deployment.js";
import pageOwners from "../../functions/lib/no-build-page-ownership.js";
import snapshots from "../../functions/lib/publish-snapshot.js";
import homeFixture from "../../site/tests/fixtures/home-composition-v1.json";
import registry from "../../functions/lib/no-build-post-ownership.js";
import targets from "../../functions/lib/publication-target.js";
import confirmation from "../../functions/no-build-post-confirmation.js";
import wake from "../../functions/no-build-cloud-wake.js";
import video from "../../functions/source-video-publication.js";
import { firebaseAdminRuntime } from "../../site/scripts/firebase-admin-runtime";
import { startNoBuildCloudRuntime } from "../../site/scripts/no-build-cloud-runtime";
import { externalInputContentDigest } from "../../site/scripts/cloud-external-refresh";
import { createNoBuildPageWorker } from "../../workers/src/no-build-page-worker";
import { createTransitionalPostReadWorker } from "../../workers/src/transitional-post-read-worker";
import { readDurablePostWithdrawal, readDurableWithdrawnSlugs } from "../../workers/src/durable-post-withdrawals";

const release = "a".repeat(40);
const runtime = { owner: "cloudflare" as const, release };

const target = targets.publicationTarget("production");
const bucket = target.backgroundBucket;
const quiet = { info() {}, warn() {}, error() {} };
const actor = {
  uid: "editor-fixture",
  email: "editor@example.test",
  principal: { id: "editor-fixture", grants: [{ role: "admin" }] },
};
const account = JSON.stringify({
  type: "service_account",
  project_id: target.projectId,
  client_email: "reader@example.test",
  private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }),
});

type Handler = (request: never, response: never) => unknown;
async function invoke(handler: Handler, body: unknown) {
  const headers: Record<string, string> = {};
  const result = {
    code: 200,
    headersSent: false,
    headers,
    body: null as Record<string, never> | null,
    set(name: string, value: string) {
      headers[name] = value;
      return this;
    },
    status(code: number) {
      this.code = code;
      return this;
    },
    json(value: unknown) {
      return this.send(JSON.stringify(value));
    },
    send(value: string) {
      this.body = JSON.parse(value);
      this.headersSent = true;
      return this;
    },
  };
  await handler({ method: "POST", body, headers: {}, ip: "127.0.0.1" } as never, result as never);
  return result;
}

/** The stored answers of the program and news providers, as the last refresh kept them. */
function providerInputs(objects: Map<string, Buffer>) {
  const operationId = "N".repeat(20);
  const values: Record<string, object> = {
    "launch-media-manager.json": {},
    "spotlight-news.json": { checkedAt: "2026-10-12T10:00:00.000Z", cards: [] },
    "schedule.json": {},
  };
  const bytes = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, Buffer.from(JSON.stringify(value))]),
  );
  const files = Object.entries(bytes).map(([name, content]) => {
    const key = `post-background-v1/external-inputs/${operationId}/${name}`;
    objects.set(key, content);
    return [name, { key, digest: createHash("sha256").update(content).digest("hex"), size: content.length }];
  });
  return {
    schemaVersion: 1,
    operationId,
    runtime,
    checkedAt: Date.parse("2026-10-12T10:00:00.000Z"),
    contentDigest: externalInputContentDigest(bytes),
    files: Object.fromEntries(files),
  };
}

/** The Cache API of one data center, with the purge by tag. */
function edgeCache() {
  const entries = new Map<string, Response>();
  const url = (key: RequestInfo | URL) => (key instanceof Request ? key.url : String(key));
  return {
    match: async (key: RequestInfo | URL) => entries.get(url(key))?.clone(),
    put: async (key: RequestInfo | URL, response: Response) => void entries.set(url(key), response),
    delete: async (key: RequestInfo | URL) => entries.delete(url(key)),
    purge(tags: string[]) {
      for (const [key, value] of entries)
        if (
          value.headers
            .get("cache-tag")
            ?.split(",")
            .some((tag) => tags.includes(tag))
        )
          entries.delete(key);
    },
  };
}

/** The R2 bucket of the durable withdrawal lists. */
function listStore() {
  const objects = new Map<string, { text: string; etag: string; customMetadata: Record<string, string> }>();
  let version = 0;
  return {
    async get(key: string) {
      const value = objects.get(key);
      return value
        ? {
            etag: value.etag,
            size: Buffer.byteLength(value.text),
            customMetadata: value.customMetadata,
            body: new Response(value.text).body!,
          }
        : null;
    },
    async put(
      key: string,
      text: string,
      options: { onlyIf: { etagMatches?: string }; customMetadata: Record<string, string> },
    ) {
      const current = objects.get(key);
      if (options.onlyIf.etagMatches ? current?.etag !== options.onlyIf.etagMatches : current) return null;
      objects.set(key, { text, etag: `v${++version}`, customMetadata: options.customMetadata });
      return {};
    },
  };
}

/** The publication code refuses a database that is not a real target. Every read still goes to the emulator project. */
export const asProduction = <T extends object>(firestore: T): T =>
  new Proxy(firestore, {
    get(client, key) {
      if (key === "projectId") return target.projectId;
      const value = Reflect.get(client, key);
      return typeof value === "function" ? value.bind(client) : value;
    },
  });

export async function publicationWorld(name: string, PublicationRuntime: { prototype: object }) {
  const db = isolatedFirestore(name);
  const app = firebaseAdminRuntime.initializeApp({ projectId: db.projectId }, `container:${name}`);
  const containerDb = firebaseAdminRuntime.getFirestore(app);
  const boundary = await backgroundStorageFixture(bucket);
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "publication-reads-")));
  const store = listStore();
  const named = asProduction(db);
  const cache = edgeCache();
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = countedRest(db.projectId, nativeFetch) as typeof fetch;

  // Every commit gives the events that production's Firestore triggers receive.
  type Event = { path: string; before: unknown; after: unknown };
  const events: Event[] = [];
  let triggers = false;
  const triggered = /^(cmsPublishQueue|cmsPosts|cmsPages)\/[^/]+$|^system\/publicDeployment\/[^/]+\/[^/]+$/;
  onCommits(async (client: unknown, paths: string[], commit: () => Promise<unknown>) => {
    const watched = triggers ? [...new Set(paths)].filter((name) => triggered.test(name)) : [];
    const read = () =>
      uncounted(() => (watched.length ? db.getAll(...watched.map((name) => db.doc(name))) : Promise.resolve([])));
    const before = await read();
    const result = await commit();
    const after = await read();
    watched.forEach((name, index) => events.push({ path: name, before: before[index], after: after[index] }));
    for (const listener of [...listeners])
      for (const name of new Set(paths))
        if (listener.matches(name)) {
          countRead("publisher container", name);
          if (client === containerDb) listener.wake();
          else held.add(listener);
        }
    return result;
  });

  // Real listeners deliver at a time that differs in each run, and join writes that come close together. These give
  // the same reads, one for each record at the start and one for each later write, in a fixed order.
  type Listener = { matches: (name: string) => boolean; wake: () => void };
  const listeners = new Set<Listener>();
  const held = new Set<Listener>();
  let delivering = 0;
  const listen =
    (matches: Listener["matches"], read: () => Promise<{ value: unknown; names: string[] }>) =>
    (next: (value: never) => void, stop: (error: unknown) => void) => {
      const deliver = (first: boolean) => {
        delivering += 1;
        uncounted(read)
          .then(({ value, names }) => {
            if (first) for (const name of names) countRead("publisher container", name);
            if (listeners.has(listener)) next(value as never);
          }, stop)
          .finally(() => (delivering -= 1));
      };
      const listener: Listener = { matches, wake: () => deliver(false) };
      listeners.add(listener);
      deliver(true);
      return () => void (listeners.delete(listener), held.delete(listener));
    };
  wakes.settled = async () => {
    while (delivering) await new Promise((resolve) => setTimeout(resolve, 1));
  };
  const { doc, collection } = containerDb;
  containerDb.doc = (name) => {
    const ref = doc.call(containerDb, name);
    const read = async () => ({ value: await ref.get(), names: [name] });
    return Object.assign(ref, { onSnapshot: listen((written) => written === name, read) });
  };
  containerDb.collection = (name) => {
    const ref = collection.call(containerDb, name);
    const read = async () => {
      const value = await ref.get();
      return { value, names: value.docs.map((row) => row.ref.path) };
    };
    return Object.assign(ref, {
      onSnapshot: listen((written) => written.slice(0, written.lastIndexOf("/")) === name, read),
    });
  };

  const failures: unknown[] = [];
  // The container holds its listeners while it runs, and starts them again after it slept.
  let service: ReturnType<typeof startNoBuildCloudRuntime> | null = null;
  const wakeContainer = () =>
    readsAs("publisher container", async () => {
      if (service) return service.wake();
      service = startNoBuildCloudRuntime({
        firestore: containerDb,
        firebaseApp: app,
        commitSha: release,
        serializerId: "cloudflare-publisher",
        stateDirectory: directory,
        buildEnvironment: {},
        cloudflareApiToken: "t".repeat(40),
        previewStorageCredential: { accessKeyId: "fixture", secretAccessKey: "fixture" },
        mediaManagerCredential: { key: "fixture", secret: "fixture" },
        target,
        storage: { target } as never,
      });
    });
  let containerAsked = false;
  /** Gives the container the wakes of a finished check or a write, and waits until it has no work. */
  async function runContainer() {
    const waiting = [...held];
    held.clear();
    if (containerAsked) await wakeContainer();
    containerAsked = false;
    readsAs("publisher container", () => waiting.forEach((listener) => listener.wake()));
    while (delivering || service?.isRunning()) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  const storage = new Map<string, unknown>();
  const publisher = Object.create(PublicationRuntime.prototype);
  Object.assign(publisher, {
    env: {
      CMS_DEPLOYMENT_ENVIRONMENT: "production",
      PUBLICATION_ENABLED: "true",
      PUBLICATION_COMMIT_SHA: release,
      PUBLICATION_SERIALIZER_ID: "cloudflare-publisher",
      FIREBASE_SERVICE_ACCOUNT: account,
      DURABLE_POST_WITHDRAWALS: store,
    },
    ctx: {
      waitUntil: (task: Promise<unknown>) => void checks.push(task),
      storage: {
        get: async (key: string) => structuredClone(storage.get(key)),
        put: async (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
      },
    },
    stop: async () => {},
    containerFetch: async () => {
      containerAsked = true;
      return Response.json({ status: "ready", commitSha: release, serializerId: "cloudflare-publisher" });
    },
  });
  const checks: Promise<unknown>[] = [];
  const wakePublisher = () => {
    readsAs("publisher check", () => publisher.startCheck());
  };

  const readPublic = publicContent.createCmsGetPublicPageHandler({
    firestore: named,
    log: quiet,
    decisionCache: decisions.createPublicDecisionCache({ clock: () => Date.now() }),
  });
  const tasks: Promise<unknown>[] = [];
  const site = createTransitionalPostReadWorker({
    target,
    rendererSha: release,
    cache: cache as never,
    authorityScope: {},
    waitUntil: (task) => void tasks.push(task),
    readWithdrawal: (slug) => readDurablePostWithdrawal(store as never, target.workerName, slug),
    readWithdrawnSlugs: () => readDurableWithdrawnSlugs(store as never, target.workerName),
    fetchAsset: async (request) =>
      new URL(request.url).pathname === "/_content-status.json"
        ? Response.json({ schemaVersion: 1, commitSha: release, generation: 1, buildBatchId: "baseline", routes: [] })
        : new Response("Not found", { status: 404 }),
    render: async (content) => `<!doctype html><html><body>${content.posts[0].title}</body></html>`,
    getDecision: (address, method, options) =>
      readsAs("cmsGetPublicPage", async () => {
        const reply = await invoke(readPublic, {
          mode: "no-build-post-v1",
          path: address,
          method,
          rendererSha: release,
          ...options,
        });
        if (reply.code !== 200) throw new Error(`Public read refused with ${reply.code}`);
        return reply.headers["x-njpbs-public-catalog-lasts"] ? { ...reply.body, catalogLasts: true } : reply.body;
      }),
  });
  const homepage = createNoBuildPageWorker({
    target,
    rendererSha: release,
    rendererReady: true,
    cache: cache as never,
    fetchAsset: async () => new Response("Not found", { status: 404 }),
    render: async (content) => `<!doctype html><html><body>${content.pages[0].title}</body></html>`,
    getDecision: (address, method) =>
      readsAs("cmsGetPublicPage", async () => {
        const reply = await invoke(readPublic, {
          mode: "no-build-page-v1",
          path: address,
          method,
          rendererSha: release,
        });
        if (reply.code !== 200) throw new Error(`Homepage read refused with ${reply.code}`);
        return reply.body as never;
      }),
  });
  const fetchSite = async (request: Request) =>
    (["/", "/_home-sources.json"].includes(new URL(request.url).pathname) ? homepage : site).fetch(request);
  const visit = async (address: string) => {
    const response = await fetchSite(new Request(`${target.origin}${address}`));
    const text = await response!.text();
    await Promise.all(tasks.splice(0));
    return { status: response!.status, text };
  };

  // Two requests at the same moment can both read what one of them would keep for the other.
  let request: Promise<unknown> = Promise.resolve();
  const network = {
    config: () => ({ zoneId: "b".repeat(32), token: "fixture" }),
    readback: () => ({ target, headers: {} }),
    fetchPublic: (url: string, init: RequestInit) => {
      const answer = request.then(async () => {
        const response = await fetchSite(new Request(url, { method: init.method, headers: init.headers }));
        return response ?? new Response("Not found", { status: 404 });
      });
      request = answer.catch(() => {});
      return answer;
    },
    fetchPurge: async (_url: string, init: { body: string }) => {
      cache.purge(JSON.parse(init.body).tags);
      return Response.json({ success: true });
    },
  };
  const confirm = confirmation.createNoBuildPostConfirmationHandler({ firestore: named, ...network });
  const withdrawVideo = video.createPublicVideoWithdrawalHandler({ firestore: db });

  async function deliver({ path: name, before, after }: Event) {
    const parts = name.split("/");
    const event = { data: { before, after }, params: { queueId: parts[1], id: parts[1] } };
    if (parts[0] === "cmsPublishQueue") return readsAs("onNoBuildPostConfirmation", () => confirm(event));
    if (parts[0] === "system")
      return readsAs("onNoBuildCloudState", () =>
        wake.wakeNoBuildCloud({
          // The wake refuses a database that is not the production one.
          firestore: { projectId: target.projectId, doc: (path: string) => db.doc(path) } as never,
          stateCollection: parts[2],
          environment: "production",
          getDeployment: () => ({ enabled: true, environment: "production" }) as never,
          getToken: () => "w".repeat(32),
          fetchImpl: (async () => {
            wakePublisher();
            return new Response(null, { status: 204 });
          }) as never,
        }),
      );
    return readsAs("onPublicVideoPostWithdrawal", () => withdrawVideo(event));
  }
  /** Delivers events until nothing is left. Production runs them together. Here one step ends before the next one
   * starts, because the reads of a wait or a second try depend on the speed of the machine. */
  async function drain() {
    const step = (work: Promise<unknown>) => work.catch((error) => void failures.push(error));
    for (let round = 0; round < 200; round += 1) {
      const publisherFirst = Math.max(
        events.findIndex((event) => event.path.startsWith("system/")),
        0,
      );
      for (const event of events.splice(publisherFirst, 1)) await step(deliver(event));
      for (const check of checks.splice(0)) await step(check);
      await step(runContainer());
      await Promise.all(tasks.splice(0));
      if (!events.length && !checks.length && !held.size && !containerAsked) return;
    }
    throw new Error("The publication did not settle");
  }

  const saveHandler = save.createCmsSaveHandler({
    firestore: named,
    requirePrincipalFn: async () => actor,
    now: () => new Date().toISOString(),
    enablePublishSnapshot: true,
    log: quiet,
    assertPublishReadyFn: async () => {
      throw new Error("Full-build dispatch is outside this publication");
    },
  });
  const transition = lifecycle.createCmsTransitionContentHandler({
    firestore: db,
    requirePrincipalFn: async () => actor,
    log: quiet,
  });
  async function change(id: string, action: "publish" | "unpublish", document: Record<string, unknown> = {}) {
    const version = async () => (await uncounted(() => db.doc(`cmsPosts/${id}`).get())).data().version;
    const call = async (name: string, handler: Handler, body: object) =>
      readsAs(name, async () => invoke(handler, { collection: "cmsPosts", id, baseVersion: await version(), ...body }));
    if (Object.keys(document).length) {
      const draft = await call("cmsSave", saveHandler, { document });
      if (draft.code !== 200) throw new Error(`The draft answered ${draft.code}: ${JSON.stringify(draft.body)}`);
    }
    const result =
      action === "publish"
        ? await call("cmsSave", saveHandler, { publish: true, document: {} })
        : await call("cmsTransitionContent", transition, { action });
    if (result.code !== 200) throw new Error(`${action} answered ${result.code}: ${JSON.stringify(result.body)}`);
    return result.body;
  }

  /** One view of the homepage: the full decision, or the check that a finished page is still current. */
  let homeDigest: string | undefined;
  async function home() {
    const ask = async (body: object) => {
      const reply = await readsAs("cmsGetPublicPage", () => invoke(readPublic, body));
      if (reply.code !== 200) throw new Error(`The homepage read answered ${reply.code}`);
      return reply;
    };
    if (homeDigest) return (await ask({ mode: "public-decision-current-v1", digest: homeDigest })).body;
    const reply = await ask({ mode: "no-build-page-v1", path: "/", rendererSha: release });
    homeDigest = reply.headers["x-njpbs-public-decision-digest"];
    return reply.body;
  }

  const uploaded = (id: string) => ({
    lifecycle: "active",
    source: "upload",
    mimeType: "image/webp",
    width: 1600,
    height: 900,
    url: `https://media.njpbs.org/cms-media/news/${id}/hash.webp`,
    altText: "A fixture image",
    credit: "Fixture photographer",
  });
  async function seed({ visible, withdrawn, drafts, pages }: Record<string, number>) {
    await db.doc("system/noBuildPostAdmission").set({
      schemaVersion: 2,
      revision: 1,
      enabled: true,
      families: { posts: { mode: "all" }, pages: { mode: "ids", ids: ["home"] } },
      backgroundBucket: bucket,
    });
    await db.doc("system/publicDeployment").set({
      ...deployment.initialPublicDeploymentPointer(),
      activeGeneration: 1,
      activeDeploymentId: "11111111-1111-4111-8111-111111111111",
      activeCommitSha: release,
      lastReservedGeneration: 1,
      newestEligibleGeneration: 1,
      newestEligibleBuildBatchId: "baseline",
      mediaLifecycleReady: true,
    });
    await db
      .doc(registry.CAPABILITY_PATH)
      .set({ schemaVersion: 2, rendererSha: release, servingEnabled: true, generation: 1 });
    await db.doc(pageOwners.PAGE_CAPABILITY_PATH).set({
      schemaVersion: 1,
      rendererSha: release,
      servingEnabled: true,
      generation: 1,
      terminalOwner: { schemaVersion: 1, transport: "page-no-build-v1", rendererSha: release },
    });
    await db
      .doc("system/publicDeployment/contexts/public")
      .set({ schemaVersion: 1, revision: 1, externalInputs: providerInputs(boundary.objects) });
    await db.doc("system/cmsPublicationRuntime").set({
      schemaVersion: 1,
      phase: "ready",
      commitSha: release,
      serializerId: "node-compute-publisher",
      cloud: { phase: "ready", commitSha: release, serializerId: "cloudflare-publisher" },
    });
    await db.doc("system/publicDeployment/externalRefresh/current").set({
      schemaVersion: 1,
      runtime,
      operationId: "N".repeat(20),
      status: "verified",
      attempts: 1,
      nextAttemptAt: Date.now() + 3_600_000,
    });
    await db.doc("sections/news").set({ label: "News" });
    const ids = Array.from({ length: visible + withdrawn + drafts }, (_, index) => `story-${index}`);
    const writer = db.bulkWriter();
    for (const id of ids) {
      const asset = uploaded(id);
      const { mimeType, width, height, url, altText, credit } = asset;
      void writer.set(db.doc(`media_assets/image-${id}`), asset);
      void writer.set(db.doc(`media_assets_public/image-${id}`), { mimeType, width, height, url, altText, credit });
      void writer.set(db.doc(`cmsPosts/${id}`), {
        id,
        type: "post",
        title: `Title of ${id}`,
        status: "approved",
        section: "news",
        slug: `${id}-slug`,
        previousSlugs: [],
        version: 1,
        createdBy: actor.uid,
        tags: [],
        categories: [],
        credits: [],
        blocks: [],
        heroImage: `image-${id}`,
        heroImageAlt: "A fixture image",
      });
    }
    for (let index = 0; index < pages; index += 1)
      void writer.set(db.doc(`cmsPages/page-${index}`), {
        id: `page-${index}`,
        title: `Page ${index}`,
        status: "draft",
        section: "news",
        slug: `page-${index}`,
        version: 1,
        blocks: [],
      });
    await writer.close();
    const fixture = {
      ...structuredClone(homeFixture),
      id: "home",
      version: 1,
      status: "draft",
      publiclyVisible: false,
    };
    await db.doc("cmsPages/home").set({
      ...fixture,
      published: snapshots.createPublishedSnapshot({
        collection: "cmsPages",
        document: fixture,
        publishedAt: "2026-10-12T12:00:00.000Z",
        publishedBy: actor.uid,
      }),
    });
    const homeReply = await invoke(saveHandler, {
      collection: "cmsPages",
      id: "home",
      baseVersion: 1,
      publish: true,
      document: {},
    });
    if (homeReply.code !== 200) throw new Error(`Home answered ${homeReply.code}: ${JSON.stringify(homeReply.body)}`);
    for (const id of ids.slice(0, visible + withdrawn)) await change(id, "publish");
    for (const id of ids.slice(visible, visible + withdrawn)) await change(id, "unpublish");
    // Every earlier publication is finished.
    const finished = db.bulkWriter();
    for (const row of (
      await db.collection("cmsPublishQueue").where("transport", "in", ["post-no-build-v1", "page-no-build-v1"]).get()
    ).docs)
      void finished.update(row.ref, { status: "success", claim: null, nextAttemptAt: null });
    await finished.close();
    triggers = true;
  }

  return {
    db,
    seed,
    change,
    drain,
    visit,
    failures,
    wakePublisher,
    home,
    /** The results that only the homepage check and the preview retention write for the last publication. */
    async results() {
      const [home, context] = await db.getAll(
        db.doc(`${pageOwners.PAGE_OWNER_COLLECTION}/home`),
        db.doc("system/publicDeployment/aggregateContexts/current"),
      );
      const queue = await db.doc(`cmsPublishQueue/${context.data()!.operationId}`).get();
      const { postId, status } = home.data()!.homeRefresh;
      return { postId, home: status, preview: queue.data()!.previewContext?.status };
    },
    /** The container sleeps three minutes after its last work. */
    async sleep() {
      service?.stop();
      await service?.closed;
      service = null;
    },
    async close() {
      service?.stop();
      await service?.closed;
      onCommits(null as never);
      globalThis.fetch = nativeFetch;
      await boundary.close();
      await firebaseAdminRuntime.deleteApp(app);
      await rm(directory, { recursive: true, force: true });
    },
  };
}
