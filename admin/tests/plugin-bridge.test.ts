import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../src/lib/functions";
import { pluginCalls, pluginNonce, type PluginStaffRights } from "../src/lib/plugin-bridge";
import { connectPluginFrame } from "../../packages/content-core/src/plugin-frame";
import type { PluginPermission } from "../../packages/content-core/src/plugins";
import type { PluginScreenHost } from "../src/lib/plugins";

const DIGEST = "a".repeat(64);
const ALL_RIGHTS = { readDatasets: true, editDatasets: true, approveDatasets: true };

function host(permissions: PluginPermission[] = ["datasets:read", "datasets:draft", "datasets:connect", "screens"]): PluginScreenHost {
  return {
    id: "prices", name: "Prices", version: "1.0.0", hostApi: "2026-12", digest: DIGEST, permissions,
    screens: [{ id: "editor", title: "Editor", entry: "editor.html" }],
    datasets: [
      { key: "prices", title: "Prices", datasetId: "nj-prices" },
      { key: "outages", title: "Outages", datasetId: null },
    ],
  } as PluginScreenHost;
}

function calls(options: { plugin?: PluginScreenHost; rights?: Partial<PluginStaffRights>; digest?: string } = {}) {
  const plugin = options.plugin ?? host();
  const dataset = { id: "nj-prices", title: "Prices", state: "approved", version: 3, archived: false, approvedReleaseId: "r1",
    updatedAt: "2026-12-18T14:00:00Z", ownerId: "staff-one", updatedBy: "staff-two", draft: { secret: "draft" } };
  const datasets = {
    get: vi.fn(async () => ({ dataset })),
    release: vi.fn(async () => ({ release: { rows: 1 } })),
    save: vi.fn(async () => ({ dataset: { ...dataset, state: "draft", version: 4 } })),
    transition: vi.fn(async () => ({ dataset: { ...dataset, state: "review", version: 5 } })),
  };
  const plugins = {
    screens: vi.fn(async () => [{ ...plugin, digest: options.digest ?? DIGEST }]),
    status: vi.fn(async () => ({ connections: [{ datasetKey: "prices", paused: false, lastGoodAt: null, pendingCommit: "c1",
      configRevision: 2, authorizedConfigRevision: 1, lastHoldReason: "Held", updatedBy: "staff-two" }] })),
  };
  const ui = { theme: "light", openDraft: vi.fn(() => true), openConnection: vi.fn(), resize: vi.fn(), notify: vi.fn(), navigate: vi.fn() };
  const readPublic = vi.fn(async (path: string): Promise<unknown> => path.endsWith("/content.json") ? { pages: [{ page: 1 }] } : { items: [
    { id: "post:1", type: "post", url: "https://njpbs.org/posts/1/", title: "Story", summary: "Summary", publishedAt: "2026-12-01T12:00:00Z",
      modifiedAt: "2026-12-01T12:00:00Z", categories: ["Politics"], tags: [], sourceVersion: 4, contentHtml: "<p>Body</p>" }] });
  const call = pluginCalls({ plugin, rights: { ...ALL_RIGHTS, ...options.rights }, ui,
    datasets: datasets as never, plugins: plugins as never, readPublic });
  return { call, datasets, plugins, ui, dataset, readPublic };
}
const code = (promise: Promise<unknown>) => promise.then(() => "answered", (error: { code: string }) => error.code);

describe("plugin calls", () => {
  it("needs both the plugin's permission and the person's right for each call", async () => {
    const readOnly = calls({ rights: { editDatasets: false, approveDatasets: false } });
    expect(await readOnly.call("context.get", {})).toEqual({ pluginId: "prices", version: "1.0.0", hostApi: "2026-12", theme: "light",
      allowed: ["context.get", "datasets.list", "datasets.get", "ui.openDraft", "ui.resize", "ui.notify"] });
    for (const name of ["datasets.saveDraft", "datasets.requestReview", "connection.get", "ui.openApproval", "ui.openConnection"]) {
      expect(await code(readOnly.call(name, { key: "prices", baseVersion: 3 }))).toBe("forbidden");
    }
    const ungranted = calls({ plugin: host(["screens"]) });
    expect(await ungranted.call("context.get", {})).toMatchObject({ allowed: ["context.get", "ui.resize", "ui.notify"] });
    expect(await code(ungranted.call("datasets.get", { key: "prices" }))).toBe("forbidden");
    expect(ungranted.datasets.get).not.toHaveBeenCalled();
  });

  it("returns named fields only, never a draft, an owner or a staff name", async () => {
    const { call } = calls();
    expect(await call("datasets.get", { key: "prices" })).toEqual({ data: { rows: 1 }, state: "approved", version: 3 });
    expect(await call("datasets.list", {})).toEqual([
      { key: "prices", title: "Prices", state: "approved", version: 3, updatedAt: "2026-12-18T14:00:00Z" },
      { key: "outages", title: "Outages", state: "none", version: null, updatedAt: null },
    ]);
    expect(await call("connection.get", { key: "prices" })).toEqual({ paused: false, lastGoodAt: null, pendingApproval: true, holdReason: "Held" });
  });

  it("lists public content only with content:read, thirty times a minute", async () => {
    const without = calls();
    expect(await code(without.call("content.list", {}))).toBe("forbidden");
    expect(without.readPublic).not.toHaveBeenCalled();
    const { call, readPublic } = calls({ plugin: host(["content:read", "screens"]) });
    expect(await call("context.get", {})).toMatchObject({ allowed: ["context.get", "content.list", "ui.resize", "ui.notify"] });
    expect(await call("content.list", { type: "post", category: "Politics", limit: 5 })).toEqual({ items: [{ id: "post:1", type: "post",
      url: "https://njpbs.org/posts/1/", title: "Story", summary: "Summary", publishedAt: "2026-12-01T12:00:00Z",
      modifiedAt: "2026-12-01T12:00:00Z", categories: ["Politics"], tags: [] }] });
    expect(readPublic.mock.calls).toEqual([["/api/v1/content.json"], ["/api/v1/content/1.json"]]);
    expect(await code(call("content.list", { limit: 21 }))).toBe("invalid");
    readPublic.mockRejectedValueOnce(new Error("offline"));
    expect(await code(call("content.list", {}))).toBe("unavailable");
    for (let count = 0; count < 28; count += 1) await call("content.list", {});
    // A second screen of the same plugin shares the count.
    expect(await code(calls({ plugin: host(["content:read", "screens"]) }).call("content.list", {}))).toBe("rate-limited");
  });

  it("saves and sends for review with the version the screen read", async () => {
    const { call, datasets } = calls();
    expect(await call("datasets.saveDraft", { key: "prices", baseVersion: 3, data: { rows: 2 } })).toEqual({ state: "draft", version: 4 });
    expect(datasets.save).toHaveBeenCalledWith(expect.objectContaining({ id: "nj-prices", baseVersion: 3, title: "Prices", release: { rows: 2 } }));
    expect(await call("datasets.requestReview", { key: "prices", baseVersion: 4 })).toEqual({ state: "review", version: 5 });
    expect(datasets.transition).toHaveBeenCalledWith(expect.objectContaining({ action: "review", id: "nj-prices", baseVersion: 4 }));
  });

  it("writes nothing after the plugin changes, is turned off or gets another dataset", async () => {
    const changed = calls({ digest: "b".repeat(64) });
    expect(await code(changed.call("datasets.saveDraft", { key: "prices", baseVersion: 3, data: {} }))).toBe("unavailable");
    expect(await code(changed.call("datasets.requestReview", { key: "prices", baseVersion: 3 }))).toBe("unavailable");
    const off = calls();
    off.plugins.screens.mockResolvedValue([]);
    expect(await code(off.call("datasets.saveDraft", { key: "prices", baseVersion: 3, data: {} }))).toBe("unavailable");
    const moved = calls();
    moved.plugins.screens.mockResolvedValue([{ ...host(), datasets: [{ key: "prices", title: "Prices", datasetId: "nj-prices-2" }] }]);
    expect(await code(moved.call("datasets.saveDraft", { key: "prices", baseVersion: 3, data: {} }))).toBe("unavailable");
    expect(await code(moved.call("datasets.requestReview", { key: "prices", baseVersion: 3 }))).toBe("unavailable");
    for (const { datasets } of [changed, off, moved]) {
      expect(datasets.save).not.toHaveBeenCalled();
      expect(datasets.transition).not.toHaveBeenCalled();
    }
  });

  it("does not replace a dataset that is already open", async () => {
    const { call, ui } = calls();
    expect(await call("ui.openDraft", { key: "prices" })).toEqual({});
    ui.openDraft.mockReturnValue(false);
    expect(await code(call("ui.openDraft", { key: "prices" }))).toBe("conflict");
    expect(await code(call("ui.openApproval", { key: "prices" }))).toBe("conflict");
  });

  it("refuses bad input and datasets the plugin does not have", async () => {
    const { call, dataset, ui } = calls();
    expect(await code(call("datasets.get", { key: "budget" }))).toBe("not-found");
    expect(await code(call("datasets.get", { key: "outages" }))).toBe("not-found");
    expect(await code(call("datasets.get", { key: "prices", id: "other" }))).toBe("invalid");
    expect(await code(call("datasets.saveDraft", { key: "prices", baseVersion: 0, data: {} }))).toBe("invalid");
    expect(await code(call("datasets.saveDraft", { key: "prices", baseVersion: 3, data: [] }))).toBe("invalid");
    expect(await code(call("toString", {}))).toBe("invalid");
    expect(await code(call("ui.resize", { height: Number.NaN }))).toBe("invalid");
    expect(await code(call("ui.notify", { kind: "success", text: " " }))).toBe("invalid");
    await call("ui.resize", { height: 1e9 });
    expect(ui.resize).toHaveBeenCalledWith(6000);
    dataset.archived = true;
    expect(await code(call("datasets.get", { key: "prices" }))).toBe("not-found");
  });

  it("answers server failures with a fixed code and hides the server's text", async () => {
    const { call, datasets } = calls();
    for (const [status, expected] of [[400, "invalid"], [403, "forbidden"], [404, "not-found"], [409, "conflict"], [429, "rate-limited"], [500, "unavailable"]] as const) {
      datasets.save.mockRejectedValueOnce(new HttpError(status, "server detail"));
      const error = await call("datasets.saveDraft", { key: "prices", baseVersion: 3, data: {} }).catch((reason: Error & { code: string }) => reason);
      expect(error).toMatchObject({ code: expected });
      if (status !== 400) expect((error as Error).message).not.toContain("server detail");
    }
  });
});

describe("the frame connection", () => {
  afterEach(() => document.body.replaceChildren());

  it("answers at most eight open calls and stops at the second load", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const nonce = pluginNonce();
    expect(nonce).toMatch(/^[a-f0-9]{48}$/);
    let finish = () => {};
    const held = new Promise<void>((resolve) => { finish = resolve; });
    const onClosed = vi.fn();
    const call = vi.fn(async () => { await held; return "done"; });
    connectPluginFrame({ frame, nonce, call, onClosed });
    const { port1, port2 } = new MessageChannel();
    const replies: Array<{ id: string; ok: boolean; error?: { code: string } }> = [];
    port1.onmessage = ({ data }) => replies.push(data);
    window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, ports: [port2],
      data: { type: "boardwalk:ready", hostApi: "2026-12", nonce } }));
    for (let id = 1; id <= 9; id += 1) port1.postMessage({ id: String(id), method: "context.get" });
    await vi.waitFor(() => expect(replies).toEqual([{ id: "9", ok: false, error: { code: "rate-limited", message: expect.any(String) } }]));
    frame.dispatchEvent(new Event("load"));
    expect(onClosed).not.toHaveBeenCalled();
    frame.dispatchEvent(new Event("load"));
    expect(onClosed).toHaveBeenCalledOnce();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(replies).toHaveLength(1);
    expect(call).toHaveBeenCalledTimes(8);
    port1.close();
  });
});
