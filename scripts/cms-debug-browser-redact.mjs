// Credentials in the signed-in browser's MCP output are replaced at two points:
// every message to the client, and every text file the server writes (network
// and console logs, page snapshots). Playwright MCP prints raw request and
// response headers, URLs and bodies (browser_network_request). The rules
// match names, not known values, so a new token header or field is covered
// without a new entry.
import fs from 'node:fs';

const SENSITIVE_NAME = /authori[sz]ation|cookie|token|secret|passw(?:or)?d|session|appcheck|api[-_]?key|jwt|assertion|signature|credential|oobcode|^(?:key|sig|code|auth)$/i;
const MASK = '[redacted]';
const LITERAL = String.raw`"(?:[^"\\\n]|\\.)*"`;
const JSON_STRING_FIELD = new RegExp(`(${LITERAL})(\\s*:\\s*)(${LITERAL})|(${LITERAL})`, 'g');
// HAR and similar records name a field in one property and hold it in another.
const NAME_VALUE_RECORDS = [
  new RegExp(`("name"\\s*:\\s*)(${LITERAL})(\\s*,\\s*"value"\\s*:\\s*)(${LITERAL})`, 'g'),
  new RegExp(`("value"\\s*:\\s*)(${LITERAL})(\\s*,\\s*"name"\\s*:\\s*)(${LITERAL})`, 'g'),
];

const decodeLiteral = literal => {
  try { return JSON.parse(literal); } catch { return undefined; }
};

function redactLiteral(literal) {
  const text = decodeLiteral(literal);
  if (typeof text !== 'string') return literal;
  const redacted = redactText(text);
  return redacted === text ? literal : JSON.stringify(redacted);
}

const sensitive = name => {
  let decoded = name;
  try { decoded = decodeURIComponent(name); } catch {}
  return SENSITIVE_NAME.test(decoded);
};

export function redactText(text) {
  const [nameFirst, valueFirst] = NAME_VALUE_RECORDS;
  return text
    .replace(nameFirst, (record, lead, name, middle, value) =>
      sensitive(decodeLiteral(name) ?? '') ? lead + name + middle + JSON.stringify(MASK) : record)
    .replace(valueFirst, (record, lead, value, middle, name) =>
      sensitive(decodeLiteral(name) ?? '') ? lead + JSON.stringify(MASK) + middle + name : record)
    // JSON string fields first, while their escapes are intact. A string that
    // itself holds JSON or other text, such as a serialized evaluate result,
    // is decoded and redacted the same way.
    .replace(JSON_STRING_FIELD, (pair, key, colon, value, lone) => {
      if (lone) return redactLiteral(lone);
      return sensitive(decodeLiteral(key) ?? '') ? key + colon + JSON.stringify(MASK) : key + colon + redactLiteral(value);
    })
    // Header lines, as Playwright MCP renders them: "name: value", also after
    // console prefixes such as "[   12ms] [LOG] ".
    .replace(/^([ \t]*(?:[-*][ \t]+)?(?:\[[^\]\n]*\][ \t]*)*)([A-Za-z0-9!#$%&'*+.^_`|~-]+)([ \t]*:[ \t]*)(\S.*)$/gm,
      (line, lead, name, colon) => sensitive(name) ? lead + name + colon + MASK : line)
    // URL query and fragment parameters, form bodies, cookie strings and log text.
    .replace(/(^|[?&#;\s][ \t]*)([^=&#;\s"'<>\\]+)=("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|(?:[^&#;\s"'<>\\]|\\+(?![\\"']))*)/gm,
      (pair, sep, name) => sensitive(name) ? sep + name + '=' + MASK : pair)
    // Credentials outside a named field.
    .replace(/\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/g, '$1 ' + MASK)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, MASK);
}

function redactValue(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item)]));
  }
  return value;
}

// Wrap an MCP server transport before connect(): every outgoing message is redacted.
export function redactingTransport(transport) {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => send(redactValue(message), options);
  return transport;
}

// Redact every string this process writes to a file until the returned
// function is called. The serving process writes only MCP output files, and
// the client can read those directly. Binary writes (screenshots, PDFs,
// response bodies with a binary type) are unchanged. Trace and HAR files are
// written as buffers and stay raw by decision: staff debugging needs complete
// performance traces. They stay in the session's private 0700 output
// directory, and MCP prints only their paths.
export function redactWrittenText() {
  const targets = [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs.promises, 'writeFile'], [fs.promises, 'appendFile']];
  const originals = targets.map(([owner, name]) => owner[name]);
  targets.forEach(([owner, name], index) => {
    owner[name] = (file, data, ...rest) => originals[index].call(owner, file, typeof data === 'string' ? redactText(data) : data, ...rest);
  });
  return () => targets.forEach(([owner, name], index) => { owner[name] = originals[index]; });
}
