"use strict";

// Fields for logging a caught error: its name, code and message, with secret
// values removed. A log line with only the name hid the cause of the plugin
// status 500 (FAILED_PRECONDITION, missing index) on Dec. 14, 2026.

const MAX_MESSAGE_LENGTH = 500;

function redactSecrets(value) {
  return value
    .replace(/\b(authorization)\s*[:=]\s*[^\n]+/gi, "$1: [redacted]")
    .replace(/\b(cookie|set-cookie)\s*[:=]\s*[^\n]+/gi, "$1=[redacted]")
    .replace(
      /(^|[^A-Za-z0-9])((?:(?:access|refresh|id|auth|session)[_ -]?)?(?:api[_ -]?key|token|secret|password))\s*[:=]\s*[^\n&]+/gi,
      "$1$2=[redacted]",
    )
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(
      /\b(?:gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-|sk-|pk_live_|rk_live_)[A-Za-z0-9._-]{12,}\b/g,
      "[redacted token]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted token]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted email]");
}

// Provider messages can carry a credential of any shape. Any long unbroken
// token-like run is removed, so a shape the list above misses stays out too.
const LONG_RUN = /[A-Za-z0-9_\-.+/=~]{24,}/g;
// Parsers quote the input they refused (JSON.parse: Unexpected token 'p',
// "private tr"... is not valid JSON), and that input can be private text such
// as a transcript. Everything from the first quote to the last goes, before
// the secret patterns can consume a quote.
const QUOTED = /["'`][\s\S]*["'`]/;

const clean = (text, length) =>
  redactSecrets(text.replace(QUOTED, "[redacted]")).replace(LONG_RUN, "[redacted]").slice(0, length);

function errorLogFields(error) {
  const code = error?.code ?? error?.cause?.code;
  // Prefixed keys: firebase-functions/logger replaces a structured `message`
  // with the log line's own text, and callers add their own fields beside these.
  return {
    errorName: typeof error?.name === "string" ? clean(error.name, 100) : typeof error,
    errorCode: typeof code === "number" ? code : typeof code === "string" ? clean(code, 100) : null,
    errorMessage: typeof error?.message === "string" ? clean(error.message, MAX_MESSAGE_LENGTH) : "",
  };
}

module.exports = { errorLogFields, redactSecrets };
