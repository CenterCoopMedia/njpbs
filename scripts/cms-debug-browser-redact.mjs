// Every MCP message the signed-in browser sends passes through this one point.
// Playwright MCP prints raw request and response headers, URLs and bodies
// (browser_network_request), so credentials in them are replaced here.
// The rules match names, not known values, so a new token header or field is
// covered without a new entry.
const SENSITIVE_NAME = /authori[sz]ation|cookie|token|secret|passw(?:or)?d|session|appcheck|api[-_]?key|jwt|assertion|signature|credential|oobcode|^(?:key|sig|code|auth)$/i;
const MASK = '[redacted]';
// Tools whose output is an image or PDF may still write a file. Any other
// tool returns its text inline, so the redactor sees it before the client.
const FILE_OUTPUT_TOOLS = new Set(['browser_take_screenshot', 'browser_pdf_save']);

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
    // URL query, fragment and form parameters.
    .replace(/([?&#;])([^=&#\s"'<>]+)=([^&#\s"'<>]*)/g,
      (pair, sep, name) => sensitive(name) ? sep + name + '=' + MASK : pair)
    // JSON string fields in request and response bodies.
    .replace(/"((?:[^"\\\n]|\\.)*)"(\s*:\s*)"(?:[^"\\\n]|\\.)*"/g,
      (pair, name, colon) => sensitive(name) ? `"${name}"${colon}"${MASK}"` : pair)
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

function keepTextInline(message) {
  const params = message?.method === 'tools/call' ? message.params : undefined;
  if (params?.arguments && !FILE_OUTPUT_TOOLS.has(params.name)) delete params.arguments.filename;
  return message;
}

// Wrap an MCP server transport before connect(): outgoing messages are
// redacted, and incoming tool calls cannot move text output into a file.
export function redactingTransport(transport) {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => send(redactValue(message), options);
  let handler;
  Object.defineProperty(transport, 'onmessage', {
    configurable: true,
    get: () => handler,
    set: next => {
      handler = typeof next === 'function' ? (message, extra) => next(keepTextInline(message), extra) : next;
    },
  });
  return transport;
}
