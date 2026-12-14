// #1490 temporary review build only: production media, no changes. This is the one check that
// keeps the prototype read-only. It runs only when the build sets VITE_PROTOTYPE_READ_ONLY=true,
// and refuses every request that could change production before it leaves the browser:
// Firestore writes, and every CMS Functions call that is not a named read. The controls stay
// visible; a refused action shows a short note.

const READ_ENDPOINTS = new Set([
  "cmsAuthorProfiles",
  "cmsAuthorProfilesPublic",
  "cmsCreateMediaDownload",
  "cmsCreateSourceMediaRead",
  "cmsCreateVideoClipRead",
  "cmsCreateVideoTranscriptRead",
  "cmsSearchMedia",
  "cmsSourceMediaOriginal",
  "cmsPreviewStatus",
]);
const READ_PREFIXES = ["cmsGet", "cmsList"];
/** Multipurpose endpoints carry an action; only these actions read. */
const READ_ACTIONS = new Set(["list", "get", "read", "search", "status", "usage", "options", "load"]);

export const PROTOTYPE_REFUSAL = "Prototype: changes are switched off here. Viewing, playing and searching still work.";

function endpointOf(url: string): string | null {
  const match = /\/(cms[A-Z][A-Za-z]+)(?:[?#]|$)/.exec(url);
  return match ? match[1]! : null;
}

function bodyAction(body: unknown): string | null {
  if (typeof body !== "string") return null;
  try {
    const parsed = JSON.parse(body) as { action?: unknown };
    return typeof parsed.action === "string" ? parsed.action : null;
  } catch {
    return null;
  }
}

/** True when a request may run in the read-only review build. */
export function prototypeAllows(url: string, method: string, body: unknown): boolean {
  const verb = method.toUpperCase();
  const safeVerb = verb === "GET" || verb === "HEAD" || verb === "OPTIONS";
  if (url.includes("firestore.googleapis.com")) {
    // Reads arrive as GET, the Listen channel or a query; everything else writes.
    return safeVerb || /\/Listen\/channel|:runQuery|:runAggregationQuery|:batchGet/.test(url);
  }
  const endpoint = endpointOf(url);
  if (!endpoint) return true; // Auth, App Check, media files and static assets.
  if (safeVerb) return true;
  if (READ_ENDPOINTS.has(endpoint) || READ_PREFIXES.some((prefix) => endpoint.startsWith(prefix))) return true;
  const action = bodyAction(body);
  return action !== null && READ_ACTIONS.has(action);
}

function showRefusal() {
  const id = "prototype-read-only-note";
  document.getElementById(id)?.remove();
  const note = document.createElement("div");
  note.id = id;
  note.setAttribute("role", "status");
  note.textContent = PROTOTYPE_REFUSAL;
  Object.assign(note.style, {
    position: "fixed",
    left: "50%",
    top: "12px",
    transform: "translateX(-50%)",
    zIndex: "2147483647",
    padding: "8px 14px",
    borderRadius: "4px",
    background: "#13223b",
    color: "#fff",
    font: "600 13px/1.4 system-ui, sans-serif",
    boxShadow: "0 6px 18px rgb(5 10 34 / 30%)",
  });
  document.body.append(note);
  window.setTimeout(() => note.remove(), 4000);
}

export function installPrototypeReadOnly() {
  if (import.meta.env.VITE_PROTOTYPE_READ_ONLY !== "true") return;
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (!prototypeAllows(url, method, init?.body)) {
      showRefusal();
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "prototype_read_only", message: PROTOTYPE_REFUSAL } }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    return originalFetch(input, init);
  };
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const requests = new WeakMap<XMLHttpRequest, { url: string; method: string }>();
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    requests.set(this, { url: String(url), method });
    return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const request = requests.get(this);
    if (request && !prototypeAllows(request.url, request.method, body)) {
      showRefusal();
      this.abort();
      return;
    }
    return send.call(this, body);
  };
}
