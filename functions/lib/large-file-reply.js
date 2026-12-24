"use strict";

const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createGzip } = require("node:zlib");
const { acceptsGzip } = require("./public-decision-cache");

/** From this size a background file leaves in parts (#2091). The reply for a 5.3 MB search file was
 * in memory as bytes, two Response copies, base64, JSON and gzip at once, and stopped an instance. */
const LARGE_FILE_BYTES = 1024 * 1024;
// A multiple of three bytes, so the base64 parts join without padding between them.
const PART_BYTES = 48 * 1024;

/** Cuts the JSON of an answer with empty `bytes` where the base64 text goes.
 * @returns {[string, string]} */
function cut(answer) {
  // Only the fixed `kind` may come before the bytes: any other text could hold the same characters.
  const before = '{"kind":"background","bytes":"';
  const json = JSON.stringify(answer);
  if (!json.startsWith(`${before}"`)) throw new Error("Invalid large file reply");
  return [before, json.slice(before.length)];
}

function* jsonParts([before, after], bytes) {
  yield before;
  for (let start = 0; start < bytes.length; start += PART_BYTES)
    yield bytes.toString("base64", start, start + PART_BYTES);
  yield after;
}

/** Sends the JSON of `{ ...answer, bytes: <base64 of bytes> }`, the same text as a normal reply, with
 * only the file and the packed reply in memory. `answer.bytes` is empty. The reply has a length: a
 * function may stream only 10 MB, and a file may have 16 MiB. */
async function sendLargeFile(req, res, answer, bytes) {
  const text = cut(answer);
  /** @type {Iterable<string | Buffer>} */
  let parts = jsonParts(text, bytes);
  let length = Buffer.byteLength(text[0]) + Buffer.byteLength(text[1]) + Math.ceil(bytes.length / 3) * 4;
  const gzip = acceptsGzip(req);
  if (gzip) {
    const packed = [];
    length = 0;
    await pipeline(Readable.from(parts, { highWaterMark: 1 }), createGzip(), async (source) => {
      for await (const part of source) {
        packed.push(part);
        length += part.length;
      }
    });
    parts = packed;
  }
  res.set("Vary", "Accept-Encoding");
  res.set("Content-Type", "application/json; charset=utf-8");
  if (gzip) res.set("Content-Encoding", "gzip");
  res.set("Content-Length", String(length));
  res.status(200);
  await pipeline(Readable.from(parts, { highWaterMark: 1 }), res);
}

module.exports = { LARGE_FILE_BYTES, PART_BYTES, sendLargeFile };
