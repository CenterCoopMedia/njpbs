// Functions test group: unit
import { afterEach, expect, it, vi } from "vitest";
import proofReads from "../../functions/lib/settings-proof-transaction.js";

const { settingsProofTransaction, recordedReads, currentProofs, readSettingsInputs } = proofReads;
afterEach(() => vi.useRealTimers());
const document = path => ({ path });
const query = key => ({ key, isEqual: other => other.key === key });

it("uses one snapshot for repeated document, query and batch reads", async () => {
  vi.useFakeTimers();
  let requests = 0;
  const network = rows => new Promise(resolve => {
    requests++;
    setTimeout(() => resolve(rows), 100);
  });
  const transaction = settingsProofTransaction({
    get: reference => network({ value: reference.path ?? reference.key }),
    getAll: (...references) => network(references.map(reference => ({ value: reference.path }))),
  });
  const reads = Promise.all([
    transaction.get(document("system/publicDeployment")),
    transaction.getAll(document("cmsPages/home"), document("system/publicDeployment"), document("cmsPages/home")),
    transaction.get(document("cmsPages/home")),
    transaction.get(query("published Posts")), transaction.get(query("published Posts")),
    transaction.get(query("published Pages")),
  ]);
  await vi.advanceTimersByTimeAsync(100);
  expect(await reads).toEqual([
    { value: "system/publicDeployment" },
    [{ value: "cmsPages/home" }, { value: "system/publicDeployment" }, { value: "cmsPages/home" }],
    { value: "cmsPages/home" }, { value: "published Posts" }, { value: "published Posts" }, { value: "published Pages" },
  ]);
  expect(requests).toBe(4);
});

it("keeps a shared query and drops the old replies of single-use queries", async () => {
  const requests = [];
  const transaction = settingsProofTransaction({ get: async reference => { requests.push(reference.key); return { value: reference.key }; } });
  for (let post = 0; post < 100; post++) {
    await transaction.get(query("shared"));
    await transaction.get(query(`post ${post}`));
  }
  expect(requests.filter(key => key === "shared")).toHaveLength(1);
  expect(requests).toHaveLength(101);
  expect(await transaction.get(query("post 0"))).toEqual({ value: "post 0" });
  expect(requests).toHaveLength(102);
});

it("rechecks changed authority in each transaction callback and SDK retry", async () => {
  let revision = 1030;
  // The SDK may reuse its transaction object when it invokes the callback again.
  const native = { get: async () => ({ revision }) };
  const first = settingsProofTransaction(native);
  expect(await first.get(document("public/context"))).toEqual({ revision: 1030 });
  revision = 1031;
  expect(await settingsProofTransaction(native).get(document("public/context"))).toEqual({ revision: 1031 });
});

it("keeps SDK batch options and writes on the native transaction", async () => {
  const native = {
    writes: [],
    async getAll(...args) { return args; },
    update(reference, value) { this.writes.push({ reference, value }); return this; },
  };
  const transaction = settingsProofTransaction(native);
  const reference = document("cmsPublishQueue/accepted");
  const options = { fieldMask: ["revision"] };
  expect(await transaction.getAll(reference, options)).toEqual([reference, options]);
  transaction.update(reference, { verified: true });
  expect(native.writes).toEqual([{ reference, value: { verified: true } }]);
});

it("bounds source reads and retains roster order when responses finish out of order", async () => {
  vi.useFakeTimers();
  let active = 0, maximum = 0;
  const roster = Array.from({ length: 62 }, (_, id) => id);
  const start = Date.now();
  const result = readSettingsInputs(roster, id => new Promise(resolve => {
    maximum = Math.max(maximum, ++active);
    setTimeout(() => { active--; resolve(id); }, id % 2 ? 100 : 200);
  }));
  await vi.advanceTimersByTimeAsync(1_600);
  expect(await result).toEqual(roster);
  expect(maximum).toBe(8);
  expect(Date.now() - start).toBe(1_600);
});

it("waits for the failed source batch and refuses partial coverage", async () => {
  vi.useFakeTimers();
  let active = 0;
  const unavailable = new Error("Source unavailable");
  const result = readSettingsInputs(Array.from({ length: 9 }, (_, id) => id), id => new Promise((resolve, reject) => {
    active++;
    setTimeout(() => { active--; id === 0 ? reject(unavailable) : resolve(id); }, id === 0 ? 10 : 100);
  }));
  const refused = expect(result).rejects.toBe(unavailable);
  await vi.advanceTimersByTimeAsync(100);
  await refused;
  expect(active).toBe(0);
});

it("keeps an earlier proof only while its records and its query results are the same", async () => {
  const at = seconds => ({ seconds, nanoseconds: 0 });
  const stored = new Map([["posts/a", at(1)], ["posts/b", at(1)]]);
  const opening = new Date(Date.now() + 60_000).toISOString();
  const row = path => ({ ref: document(path), exists: stored.has(path), updateTime: stored.get(path),
    get: field => path === "posts/b" && field === "published.publishedAt" ? opening : undefined });
  const roster = { isEqual: other => other === roster, select: () => roster };
  const native = {
    get: async reference => reference === roster ? { docs: [...stored.keys()].map(row) } : row(reference.path),
    getAll: async (...references) => references.filter(({ path }) => path).map(({ path }) => row(path)),
  };
  const prove = async read => {
    const recorded = recordedReads(settingsProofTransaction(native));
    await read(recorded.transaction);
    return { reads: recorded.reads };
  };
  const one = await prove(transaction => transaction.get(document("posts/a")));
  const absent = await prove(transaction => transaction.getAll(document("posts/b"), document("posts/c")));
  const listed = await prove(transaction => transaction.get(roster));
  const unknown = { reads: { ...one.reads, complete: false } };
  expect(await currentProofs(native, [one, absent, listed, unknown])).toEqual([one, absent, listed]);
  // A related Post opens by time alone; its version stays the same.
  vi.useFakeTimers({ now: Date.parse(opening) });
  expect(await currentProofs(native, [one, absent, listed])).toEqual([one]);
  vi.useRealTimers();
  stored.set("posts/c", at(2));
  expect(await currentProofs(native, [one, absent, listed])).toEqual([one]);
  stored.set("posts/a", at(3));
  expect(await currentProofs(native, [one])).toEqual([]);
});
