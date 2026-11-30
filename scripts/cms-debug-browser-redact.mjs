// Credentials in the signed-in browser's MCP output are replaced at two points:
// every message to the client, and every text file the server writes (network
// and console logs, page snapshots). Playwright MCP prints raw request and
// response headers, URLs and bodies (browser_network_request). The rules
// match names, not known values, so a new token header or field is covered
// without a new entry.
import fs from 'node:fs';

const SENSITIVE_NAME = /authori[sz]ation|cookie|token|secret|passw(?:or)?d|session|appcheck|api[-_]?key|jwt|assertion|signature|credential|oobcode|^(?:key|sig|code|auth)$/i;
const MASK = '[redacted]';

const sensitive = name => {
  let decoded = name;
  try { decoded = decodeURIComponent(name); } catch {}
  return SENSITIVE_NAME.test(decoded);
};

export function redactText(text) {
  return text
    // Header lines, as Playwright MCP renders them: "name: value".
    .replace(/^([ \t]*(?:[-*][ \t]+)?)([A-Za-z0-9!#$%&'*+.^_`|~-]+)([ \t]*:[ \t]*)(\S.*)$/gm,
      (line, lead, name, colon) => sensitive(name) ? lead + name + colon + MASK : line)
    // URL query and fragment parameters, form bodies, cookie strings and log text.
    .replace(/(^|[?&#;\s][ \t]*)([^=&#;\s"'<>]+)=([^&#;\s"'<>]*)/gm,
      (pair, sep, name) => sensitive(name) ? sep + name + '=' + MASK : pair)
    // JSON string fields, also when the JSON is itself inside a JSON string.
    .replace(/(\\*")([A-Za-z0-9_$.-]+)\1(\s*:\s*)\1((?:(?!\1)[^\n])*)\1/g,
      (pair, quote, name, colon) => sensitive(name) ? quote + name + quote + colon + quote + MASK + quote : pair)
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
// response bodies with a binary type) are unchanged.
export function redactWrittenText() {
  const targets = [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs.promises, 'writeFile'], [fs.promises, 'appendFile']];
  const originals = targets.map(([owner, name]) => owner[name]);
  targets.forEach(([owner, name], index) => {
    owner[name] = (file, data, ...rest) => originals[index].call(owner, file, typeof data === 'string' ? redactText(data) : data, ...rest);
  });
  return () => targets.forEach(([owner, name], index) => { owner[name] = originals[index]; });
}
