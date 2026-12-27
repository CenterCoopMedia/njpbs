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

export type Dmarc = "pass" | "fail" | "unknown";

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
 * Cloudflare's own DMARC result. Cloudflare puts its field on top, so only the
 * first one counts. A sender can write any number of later fields.
 */
export function dmarcResult(headers: Header[], fromAddress: string): Dmarc {
  const [first] = headerValues(headers, "authentication-results");
  const [server, ...results] = splitResults(first ?? "") ?? [];
  if (!/^\s*mx\.cloudflare\.net(\s+1)?\s*$/i.test(server ?? "")) return "unknown";
  const found = results.filter((result) => /^\s*dmarc\b/i.test(result));
  if (found.length !== 1) return "unknown";
  const verdict = /^\s*dmarc\s*=\s*([a-z]+)(?:\s|$)/i.exec(found[0])?.[1].toLowerCase();
  if (verdict === "fail") return "fail";
  const checked = /\sheader\.from\s*=\s*(\S+)/i.exec(found[0])?.[1].toLowerCase();
  const domain = fromAddress.toLowerCase().split("@")[1];
  if (checked && domain !== checked && !domain.endsWith(`.${checked}`)) return "unknown";
  return verdict === "pass" ? "pass" : "unknown";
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

export function topLine(from: string, station: string, answerTo: string, dmarc: Dmarc): string {
  const target = answerTo.toLowerCase() === from.toLowerCase() ? "" : ` Your reply goes to ${answerTo}.`;
  const warning = {
    pass: "",
    fail: " WARNING: this message failed the sender check. The address may be forged.",
    unknown: " The sender's domain did not confirm this address.",
  }[dmarc];
  return `${LINE_START} from ${from} to ${station}.${target}${warning}]`;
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

/** A reply is quoted in a blockquote. A forwarded message stands in a gmail_quote block without one. */
const isQuote = (element: Element) =>
  element.tagName === "blockquote" ||
  (classes(element).includes("gmail_quote") && !element.childNodes.some((node) => node.nodeName === "blockquote"));

function descendants(parent: ParentNode, enter: (element: Element) => boolean = () => true): Element[] {
  return (parent.childNodes as Node[])
    .filter(isElement)
    .flatMap((element) => (enter(element) ? [element, ...descendants(element, enter)] : []));
}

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
  const own = descendants(document, (element) => !isQuote(element));
  const marked = own.filter(
    // A block that also holds quoted mail is more than a signature, so it stays.
    (element) => isGmailSignature(element) && !descendants(element).some(isQuote),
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
  const removed = contentIds(marked.flatMap((element) => [element, ...descendants(element)]));
  marked.forEach(detach);
  const shown = contentIds(descendants(document));
  return removed.filter((id) => !shown.includes(id));
}

const UNSEEN = new Set(["head", "script", "style", "noscript", "template", "title"]);
const BLOCKS = new Set(
  "address article aside center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul".split(
    " ",
  ),
);
const PARAGRAPHS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);

const textOf = (parent: ParentNode): string =>
  (parent.childNodes as Node[])
    .map((node) => (node.nodeName === "#text" ? (node as TextNode).value : isElement(node) ? textOf(node) : ""))
    .join("");

/** The web address of a link in angle brackets, unless the link text already shows it. */
function linkTarget(link: Element): string {
  const target = attributeOf(link, "href").trim();
  return /^https?:/i.test(target) && !textOf(link).includes(target) ? ` <${target}>` : "";
}

/** The plain text of an answer: one line for each block, ">" before quoted lines, and the target of a link. */
function plainText(root: ParentNode): string {
  // Pieces and two notes about the end of the text, because a search in the whole text for each block is slow.
  const pieces: string[] = [];
  let newlines = Infinity;
  let afterSpace = true;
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
  const visit = (parent: ParentNode, preformatted: boolean) => {
    for (const node of parent.childNodes as Node[]) {
      if (node.nodeName === "#text") (preformatted ? add : addWords)((node as TextNode).value);
      if (!isElement(node) || UNSEEN.has(node.tagName)) continue;
      const name = node.tagName;
      if (name === "br") lineBreaks(newlines + 1);
      else if (name === "img") addWords(attributeOf(node, "alt") && `[image: ${attributeOf(node, "alt")}]`);
      else if (name === "blockquote") {
        lineBreaks(1);
        const lines = plainText(node).split("\n");
        add(lines.map((line) => `${line.startsWith(">") ? ">" : "> "}${line}\n`).join(""));
      } else {
        const gap = PARAGRAPHS.has(name) ? 2 : BLOCKS.has(name) ? 1 : 0;
        if (gap) lineBreaks(gap);
        if (name === "li") add("- ");
        visit(node, preformatted || name === "pre");
        if (name === "a") addWords(linkTarget(node));
        if (name === "td" || name === "th") addWords(" ");
        if (gap) lineBreaks(gap);
      }
    }
  };
  visit(root, false);
  const lines = pieces
    .join("")
    .replace(/\u00a0/g, " ")
    .split("\n");
  return lines
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+/, "")
    .trimEnd();
}

/** Removes the top line and puts the station address wherever a private address stands. */
export function answerCleaner(privateAddresses: string[], station: string) {
  // A link can hold the address in percent form.
  const forms = privateAddresses.map((address) =>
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
