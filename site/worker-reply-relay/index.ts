// Staff press Reply and the answer leaves from the station address.
//
// Incoming: mail to a station address becomes a new message to the staff member,
// with Reply-To set to reply+<token>. Anything that cannot be relayed is
// forwarded unchanged.
// Answer: mail to reply+<token> is checked and sent to the original sender.
// Anything that cannot be sent is refused in the SMTP session, so the staff
// member's own mail service reports it. A thrown error asks for a retry.
import PostalMime, { type Email } from "postal-mime";
import {
  addressesIn,
  MAX_HTML_LENGTH,
  MAX_MESSAGE_BYTES,
  addTopLine,
  answerCleaner,
  dmarcResult,
  isAutomatic,
  messageIds,
  oneLine,
  outgoingAttachments,
  soleAddress,
  threadHeaders,
  topLine,
  withoutExternalTag,
  type OutgoingAttachment,
} from "./message";
import {
  createToken,
  DAILY_CAP,
  digest,
  digestBytes,
  openToken,
  sendRecord,
  type RelayKeys,
  type StateNamespace,
  type TokenRecord,
} from "./state";
// The runtime does not start when this file exports a plain value such as a number.
export { ReplyRelayState } from "./state";

// Set on every copy to staff. Mail that comes back with it is going in circles.
const LOOP_HEADER = "X-NJPBS-Reply-Relay";

export interface OutgoingMessage {
  to: string;
  from: { name: string; email: string };
  replyTo?: string;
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
  RELAY_REPLY_ADDRESS: string;
  /** {"station@example.org":{"name":"Staff name","title":"Optional title","email":"person@example.org"}} */
  RELAY_ADDRESSES_JSON: string;
  /** {"current":"k1","keys":{"k1":"<32 bytes in base64>"}} */
  RELAY_KEYS_JSON: string;
}
interface Person {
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
  token: "This reply address is not valid or is older than 90 days. Your answer was not sent.",
  "not-the-owner": "Your answer was not sent. Reply from the inbox that received the message.",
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
  for (const [station, person] of Object.entries(configured)) {
    if (
      station !== baseAddress(station) ||
      !person?.name?.trim() ||
      !["string", "undefined"].includes(typeof person.title) ||
      !/^[^\s@]+@[^\s@]+$/.test(person.email ?? "")
    ) {
      throw new Error("invalid relay address list");
    }
  }
  return configured;
}

async function relayToStaff(email: Email, station: string, person: Person, env: Env): Promise<string | undefined> {
  const from = soleAddress(email.headers, "from");
  if (!from) return "sender";
  const replyAddress = baseAddress(env.RELAY_REPLY_ADDRESS);
  const answerTo = (soleAddress(email.headers, "reply-to") ?? from).address;
  if (baseAddress(answerTo) === replyAddress) return "reply-target";
  if ((email.html?.length ?? 0) > MAX_HTML_LENGTH) return "text-too-long";

  const dmarc = dmarcResult(email.headers, from.address);
  const token = await createToken(env.RELAY_STATE, JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys, {
    sender: answerTo,
    station,
    staff: person.email.toLowerCase(),
  });
  const shown = oneLine(from.name, 64).replace(/[<>"]/g, "") || from.address;
  const parents = messageIds(email.headers, "in-reply-to");
  await env.EMAIL.send({
    to: person.email,
    from: { name: `${shown}${dmarc === "fail" ? " (unverified)" : ""} via NJ PBS`, email: station },
    replyTo: replyAddress.replace("@", `+${token}@`),
    subject: oneLine(email.subject ?? "", 900) || "(no subject)",
    ...addTopLine(topLine(from.address, station, answerTo, dmarc), email.text, email.html),
    attachments: outgoingAttachments(email.attachments),
    headers: {
      // The sender's own message ID goes last. The answer path reads it back from there.
      ...threadHeaders(
        [...messageIds(email.headers, "references"), ...parents, ...messageIds(email.headers, "message-id")],
        parents[0],
      ),
      [LOOP_HEADER]: "1",
    },
  });
  return undefined;
}

async function handleIncoming(message: IncomingMessage, env: Env): Promise<void> {
  const station = baseAddress(message.to);
  const configured = people(env);
  // A retry gives the operator time to correct the list. A refusal would lose the mail.
  if (!Object.hasOwn(configured, station)) throw new Error("njpbs-reply-relay: address is not configured");
  const person = configured[station];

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

/** The token's record when every check passes, otherwise the refusal. */
async function authorize(message: IncomingMessage, email: Email, token: string, env: Env) {
  const { headers } = email;
  if (isAutomatic(headers, message.from)) return "automatic";
  const record = await openToken(env.RELAY_STATE, JSON.parse(env.RELAY_KEYS_JSON) as RelayKeys, token);
  if (!record) return "token";
  // The list is read again for each answer, so removing a person stops their old tokens.
  const configured = people(env);
  const person = Object.hasOwn(configured, record.station) ? configured[record.station] : undefined;
  const from = soleAddress(headers, "from")?.address.toLowerCase();
  if (person?.email.toLowerCase() !== record.staff || from !== record.staff) return "not-the-owner";
  if (message.from.trim().toLowerCase() !== record.staff) return "not-the-owner";
  if (dmarcResult(headers, from) !== "pass") return "dmarc";
  const recipients = ["to", "cc", "bcc"].flatMap((name) => addressesIn(headers, name));
  if (recipients.length !== 1 || recipients[0].address.toLowerCase() !== message.to.trim().toLowerCase()) {
    return "recipients";
  }
  return { ...record, name: person.name, title: person.title };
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
  relayAddress: string,
  allowed: TokenRecord & Pick<Person, "name" | "title">,
): OutgoingMessage | Refusal {
  if ((email.html?.length ?? 0) > MAX_HTML_LENGTH) return "text-too-long";
  if (!email.text?.trim() && !email.html?.trim() && !email.attachments.length) return "empty";
  const clean = answerCleaner([allowed.staff, relayAddress], allowed.station);
  // The staff member's program names the relayed copy as the parent. The original
  // sender never saw that ID; the one before it is their own message.
  const relayed = messageIds(email.headers, "in-reply-to");
  const thread = messageIds(email.headers, "references").filter(
    (id) => !relayed.includes(id) && clean.plain(id) === id,
  );
  const signature = [allowed.name, allowed.title ?? "", "NJ PBS"].map((line) => oneLine(line, 200)).filter(Boolean);
  return {
    to: allowed.sender,
    from: { name: allowed.name, email: allowed.station },
    subject: clean.plain(withoutExternalTag(oneLine(email.subject ?? "", 900))) || "(no subject)",
    ...answerContent(email, clean, signature),
    headers: threadHeaders(thread),
  };
}

async function handleAnswer(message: IncomingMessage, env: Env): Promise<Refusal | undefined> {
  if (message.rawSize > MAX_MESSAGE_BYTES) return "too-large";
  let email: Email;
  try {
    email = await parseMail(message);
  } catch {
    return "unreadable";
  }
  const token = /\+([^@]*)@/.exec(message.to)?.[1].toLowerCase() ?? "";
  const allowed = await authorize(message, email, token, env);
  if (typeof allowed === "string") return allowed;
  let answer: OutgoingMessage | Refusal;
  try {
    answer = composeAnswer(email, message.to.trim(), allowed);
  } catch {
    return "unreadable";
  }
  if (typeof answer === "string") return answer;

  const counter = sendRecord(env.RELAY_STATE, "person", allowed.staff);
  const key = await contentDigest(email, token, email.messageId ?? "", answer.subject);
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
    const answering = baseAddress(message.to) === baseAddress(env.RELAY_REPLY_ADDRESS);
    const path = answering ? "answer" : "incoming";
    let refusal: Refusal | undefined;
    if (message.headers.has(LOOP_HEADER)) refusal = "loop";
    else if (answering) refusal = await handleAnswer(message, env);
    else return handleIncoming(message, env);
    if (refusal) message.setReject(REFUSALS[refusal]);
    log(path, refusal ? "refused" : "sent", refusal);
  },
};
