/**
 * Boardwalk's side of a sealed plugin screen (docs/cms/plugins.md, "Sealed staff screens").
 *
 * The screen's own document makes the message channel and sends one end with `boardwalk:ready`. The
 * other end lives only in that document, so a page that replaces it in the same frame holds nothing:
 * whatever Boardwalk answers goes to a channel that ended with the document that opened it.
 */
import type { DatasetApi } from "./datasets";
import { HttpError } from "./functions";
import type { PluginApi, PluginScreenHost } from "./plugins";
import type { DatasetRelease } from "../../../packages/content-core/src/datasets";
import {
  createContentReadBudget,
  pluginContentList,
  type PublicContentReader,
} from "../../../packages/content-core/src/plugin-content";

export const PLUGIN_HOST_API = "2026-12";
const MAX_OPEN_CALLS = 8;
// One count per plugin for the whole tab, so opening a screen again does not reset it.
const contentReads = createContentReadBudget();

export type PluginCallErrorCode = "forbidden" | "not-found" | "conflict" | "invalid" | "rate-limited" | "unavailable";
export class PluginCallError extends Error {
  constructor(
    readonly code: PluginCallErrorCode,
    message: string,
  ) {
    super(message);
  }
}
export type PluginCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;
export type PluginEvent = { event: "theme"; theme: string } | { event: "dataset-changed"; key: string };

/** A fresh nonce for one frame load, in the form the file address accepts. */
export function pluginNonce(): string {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Waits for one valid `ready` from `frame` and answers calls on the port that came with it. A second
 * `load` means the frame navigated or reloaded: the port closes for good and `onClosed` runs. A page
 * that replaces the screen before its first `load` stays on view, but it has no port.
 */
export function connectPluginFrame(input: {
  frame: HTMLIFrameElement;
  nonce: string;
  call: PluginCall;
  onClosed: () => void;
  onConnected?: () => void;
}): { send(event: PluginEvent): void; close(): void } {
  let port: MessagePort | null = null;
  let loads = 0;
  let closed = false;
  let openCalls = 0;

  const close = () => {
    closed = true;
    port?.close();
    port = null;
    window.removeEventListener("message", receive);
    input.frame.removeEventListener("load", loaded);
  };
  const loaded = () => {
    loads += 1;
    if (loads < 2) return;
    close();
    input.onClosed();
  };
  const answer = async (data: unknown) => {
    if (!isRecord(data) || typeof data.id !== "string" || data.id.length > 100 || typeof data.method !== "string")
      return;
    const { id, method, params = {} } = data;
    const refuse = (code: PluginCallErrorCode, message: string) =>
      port?.postMessage({ id, ok: false, error: { code, message } });
    if (!isRecord(params)) return refuse("invalid", "Send params as an object.");
    if (openCalls >= MAX_OPEN_CALLS) return refuse("rate-limited", "Wait for earlier calls to finish.");
    openCalls += 1;
    try {
      const result = await input.call(method, params);
      port?.postMessage({ id, ok: true, result });
    } catch (error) {
      if (error instanceof PluginCallError) refuse(error.code, error.message);
      else refuse("unavailable", "Boardwalk could not finish this call. Try again.");
    } finally {
      openCalls -= 1;
    }
  };
  const receive = (event: MessageEvent<unknown>) => {
    if (closed || port || loads > 1 || event.source !== input.frame.contentWindow) return;
    const { data } = event;
    if (!isRecord(data) || data.type !== "boardwalk:ready" || data.nonce !== input.nonce) return;
    if (data.hostApi !== PLUGIN_HOST_API || event.ports.length !== 1) return;
    // One nonce opens one port: `port` stays set until the frame closes.
    port = event.ports[0];
    port.onmessage = (message: MessageEvent<unknown>) => void answer(message.data);
    input.onConnected?.();
  };
  window.addEventListener("message", receive);
  input.frame.addEventListener("load", loaded);
  return { send: (event) => port?.postMessage(event), close };
}

export interface PluginScreenUi {
  theme: string;
  /** False when a dataset is already open: a second one must not replace a person's unsaved work. */
  openDraft(datasetId: string, key: string): boolean;
  openConnection(key: string): void;
  resize(height: number): void;
  notify(kind: "info" | "success" | "error", text: string): void;
  navigate(screenId: string): void;
}

/** What the signed-in person may do; the server checks every one of these again. */
export interface PluginStaffRights {
  readDatasets: boolean;
  editDatasets: boolean;
  approveDatasets: boolean;
}

function fromHttp(error: unknown): PluginCallError {
  if (error instanceof PluginCallError) return error;
  const status = error instanceof HttpError ? error.status : 0;
  if (status === 400 || status === 413) return new PluginCallError("invalid", (error as HttpError).message);
  if (status === 403) return new PluginCallError("forbidden", "This account cannot do that.");
  if (status === 404) return new PluginCallError("not-found", "This dataset is not available.");
  if (status === 409) return new PluginCallError("conflict", "The data changed. Read it again before saving.");
  if (status === 429) return new PluginCallError("rate-limited", "Too many requests. Wait a moment.");
  return new PluginCallError("unavailable", "Boardwalk could not finish this call. Try again.");
}

type CallTable = Record<string, { allowed: boolean; run: (params: Record<string, unknown>) => Promise<unknown> }>;

function only(params: Record<string, unknown>, ...names: string[]) {
  const extra = Object.keys(params).find((name) => !names.includes(name));
  if (extra) throw new PluginCallError("invalid", `Unknown param ${extra.slice(0, 60)}.`);
}

/** The calls about the frame itself. Every screen may make them. */
function frameCalls(ui: PluginScreenUi): CallTable {
  return {
    "ui.resize": {
      allowed: true,
      run: async (params) => {
        only(params, "height");
        if (typeof params.height !== "number" || !Number.isFinite(params.height))
          throw new PluginCallError("invalid", "height must be a number of pixels.");
        ui.resize(Math.min(6000, Math.max(240, Math.round(params.height))));
        return {};
      },
    },
    "ui.notify": {
      allowed: true,
      run: async (params) => {
        only(params, "kind", "text");
        const { kind, text } = params;
        if (kind !== "info" && kind !== "success" && kind !== "error")
          throw new PluginCallError("invalid", "kind must be info, success or error.");
        if (typeof text !== "string" || !text.trim() || text.length > 300)
          throw new PluginCallError("invalid", "text must be 1 to 300 characters.");
        ui.notify(kind, text.trim());
        return {};
      },
    },
  };
}

/**
 * Answers the calls of host API 2026-12. A call needs the plugin's permission here and the staff
 * member's own right on the server. Replies are built field by field, so no draft, owner or staff name
 * from a Boardwalk response can pass through.
 */
export function pluginCalls(input: {
  plugin: PluginScreenHost;
  datasets: Pick<DatasetApi, "get" | "release" | "save" | "transition">;
  plugins: Pick<PluginApi, "screens" | "status">;
  /** Reads one path of the public content API from the public site. */
  readPublic: PublicContentReader;
  rights: PluginStaffRights;
  ui: PluginScreenUi;
}): PluginCall {
  const { plugin, datasets, plugins, readPublic, rights, ui } = input;
  const has = (permission: PluginScreenHost["permissions"][number]) => plugin.permissions.includes(permission);

  const dataset = (key: unknown) => {
    const found = plugin.datasets.find((item) => item.key === key);
    if (!found) throw new PluginCallError("not-found", "This plugin has no dataset with that key.");
    return found;
  };
  const connected = (key: unknown) => {
    const { datasetId, ...rest } = dataset(key);
    if (!datasetId) throw new PluginCallError("not-found", "Staff have not connected this dataset.");
    return { ...rest, datasetId };
  };
  const version = (value: unknown) => {
    if (!Number.isSafeInteger(value) || (value as number) < 1)
      throw new PluginCallError("invalid", "baseVersion must be the version you last read.");
    return value as number;
  };
  const read = async (datasetId: string) => {
    const { dataset: record } = await datasets.get(datasetId);
    if (record.archived) throw new PluginCallError("not-found", "This dataset is archived.");
    return record;
  };
  /** The off switch, a new version and a new connection stop writes from a screen that was already open. */
  const stillActive = async (key: string, datasetId: string) => {
    const current = (await plugins.screens()).find((item) => item.id === plugin.id);
    const bound = current?.datasets.find((item) => item.key === key)?.datasetId;
    if (current?.digest !== plugin.digest || bound !== datasetId)
      throw new PluginCallError("unavailable", "This plugin changed or was turned off. Open the screen again.");
  };

  const openDraft = (name: unknown) => {
    const { datasetId, key } = connected(name);
    if (!ui.openDraft(datasetId, key))
      throw new PluginCallError("conflict", "A dataset is already open. Close it first.");
  };

  const calls: CallTable = {
    "context.get": {
      allowed: true,
      run: async (params) => {
        only(params);
        return {
          pluginId: plugin.id,
          version: plugin.version,
          hostApi: plugin.hostApi,
          theme: ui.theme,
          allowed: Object.keys(calls).filter((name) => calls[name].allowed),
        };
      },
    },
    "datasets.list": {
      allowed: has("datasets:read") && rights.readDatasets,
      run: async (params) => {
        only(params);
        return Promise.all(
          plugin.datasets.map(async ({ key, title, datasetId }) => {
            if (!datasetId) return { key, title, state: "none", version: null, updatedAt: null };
            const record = await read(datasetId);
            return { key, title, state: record.state, version: record.version, updatedAt: record.updatedAt };
          }),
        );
      },
    },
    "datasets.get": {
      allowed: has("datasets:read") && rights.readDatasets,
      run: async (params) => {
        only(params, "key");
        const { datasetId } = connected(params.key);
        const record = await read(datasetId);
        const data = record.approvedReleaseId
          ? (await datasets.release(datasetId, record.approvedReleaseId)).release
          : null;
        return { data, state: record.state, version: record.version };
      },
    },
    "datasets.saveDraft": {
      allowed: has("datasets:draft") && rights.editDatasets,
      run: async (params) => {
        only(params, "key", "baseVersion", "data");
        const { datasetId, key } = connected(params.key);
        const baseVersion = version(params.baseVersion);
        if (!isRecord(params.data)) throw new PluginCallError("invalid", "data must be the dataset release.");
        await stillActive(key, datasetId);
        const { title } = await read(datasetId);
        // The server checks the release, the person's rights and the version, so a repeated save conflicts.
        const saved = await datasets.save({
          id: datasetId,
          baseVersion,
          title,
          release: params.data as unknown as DatasetRelease,
          requestId: crypto.randomUUID(),
        });
        return { state: saved.dataset.state, version: saved.dataset.version };
      },
    },
    "datasets.requestReview": {
      allowed: has("datasets:draft") && rights.editDatasets,
      run: async (params) => {
        only(params, "key", "baseVersion");
        const { datasetId, key } = connected(params.key);
        const baseVersion = version(params.baseVersion);
        await stillActive(key, datasetId);
        const sent = await datasets.transition({
          action: "review",
          id: datasetId,
          baseVersion,
          requestId: crypto.randomUUID(),
        });
        return { state: sent.dataset.state, version: sent.dataset.version };
      },
    },
    "connection.get": {
      allowed: has("datasets:connect") && rights.approveDatasets,
      run: async (params) => {
        only(params, "key");
        const { key } = connected(params.key);
        const connection = (await plugins.status(plugin.id)).connections.find((item) => item.datasetKey === key);
        if (!connection) throw new PluginCallError("not-found", "Staff have not connected this dataset.");
        return {
          paused: connection.paused === true,
          lastGoodAt: connection.lastGoodAt,
          pendingApproval:
            Boolean(connection.pendingCommit) && connection.authorizedConfigRevision !== connection.configRevision,
          holdReason: connection.lastHoldReason,
        };
      },
    },
    "content.list": {
      allowed: has("content:read"),
      run: async (params) => {
        const reply = await pluginContentList({ manifest: plugin, params, read: readPublic, budget: contentReads });
        if (!reply.ok) throw new PluginCallError(reply.error.code, reply.error.message);
        return reply.result;
      },
    },
    "ui.openDraft": {
      allowed: has("datasets:draft") && rights.readDatasets,
      run: async (params) => {
        only(params, "key");
        openDraft(params.key);
        return {};
      },
    },
    "ui.openApproval": {
      allowed: has("datasets:draft") && rights.approveDatasets,
      run: async (params) => {
        only(params, "key");
        openDraft(params.key);
        return {};
      },
    },
    "ui.openConnection": {
      allowed: has("datasets:connect") && rights.approveDatasets,
      run: async (params) => {
        only(params, "key");
        ui.openConnection(dataset(params.key).key);
        return {};
      },
    },
    ...frameCalls(ui),
    "ui.navigate": {
      allowed: plugin.screens.length > 1,
      run: async (params) => {
        only(params, "screen");
        const screen = plugin.screens.find((item) => item.id === params.screen);
        if (!screen) throw new PluginCallError("not-found", "This plugin has no screen with that id.");
        ui.navigate(screen.id);
        return {};
      },
    },
  };

  return async (method, params) => {
    const entry = Object.hasOwn(calls, method) ? calls[method] : undefined;
    if (!entry) throw new PluginCallError("invalid", "Boardwalk has no call with that name.");
    if (!entry.allowed) throw new PluginCallError("forbidden", "This account or plugin cannot make that call.");
    try {
      return await entry.run(params);
    } catch (error) {
      throw fromHttp(error);
    }
  };
}
