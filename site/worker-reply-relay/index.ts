// Staff press Reply and the answer leaves from the station address.
//
// Each person has two addresses with the same name: the station address, and the answer
// address on a subdomain that has no other mail. Mail to the station address becomes a new
// message to the staff member, sent from the answer address. Mail that cannot be relayed or whose
// sender is not proven is forwarded unchanged.
// Mail to the answer address is an answer: it is checked and sent to the outside person
// from the station address. Anything that cannot be sent is refused in the SMTP session,
// so the staff member's own mail service reports it. A thrown error asks for a retry.
import PostalMime, { type Email } from "postal-mime";
import {
  addressesIn,
  MAX_HTML_LENGTH,
  MAX_MESSAGE_BYTES,
  addTopLine,
  answeredIds,
  answerCleaner,
  createRelayId,
  dmarcPasses,
  isAutomatic,
  isMark,
  knownThread,
  messageIds,
  oneLine,
  outgoingAttachments,
  returnedId,
  senderIsVerified,
  shortList,
  soleAddress,
  threadHeaders,
  topLine,
  withoutExternalTag,
  type OutgoingAttachment,
} from "./message";
import {
  DAILY_CAP,
  digest,
  digestBytes,
  openThread,
  sendRecord,
  storeThread,
  type RelayKeys,
  type StateNamespace,
  type Thread,
} from "./state";
// The runtime does not start when this file exports a plain value such as a number.
export { ReplyRelayState } from "./state";

// Set on every copy to staff. Mail that comes back with it is going in circles.
const LOOP_HEADER = "X-NJPBS-Reply-Relay";

export interface OutgoingMessage {
  to: string;
  from: { name: string; email: string };
  subject: string;
  text?: string;
  html?: string;
  attachments: OutgoingAttachment[];
  headers: Record<string, string>;
}
// The parts of Cloudflare's ForwardableEmailMessage this worker uses.
export interface IncomingMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(recipient: string, headers?: Headers): Promise<unknown>;
}
export interface Env {
  EMAIL: { send(message: OutgoingMessage): Promise<unknown> };
  RELAY_STATE: StateNamespace;
  /** {"station@example.org":{"name":"Staff name","title":"Optional title","email":"person@example.org"}} */
  RELAY_ADDRESSES_JSON: string;
  /** {"current":"k1","keys":{"k1":"<32 bytes in base64>"}} */
  RELAY_KEYS_JSON: string;
  /**
   * The subdomain of all answer addresses, for example reply.example.org. It must have no other
   * addresses: a routing rule for the same address would take the answers away from this Worker.
   */
  RELAY_ANSWER_DOMAIN: string;
}
interface Person {
  /** The copy to staff comes from this address, and staff answer to it. It is never configured. */
  answers: string;
  name: string;
  title?: string;
  email: string;
}

const REFUSALS = {
  loop: "This message already passed through this address, so it was not sent again.",
  "too-large": "Your answer was not sent because it is larger than 20 MB. Send it again with a smaller file or a link.",
  "text-too-long": "Your answer was not sent because its text is too long. Send it again with less quoted text.",
  unreadable: "Your answer was not sent because the message could not be read. Write it again as a new reply.",
  automatic: "Automatic replies are not sent on from this address.",
  recipients: "Your answer was not sent because it has more than one recipient. Reply to this one address only.",
  "no-thread":
    "Your message was not sent to anyone. It is not a reply to mail that this address passed to you in the last 90 days. Open the message that you received and press Reply.",
  "not-the-owner":
    "Your message was not sent on. This address only takes answers, from the inbox that received the message. To write to the station, use its public address.",
  dmarc: "Your answer was not sent because your mail service did not prove that it came from you.",
  empty: "Your answer was not sent because it is empty.",
  cap: `Your answer was not sent. The limit is ${DAILY_CAP} answers in 24 hours for each person.`,
  "send-refused":
    "Your answer was not sent because the mail service refused it. Check the recipient address and any attached file.",
} as const;

// Another try of the same message can succeed after these.
const TEMPORARY =
  /^E_(RATE_LIMIT_EXCEEDED|DAILY_LIMIT_EXCEEDED|INTERNAL_SERVER_ERROR|DELIVERY_FAILED|EMAIL_SENDING_NOT_READY)$/;

// Provider error text can hold an address. Only a code of this form is logged.
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^E_[A-Z_]{1,60}$/.test(code) ? code : "none";
}
function log(path: "incoming" | "answer", result: string, detail = "none", more = "") {
  console.log(`njpbs-reply-relay: path=${path} result=${result} detail=${detail}${more && ` ${more}`}`);
}

const parseMail = (message: IncomingMessage) => PostalMime.parse(message.raw, { forceRfc822Attachments: true });
const baseAddress = (address: string) =>
  address
    .trim()
    .toLowerCase()
    .replace(/\+[^@]*(?=@)/, "");

async function contentDigest(email: Email | undefined, ...parts: string[]): Promise<string> {
  const files = await Promise.all(
    // The parser returns file content as bytes unless it is asked for text.
    (email?.attachments ?? []).map(async (file) => [
      file.filename ?? "",
      await digestBytes(file.content as BufferSource),
    ]),
  );
  return digest(...parts, email?.text ?? "", email?.html ?? "", ...files.flat());
}

const saveThread = (env: Env, station: string, person: Person, id: string, thread: Thread) =>
  storeThread(
    env.RELAY_STATE,
    JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys,
    { station, staff: person.email.toLowerCase(), id },
    thread,
  );

function people(env: Env): Record<string, Person> {
  const list = JSON.parse(env.RELAY_ADDRESSES_JSON) as Record<string, Omit<Person, "answers">>;
  const configured: Record<string, Person> = Object.fromEntries(
    Object.entries(list).map(([station, person]) => [
      station,
      { ...person, answers: `${station.split("@")[0]}@${env.RELAY_ANSWER_DOMAIN}` },
    ]),
  );
  const isAddress = (value: unknown) => typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  for (const [station, person] of Object.entries(configured)) {
    if (
      [station, person.answers].some((address) => !isAddress(address) || address !== baseAddress(address)) ||
      !person.name?.trim() ||
      !["string", "undefined"].includes(typeof person.title) ||
      !isAddress(person.email)
    ) {
      throw new Error("invalid relay address list");
    }
  }
  // Also refuses a station address on the answer domain, and one name on two station domains.
  const used = Object.entries(configured).flatMap(([station, person]) => [station, person.answers]);
  if (new Set(used).size !== used.length) throw new Error("invalid relay address list");
  return configured;
}

interface Copy {
  /** The Message-ID of the copy, when Cloudflare returned one. */
  id: string | undefined;
  thread: Thread;
  /** The record of the answer that this message follows. */
  followed?: string;
}

/**
 * Names the record of an answer that was sent to an outside person. The address is a part of the name,
 * so another sender who copies the ID finds nothing, and no answer from staff can lead to this record.
 */
const sentAnswer = (outside: string, id: string) => `${outside.toLowerCase()} ${id}`;

// A sender can write any number of IDs, and each one costs a read.
const MAX_LOOKUPS = 10;

/** The conversation that a message from outside continues. `sender` is proven. */
async function findFollowed({ headers }: Email, sender: string, station: string, person: Person, env: Env) {
  const newestFirst = [...messageIds(headers, "in-reply-to"), ...messageIds(headers, "references").reverse()];
  const keys = JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys;
  for (const id of [...new Set(newestFirst)].slice(0, MAX_LOOKUPS)) {
    const name = sentAnswer(sender, id);
    const thread = await openThread(env.RELAY_STATE, keys, { station, staff: person.email.toLowerCase(), id: name });
    if (thread) return { name, thread };
  }
  return undefined;
}

/** The copy that was sent to staff, otherwise the reason to forward the message. */
async function relayToStaff(email: Email, station: string, person: Person, env: Env): Promise<Copy | string> {
  const from = soleAddress(email.headers, "from");
  if (!from) return "sender";
  const answerTo = (soleAddress(email.headers, "reply-to") ?? from).address;
  // An answer to one of the relay's own addresses would come back here.
  const target = baseAddress(answerTo);
  if (Object.entries(people(env)).some(([address, { answers }]) => target === address || target === answers)) {
    return "reply-target";
  }
  if (!senderIsVerified(email.headers, from.address)) return "unverified";
  if ((email.html?.length ?? 0) > MAX_HTML_LENGTH) return "text-too-long";

  const parents = messageIds(email.headers, "in-reply-to");
  const own = messageIds(email.headers, "message-id");
  const mark = createRelayId(person.answers);
  const known = knownThread([...messageIds(email.headers, "references"), ...parents, ...own]);
  // A sender with another Reply-To address starts a new conversation, because the answer goes elsewhere.
  const followed =
    answerTo.toLowerCase() === from.address.toLowerCase()
      ? await findFollowed(email, from.address, station, person, env)
      : undefined;
  const earlier = followed?.thread;
  // The staff inbox holds only the copies and the own answers, so a mail program there needs one of them.
  const newestHeld = earlier?.inbox.filter((id) => !isMark(id) && !earlier.known.includes(id)).at(-1);
  const parent = newestHeld ?? parents[0] ?? own[0];
  // A long list lost its older IDs, so only the known IDs after the newest one in the list are added.
  const before = earlier?.inbox ?? [];
  const added = known.slice(known.findLastIndex((id) => before.includes(id)) + 1);
  const inbox = shortList([...before, ...added, mark], parent);
  const thread = { answerTo, mark, known, inbox };
  await saveThread(env, station, person, mark, thread);
  const shown = oneLine(from.name, 64).replace(/[<>"]/g, "") || from.address;
  const result = await env.EMAIL.send({
    to: person.email,
    from: { name: `${shown} via NJ PBS`, email: person.answers },
    subject: oneLine(email.subject ?? "", 900) || "(no subject)",
    ...addTopLine(topLine(from.address, station, answerTo), email.text, email.html),
    attachments: outgoingAttachments(email.attachments),
    headers: {
      ...threadHeaders(
        inbox.filter((id) => id === mark || !isMark(id)),
        parent,
      ),
      [LOOP_HEADER]: "1",
    },
  });
  return { id: returnedId(result), thread, followed: followed?.name };
}

/**
 * An answer names the Message-ID of the copy in In-Reply-To, so it leads to the thread too.
 * The copy has left. A failure here is logged and never thrown, because a retry would send it twice.
 */
async function recordCopy({ id, thread, followed }: Copy, station: string, person: Person, env: Env): Promise<void> {
  if (id) {
    const held = { ...thread, inbox: shortList([...thread.inbox, id]) };
    // The next message below the same answer then follows this copy.
    const names = followed ? [id, followed] : [id];
    await Promise.all(names.map((name) => saveThread(env, station, person, name, held))).catch(() =>
      log("incoming", "copy-id-not-recorded"),
    );
  }
  // Enough of a hash to compare with the Message-ID of a copy that arrived.
  const hash = id ? (await digestBytes(new TextEncoder().encode(id))).slice(0, 8) : "none";
  log("incoming", "relayed", "none", `copy=${hash}`);
}

async function handleIncoming(message: IncomingMessage, station: string, person: Person, env: Env): Promise<void> {
  let email: Email | undefined;
  let reason: string | undefined;
  let detail: string | undefined;
  let copy: Copy | undefined;
  if (message.rawSize > MAX_MESSAGE_BYTES) reason = "too-large";
  else email = await parseMail(message).catch(() => undefined);

  // Each delivery adds its own trace fields, so only the sender's fields and the content count.
  const fields = ["message-id", "date", "from", "reply-to", "subject"].map((name) => message.headers.get(name) ?? "");
  const key = await contentDigest(email, station, ...fields);
  // A repeat is dropped only when its content is known to be equal, so a message that was not read
  // gets no record. A second copy is better than a lost message, also when the store is down.
  const record = email && sendRecord(env.RELAY_STATE, "incoming", key);
  const permission = await record?.reserve(key).catch(() => "no-store" as const);
  if (permission === "no-store") log("incoming", "delivery-not-recorded");
  if (permission === "duplicate") return log("incoming", "duplicate");
  if (permission === "busy") {
    log("incoming", "retry", "busy");
    throw new Error("njpbs-reply-relay: the same message is being sent");
  }
  // The message has left. An error here would make the mail server deliver it again.
  const recordSent = () => record?.sent(key).catch(() => log("incoming", "sent-not-recorded"));

  try {
    if (email) {
      const result = isAutomatic(email.headers, message.from)
        ? "automatic"
        : await relayToStaff(email, station, person, env);
      if (typeof result === "string") reason = result;
      else copy = result;
    } else reason ??= "unreadable";
  } catch (error) {
    reason = "relay-error";
    detail = errorCode(error);
  }
  if (copy) {
    await recordSent();
    return recordCopy(copy, station, person, env);
  }
  try {
    await message.forward(person.email, new Headers({ [LOOP_HEADER]: "1" }));
  } catch {
    log("incoming", "retry", "forward-error");
    await record?.failed(key).catch(() => log("incoming", "failure-not-recorded"));
    throw new Error("njpbs-reply-relay: forwarding failed");
  }
  await recordSent();
  log("incoming", `forwarded-${reason}`, detail);
}

type Refusal = keyof typeof REFUSALS;

/** The thread of an answer. Without one, the log says which IDs came back. */
async function findThread({ headers }: Email, station: string, person: Person, env: Env): Promise<Thread | undefined> {
  const { parents, references, marks } = answeredIds(headers);
  const keys = JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys;
  const open = (id: string) => openThread(env.RELAY_STATE, keys, { station, staff: person.email.toLowerCase(), id });
  const [parent] = parents;
  // In-Reply-To names one message exactly: the copy, or an earlier answer of this person.
  const named = parents.length === 1 ? await open(parent) : undefined;
  if (named) return named;

  // Otherwise the marks, or without In-Reply-To any ID that has a record. All must belong to one
  // conversation, and the record of its newest copy names the marks of the earlier ones.
  const candidates = parent ? marks : references;
  const records = await Promise.all(candidates.map(open));
  const threads = records.filter((record) => record !== undefined);
  const thread = threads.find(({ mark, inbox }) =>
    threads.every((other) => other.mark === mark || inbox.includes(other.mark)),
  );
  const recorded = candidates.filter((_, index) => records[index]);
  if (
    thread &&
    parents.length < 2 &&
    // Another ID belongs to a later message, for example a notice of a mail server.
    references.every((id) => id === parent || [recorded, thread.known, thread.inbox].some((ids) => ids.includes(id)))
  ) {
    return thread;
  }
  const yes = (value: unknown) => (value ? "yes" : "no");
  const shape = `references=${references.length} mark=${yes(marks.length)} in-reply-to=${yes(parent)} record=${yes(threads.length)}`;
  log("answer", "no-thread", "none", shape);
  return undefined;
}

/** Where the answer goes when every check passes, otherwise the refusal. */
async function authorize(
  message: IncomingMessage,
  email: Email,
  station: string,
  person: Person,
  env: Env,
): Promise<Thread | Refusal> {
  const { headers } = email;
  if (isAutomatic(headers, message.from)) return "automatic";
  const staff = person.email.toLowerCase();
  const from = soleAddress(headers, "from")?.address.toLowerCase();
  if (from !== staff || message.from.trim().toLowerCase() !== staff) return "not-the-owner";
  if (!dmarcPasses(headers, from)) return "dmarc";
  const recipients = ["to", "cc", "bcc"].flatMap((name) => addressesIn(headers, name));
  if (recipients.length !== 1 || recipients[0].address.toLowerCase() !== message.to.trim().toLowerCase()) {
    return "recipients";
  }
  return (await findThread(email, station, person, env)) ?? "no-thread";
}

/** The text, HTML and files of an answer, with the station signature in place of a marked one. */
function answerContent(email: Email, clean: ReturnType<typeof answerCleaner>, signature: string[]) {
  const attachments = outgoingAttachments(email.attachments, clean.plain);
  const text = clean.text(email.text ?? "") || "(no text)";
  if (!email.html) return { text, attachments };
  const { html, text: signedText, unused = [] } = clean.html(email.html, signature);
  return {
    // After a signature was replaced, the text comes from the HTML so that both parts say the same.
    // An answer with only HTML gets no text part, because a placeholder would hide the answer.
    ...(signedText || email.text?.trim() ? { text: signedText || text } : {}),
    html,
    attachments: attachments.filter((file) => !file.contentId || !unused.includes(file.contentId)),
  };
}

function composeAnswer(
  email: Email,
  station: string,
  person: Person,
  { answerTo, known }: Thread,
): OutgoingMessage | Refusal {
  if ((email.html?.length ?? 0) > MAX_HTML_LENGTH) return "text-too-long";
  if (!email.text?.trim() && !email.html?.trim() && !email.attachments.length) return "empty";
  const clean = answerCleaner([person.email, person.answers], station);
  const signature = [person.name, person.title ?? "", "NJ PBS"].map((line) => oneLine(line, 200)).filter(Boolean);
  return {
    to: answerTo,
    from: { name: person.name, email: station },
    subject: clean.plain(withoutExternalTag(oneLine(email.subject ?? "", 900))) || "(no subject)",
    ...answerContent(email, clean, signature),
    headers: threadHeaders(known.filter((id) => clean.plain(id) === id)),
  };
}

async function handleAnswer(
  message: IncomingMessage,
  station: string,
  person: Person,
  env: Env,
): Promise<Refusal | undefined> {
  if (message.rawSize > MAX_MESSAGE_BYTES) return "too-large";
  let email: Email;
  try {
    email = await parseMail(message);
  } catch {
    return "unreadable";
  }
  const thread = await authorize(message, email, station, person, env);
  if (typeof thread === "string") return thread;
  let answer: OutgoingMessage | Refusal;
  try {
    answer = composeAnswer(email, station, person, thread);
  } catch {
    return "unreadable";
  }
  if (typeof answer === "string") return answer;

  const staff = person.email.toLowerCase();
  // Mail programs answer the newest message of a thread, which is this answer once it was sent.
  // The record is stored first, so a store that is down causes a retry and not a lost record.
  const [ownId] = messageIds(email.headers, "message-id");
  const held = [...messageIds(email.headers, "in-reply-to"), ...(ownId ? [ownId] : [])];
  const answered = { ...thread, inbox: shortList([...thread.inbox, ...held]) };
  if (ownId) await saveThread(env, station, person, ownId, answered);
  const counter = sendRecord(env.RELAY_STATE, "person", staff);
  const key = await contentDigest(email, station, thread.mark, email.messageId ?? "", answer.subject);
  const permission = await counter.reserve(key);
  if (permission === "cap") return "cap";
  if (permission === "duplicate") return undefined;
  if (permission === "busy") throw new Error("njpbs-reply-relay: the same answer is being sent");
  let sentId: string | undefined;
  try {
    sentId = returnedId(await env.EMAIL.send(answer));
  } catch (error) {
    const code = errorCode(error);
    log("answer", "send-error", code);
    await counter.failed(key).catch(() => log("answer", "failure-not-recorded"));
    // A malformed argument is a TypeError without a code; a retry cannot repair it.
    if (TEMPORARY.test(code) || (code === "none" && !(error instanceof TypeError))) {
      throw new Error("njpbs-reply-relay: sending failed");
    }
    return "send-refused";
  }
  // The answer has left. An error here would make the mail server send it again.
  await counter.sent(key).catch(() => log("answer", "sent-not-recorded"));
  if (sentId) {
    // The outside person answers below this ID. Without the record, that message starts a new conversation.
    await saveThread(env, station, person, sentAnswer(thread.answerTo, sentId), {
      ...answered,
      known: shortList([...thread.known, sentId]),
      inbox: shortList([...answered.inbox, sentId]),
    }).catch(() => log("answer", "answer-id-not-recorded"));
  }
  return undefined;
}

export default {
  async email(message: IncomingMessage, env: Env): Promise<void> {
    if (message.headers.has(LOOP_HEADER)) {
      message.setReject(REFUSALS.loop);
      return log("incoming", "refused", "loop");
    }
    const address = baseAddress(message.to);
    const found = Object.entries(people(env)).find(([station, { answers }]) => [station, answers].includes(address));
    // A retry gives the operator time to correct the list. A refusal would lose the mail.
    if (!found) throw new Error("njpbs-reply-relay: address is not configured");
    const [station, person] = found;
    if (address === station) return handleIncoming(message, station, person, env);
    const refusal = await handleAnswer(message, station, person, env);
    if (refusal) message.setReject(REFUSALS[refusal]);
    log("answer", refusal ? "refused" : "sent", refusal);
  },
};
