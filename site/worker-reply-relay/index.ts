// Staff press Reply and the answer leaves from the station address.
//
// Each person has two addresses. Mail to the station address becomes a new message to
// the staff member, sent from the answer address. Mail that cannot be relayed or whose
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
  answerCleaner,
  createRelayId,
  dmarcPasses,
  isAutomatic,
  messageIds,
  oneLine,
  outgoingAttachments,
  relayParent,
  senderIsVerified,
  soleAddress,
  threadHeaders,
  topLine,
  withoutExternalTag,
  type OutgoingAttachment,
  type Parent,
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
  /** {"station@example.org":{"answers":"station@mail.example.org","name":"Staff name","title":"Optional title","email":"person@example.org"}} */
  RELAY_ADDRESSES_JSON: string;
  /** {"current":"k1","keys":{"k1":"<32 bytes in base64>"}} */
  RELAY_KEYS_JSON: string;
}
interface Person {
  /** The copy to staff comes from this address, and staff answer to it. */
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
function log(path: "incoming" | "answer", result: string, detail = "none") {
  console.log(`njpbs-reply-relay: path=${path} result=${result} detail=${detail}`);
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

function people(env: Env): Record<string, Person> {
  const configured = JSON.parse(env.RELAY_ADDRESSES_JSON) as Record<string, Person>;
  const isAddress = (value: unknown) => typeof value === "string" && /^[^\s@]+@[^\s@]+$/.test(value);
  for (const [station, person] of Object.entries(configured)) {
    if (
      [station, person?.answers].some((address) => !isAddress(address) || address !== baseAddress(address)) ||
      !person.name?.trim() ||
      !["string", "undefined"].includes(typeof person.title) ||
      !isAddress(person.email)
    ) {
      throw new Error("invalid relay address list");
    }
  }
  const used = Object.entries(configured).flatMap(([station, person]) => [station, person.answers]);
  if (new Set(used).size !== used.length) throw new Error("invalid relay address list");
  return configured;
}

async function relayToStaff(email: Email, station: string, person: Person, env: Env): Promise<string | undefined> {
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

  const relayId = createRelayId(person.answers);
  await storeThread(
    env.RELAY_STATE,
    JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys,
    { station, staff: person.email.toLowerCase(), ids: [relayId] },
    answerTo,
  );
  const shown = oneLine(from.name, 64).replace(/[<>"]/g, "") || from.address;
  const parents = messageIds(email.headers, "in-reply-to");
  const own = messageIds(email.headers, "message-id");
  await env.EMAIL.send({
    to: person.email,
    from: { name: `${shown} via NJ PBS`, email: person.answers },
    subject: oneLine(email.subject ?? "", 900) || "(no subject)",
    ...addTopLine(topLine(from.address, station, answerTo), email.text, email.html),
    attachments: outgoingAttachments(email.attachments),
    headers: {
      ...threadHeaders([...messageIds(email.headers, "references"), ...parents, ...own, relayId], parents[0] ?? own[0]),
      [LOOP_HEADER]: "1",
    },
  });
  return undefined;
}

async function handleIncoming(message: IncomingMessage, station: string, person: Person, env: Env): Promise<void> {
  let email: Email | undefined;
  let reason: string | undefined;
  let detail: string | undefined;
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
      reason = isAutomatic(email.headers, message.from) ? "automatic" : await relayToStaff(email, station, person, env);
    } else reason ??= "unreadable";
  } catch (error) {
    reason = "relay-error";
    detail = errorCode(error);
  }
  if (!reason) {
    await recordSent();
    return log("incoming", "relayed");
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

interface Allowed {
  answerTo: string;
  parent: Parent;
}

/** Where the answer goes when every check passes, otherwise the refusal. */
async function authorize(
  message: IncomingMessage,
  { headers }: Email,
  station: string,
  person: Person,
  env: Env,
): Promise<Allowed | Refusal> {
  if (isAutomatic(headers, message.from)) return "automatic";
  const staff = person.email.toLowerCase();
  const from = soleAddress(headers, "from")?.address.toLowerCase();
  if (from !== staff || message.from.trim().toLowerCase() !== staff) return "not-the-owner";
  if (!dmarcPasses(headers, from)) return "dmarc";
  const recipients = ["to", "cc", "bcc"].flatMap((name) => addressesIn(headers, name));
  if (recipients.length !== 1 || recipients[0].address.toLowerCase() !== message.to.trim().toLowerCase()) {
    return "recipients";
  }
  const parent = relayParent(headers);
  if (!parent) return "no-thread";
  // Below the copy, only an earlier answer of this person has a record.
  const ids = parent.isCopy ? [parent.relayId] : [parent.relayId, parent.id];
  const keys = JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys;
  const answerTo = await openThread(env.RELAY_STATE, keys, { station, staff, ids });
  return answerTo ? { answerTo, parent } : "no-thread";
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
  { answerTo, parent }: Allowed,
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
    headers: threadHeaders(parent.thread.filter((id) => clean.plain(id) === id)),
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
  const allowed = await authorize(message, email, station, person, env);
  if (typeof allowed === "string") return allowed;
  let answer: OutgoingMessage | Refusal;
  try {
    answer = composeAnswer(email, station, person, allowed);
  } catch {
    return "unreadable";
  }
  if (typeof answer === "string") return answer;

  const staff = person.email.toLowerCase();
  const { relayId } = allowed.parent;
  // Mail programs answer the newest message of a thread, which is this answer once it was sent.
  // The record is stored first, so a store that is down causes a retry and not a lost record.
  const [ownId] = messageIds(email.headers, "message-id");
  if (ownId) {
    const keys = JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys;
    await storeThread(env.RELAY_STATE, keys, { station, staff, ids: [relayId, ownId] }, allowed.answerTo);
  }
  const counter = sendRecord(env.RELAY_STATE, "person", staff);
  const key = await contentDigest(email, station, relayId, email.messageId ?? "", answer.subject);
  const permission = await counter.reserve(key);
  if (permission === "cap") return "cap";
  if (permission === "duplicate") return undefined;
  if (permission === "busy") throw new Error("njpbs-reply-relay: the same answer is being sent");
  try {
    await env.EMAIL.send(answer);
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
