// Who gets the answer to each relayed message, and the daily send count of each person.

const DAY_MS = 24 * 60 * 60 * 1_000;
// An answer to mail older than this is refused with a request to write a new one.
export const THREAD_LIFETIME_MS = 90 * DAY_MS;
// A person who answers by hand stays far below this number. A stolen inbox can
// send at most this many answers, and only to people who wrote to the station.
export const DAILY_CAP = 100;

/** Names a record. An answer finds it only for the same station, staff member and message ID. */
export interface ThreadKey {
  station: string;
  staff: string;
  id: string;
}
export interface Thread {
  /** The address that gets the answer. */
  answerTo: string;
  /** The relay's own ID in the copy to staff. */
  mark: string;
  /** The message IDs that the outside person knows, oldest first. */
  known: string[];
  /**
   * The conversation as the staff inbox has it, oldest first: the known IDs, each copy and its mark, and
   * the answers of the staff member. It never goes to the outside person.
   */
  inbox: string[];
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
// Marks an ID of `inbox` in a stored record. An ID without it is one that the outside person knows.
const INBOX = "inbox:";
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

const threadName = async ({ station, staff, id }: ThreadKey) => `thread:${await digest(station, staff, id)}`;

/** Stores the thread, encrypted and bound to the name of the record. */
export async function storeThread(namespace: StateNamespace, keys: RelayKeys, threadKey: ThreadKey, thread: Thread) {
  const key = await importKey(keys, keys.current);
  if (!key) throw new Error("current relay key is missing");
  const name = await threadName(threadKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
    key,
    // No address or message ID holds a space.
    encoder.encode([thread.answerTo, thread.mark, ...thread.known, ...thread.inbox.map((id) => INBOX + id)].join(" ")),
  );
  const sealed: Sealed = { keyId: keys.current, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
  await call(namespace, name, { operation: "store", sealed });
}

/** Undefined for an unknown, expired or altered record, and for a retired key. Throws when the store is down. */
export async function openThread(
  namespace: StateNamespace,
  keys: RelayKeys,
  threadKey: ThreadKey,
): Promise<Thread | undefined> {
  const name = await threadName(threadKey);
  const sealed = (await call(namespace, name, { operation: "read" })) as Sealed | null;
  const key = sealed && (await importKey(keys, sealed.keyId));
  if (!key) return undefined;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: encoder.encode(name) },
      key,
      fromBase64(sealed.data),
    );
    const [answerTo, mark, ...ids] = new TextDecoder().decode(plain).split(" ");
    return {
      answerTo,
      mark,
      known: ids.filter((id) => !id.startsWith(INBOX)),
      inbox: ids.filter((id) => id.startsWith(INBOX)).map((id) => id.slice(INBOX.length)),
    };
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
      await storage.put("thread", { sealed: input.sealed, expires: now + THREAD_LIFETIME_MS });
      await storage.setAlarm(now + THREAD_LIFETIME_MS);
      return Response.json("stored");
    }
    if (input.operation === "read") {
      const stored = await storage.get<{ sealed: Sealed; expires: number }>("thread");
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
