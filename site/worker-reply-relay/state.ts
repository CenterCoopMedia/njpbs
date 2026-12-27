// Token records and the daily send count of each person.
//
// Why a store and not a token that carries everything: an address has at most 64
// characters before the @. "reply+" leaves 58. Mail systems may change upper and
// lower case, so only base32 is safe: 58 characters hold 36 bytes. AES-GCM needs
// 28 of them for its nonce and tag, and one more names the key. The 7 bytes that
// remain cannot hold an email address. So the token is 160 random bits, and the
// record behind it is encrypted, authenticated and deleted at its expiry.

const DAY_MS = 24 * 60 * 60 * 1_000;
// An answer to mail older than this is refused with a request to write a new one.
export const TOKEN_LIFETIME_MS = 90 * DAY_MS;
// A person who answers by hand stays far below this number. A stolen inbox can
// send at most this many answers, and only to people who wrote to the station.
export const DAILY_CAP = 100;

export interface TokenRecord {
  sender: string;
  station: string;
  staff: string;
}
export interface RelayKeys {
  current: string;
  keys: Record<string, string>;
}
interface Sealed {
  keyId: string;
  iv: string;
  data: string;
}
interface Attempt {
  at: number;
  sent: boolean;
}

// Structural runtime types keep this testable in Node.
export interface StateStorage {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    deleteAll(): Promise<void>;
    getAlarm(): Promise<number | null>;
    setAlarm(time: number): Promise<void>;
  };
}
export interface StateNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

const encoder = new TextEncoder();
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

export const digest = (...parts: string[]) => digestBytes(encoder.encode(JSON.stringify(parts)));

export async function digestBytes(value: BufferSource): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", value);
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function importKey(keys: RelayKeys, keyId: string): Promise<CryptoKey | undefined> {
  if (!Object.hasOwn(keys.keys, keyId)) return undefined;
  const bytes = fromBase64(keys.keys[keyId]);
  if (bytes.length !== 32) throw new Error("relay key must have 32 bytes");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function call(namespace: StateNamespace, name: string, body: unknown): Promise<unknown> {
  const response = await namespace
    .get(namespace.idFromName(name))
    .fetch(new Request("https://reply-relay-state/", { method: "POST", body: JSON.stringify(body) }));
  if (!response.ok) throw new Error("relay state unavailable");
  return response.json();
}

export async function createToken(namespace: StateNamespace, keys: RelayKeys, record: TokenRecord): Promise<string> {
  const key = await importKey(keys, keys.current);
  if (!key) throw new Error("current relay key is missing");
  const token = Array.from(
    crypto.getRandomValues(new Uint8Array(32)),
    (byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte & 31],
  ).join("");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(token) },
    key,
    encoder.encode(JSON.stringify(record)),
  );
  const sealed: Sealed = { keyId: keys.current, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
  await call(namespace, `token:${await digest(token)}`, { operation: "store", sealed });
  return token;
}

/** Undefined for an unknown, expired or altered token, and for a retired key. Throws when the store is down. */
export async function openToken(
  namespace: StateNamespace,
  keys: RelayKeys,
  token: string,
): Promise<TokenRecord | undefined> {
  if (!/^[a-z2-7]{32}$/.test(token)) return undefined;
  const sealed = (await call(namespace, `token:${await digest(token)}`, { operation: "read" })) as Sealed | null;
  const key = sealed && (await importKey(keys, sealed.keyId));
  if (!key) return undefined;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: encoder.encode(token) },
      key,
      fromBase64(sealed.data),
    );
    return JSON.parse(new TextDecoder().decode(plain)) as TokenRecord;
  } catch {
    return undefined;
  }
}

/**
 * `message` identifies one message, so a repeated delivery by the mail server is not sent twice.
 * Answers share one object per person, which also counts the daily cap. Each incoming message has
 * its own object, so incoming mail has no cap.
 */
export function sendRecord(namespace: StateNamespace, kind: "person" | "incoming", id: string) {
  const run = async (operation: "reserve" | "sent" | "failed", message: string) =>
    call(namespace, `${kind}:${await digest(id)}`, { operation, message });
  return {
    reserve: (message: string) => run("reserve", message) as Promise<"send" | "duplicate" | "busy" | "cap">,
    sent: (message: string) => run("sent", message),
    failed: (message: string) => run("failed", message),
  };
}

export class ReplyRelayState {
  constructor(private readonly state: StateStorage) {}

  async fetch(request: Request): Promise<Response> {
    const { storage } = this.state;
    const input = (await request.json()) as { operation: string; sealed?: Sealed; message?: string };
    const now = Date.now();

    if (input.operation === "store") {
      await storage.put("token", { sealed: input.sealed, expires: now + TOKEN_LIFETIME_MS });
      await storage.setAlarm(now + TOKEN_LIFETIME_MS);
      return Response.json("stored");
    }
    if (input.operation === "read") {
      const stored = await storage.get<{ sealed: Sealed; expires: number }>("token");
      return Response.json(stored && stored.expires > now ? stored.sealed : null);
    }

    // The runtime delivers no other request while a storage call is open, so each
    // read and write below is one step.
    const message = input.message ?? "";
    const all = (await storage.get<Record<string, Attempt>>("attempts")) ?? {};
    const attempts = Object.fromEntries(Object.entries(all).filter(([, attempt]) => attempt.at > now - DAY_MS));
    const known = attempts[message];
    if (input.operation === "sent") {
      if (known) await storage.put("attempts", { ...attempts, [message]: { ...known, sent: true } });
      return Response.json("sent");
    }
    if (input.operation === "failed") {
      delete attempts[message];
      await storage.put("attempts", attempts);
      return Response.json("failed");
    }
    // "busy": another delivery of this message is being sent, or stopped before it
    // reported a result. The mail server tries again until the result is known or
    // the entry is a day old.
    if (known) return Response.json(known.sent ? "duplicate" : "busy");
    if (Object.keys(attempts).length >= DAILY_CAP) return Response.json("cap");
    attempts[message] = { at: now, sent: false };
    await storage.put("attempts", attempts);
    await storage.setAlarm(now + DAY_MS);
    return Response.json("send");
  }

  async alarm(): Promise<void> {
    // A later answer may have moved the alarm while this one was already due.
    const next = await this.state.storage.getAlarm();
    if (next !== null && next > Date.now()) return;
    await this.state.storage.deleteAll();
  }
}
