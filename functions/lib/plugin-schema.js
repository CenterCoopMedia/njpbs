"use strict";

const Ajv2020 = require("ajv/dist/2020").default;
const addFormats = require("ajv-formats").default;

/** A schema may refer only to its own definitions; a remote $ref would load rules Boardwalk never pinned. */
function remoteRef(value) {
  if (Array.isArray(value)) return value.some(remoteRef);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) =>
    key === "$ref" ? typeof item !== "string" || !item.startsWith("#") : remoteRef(item),
  );
}

// One Ajv per schema: a shared instance refuses two schemas with the same $id.
const validators = new Map();
/** Compiles a pinned schema once per digest and mode. Strict mode refuses unknown keywords and formats. */
function schemaValidator({ schema, digest }, { allErrors = false } = {}) {
  const key = `${digest}:${allErrors}`;
  if (!validators.has(key)) {
    const ajv = new Ajv2020({ strict: true, allErrors });
    addFormats(ajv);
    validators.set(key, ajv.compile(schema));
  }
  return validators.get(key);
}

module.exports = { remoteRef, schemaValidator };
