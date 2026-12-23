// Credentials in the signed-in browser's MCP output are replaced at two points:
// every message to the client, and every text file the server writes (network
// and console logs, page snapshots). Playwright MCP prints raw request and
// response headers, URLs and bodies (browser_network_request). The rules
// match names, not known values, so a new token header or field is covered
// without a new entry.
import fs from "node:fs";

const SENSITIVE_NAME =
  /authori[sz]ation|cookie|token|secret|passw(?:or)?d|session|appcheck|api[-_]?key|jwt|assertion|signature|credential|oobcode|pairing/i;
// Short generic names hold credentials (enrollment and OAuth codes, API keys).
// A "code" also holds application error codes such as "session_expired": that
// value, lowercase words joined by underscores, stays readable under "code"
// only, and so do the fixed Firestore status codes. Any other value, and every
// key, sig or auth value, is masked.
// Enrollment codes never contain an underscore
// (functions/live-production-enrollment.js).
const SHORT_NAME = /^(?:key|sig|code|auth)$/i;
const ERROR_CODE = /^[a-z]+(?:_[a-z]+)+$/;
const FIRESTORE_CODE =
  /^(?:cancelled|unknown|invalid-argument|deadline-exceeded|not-found|already-exists|permission-denied|unauthenticated|resource-exhausted|failed-precondition|aborted|out-of-range|unimplemented|internal|unavailable|data-loss)$/;
const MASK = "[redacted]";
const LITERAL = String.raw`"(?:[^"\\\n]|\\.)*"`;
const JSON_STRING_FIELD = new RegExp(`(${LITERAL})(\\s*:\\s*)(${LITERAL})|(${LITERAL})`, "g");
// HAR records and Playwright's trace protocol name a field in one property
// and hold it in another: {"name":"x","value":"y"} or {"k":"x","v":{"s":"y"}}.
const RECORD_VALUE = `(?:${LITERAL}|\\{\\s*"s"\\s*:\\s*${LITERAL}\\s*\\})`;
const NAME_VALUE_RECORDS = [
  new RegExp(`("(?:name|k)"\\s*:\\s*)(${LITERAL})(\\s*,\\s*"(?:value|v)"\\s*:\\s*)(${RECORD_VALUE})`, "g"),
  new RegExp(`("(?:value|v)"\\s*:\\s*)(${RECORD_VALUE})(\\s*,\\s*"(?:name|k)"\\s*:\\s*)(${LITERAL})`, "g"),
];
const maskRecordValue = (value) => (value.startsWith("{") ? `{"s":${JSON.stringify(MASK)}}` : JSON.stringify(MASK));

const decodeLiteral = (literal) => {
  try {
    return JSON.parse(literal);
  } catch {
    return undefined;
  }
};

function redactLiteral(literal) {
  const text = decodeLiteral(literal);
  if (typeof text !== "string") return literal;
  const redacted = redactText(text);
  return redacted === text ? literal : JSON.stringify(redacted);
}

// value is the decoded value, when known.
const sensitive = (name, value) => {
  let decoded;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    decoded = name;
  }
  if (SENSITIVE_NAME.test(decoded)) return true;
  if (!SHORT_NAME.test(decoded)) return false;
  const readable = typeof value === "string" && (ERROR_CODE.test(value) || FIRESTORE_CODE.test(value));
  return !(/^code$/i.test(decoded) && readable);
};
const recordText = (value) =>
  decodeLiteral(value.startsWith("{") ? value.slice(value.indexOf(":") + 1, value.lastIndexOf("}")) : value);

// A credential-named JSON field masks its whole value for any type: an array,
// object, number, boolean or null as well as a string. String values keep the
// rules below. Literals are consumed in order so a quote inside a string
// cannot start a false key.
const KEYED_LITERAL = new RegExp(`(${LITERAL})(\\s*:\\s*)?`, "g");
const SCALAR = /-?[0-9][0-9.eE+-]*|true\b|false\b|null\b/y;

function jsonValueEnd(text, start) {
  if (text[start] !== "[" && text[start] !== "{") {
    SCALAR.lastIndex = start;
    return SCALAR.exec(text) ? SCALAR.lastIndex : start;
  }
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) return i + 1;
  }
  return text.length; // a cut value stays masked to the end
}

function maskStructuredFields(text) {
  let out = "";
  let last = 0;
  let match;
  KEYED_LITERAL.lastIndex = 0;
  while ((match = KEYED_LITERAL.exec(text))) {
    const [whole, key, colon] = match;
    const start = match.index + whole.length;
    if (!colon || !sensitive(decodeLiteral(key) ?? "")) continue;
    const end = jsonValueEnd(text, start);
    if (end === start) continue;
    out += text.slice(last, start) + JSON.stringify(MASK);
    last = KEYED_LITERAL.lastIndex = end;
  }
  return out + text.slice(last);
}

// URL query and fragment parameters, form bodies, cookie strings and log text.
// A name may hold / and :, so a URL path with "=" (https://host/a=b?token=x)
// or a URL-valued parameter (next=/x?token=x) could take a later parameter as
// its value. An unquoted value under a readable name ends at a "?" that starts
// another name=; under a credential name the mask runs to the value's full end
// (password=a?b=c). Masked text is skipped, so the scan stays linear.
const PARAM =
  /(^|[?&#;\s][ \t]*)([^=&#;?\s"'<>\\]+)=("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|(?:[^?&#;\s"'<>\\]|\?(?![^=&#;?\s"'<>\\]+=)|\\+(?![\\"']))*)/gm;
const VALUE_REST = /(?:[^&#;\s"'<>\\]|\\+(?![\\"']))*/y;

function redactParams(text) {
  let out = "";
  let last = 0;
  let match;
  PARAM.lastIndex = 0;
  while ((match = PARAM.exec(text))) {
    const [pair, sep, name, value] = match;
    if (!sensitive(name)) continue;
    let end = match.index + pair.length;
    if (!/^["']/.test(value)) {
      VALUE_REST.lastIndex = end;
      VALUE_REST.exec(text);
      end = VALUE_REST.lastIndex;
    }
    // The error-code exception reads the full value, which holds no "?" when
    // it differs from the short one, so a kept value is never rescanned.
    if (!sensitive(name, value + text.slice(match.index + pair.length, end))) continue;
    out += text.slice(last, match.index) + sep + name + "=" + MASK;
    last = PARAM.lastIndex = end;
  }
  return out + text.slice(last);
}

export function redactText(text) {
  const [nameFirst, valueFirst] = NAME_VALUE_RECORDS;
  const fields = maskStructuredFields(text)
    .replace(nameFirst, (record, lead, name, middle, value) =>
      sensitive(decodeLiteral(name) ?? "", recordText(value)) ? lead + name + middle + maskRecordValue(value) : record,
    )
    .replace(valueFirst, (record, lead, value, middle, name) =>
      sensitive(decodeLiteral(name) ?? "", recordText(value)) ? lead + maskRecordValue(value) + middle + name : record,
    )
    // JSON string fields first, while their escapes are intact. A string that
    // itself holds JSON or other text, such as a serialized evaluate result,
    // is decoded and redacted the same way.
    .replace(JSON_STRING_FIELD, (pair, key, colon, value, lone) => {
      if (lone) return redactLiteral(lone);
      return sensitive(decodeLiteral(key) ?? "", decodeLiteral(value))
        ? key + colon + JSON.stringify(MASK)
        : key + colon + redactLiteral(value);
    })
    // Header lines, as Playwright MCP renders them: "name: value", also after
    // console prefixes such as "[   12ms] [LOG] ".
    .replace(
      /^([ \t]*(?:[-*][ \t]+)?(?:\[[^\]\n]*\][ \t]*)*)([A-Za-z0-9!#$%&'*+.^_`|~-]+)([ \t]*:[ \t]*)(\S.*)$/gm,
      (line, lead, name, colon, value) => (sensitive(name, value.trim()) ? lead + name + colon + MASK : line),
    );
  return (
    redactParams(fields)
      // Credentials outside a named field.
      .replace(/\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/g, "$1 " + MASK)
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, MASK)
  );
}

// MCP carries binary content as base64: "data" on image and audio parts, "blob"
// on resource contents. Text rules would read base64 as name=value pairs and
// break it (a screenshot failed with "Invalid Base64 string"), so binary stays
// unchanged, as redactWrite leaves binary files.
const binaryField = (owner, key) =>
  (key === "data" && (owner.type === "image" || owner.type === "audio")) ||
  (key === "blob" && typeof owner.uri === "string");

function redactValue(value) {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, binaryField(value, key) ? item : redactValue(item)]),
    );
  }
  return value;
}

// Wrap an MCP server transport before connect(): every outgoing message is redacted.
export function redactingTransport(transport) {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => send(redactValue(message), options);
  return transport;
}

// Redact every text write this process makes until the returned function is
// called. The serving process writes only MCP output files (network reads,
// snapshots, console logs, traces), and the client can read those directly.
// Trace files arrive as buffers, so a buffer that decodes as UTF-8 text (HAR,
// JSON, trace events) is redacted too. Binary data (screenshots, video, PDFs)
// is not valid UTF-8 or holds NUL bytes, and is written unchanged.
const utf8 = new TextDecoder("utf-8", { fatal: true });

function redactWrite(data) {
  if (typeof data === "string") return redactText(data);
  if (!(data instanceof Uint8Array) || data.includes(0)) return data;
  let text;
  try {
    text = utf8.decode(data);
  } catch {
    return data;
  }
  const redacted = redactText(text);
  return redacted === text ? data : Buffer.from(redacted);
}

export function redactWrittenText() {
  const targets = [
    [fs, "writeFileSync"],
    [fs, "appendFileSync"],
    [fs.promises, "writeFile"],
    [fs.promises, "appendFile"],
  ];
  const originals = targets.map(([owner, name]) => owner[name]);
  targets.forEach(([owner, name], index) => {
    owner[name] = (file, data, ...rest) => originals[index].call(owner, file, redactWrite(data), ...rest);
  });
  return () =>
    targets.forEach(([owner, name], index) => {
      owner[name] = originals[index];
    });
}
