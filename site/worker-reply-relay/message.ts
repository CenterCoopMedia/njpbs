// What the relay reads from a parsed message and how it changes the text.
// postal-mime parses. Cloudflare's structured send() writes the new message, so
// no value from a message is ever placed in a header line by this code.
import { parse, parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
import { addressParser, type Attachment, type Header } from "postal-mime";

// Cloudflare accepts 25 MiB in each direction. The rest is room for the new
// encoding and for the Worker's 128 MB of memory.
export const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;
// The HTML becomes a tree in memory. Longer HTML is forwarded or refused.
export const MAX_HTML_LENGTH = 2 * 1024 * 1024;

type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type TextNode = DefaultTreeAdapterMap["textNode"];
type Element = DefaultTreeAdapterMap["element"];

export interface OutgoingAttachment {
  content: string | ArrayBuffer | ArrayBufferView;
  filename: string;
  type: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

export const headerValues = (headers: Header[], name: string) =>
  headers.filter((header) => header.key === name).map((header) => header.value);

const SIMPLE_ADDRESS = /^[^\s@<>()[\]\\,;:"\p{Cc}]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu;

export function addressesIn(headers: Header[], name: string) {
  return headerValues(headers, name)
    .flatMap((value) => addressParser(value, { flatten: true }))
    .map((mailbox) => ({ name: mailbox.name, address: mailbox.address ?? "" }));
}

/** The one address of a header. Undefined for none, several, or a form that readers may disagree on. */
export function soleAddress(headers: Header[], name: string) {
  const found = addressesIn(headers, name);
  if (found.length !== 1 || headerValues(headers, name).length !== 1) return undefined;
  return SIMPLE_ADDRESS.test(found[0].address) ? found[0] : undefined;
}

/** Splits a header value at each ";" outside quotes and comments. Undefined when either stays open. */
function splitResults(value: string): string[] | undefined {
  const parts = [""];
  let comment = 0;
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "\\" && (quoted || comment)) index += 1;
    else if (quoted) quoted = char !== '"';
    else if (char === "(") comment += 1;
    else if (comment) comment -= char === ")" ? 1 : 0;
    else if (char === '"') quoted = true;
    else if (char === ";") parts.push("");
    else parts[parts.length - 1] += char;
  }
  return quoted || comment ? undefined : parts;
}

/**
 * Cloudflare's own SPF, DKIM and DMARC results. Cloudflare puts its field on top, so
 * only the first one counts. A sender can write any number of later fields.
 */
function checkResults(headers: Header[]) {
  const [first] = headerValues(headers, "authentication-results");
  const [server, ...results] = splitResults(first ?? "") ?? [];
  if (!/^\s*mx\.cloudflare\.net(\s+1)?\s*$/i.test(server ?? "")) return [];
  return results.map((result) => {
    const [, method, verdict] = /^\s*([a-z]+)\s*=\s*([a-z]+)(?:\s|$)/i.exec(result) ?? [];
    return {
      isDmarc: /^\s*dmarc\b/i.test(result),
      method: method?.toLowerCase(),
      verdict: verdict?.toLowerCase(),
      /** The domain in a property such as header.d. For an address, the part after the last @. */
      domain: (property: "header.from" | "header.d" | "smtp.mailfrom") =>
        new RegExp(`\\s${property.replace(".", "\\.")}\\s*=\\s*(\\S+)`, "i")
          .exec(result)?.[1]
          .toLowerCase()
          .split("@")
          .at(-1) ?? "",
    };
  });
}
const domainOf = (address: string) => address.toLowerCase().split("@").at(-1) ?? "";
const isWithin = (domain: string, parent: string) => domain === parent || domain.endsWith(`.${parent}`);

export function dmarcPasses(headers: Header[], fromAddress: string): boolean {
  const found = checkResults(headers).filter(({ isDmarc }) => isDmarc);
  if (found.length !== 1 || found[0].verdict !== "pass") return false;
  const checked = found[0].domain("header.from");
  return !checked || isWithin(domainOf(fromAddress), checked);
}

/**
 * DMARC passed. For a domain without DMARC: SPF or DKIM passed for the domain in From.
 * A pass for another domain proves nothing, because each sender can get one for a domain of their own.
 */
export function senderIsVerified(headers: Header[], fromAddress: string): boolean {
  if (dmarcPasses(headers, fromAddress)) return true;
  const results = checkResults(headers);
  if (results.some(({ isDmarc, verdict }) => isDmarc && verdict !== "none")) return false;
  const from = domainOf(fromAddress);
  return results.some(({ method, verdict, domain }) => {
    if (verdict !== "pass" || (method !== "spf" && method !== "dkim")) return false;
    const checked = domain(method === "spf" ? "smtp.mailfrom" : "header.d");
    return checked !== "" && (isWithin(from, checked) || isWithin(checked, from));
  });
}

/** Bounces, out-of-office answers, newsletters and mailing lists. */
export function isAutomatic(headers: Header[], envelopeFrom: string): boolean {
  const has = (name: string, pattern: RegExp) => headerValues(headers, name).some((value) => pattern.test(value));
  return (
    /^$|^<>$|^(mailer-daemon|postmaster)@/i.test(envelopeFrom.trim()) ||
    has("auto-submitted", /^(?!\s*no\s*(;|$))/i) ||
    has("precedence", /^\s*(bulk|list|junk|auto_reply)\b/i) ||
    ["list-id", "x-autoreply", "x-autorespond"].some((name) => has(name, /(?:)/))
  );
}

/** One line of plain text: no control characters and no marks that reverse the reading direction. */
export const oneLine = (value: string, limit: number) =>
  Array.from(value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\p{Bidi_Control}/gu, ""))
    .slice(0, limit)
    .join("")
    .trim();

// "Re:", "Fwd:" and the like, mixed with the tag that a mail system puts on outside mail.
const SUBJECT_START = /^(?:\s*(?:\p{L}{1,5}\s*:|\[external\]\s*:?))+/iu;

/** Takes the "[EXTERNAL]" tag out of the start of a subject. Other brackets and later words stay. */
export const withoutExternalTag = (subject: string) =>
  subject.replace(SUBJECT_START, (start) => start.replace(/\[external\]\s*:?\s*/gi, "")).trim();

// Cloudflare accepts 2,048 bytes in one header value.
const REFERENCES_LIMIT = 2_000;

/** Threading headers from a list of message IDs, oldest first. Keeps the first and the newest IDs when long. */
export function threadHeaders(ids: string[], parent = ids.at(-1)): Record<string, string> {
  const [first, ...rest] = [...new Set(ids)].filter((id) => /^<[\x21-\x7e]+>$/.test(id) && id.length <= 500);
  if (!first) return {};
  while (rest.length && [first, ...rest].join(" ").length > REFERENCES_LIMIT) rest.shift();
  const references = [first, ...rest];
  const inReplyTo = parent && references.includes(parent) ? parent : references[references.length - 1];
  return { "In-Reply-To": inReplyTo, References: references.join(" ") };
}
export const messageIds = (headers: Header[], name: string) =>
  headerValues(headers, name).flatMap((value) => value.match(/<[^<>\s]+>/g) ?? []);

// The relay adds a message ID of its own as the last one in References of each copy to staff. A mail
// program repeats that list in the answer and puts the ID of the copy after it. This ID is random, so
// no other sender can repeat it or know it, which is not true for the ID that a sender chose. Some
// answers come back without it, so the Message-ID of the copy also leads to the record.
const RELAY_ID = /^<reply-relay\.[a-z2-7]{32}@[^<>\s@]+>$/;

export function createRelayId(address: string): string {
  const random = Array.from(
    crypto.getRandomValues(new Uint8Array(32)),
    (byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte & 31],
  ).join("");
  return `<reply-relay.${random}@${domainOf(address)}>`;
}

/** Cloudflare returns the Message-ID that it wrote, with or without angle brackets. */
export function returnedId(result: unknown): string | undefined {
  const value = (result as { messageId?: unknown } | null | undefined)?.messageId;
  const id = typeof value === "string" ? `<${value.trim().replace(/^<|>$/g, "")}>` : "";
  return /^<[^<>\s]+>$/.test(id) ? id : undefined;
}

/** The IDs of a message and those above it that the outside person knows, oldest first, short enough to send. */
export const knownThread = (ids: string[]) =>
  threadHeaders(ids.filter((id) => !RELAY_ID.test(id))).References?.split(" ") ?? [];

export interface Parent {
  /** The ID that names the record: the relay's own ID when the copy is answered, otherwise the parent's ID. */
  key?: string;
  /** The newest relay ID above the parent. A record that belongs to another one does not count. */
  mark?: string;
  /** What the log says about an answer without a thread. */
  shape: string;
}

/** The message that an answer names as its parent. No key when it names none or several. */
export function relayParent(headers: Header[]): Parent {
  const references = messageIds(headers, "references");
  const named = [...new Set(messageIds(headers, "in-reply-to"))];
  const isMark = (id: string | undefined) => RELAY_ID.test(id ?? "");
  const yes = (value: boolean) => (value ? "yes" : "no");
  const shape = `references=${references.length} mark=${yes(references.some(isMark))} in-reply-to=${yes(named.length > 0)}`;
  const id = named[0] ?? references.at(-1);
  if (!id || named.length > 1) return { shape };
  if (isMark(id)) return { key: id, mark: id, shape };
  const position = references.lastIndexOf(id);
  const above = position < 0 ? references : references.slice(0, position);
  const mark = above.findLast(isMark);
  // The copy stands directly below its mark. Without that, the parent's own ID has to be known.
  return { key: position > 0 && isMark(above.at(-1)) ? mark : id, mark, shape };
}

export function outgoingAttachments(
  attachments: Attachment[],
  clean: (value: string) => string = (value) => value,
): OutgoingAttachment[] {
  return attachments.map((part) => {
    const contentId = part.contentId && clean(oneLine(part.contentId.replace(/[<>]/g, ""), 200));
    const fallback = part.mimeType === "message/rfc822" ? "message.eml" : "attachment";
    return {
      content: part.content,
      filename: clean(oneLine(part.filename ?? "", 200)) || fallback,
      type: /^[\w.+-]+\/[\w.+-]+$/.test(part.mimeType) ? part.mimeType : "application/octet-stream",
      disposition: contentId && part.disposition !== "attachment" ? "inline" : "attachment",
      ...(contentId ? { contentId } : {}),
    };
  });
}

// The line on top of a relayed message. The brackets let the answer path find it
// again after a mail program has quoted, wrapped or linked it.
const LINE_START = "[NJ PBS mail:";
const LINE_IN_QUOTE = /\[NJ[\s>]+PBS[\s>]+mail:[^\]]{0,1500}\]/g;

export function topLine(from: string, station: string, answerTo: string): string {
  const target = answerTo.toLowerCase() === from.toLowerCase() ? "" : ` Your reply goes to ${answerTo}.`;
  return `${LINE_START} from ${from} to ${station}.${target}]`;
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function addTopLine(line: string, text: string | undefined, html: string | undefined) {
  if (!html) return { text: `${line}\n\n${text ?? ""}` };
  const document = parse(html);
  const root = document.childNodes.find((node) => node.nodeName === "html") as ParentNode;
  const body = root.childNodes.find((node) => node.nodeName === "body" || node.nodeName === "frameset") as ParentNode;
  const [added] = parseFragment(
    `<div style="margin:0 0 16px;font:13px sans-serif;color:#444">${escapeHtml(line)}</div>`,
  ).childNodes;
  added.parentNode = body;
  body.childNodes.unshift(added);
  return { ...(text ? { text: `${line}\n\n${text}` } : {}), html: serialize(document) };
}

/** Replaces matches in text that is split over several nodes, for example an address with a <wbr> in it. */
function replaceAcross(nodes: { value: string }[], pattern: RegExp, replacement: string) {
  const joined = nodes.map((node) => node.value).join("");
  const matches = [...joined.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  let offset = 0;
  let next = 0;
  for (const node of nodes) {
    const nodeStart = offset;
    const nodeEnd = offset + node.value.length;
    offset = nodeEnd;
    let value = "";
    let position = nodeStart;
    while (next < matches.length && matches[next].start < nodeEnd) {
      const { start, end } = matches[next];
      if (start >= nodeStart) value += joined.slice(position, start) + replacement;
      position = Math.min(end, nodeEnd);
      if (end > nodeEnd) break;
      next += 1;
    }
    node.value = value + joined.slice(position, nodeEnd);
  }
}

const attributeOf = (element: Element, name: string) => element.attrs.find((item) => item.name === name)?.value ?? "";
const classes = (element: Element) => attributeOf(element, "class").split(/\s+/);
const isElement = (node: Node): node is Element => "tagName" in node;

/** Gmail on the web writes the class. Gmail on a phone can write only the data attribute. */
function isGmailSignature(element: Element): boolean {
  const names = classes(element);
  if (names.includes("gmail_signature")) return true;
  // Gmail renames the classes of a message that it quotes, for example m_123gmail_signature.
  if (names.some((name) => name.endsWith("gmail_signature"))) return false;
  return attributeOf(element, "data-smartmail") === "gmail_signature";
}

/**
 * The nodes below a parent in reading order. `enter` false skips an element and all inside it.
 * A loop and not a recursion, because mail can have thousands of nested elements.
 */
function descendants(parent: ParentNode, enter: (element: Element) => boolean = () => true): Node[] {
  const found: Node[] = [];
  const waiting = [...(parent.childNodes as Node[])].reverse();
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    if (isElement(node) && !enter(node)) continue;
    found.push(node);
    if (isElement(node)) for (let i = node.childNodes.length - 1; i >= 0; i -= 1) waiting.push(node.childNodes[i]);
  }
  return found;
}

const textOf = (parent: ParentNode) =>
  descendants(parent)
    .map((node) => (node.nodeName === "#text" ? (node as TextNode).value : ""))
    .join("");

/**
 * Gmail puts the quoted mail of a reply in a gmail_quote block: one attribution line, then a
 * blockquote. What a person writes below that blockquote stays in the same block.
 */
function isReplyBlock(element: Element): boolean {
  const [line, quote] = element.childNodes.filter(isElement);
  return (
    quote?.tagName === "blockquote" &&
    classes(line).includes("gmail_attr") &&
    // Gmail names the sender this way on top of a forwarded message.
    !descendants(line).some((node) => isElement(node) && classes(node).includes("gmail_sendername"))
  );
}
const isQuote = (element: Element) =>
  element.tagName === "blockquote" || (classes(element).includes("gmail_quote") && !isReplyBlock(element));

const contentIds = (elements: Element[]) =>
  elements.flatMap((element) => {
    const id = /^\s*cid:(.+?)\s*$/i.exec(attributeOf(element, "src"))?.[1];
    if (!id) return [];
    try {
      return [decodeURIComponent(id)];
    } catch {
      return [id];
    }
  });

function detach(node: Element | Node) {
  const parent = (node as Element).parentNode;
  if (parent) parent.childNodes = parent.childNodes.filter((child) => child !== node);
}

/**
 * Puts the station signature in place of the signature that Gmail marked outside
 * quoted mail. Returns undefined when there is none, otherwise the content IDs of
 * the pictures that only the removed signature showed.
 */
function replaceSignature(document: ParentNode, signature: string[]): string[] | undefined {
  const own = descendants(document, (element) => !isQuote(element)).filter(isElement);
  const marked = own.filter(
    // A block that also holds quoted mail is more than a signature, so it stays.
    (element) => isGmailSignature(element) && !descendants(element).some((node) => isElement(node) && isQuote(node)),
  );
  if (!marked.length) return undefined;
  for (const prefix of own.filter((element) => classes(element).includes("gmail_signature_prefix"))) {
    const siblings = prefix.parentNode?.childNodes ?? [];
    const next = siblings[siblings.indexOf(prefix) + 1];
    if (next?.nodeName === "br") detach(next);
    detach(prefix);
  }
  const [added] = parseFragment(`<div>${signature.map(escapeHtml).join("<br>")}</div>`).childNodes;
  const parent = marked[0].parentNode as ParentNode;
  added.parentNode = parent;
  parent.childNodes.splice(parent.childNodes.indexOf(marked[0]), 0, added);
  const removed = contentIds(marked.flatMap((element) => [element, ...descendants(element).filter(isElement)]));
  marked.forEach(detach);
  // Another place can name the picture in any attribute or in a style sheet.
  const rest = descendants(document)
    .flatMap((node) => (isElement(node) ? node.attrs.map(({ value }) => value) : [(node as TextNode).value ?? ""]))
    .join("\n");
  return removed.filter((id) => !rest.includes(id) && !rest.includes(encodeURIComponent(id)));
}

const UNSEEN = new Set(["head", "script", "style", "noscript", "template", "title"]);
const BLOCKS = new Set(
  "address article aside center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul".split(
    " ",
  ),
);
const PARAGRAPHS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** The web address of a link in angle brackets, unless the link text already shows it. */
function linkTarget(link: Element): string {
  const target = attributeOf(link, "href").trim();
  return /^https?:/i.test(target) && !textOf(link).includes(target) ? ` <${target}>` : "";
}

const trimLines = (text: string) =>
  text
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+/, "")
    .trimEnd();

/** The plain text of an answer: one line for each block, ">" before quoted lines, and the target of a link. */
function plainText(root: ParentNode): string {
  // Pieces and two notes about the end of the text, because a search in the whole text for each block is slow.
  let pieces: string[] = [];
  let newlines = Infinity;
  let afterSpace = true;
  let preformatted = 0;
  const add = (value: string) => {
    if (!value) return;
    pieces.push(value);
    newlines = value.endsWith("\n") ? 1 : 0;
    afterSpace = /[ \n]/.test(value[value.length - 1]);
  };
  const addWords = (value: string) => {
    const words = value.replace(/[ \t\r\n\f]+/g, " ");
    add(afterSpace ? words.replace(/^ /, "") : words);
  };
  const lineBreaks = (count: number) => {
    for (; newlines < count; newlines += 1) pieces.push("\n");
    afterSpace = true;
  };

  // Nodes to read, and steps to take when the content of an element is done.
  const waiting: (Node | (() => void))[] = [];
  const enter = (parent: ParentNode, done: () => void) => {
    waiting.push(done);
    for (let i = parent.childNodes.length - 1; i >= 0; i -= 1) waiting.push(parent.childNodes[i]);
  };
  const enterQuote = (element: Element) => {
    lineBreaks(1);
    const before = pieces;
    pieces = [];
    newlines = Infinity;
    enter(element, () => {
      const lines = trimLines(pieces.join("")).split("\n");
      pieces = before;
      add(lines.map((line) => `${line.startsWith(">") ? ">" : "> "}${line}\n`).join(""));
    });
  };
  const enterElement = (element: Element) => {
    const name = element.tagName;
    const gap = PARAGRAPHS.has(name) ? 2 : BLOCKS.has(name) ? 1 : 0;
    if (gap) lineBreaks(gap);
    if (name === "li") add("- ");
    if (name === "pre") preformatted += 1;
    enter(element, () => {
      if (name === "pre") preformatted -= 1;
      if (name === "a") addWords(linkTarget(element));
      if (name === "td" || name === "th") addWords(" ");
      if (gap) lineBreaks(gap);
    });
  };

  enter(root, () => {});
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    if (typeof next === "function") next();
    else if (next.nodeName === "#text") (preformatted ? add : addWords)((next as TextNode).value);
    else if (!isElement(next) || UNSEEN.has(next.tagName)) continue;
    else if (next.tagName === "br") lineBreaks(newlines + 1);
    else if (next.tagName === "img") addWords(attributeOf(next, "alt") && `[image: ${attributeOf(next, "alt")}]`);
    else if (next.tagName === "blockquote") enterQuote(next);
    else enterElement(next);
  }
  return trimLines(pieces.join(""));
}

/** Removes the top line and puts the station address wherever one of the other addresses stands. */
export function answerCleaner(otherAddresses: string[], station: string) {
  // A link can hold the address in percent form.
  const forms = otherAddresses.map((address) =>
    address.replace(/[^a-z0-9]/gi, (char) => {
      const encoded = `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`;
      return `(?:\\${char}|${encoded})`;
    }),
  );
  const addresses = new RegExp(forms.join("|"), "gi");
  const plain = (value: string) => value.replace(addresses, station);
  const text = (value: string) => plain(value.replace(LINE_IN_QUOTE, ""));
  return {
    plain,
    text,
    /** `text` and `unused` (content IDs) are set only when a marked signature was replaced. */
    html(value: string, signature: string[]): { html: string; text?: string; unused?: string[] } {
      const document = parse(value);
      const texts: { value: string; node: TextNode }[] = [];
      const visit = (parent: ParentNode) => {
        // Comments are invisible and can hold anything, so none is sent on.
        parent.childNodes = parent.childNodes.filter((node) => node.nodeName !== "#comment");
        for (const node of parent.childNodes as Node[]) {
          if (node.nodeName === "#text") texts.push({ value: (node as TextNode).value, node: node as TextNode });
          if ("attrs" in node) for (const attribute of node.attrs) attribute.value = plain(attribute.value);
          if ("content" in node) visit(node.content);
          if ("childNodes" in node) visit(node);
        }
      };
      visit(document);
      replaceAcross(texts, LINE_IN_QUOTE, "");
      replaceAcross(texts, addresses, station);
      for (const { value: changed, node } of texts) node.value = changed;
      const unused = replaceSignature(document, signature);
      return { html: serialize(document), ...(unused ? { unused, text: text(plainText(document)) } : {}) };
    },
  };
}
