// Counts the documents that Firestore bills as reads, by function and by collection.
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";

const FIRESTORE_REST = "https://firestore.googleapis.com/v1/";
const reader = new AsyncLocalStorage();
let counts = new Map();

/** "projects/p/databases/(default)/documents/system/publicDeployment/noBuildPostOwners/a" -> "noBuildPostOwners". */
function collectionOf(name) {
  const parts = name.split("/documents/")[1].split("/");
  return parts.length % 2 ? parts.at(-1) : parts.at(-2);
}
function add(name, collection) {
  if (!name) return;
  const row = counts.get(name) ?? {};
  row[collection] = (row[collection] ?? 0) + 1;
  counts.set(name, row);
}

/** One read of the record at `path`, for a listener that a test delivers itself. */
export const countRead = (name, path) => add(name, collectionOf(`/documents/${path}`));

/** A found or missing record is one read. A query that finds nothing is one read. */
function counter(name, method, body) {
  let documents = 0;
  return {
    answer(value) {
      const document =
        value.found?.name ??
        value.missing ??
        value.document?.name ??
        value.documentChange?.document?.name ??
        value.documentDelete?.document;
      if (!document) return;
      documents += 1;
      add(name, collectionOf(document));
    },
    end() {
      if (method === "batchGetDocuments" || method === "listen" || documents) return;
      documents = 1;
      const query = body.structuredQuery ?? body.structuredAggregationQuery?.structuredQuery;
      add(name, query?.from?.[0]?.collectionId ?? "unknown");
    },
  };
}

let commitHook = null;
const COUNTED = new Set(["batchGetDocuments", "runQuery", "runAggregationQuery", "listen"]);
function patch(Firestore) {
  if (Firestore.prototype.readsCounted) return;
  Firestore.prototype.readsCounted = true;
  const { requestStream, request } = Firestore.prototype;
  Firestore.prototype.requestStream = async function (method, bidirectional, body, tag) {
    const name = reader.getStore();
    const stream = await requestStream.call(this, method, bidirectional, body, tag);
    if (!name || !COUNTED.has(method)) return stream;
    const count = counter(name, method, body);
    const { emit } = stream;
    stream.emit = function (event, ...values) {
      if (event === "data") count.answer(values[0]);
      if (event === "end") count.end();
      return emit.call(this, event, ...values);
    };
    return stream;
  };
  Firestore.prototype.request = function (method, body, ...rest) {
    const send = () => request.call(this, method, body, ...rest);
    if (method !== "commit" || !body.writes?.length || !commitHook) return send();
    const names = body.writes.map((write) => write.update?.name ?? write.delete ?? write.transform?.document);
    return commitHook(
      this,
      [...new Set(names)].map((path) => path.split("/documents/")[1]),
      send,
    );
  };
}
// Functions and the publisher container each load their own copy of the client.
for (const root of ["functions", "site"]) {
  const require = createRequire(new URL(`../../${root}/package.json`, import.meta.url));
  patch(createRequire(require.resolve("firebase-admin/firestore"))("@google-cloud/firestore").Firestore);
}

// In production each function has its own instances, so one function never uses a read that another one kept.
const revisionCache = createRequire(import.meta.url)("../../functions/lib/public-revision-cache.js");
const { readForPublicRevision } = revisionCache;
revisionCache.readForPublicRevision = (transaction, name, read) =>
  readForPublicRevision(transaction, `${reader.getStore()}:${name}`, read);

/** Runs `work` with each read counted under `name`. An inner name wins. */
export const readsAs = (name, work) => reader.run(name, work);
export const uncounted = (work) => reader.run(null, work);
/** `hook(firestore, paths, commit)` wraps each commit. */
export const onCommits = (hook) => {
  commitHook = hook;
};

const sorted = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));
export function takeCounts() {
  const taken = counts;
  counts = new Map();
  return sorted([...taken].map(([name, row]) => [name, sorted(Object.entries(row))]));
}
export const total = (rows) =>
  Object.values(rows)
    .flatMap((row) => Object.values(row))
    .reduce((sum, value) => sum + value, 0);

/** Sends the publisher Worker's REST reads to the emulator project and counts them. Local requests pass. */
export function countedRest(projectId, send = fetch) {
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).hostname === "127.0.0.1") return send(input, init);
    if (url === "https://oauth2.googleapis.com/token")
      return Response.json({ access_token: "owner", token_type: "Bearer", expires_in: 3600 });
    if (!url.startsWith(FIRESTORE_REST)) throw new Error(`Unexpected request to ${new URL(url).host}`);
    const name = reader.getStore();
    const real = /projects\/([^/]+)\//.exec(url)[1];
    const local = (text) => text.replaceAll(`projects/${real}/`, `projects/${projectId}/`);
    const response = await send(
      local(url).replace(FIRESTORE_REST, `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/`),
      {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: "Bearer owner" },
        ...(typeof init?.body === "string" ? { body: local(init.body) } : {}),
      },
    );
    const text = await response.text();
    const method = /:(\w+)$/.exec(new URL(url).pathname)?.[1];
    if (response.ok && (method === "batchGet" || method === "runQuery")) {
      const count = counter(name, method === "batchGet" ? "batchGetDocuments" : method, JSON.parse(init.body));
      for (const answer of JSON.parse(text)) count.answer(answer);
      count.end();
    } else if (!method && (init?.method ?? "GET") === "GET") {
      add(name, collectionOf(url.split("?")[0]));
    }
    return new Response(text.replaceAll(`projects/${projectId}/`, `projects/${real}/`), { status: response.status });
  };
}
