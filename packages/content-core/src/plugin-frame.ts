/**
 * Boardwalk's side of the message channel to a sealed plugin screen (docs/cms/plugins.md, "Sealed staff
 * screens"). The screen's own document makes the channel and sends one end with `boardwalk:ready`. The
 * other end lives only in that document, so a page that replaces it in the same frame holds nothing:
 * whatever Boardwalk answers goes to a channel that ended with the document that opened it.
 *
 * Plugin authors run this file in their own CI through scripts/check-plugin-screen.mjs, so it imports
 * nothing and uses only syntax that Node can strip.
 */
export const PLUGIN_HOST_API = "2026-12";
const MAX_OPEN_CALLS = 8;

export type PluginCallErrorCode = "forbidden" | "not-found" | "conflict" | "invalid" | "rate-limited" | "unavailable";
export class PluginCallError extends Error {
  readonly code: PluginCallErrorCode;
  constructor(code: PluginCallErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
export type PluginCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;
export type PluginEvent = { event: "theme"; theme: string } | { event: "dataset-changed"; key: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why Boardwalk ignores a `ready` message, in words for the plugin's author, or null when it is right. */
function readyProblem(data: Record<string, unknown>, ports: number, nonce: string): string | null {
  if (data.hostApi !== PLUGIN_HOST_API) return `Set hostApi to "${PLUGIN_HOST_API}".`;
  if (ports !== 1)
    return `It came with ${ports} message ports. Make a MessageChannel in the screen and send one of its ports: postMessage(message, "*", [port2]). Boardwalk does not send a port back.`;
  if (data.nonce !== nonce) return "Send the nonce from the page's boardwalk-nonce meta tag.";
  return null;
}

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
  let warned = false;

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
    if (!isRecord(data) || data.type !== "boardwalk:ready") return;
    const problem = readyProblem(data, event.ports.length, input.nonce);
    if (problem) {
      // For the plugin's author. One line for each frame, so a screen cannot fill the console.
      if (!warned) console.error(`Boardwalk ignored this plugin screen's "boardwalk:ready" message. ${problem}`);
      warned = true;
      return;
    }
    // One nonce opens one port: `port` stays set until the frame closes.
    port = event.ports[0];
    port.onmessage = (message: MessageEvent<unknown>) => void answer(message.data);
    input.onConnected?.();
  };
  window.addEventListener("message", receive);
  input.frame.addEventListener("load", loaded);
  return { send: (event) => port?.postMessage(event), close };
}
