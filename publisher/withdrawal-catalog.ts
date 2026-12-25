import { accessToken, jsonResponse } from "./pending-work";
import targets, { type PublicationTarget } from "../functions/lib/publication-target.js";
import runtimeControl from "../functions/lib/cms-publication-runtime-control.js";
import {
  encodeWithdrawalManifest,
  readWithdrawalObject,
  withdrawalManifestKey,
  WITHDRAWAL_MANIFEST_BYTES,
  WITHDRAWAL_MANIFEST_POSTS,
  type Withdrawal,
  type WithdrawalManifest,
  type WithdrawalObject,
} from "../workers/src/durable-post-withdrawals";

type Data = Record<string, any>;
export const WITHDRAWAL_PUBLISH_TIMEOUT_MS = 30_000;
const PROVEN_CONTEXT = "provenContext";
const STATIC_DOCUMENT_RESPONSE_BYTES = 8 * 1024 * 1024;
export type CatalogObservation = {
  contextRevision: number;
  withdrawalRevision?: number;
  pointer: Data;
  owners: Data[];
  queues: Map<string, Data>;
  posts: Map<string, Data>;
  recordFamilies?: string[];
};
export type CatalogStore = {
  get(key: string): Promise<(WithdrawalObject & { customMetadata?: Record<string, string> }) | null>;
  put(
    key: string,
    value: string,
    options: {
      onlyIf: { etagMatches?: string; etagDoesNotMatch?: string };
      httpMetadata: { contentType: string; cacheControl: string };
      customMetadata: Record<string, string>;
    },
  ): Promise<unknown | null>;
};

function refuse(): never {
  throw new Error("Durable withdrawal publication is unavailable or exceeds its limit");
}
function object(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) refuse();
  return value as Data;
}
function fields(raw: unknown): Data {
  const decode = (value: unknown): any => {
    const field = object(value);
    if ("nullValue" in field) return null;
    if ("stringValue" in field) return field.stringValue;
    if ("booleanValue" in field) return field.booleanValue;
    if ("integerValue" in field) return Number(field.integerValue);
    if ("doubleValue" in field && Number.isFinite(field.doubleValue)) return field.doubleValue;
    if ("timestampValue" in field) return Date.parse(field.timestampValue);
    if (field.arrayValue) return (field.arrayValue.values ?? []).map(decode);
    if (field.mapValue) return fields(field.mapValue.fields ?? {});
    refuse();
  };
  return Object.fromEntries(Object.entries(object(raw)).map(([key, value]) => [key, decode(value)]));
}
const OWNER_PATH = "system/publicDeployment/noBuildPostOwners";
const LEGACY_PATH = "system/publicDeployment/noBuildPosts/current";
const CONTEXT_PATH = "system/publicDeployment/contexts/public";
const OWNER_FIELDS = [
  "schemaVersion",
  "postId",
  "operationId",
  "sourceVersion",
  "generation",
  "visible",
  "ownedSlugs",
  "mode",
  "rendererSha",
  "durableWithdrawal.schemaVersion",
  "durableWithdrawal.postId",
  "durableWithdrawal.operationId",
  "durableWithdrawal.sourceVersion",
  "durableWithdrawal.revision",
  "durableWithdrawal.ownedSlugs",
  "staticProof.schemaVersion",
  "staticProof.postId",
  "staticProof.operationId",
  "staticProof.sourceVersion",
  "staticProof.visible",
  "staticProof.slug",
  "staticProof.ownedSlugs",
  "staticProof.snapshotDigest",
  "staticProof.contextDigest",
];
const MASK = [
  ...OWNER_FIELDS,
  "revision",
  "withdrawalRevision",
  "state",
  "activeCommitSha",
  "phase",
  "commitSha",
  "serializerId",
  "cloud.phase",
  "cloud.commitSha",
  "cloud.serializerId",
  "transport",
  "noBuildPost.postId",
  "noBuildPost.operationId",
  "noBuildPost.sourceVersion",
  "noBuildPost.visible",
  "noBuildPost.ownedSlugs",
  "noBuildPost.generation",
  "familyPublication.kind",
  "familyPublication.id",
  "familyPublication.operation.operationId",
  "familyPublication.operation.sourceVersion",
  "familyPublication.operation.visible",
  "familyPublication.operation.ownedSlugs",
  "familyPublication.operation.generation",
];
const PAGE_OWNER_FIELDS = [
  "schemaVersion",
  "pageId",
  "operationId",
  "sourceVersion",
  "generation",
  "visible",
  "ownedPaths",
  "durableWithdrawal.schemaVersion",
  "durableWithdrawal.pageId",
  "durableWithdrawal.operationId",
  "durableWithdrawal.sourceVersion",
  "durableWithdrawal.revision",
  "durableWithdrawal.ownedPaths",
  "durableWithdrawal.snapshotDigest",
  "durableWithdrawal.contextRevision",
];
const PAGE_MASK = [
  ...PAGE_OWNER_FIELDS,
  "revision",
  "state",
  "activeCommitSha",
  "phase",
  "commitSha",
  "serializerId",
  "cloud.phase",
  "cloud.commitSha",
  "cloud.serializerId",
  "transport",
  "status",
  "noBuildPage.schemaVersion",
  "noBuildPage.pageId",
  "noBuildPage.operationId",
  "noBuildPage.sourceVersion",
  "noBuildPage.visible",
  "noBuildPage.ownedPaths",
  "noBuildPage.generation",
  "noBuildPage.snapshotDigest",
  "noBuildPage.contextRevision",
];

const RECORD_OWNER_FIELDS = [
  "schemaVersion",
  "documentId",
  "family",
  "operationId",
  "sourceVersion",
  "generation",
  "visible",
  "ownedPaths",
  "durableWithdrawal.schemaVersion",
  "durableWithdrawal.recordId",
  "durableWithdrawal.family",
  "durableWithdrawal.operationId",
  "durableWithdrawal.sourceVersion",
  "durableWithdrawal.revision",
  "durableWithdrawal.ownedPaths",
  "durableWithdrawal.snapshotDigest",
  "durableWithdrawal.contextRevision",
];
const RECORD_MASK = [
  ...RECORD_OWNER_FIELDS,
  "revision",
  "state",
  "activeCommitSha",
  "phase",
  "commitSha",
  "serializerId",
  "families",
  "cloud.phase",
  "cloud.commitSha",
  "cloud.serializerId",
  "transport",
  "status",
  "recordPublication.schemaVersion",
  "recordPublication.documentId",
  "recordPublication.family",
  "recordPublication.operationId",
  "recordPublication.sourceVersion",
  "recordPublication.visible",
  "recordPublication.ownedPaths",
  "recordPublication.generation",
  "recordPublication.snapshotDigest",
  "recordPublication.contextRevision",
];
const RECORD_NAMESPACE_PATH = "system/publicDeployment/noBuildRecordFamilies/current";

type ObservationOptions = {
  account: string;
  commitSha: string;
  target: PublicationTarget;
  signal?: AbortSignal;
  family?: "page" | "record";
};
/** One read-only Firestore snapshot pins the catalog, operation and proof.
 * R2's expected ETag is read before this snapshot, never after stale input.
 * The answer is null when the public context is still at `provenRevision`, the
 * revision that the stored catalog already covers. */
export function observeWithdrawalCatalog(
  options: ObservationOptions,
  request?: typeof fetch,
): Promise<CatalogObservation>;
export function observeWithdrawalCatalog(
  options: ObservationOptions & { family?: "page"; provenRevision: number | undefined },
  request?: typeof fetch,
): Promise<CatalogObservation | null>;
export async function observeWithdrawalCatalog(
  options: ObservationOptions & { provenRevision?: number },
  request: typeof fetch = fetch,
): Promise<CatalogObservation | null> {
  const target = targets.assertPublicationTarget(options.target);
  const pages = options.family === "page",
    records = options.family === "record";
  const ownerPath = pages
    ? "system/publicDeployment/noBuildPageOwners"
    : records
      ? "system/publicDeployment/noBuildRecordOwners"
      : OWNER_PATH;
  const idField = pages ? "pageId" : records ? "documentId" : "postId";
  const ownerFields = pages ? PAGE_OWNER_FIELDS : records ? RECORD_OWNER_FIELDS : OWNER_FIELDS;
  const readMask = pages ? PAGE_MASK : records ? RECORD_MASK : MASK;
  const collection = pages ? "cmsPages" : "cmsPosts";
  if (!/^[a-f0-9]{40}$/.test(options.commitSha)) refuse();
  const signal = options.signal ?? AbortSignal.timeout(WITHDRAWAL_PUBLISH_TIMEOUT_MS);
  const base = `https://firestore.googleapis.com/v1/projects/${target.projectId}/databases/(default)/documents`;
  const token = await accessToken(options.account, request, target.projectId);
  signal.throwIfAborted();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const post = (url: string, body: unknown) =>
    request(url, {
      method: "POST",
      headers,
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      body: JSON.stringify(body),
    });
  const started = object(await jsonResponse(await post(`${base}:beginTransaction`, { options: { readOnly: {} } })));
  if (typeof started.transaction !== "string" || !started.transaction || started.transaction.length > 4096) refuse();
  const transaction = started.transaction;
  const read = async (paths: string[], mask = readMask, maxBytes = WITHDRAWAL_MANIFEST_BYTES) => {
    const rows = await jsonResponse(
      await post(`${base}:batchGet`, {
        transaction,
        documents: paths.map((path) => `${base.split("/v1/")[1]}/${path}`),
        mask: { fieldPaths: mask },
      }),
      maxBytes,
    );
    if (!Array.isArray(rows) || rows.length !== paths.length) refuse();
    const result = new Map<string, Data>();
    for (const raw of rows) {
      const row = object(raw),
        name = row.found?.name ?? row.missing;
      const prefix = `${base.split("/v1/")[1]}/`;
      if (typeof name !== "string" || !name.startsWith(prefix)) refuse();
      const path = name.slice(prefix.length);
      if (!paths.includes(path) || result.has(path)) refuse();
      result.set(path, row.found ? fields(row.found.fields ?? {}) : {});
    }
    return result;
  };
  try {
    const controls = await read([
      CONTEXT_PATH,
      "system/publicDeployment",
      "system/cmsPublicationRuntime",
      ...(records ? [RECORD_NAMESPACE_PATH] : pages ? [] : [LEGACY_PATH]),
    ]);
    const context = controls.get(CONTEXT_PATH)!,
      pointer = controls.get("system/publicDeployment")!;
    const cloud = runtimeControl.cloudCmsPublicationRuntimeControl(controls.get("system/cmsPublicationRuntime"));
    if (
      context.schemaVersion !== 1 ||
      !Number.isSafeInteger(context.revision) ||
      context.revision < 1 ||
      !["starting", "ready", "paused"].includes(cloud?.phase) ||
      cloud.commitSha !== options.commitSha ||
      cloud.serializerId !== target.serializerId
    )
      refuse();
    // The release runner settles public Worker activation before it deploys
    // the publisher. install-dev-publisher also requires an idle pointer at
    // this commit before it uploads the publisher.
    if (!pages && !records && pointer.activeCommitSha !== options.commitSha) refuse();
    // Each Post and Page withdrawal advances the context in its own transaction,
    // so the same revision has the same withdrawals.
    if (context.revision === options.provenRevision) return null;
    // A visible owner can retain a withdrawal made before its current operation.
    // Read that marker along with older invisible and static owners (#1140).
    const ownerCollection = ownerPath.split("/").at(-1)!;
    const markerFilter = { unaryFilter: { field: { fieldPath: "durableWithdrawal.operationId" }, op: "IS_NOT_NULL" } };
    const filters = [
      markerFilter,
      ...(pages || records
        ? []
        : [
            { fieldFilter: { field: { fieldPath: "visible" }, op: "EQUAL", value: { booleanValue: false } } },
            { fieldFilter: { field: { fieldPath: "mode" }, op: "EQUAL", value: { stringValue: "static" } } },
          ]),
    ];
    const owners: Data[] = [],
      names = new Set<string>();
    const prefix = `${base.split("/v1/")[1]}/${ownerPath}/`;
    for (const where of filters) {
      // Pages of 25 keep each answer far below its byte bound. An inequality
      // filter orders by its own field first, so the cursor names it too.
      const inequality = "unaryFilter" in where ? where.unaryFilter.field.fieldPath : undefined;
      const orderBy = [
        ...(inequality ? [{ field: { fieldPath: inequality } }] : []),
        { field: { fieldPath: "__name__" } },
      ];
      let cursor: unknown[] | null = null;
      for (let page = 0; ; page++) {
        if (page > WITHDRAWAL_MANIFEST_POSTS / 25) refuse();
        const rows = await jsonResponse(
          await post(`${base}/system/publicDeployment:runQuery`, {
            transaction,
            structuredQuery: {
              from: [{ collectionId: ownerCollection }],
              select: { fields: ownerFields.map((fieldPath) => ({ fieldPath })) },
              where,
              orderBy,
              limit: 25,
              ...(cursor ? { startAt: { values: cursor, before: false } } : {}),
            },
          }),
          WITHDRAWAL_MANIFEST_BYTES,
        );
        if (!Array.isArray(rows)) refuse();
        const documents = rows
          .map(object)
          .filter((row) => row.document !== undefined)
          .map((row) => object(row.document));
        if (documents.length > 25) refuse();
        for (const document of documents) {
          if (typeof document.name !== "string" || !document.name.startsWith(prefix)) refuse();
          const owner = fields(document.fields ?? {}),
            id = document.name.slice(prefix.length);
          if (owner[idField] !== id) refuse();
          if (names.has(id)) continue; // One owner can answer more than one query.
          names.add(id);
          owners.push(owner);
        }
        if (owners.length > WITHDRAWAL_MANIFEST_POSTS) refuse();
        if (documents.length < 25) break;
        const last = documents.at(-1)!;
        const operation = inequality ? last.fields?.durableWithdrawal?.mapValue?.fields?.operationId : null;
        if (inequality && !operation) refuse();
        cursor = [...(operation ? [operation] : []), { referenceValue: last.name }];
      }
    }
    const legacy = controls.get(LEGACY_PATH) ?? {};
    if (legacy.operationId) {
      if (
        !/^[A-Za-z0-9_-]{1,128}$/.test(legacy.postId ?? "") ||
        names.has(legacy.postId) ||
        Object.keys(
          (await read([`${OWNER_PATH}/${legacy.postId}`], ownerFields)).get(`${OWNER_PATH}/${legacy.postId}`)!,
        ).length
      )
        refuse();
      owners.push(legacy);
    }
    const queues = new Map<string, Data>(),
      posts = new Map<string, Data>();
    if (
      owners.some(
        (owner) =>
          !/^[A-Za-z0-9_-]{1,128}$/.test(owner[idField] ?? "") || !/^[A-Za-z0-9]{20}$/.test(owner.operationId ?? ""),
      )
    )
      refuse();
    // Catalogs only append tombstones. Native visible Posts cannot add one.
    // Static owners retain an older visible flag: their current proof must also
    // say visible before hydration can be skipped. Unknown proofs are read.
    // Keep all owner metadata fresh; hydrate after that state changes.
    // A republished Page may still carry an older marker and must be included.
    const candidates = owners.filter(
      (owner) =>
        Boolean(owner.durableWithdrawal) ||
        (!pages &&
          !records &&
          (owner.visible !== true || (owner.mode === "static" && owner.staticProof?.visible !== true))),
    );
    for (let offset = 0; offset < candidates.length; offset += 25) {
      const batch = candidates.slice(offset, offset + 25);
      const operations = [
        ...new Set(
          batch.flatMap((owner) => [
            owner.operationId,
            ...(owner.durableWithdrawal ? [owner.durableWithdrawal.operationId] : []),
          ]),
        ),
      ];
      if (operations.some((id) => typeof id !== "string" || !/^[A-Za-z0-9]{20}$/.test(id))) refuse();
      const rows = await read(operations.map((id) => `cmsPublishQueue/${id}`));
      const native = batch.filter((owner) => owner.mode !== "static"),
        statics = batch.filter((owner) => owner.mode === "static");
      const postRows = native.length
        ? await read(
            native.map((owner) => `${collection}/${owner[idField]}`),
            ["version", "published.sourceVersion", "published.metadata.slug", "publiclyVisible", "status", "deleted"],
          )
        : new Map<string, Data>();
      // Firestore permits a 1 MiB document; its typed JSON and escaping can be
      // larger. Read full public static snapshots separately from the compact
      // native metadata batch, never under the R2 manifest's serialization cap.
      for (const owner of statics) {
        const path = `cmsPosts/${owner.postId}`;
        postRows.set(
          path,
          (
            await read(
              [path],
              ["version", "published", "publiclyVisible", "status", "deleted"],
              STATIC_DOCUMENT_RESPONSE_BYTES,
            )
          ).get(path)!,
        );
      }
      batch.forEach((owner) => {
        posts.set(owner[idField], postRows.get(`${collection}/${owner[idField]}`)!);
      });
      operations.forEach((id) => queues.set(id, rows.get(`cmsPublishQueue/${id}`)!));
    }
    const namespace = controls.get(RECORD_NAMESPACE_PATH);
    if (
      records &&
      namespace &&
      Object.keys(namespace).length &&
      (namespace.schemaVersion !== 1 || !Array.isArray(namespace.families))
    )
      refuse();
    return {
      contextRevision: context.revision,
      withdrawalRevision: context.withdrawalRevision ?? 0,
      pointer,
      owners,
      queues,
      posts,
      ...(records ? { recordFamilies: namespace?.families ?? [] } : {}),
    };
  } finally {
    try {
      const response = await request(`${base}:rollback`, {
        method: "POST",
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(2_000),
        body: JSON.stringify({ transaction }),
      });
      await response.body?.cancel();
    } catch {
      /* The bounded read-only observation has no writes to recover. */
    }
  }
}

async function bounded<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("Durable withdrawal publication deadline"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function canonical(value: any): any {
  return Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .filter((key) => value[key] !== undefined)
            .map((key) => [key, canonical(value[key])]),
        )
      : value;
}
async function digest(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
function visible(post: Data): boolean {
  return (
    !post.deleted &&
    (post.publiclyVisible === true || (post.publiclyVisible === undefined && post.status === "published"))
  );
}

async function staticPublication(owner: Data, observation: CatalogObservation): Promise<Data | null> {
  const proof = owner.staticProof,
    post = observation.posts.get(owner.postId),
    snapshot = post?.published;
  if (
    owner.mode !== "static" ||
    !proof ||
    observation.pointer.state !== "idle" ||
    observation.pointer.activeCommitSha !== owner.rendererSha ||
    proof.schemaVersion !== 1 ||
    proof.postId !== owner.postId ||
    proof.operationId !== owner.operationId ||
    !snapshot ||
    proof.sourceVersion !== snapshot.sourceVersion ||
    proof.visible !== visible(post!) ||
    proof.slug !== snapshot.metadata?.slug ||
    !Array.isArray(proof.ownedSlugs)
  )
    return null;
  const slugs = [
    ...new Set([...owner.ownedSlugs, snapshot.metadata.slug, ...(snapshot.metadata.previousSlugs ?? [])]),
  ].sort();
  if (JSON.stringify(slugs) !== JSON.stringify(proof.ownedSlugs)) return null;
  const authorIds = [
    ...new Set([
      ...(snapshot.authorIds ?? []),
      ...(snapshot.metadata.credits ?? [])
        .filter((credit: Data) => credit.kind === "registered")
        .map((credit: Data) => credit.authorId),
    ]),
  ].sort();
  const publicSnapshot = {
    metadata: snapshot.metadata,
    blocks: snapshot.blocks,
    publishedAt: snapshot.publishedAt,
    sourceVersion: snapshot.sourceVersion,
    authorIds,
  };
  if (
    proof.snapshotDigest !== (await digest(JSON.stringify(canonical({ visible: proof.visible, publicSnapshot })))) ||
    proof.contextDigest !== (await digest(`njpbs-public-context-v1:${observation.contextRevision}`))
  )
    return null;
  return proof;
}

/** A newer owner must retain the routes and the committed operation that withdrew them. */
export function matchesRetainedWithdrawal(
  owner: Data,
  marker: Data,
  operation: Data | undefined,
  id: "postId" | "pageId",
  routes: "ownedSlugs" | "ownedPaths",
): boolean {
  return (
    marker.schemaVersion === 1 &&
    marker[id] === owner[id] &&
    Array.isArray(owner[routes]) &&
    Array.isArray(marker[routes]) &&
    marker[routes].every((route: unknown) => owner[routes].includes(route)) &&
    Number.isSafeInteger(marker.revision) &&
    marker.revision > 0 &&
    Number.isSafeInteger(owner.generation) &&
    Number.isSafeInteger(marker.sourceVersion) &&
    marker.sourceVersion > 0 &&
    (owner.operationId === marker.operationId
      ? owner.visible === false && owner.generation === marker.revision && owner.sourceVersion === marker.sourceVersion
      : owner.generation > marker.revision) &&
    operation?.[id] === marker[id] &&
    operation?.operationId === marker.operationId &&
    operation?.visible === false &&
    operation?.generation === marker.revision &&
    operation?.sourceVersion === marker.sourceVersion &&
    JSON.stringify(operation?.[routes]) === JSON.stringify(marker[routes])
  );
}

function postWithdrawalOperation(queue: Data | undefined): Data | undefined {
  if (queue?.transport === "post-no-build-v1") return queue.noBuildPost;
  if (queue?.transport === "release-pair-publication-v2" && queue.familyPublication?.kind === "post") {
    return { ...queue.familyPublication.operation, postId: queue.familyPublication.id };
  }
}

export async function mergeWithdrawalCatalog(
  ...args: Parameters<typeof mergeProvenWithdrawalCatalog>
): Promise<WithdrawalManifest> {
  return (await mergeProvenWithdrawalCatalog(...args)).manifest;
}

/** `proven` is false while an owner's withdrawal can still be proven later at the same context revision. */
async function mergeProvenWithdrawalCatalog(
  previous: WithdrawalManifest | null,
  observation: CatalogObservation,
  workerName: string,
  verifiedAt = Date.now(),
): Promise<{ manifest: WithdrawalManifest; proven: boolean }> {
  const observedWithdrawal = observation.withdrawalRevision ?? 0;
  const priorWithdrawal = previous?.withdrawalRevision ?? 0;
  if (
    (previous && previous.contextRevision > observation.contextRevision) ||
    !Number.isSafeInteger(observedWithdrawal) ||
    observedWithdrawal < priorWithdrawal ||
    observedWithdrawal > observation.contextRevision
  )
    refuse();
  const entries = new Map((previous?.withdrawals ?? []).map((entry) => [entry.postId, entry]));
  let complete = true,
    staticProven = true;
  const retain = (entry: Withdrawal) => {
    const old = entries.get(entry.postId);
    if (old && old.revision > entry.revision) return;
    if (
      old &&
      old.revision === entry.revision &&
      (old.operationId !== entry.operationId || old.sourceVersion !== entry.sourceVersion)
    )
      refuse();
    entries.set(entry.postId, {
      ...entry,
      ownedSlugs: [...new Set([...(old?.ownedSlugs ?? []), ...entry.ownedSlugs])],
      verifiedAt:
        old?.operationId === entry.operationId && old.sourceVersion === entry.sourceVersion
          ? old.verifiedAt
          : entry.verifiedAt,
    });
  };
  for (const owner of observation.owners) {
    if (
      owner.schemaVersion !== 1 ||
      !Number.isSafeInteger(owner.sourceVersion) ||
      owner.sourceVersion < 1 ||
      !Number.isSafeInteger(owner.generation) ||
      owner.generation < 1 ||
      typeof owner.visible !== "boolean" ||
      !Array.isArray(owner.ownedSlugs)
    )
      refuse();
    const proof = await staticPublication(owner, observation);
    if (proof) {
      if (!proof.visible)
        retain({
          postId: owner.postId,
          operationId: owner.operationId,
          revision: owner.generation,
          sourceVersion: proof.sourceVersion,
          ownedSlugs: proof.ownedSlugs,
          verifiedAt,
        });
    }
    // The deployment state can make this proof of a withdrawal valid later at the same revision.
    if (owner.mode === "static" && !proof && owner.staticProof?.visible !== true) staticProven = false;
    // An old, still-invisible owner remains its own withdrawal proof. New
    // withdrawals preserve their proof even when another operation takes over.
    const marker =
      owner.durableWithdrawal ?? (owner.visible || proof ? null : { ...owner, revision: owner.generation });
    if (!marker) continue;
    const post = observation.posts.get(owner.postId);
    const conflict =
      !proof &&
      owner.operationId === marker.operationId &&
      post &&
      Object.keys(post).length &&
      (post.published?.sourceVersion !== marker.sourceVersion ||
        !owner.ownedSlugs.includes(post.published?.metadata?.slug) ||
        visible(post));
    const operation = postWithdrawalOperation(observation.queues.get(marker.operationId));
    if (conflict || !matchesRetainedWithdrawal(owner, marker, operation, "postId", "ownedSlugs")) {
      complete = false;
      continue;
    }
    retain({
      postId: owner.postId,
      operationId: marker.operationId,
      revision: marker.revision,
      sourceVersion: marker.sourceVersion,
      ownedSlugs: marker.ownedSlugs,
      verifiedAt,
    });
  }
  const value = {
    schemaVersion: 1,
    workerName,
    contextRevision: observation.contextRevision,
    withdrawalRevision: complete ? observedWithdrawal : priorWithdrawal,
    withdrawals: [...entries.values()],
  };
  return {
    manifest: JSON.parse(encodeWithdrawalManifest(value, workerName)),
    proven: complete && staticProven,
  };
}

/** This is the cloud publisher's only mutable R2 object. Conditional writes
 * resume from a fresh observation; an older catalog never overwrites a new one. */
export async function publishWithdrawalCatalog(
  options: { store: CatalogStore | undefined; target: PublicationTarget; account: string; commitSha: string },
  observe?: () => Promise<CatalogObservation>,
): Promise<void> {
  return publishWithdrawalCatalogObject({
    store: options.store,
    key: withdrawalManifestKey(options.target.workerName),
    read: (object, signal) => readWithdrawalObject(object, options.target.workerName, signal),
    observe: (signal, provenRevision) =>
      observe ? observe() : observeWithdrawalCatalog({ ...options, signal, provenRevision }),
    merge: (previous, observed) => mergeProvenWithdrawalCatalog(previous, observed, options.target.workerName),
    encode: (value) => encodeWithdrawalManifest(value, options.target.workerName),
  });
}

/** Page and Post manifests use the same ETag-before-observation and bounded CAS protocol. */
export async function publishWithdrawalCatalogObject<Manifest>(options: {
  store: CatalogStore | undefined;
  key: string;
  read(object: WithdrawalObject, signal: AbortSignal): Promise<Manifest>;
  /** Null when the stored catalog already covers the current public context. */
  observe(signal: AbortSignal, provenRevision: number | undefined): Promise<CatalogObservation | null>;
  merge(previous: Manifest | null, observation: CatalogObservation): Promise<{ manifest: Manifest; proven: boolean }>;
  encode(value: Manifest): string;
}): Promise<void> {
  if (!options.store) refuse();
  const store = options.store;
  const key = options.key;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WITHDRAWAL_PUBLISH_TIMEOUT_MS);
  const signal = controller.signal;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { current, previous } = await bounded(async () => {
        const current = await store.get(key);
        if (current && (typeof current.etag !== "string" || !current.etag || current.etag.length > 128)) {
          await current.body.cancel();
          refuse();
        }
        return { current, previous: current ? await options.read(current, signal) : null };
      }, signal);
      // The revision whose owners were all proven. An object without it is read in full.
      const stored = current?.customMetadata?.[PROVEN_CONTEXT];
      const provenRevision = /^[1-9]\d{0,15}$/.test(stored ?? "") ? Number(stored) : undefined;
      const observation = await bounded(() => options.observe(signal, provenRevision), signal);
      if (!observation) return;
      const { manifest, proven } = await options.merge(previous, observation);
      const text = options.encode(manifest);
      const metadata: Record<string, string> = proven ? { [PROVEN_CONTEXT]: String(observation.contextRevision) } : {};
      if (previous && text === options.encode(previous) && stored === metadata[PROVEN_CONTEXT]) return;
      const written = await bounded(
        () =>
          store.put(key, text, {
            onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
            httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
            customMetadata: metadata,
          }),
        signal,
      );
      if (written) return;
    }
    refuse();
  } finally {
    clearTimeout(timer);
  }
}
