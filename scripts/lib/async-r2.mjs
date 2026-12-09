// Tests reach R2 only through dispatchFetch to this worker. Miniflare's
// getR2Bucket proxy reads every property of a returned object with a
// synchronous call (SynchronousFetcher), and one lost reply there shifts every
// later reply in the Vitest worker (#573, #921). The worker is the Miniflare
// entry: requests for any other host go on unchanged to the test's own worker.
export const ASYNC_R2_WORKER = "async-r2";
const ORIGIN = "https://async-r2.invalid";

const source = `const hex = buffer => buffer ? [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, "0")).join("") : undefined;
function describe(object) {
  return { key: object.key, size: object.size, version: object.version, etag: object.etag, httpEtag: object.httpEtag,
    uploaded: object.uploaded.toISOString(), customMetadata: object.customMetadata, httpMetadata: object.httpMetadata,
    checksums: { sha256: hex(object.checksums?.sha256) } };
}
const meta = object => encodeURIComponent(JSON.stringify(describe(object)));
async function handle(request, bindings) {
  const url = new URL(request.url);
  if (url.host !== "async-r2.invalid") return bindings.ASYNC_R2_NEXT ? bindings.ASYNC_R2_NEXT.fetch(request) : new Response(null, { status: 404 });
  const binding = url.searchParams.get("binding") ?? "", bucket = binding === "ASYNC_R2_NEXT" ? undefined : bindings[binding];
  if (!bucket) return new Response("Unknown R2 binding", { status: 400, headers: { "x-async-r2-error": "1" } });
  const key = url.searchParams.get("key"), options = url.searchParams.get("options");
  const parsed = options ? JSON.parse(options) : undefined;
  if (url.pathname === "/list") {
    const listed = await bucket.list(parsed);
    return Response.json({ ...listed, objects: listed.objects.map(describe) });
  }
  if (url.pathname === "/delete") { await bucket.delete(await request.json()); return new Response(null, { status: 204 }); }
  if (url.pathname !== "/object" || key === null) return new Response(null, { status: 400 });
  if (request.method === "PUT") {
    const object = await bucket.put(key, await request.arrayBuffer(), parsed);
    return object ? Response.json(describe(object)) : new Response(null, { status: 412 });
  }
  if (request.method === "HEAD") {
    const object = await bucket.head(key);
    return new Response(null, { status: object ? 204 : 404, headers: object ? { "x-async-r2-object": meta(object) } : {} });
  }
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const object = await bucket.get(key);
  if (!object) return new Response(null, { status: 404 });
  return new Response(object.body, { headers: { "x-async-r2-object": meta(object) } });
}
export default { async fetch(request, bindings) {
  if (new URL(request.url).host !== "async-r2.invalid") return handle(request, bindings);
  try { return await handle(request, bindings); }
  catch (error) { return new Response(String(error?.message ?? error), { status: 500, headers: { "x-async-r2-error": "1" } }); }
} };`;

/** The first entry of a Miniflare's workers. `buckets` maps each binding name
 * to its R2 bucket name, the same names the test's other workers bind. `forward`
 * is a service binding to the test's own worker, which receives every other
 * dispatchFetch. The caller writes it in its own Miniflare's form: the root
 * install takes `workerName`, the publisher and public-post-runtime installs
 * take `worker`, and each rejects the other. */
/** @param {Record<string, string>} buckets @param {Record<string, unknown>} [forward] */
export function asyncR2Worker(buckets, forward) {
  const bindings = Object.fromEntries(
    Object.entries(buckets).map(([binding, name]) => [binding, { type: "r2", name }]),
  );
  if (forward) bindings.ASYNC_R2_NEXT = forward;
  return {
    config: {
      name: ASYNC_R2_WORKER,
      type: "worker",
      compatibilityDate: "2026-07-09",
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: source } } },
      env: bindings,
    },
  };
}

function object(described) {
  const sha256 = described.checksums.sha256;
  return {
    ...described,
    uploaded: new Date(described.uploaded),
    checksums: {
      sha256: sha256 ? Uint8Array.from(sha256.match(/../g), (byte) => parseInt(byte, 16)).buffer : undefined,
    },
  };
}
async function failed(response, operation) {
  const text = await response.text();
  throw new Error(response.headers.get("x-async-r2-error") ? text : `R2 ${operation} failed (${response.status})`);
}
function bytesOf(value) {
  return typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
}

/** An R2 bucket whose every call is an async dispatchFetch to asyncR2Worker. */
export function asyncR2Bucket(runtime, binding) {
  const url = (path, params = {}) => {
    const search = new URLSearchParams({ binding });
    for (const [name, value] of Object.entries(params)) if (value !== undefined) search.set(name, value);
    return `${ORIGIN}${path}?${search}`;
  };
  const read = (response) => object(JSON.parse(decodeURIComponent(response.headers.get("x-async-r2-object"))));
  const store = {
    async get(key, options) {
      if (options !== undefined) throw new Error("R2 GET options are unsupported");
      const response = await runtime.dispatchFetch(url("/object", { key }));
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok || !response.body) return failed(response, "GET");
      return {
        ...read(response),
        body: response.body,
        get bodyUsed() {
          return response.bodyUsed;
        },
        arrayBuffer: () => response.arrayBuffer(),
        text: () => response.text(),
        json: () => response.json(),
        blob: () => response.blob(),
      };
    },
    async head(key) {
      const response = await runtime.dispatchFetch(url("/object", { key }), { method: "HEAD" });
      if (response.status === 404) return null;
      return response.ok ? read(response) : failed(response, "HEAD");
    },
    async put(key, value, options) {
      const response = await runtime.dispatchFetch(
        url("/object", { key, options: options && JSON.stringify(options) }),
        { method: "PUT", body: bytesOf(value) },
      );
      if (response.status === 412) return null;
      return response.ok ? object(await response.json()) : failed(response, "PUT");
    },
    async list(options) {
      const response = await runtime.dispatchFetch(url("/list", { options: options && JSON.stringify(options) }));
      if (!response.ok) return failed(response, "LIST");
      const listed = await response.json();
      return { ...listed, objects: listed.objects.map(object) };
    },
    async delete(keys) {
      const response = await runtime.dispatchFetch(url("/delete"), { method: "POST", body: JSON.stringify(keys) });
      if (!response.ok) await failed(response, "DELETE");
    },
  };
  return store;
}
