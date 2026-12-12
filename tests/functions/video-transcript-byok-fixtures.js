// Shared fixtures for the ElevenLabs transcript endpoint and runner tests.
import credentials from "../../functions/lib/video-transcription-credentials.js";
import renditions from "../../functions/lib/source-media-rendition.js";
export const source = {
  id: "video-library",
  bucket: "originals",
  prefix: "",
  writable: true,
  access: "active_staff",
};
export const request = {
  sourceId: "video-library",
  assetId: "asset",
  provider: "elevenlabs",
  credentialScope: "organization",
  credentialRevision: 1,
  languageCode: "en-US",
  maxSpeakers: 10,
};
export const actor = {
  uid: "staff",
  authTime: 100,
  displayName: "Staff",
  principal: { grants: [{ role: "staff" }] },
};
export const settings = {
  enabled: true,
  bucket: "renditions",
  accountId: "123456789012",
};
export const now = Date.parse("2026-09-15T12:00:00Z");
export function asset() {
  const result = {
    id: "asset",
    sourceId: "video-library",
    objectKey: "objects/asset.mxf",
    objectVersionId: "version1",
    sizeBytes: 100,
    lifecycle: "active",
    name: "Video",
    originalName: "video.mxf",
    nameSort: "video",
    updatedAtSort: "2026-09-15T12:00:00Z",
    mimeType: "application/mxf",
    kind: "video",
    version: 1,
    preview: "download_only",
    rightsStatus: "complete",
    tags: [],
  };
  const prefix = `outputs/${renditions.sourceMediaRenditionId(result)}/attempt/`;
  result.rendition = {
    schemaVersion: 1,
    state: "ready",
    sourceObjectKey: result.objectKey,
    sourceObjectVersionId: result.objectVersionId,
    sourceSizeBytes: result.sizeBytes,
    attemptId: "attempt",
    updatedAt: "2026-09-15T12:00:00Z",
    web: {
      objectKey: prefix + "preview.mp4",
      objectVersionId: "web1",
      sizeBytes: 50,
      mimeType: "video/mp4",
      durationSeconds: 60,
    },
    poster: {
      objectKey: prefix + "preview-poster.0000000.jpg",
      objectVersionId: "poster1",
      sizeBytes: 5,
      mimeType: "image/jpeg",
    },
  };
  return result;
}
export function memoryStore() {
  const rows = new Map([["mediaSourceAssets/asset", asset()]]);
  let tail = Promise.resolve();
  let next = 1;
  const ref = (collection, id = `auto${next++}`) => {
    const result = { path: `${collection}/${id}`, id };
    result.get = async () => snap(result);
    return result;
  };
  const snap = (reference) => ({
    id: reference.id,
    ref: reference,
    exists: rows.has(reference.path),
    data: () => structuredClone(rows.get(reference.path)),
  });
  // Orders by each orderBy field in turn, with its direction; startAfter takes the
  // cursor values in the same order. Supports the "==" and "<=" filters the
  // transcript code uses.
  function compareTuple(left, right, order) {
    const index = left.findIndex((value, index) => value !== right[index]);
    if (index === -1) return 0;
    return (left[index] < right[index] ? -1 : 1) * (order[index]?.[1] === "desc" ? -1 : 1);
  }
  const query = (name, filters = [], after = null, count = Infinity, order = []) => ({
    doc: (id) => ref(name, id),
    where: (field, operator, value) =>
      query(name, [...filters, [field, operator, value]], after, count, order),
    orderBy: (field, direction = "asc") => query(name, filters, after, count, [...order, [field, direction]]),
    startAfter: (...values) => query(name, filters, values, count, order),
    limit: (value) => query(name, filters, after, value, order),
    get: async () => {
      const fields = order.length ? order : [["__name__", "asc"]];
      const tuple = ([key, value]) => fields.map(([field]) => field === "__name__" ? key.split("/").at(-1) : value[field]);
      const docs = [...rows]
        .filter(
          ([key, value]) =>
            key.startsWith(name + "/") &&
            filters.every(
              ([field, operator, expected]) =>
                operator === "==" ? value[field] === expected : operator === "<=" && value[field] <= expected,
            ),
        )
        .filter((row) => !after || compareTuple(tuple(row), after, fields) > 0)
        .sort((left, right) => compareTuple(tuple(left), tuple(right), fields))
        .slice(0, count)
        .map(([key]) => snap({ path: key, id: key.split("/").at(-1) }));
      return { docs };
    },
  });
  const firestore = {
    doc: (path) => {
      const [name, id] = path.split("/");
      return ref(name, id);
    },
    collection: (name) => query(name),
    runTransaction: (fn) => {
      const run = tail.then(async () => {
        const writes = [];
        const result = await fn({
          get: async (reference) => reference.path ? snap(reference) : reference.get(),
          create: (reference, value) =>
            writes.push(["create", reference, structuredClone(value)]),
          update: (reference, value) =>
            writes.push(["update", reference, structuredClone(value)]),
          set: (reference, value) =>
            writes.push(["set", reference, structuredClone(value)]),
        });
        for (const [mode, reference, value] of writes) {
          if (mode === "create" && rows.has(reference.path))
            throw Error("already exists");
          rows.set(
            reference.path,
            mode === "create"
              ? value
              : { ...rows.get(reference.path), ...value },
          );
        }
        return result;
      });
      tail = run.catch(() => {});
      return run;
    },
  };
  return { rows, firestore };
}
export function setup(settingsValue = settings) {
  const store = memoryStore();
  store.rows.set("users/staff", { active: true, accessTier: "contributor" });
  store.rows.set("system/staffAccessActivation", { schema: 1, state: "active", cleanScan: true });
  const key = credentials.credentialIdentity(actor, {
    scope: "organization",
    provider: "elevenlabs",
  });
  store.rows.set(`${credentials.CREDENTIAL_COLLECTION}/${key.id}`, {
    ...key,
    revision: 1,
    enabled: true,
    ciphertext: "never-return",
  });
  return { ...store, source, request, actor, settings: settingsValue, now, audit: (x) => x };
}
