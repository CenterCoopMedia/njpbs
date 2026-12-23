"use strict";

// Removes the GPS position from an image file that is published as staff uploaded it. The
// converted web copy drops the position by itself (functions/media.js). Here only the bytes of
// the position change: the picture data and the credit and copyright fields stay.

const { deflateSync, inflateSync } = require("node:zlib");

const GPS_IFD_TAG = 0x8825;
const LAST_GPS_TAG = 0x1f;
const TIFF_HEADERS = [Buffer.from("II*\0", "latin1"), Buffer.from("MM\0*", "latin1")];
const EXIF_NAMESPACE = Buffer.from("http://ns.adobe.com/exif/1.0/", "latin1");
const XMP_KEYWORD = Buffer.from("XML:com.adobe.xmp\0", "latin1");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Bytes in one value of each EXIF type.
const TYPE_BYTES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
// No GPS field is close to this size. A longer range is not a GPS field.
const MAX_FIELD_BYTES = 4096;
const MAX_XMP_BYTES = 4 * 1024 * 1024;

function* positionsOf(bytes, text) {
  for (let at = bytes.indexOf(text); at >= 0; at = bytes.indexOf(text, at + 1)) yield at;
}

/** The entries of an EXIF directory, or null when the bytes at the offset are not one. */
function directoryAt(tiff, offset, little) {
  if (offset < 8 || offset + 2 > tiff.length) return null;
  const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const count = u16(offset);
  const end = offset + 2 + count * 12;
  if (count < 1 || end > tiff.length) return null;
  const entries = Array.from({ length: count }, (_, index) => {
    const at = offset + 2 + index * 12;
    return { tag: u16(at), type: u16(at + 2), count: u32(at + 4), value: u32(at + 8) };
  });
  return entries.every(({ type }) => type in TYPE_BYTES) ? { offset, end, entries } : null;
}

/** The byte ranges that hold a GPS position in the EXIF block that starts here. */
function exifPositionRanges(bytes, start) {
  const tiff = bytes.subarray(start);
  if (tiff.length < 8) return [];
  const little = tiff[0] === 0x49;
  const main = directoryAt(tiff, little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4), little);
  const pointer = main?.entries.find(({ tag, type, count }) => tag === GPS_IFD_TAG && type === 4 && count === 1);
  const gps = pointer && directoryAt(tiff, pointer.value, little);
  if (!gps || gps.entries.some(({ tag }) => tag > LAST_GPS_TAG)) return [];
  const values = gps.entries.flatMap(({ type, count, value }) => {
    const size = TYPE_BYTES[type] * count;
    // A value of four bytes or fewer is inside its entry.
    return size > 4 && size <= MAX_FIELD_BYTES && value >= 8 && value + size <= tiff.length
      ? [[start + value, start + value + size]]
      : [];
  });
  return [[start + gps.offset, start + gps.end], ...values];
}

/** The names that XMP gives the EXIF namespace here. An empty name is the default namespace. */
function exifPrefixes(bytes) {
  const prefixes = new Set();
  for (const at of positionsOf(bytes, EXIF_NAMESPACE)) {
    const before = bytes.toString("latin1", Math.max(0, at - 200), at);
    const declaration = /\sxmlns(?::([^\s=:"'<>/]+))?\s*=\s*["']$/.exec(before);
    if (declaration) prefixes.add(declaration[1] ?? "");
  }
  // The usual name counts also when its declaration is damaged or in another part of the file.
  return prefixes.add("exif");
}

/** The byte ranges of the value of one XMP GPS property, as an attribute or as an element. */
function xmpValueRanges(bytes, at) {
  const before = bytes.toString("latin1", at - 1, at);
  const text = bytes.toString("latin1", at, at + MAX_FIELD_BYTES);
  const name = /^[^\s=<>"'/]+/.exec(text)[0];
  if (before === "<") {
    const end = text.indexOf(`</${name}`);
    // Every text inside the element, also when the value has a description around it.
    return end < 0
      ? []
      : [...text.slice(0, end + 1).matchAll(/>([^<>]+)(?=<)/g)].map(({ 1: value, index }) => [
          at + index + 1,
          at + index + 1 + value.length,
        ]);
  }
  const attribute = /\s/.test(before) && /^\s*=\s*(?:"([^"<]+)"|'([^'<]+)')/.exec(text.slice(name.length));
  if (!attribute) return [];
  const end = at + name.length + attribute[0].length - 1;
  return [[end - (attribute[1] ?? attribute[2]).length, end]];
}

function xmpPositionRanges(bytes) {
  return [...exifPrefixes(bytes)].flatMap((prefix) =>
    // The default namespace names elements only.
    [...positionsOf(bytes, Buffer.from(prefix ? `${prefix}:GPS` : "<GPS", "latin1"))]
      .map((at) => (prefix ? at : at + 1))
      .filter((at) => at > 0)
      .flatMap((at) => xmpValueRanges(bytes, at)),
  );
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The same bytes with every position in plain XMP and EXIF blanked, or the bytes themselves. */
function blanked(bytes) {
  const exif = TIFF_HEADERS.flatMap((header) => [...positionsOf(bytes, header)]).flatMap((start) =>
    exifPositionRanges(bytes, start),
  );
  const xmp = xmpPositionRanges(bytes);
  if (!exif.length && !xmp.length) return bytes;
  const cleaned = Buffer.from(bytes);
  for (const [start, end] of exif) cleaned.fill(0, start, end);
  for (const [start, end] of xmp) cleaned.fill(" ", start, end);
  return cleaned.equals(bytes) ? bytes : cleaned;
}

/** Where the compressed text of a PNG part starts, or 0 for a part without compressed XMP. */
function compressedXmpStart(part) {
  if (part.indexOf(XMP_KEYWORD) !== 4) return 0;
  const start = 4 + XMP_KEYWORD.length;
  const kind = part.toString("latin1", 0, 4);
  if (kind === "zTXt") return start + 1;
  if (kind !== "iTXt" || part[start] !== 1) return 0;
  // A language and a translated name follow, each closed by a zero byte.
  const language = part.indexOf(0, start + 2);
  return language < 0 ? 0 : part.indexOf(0, language + 1) + 1;
}

/** A PNG part, its name first, without a position. */
function blankedPngPart(part) {
  const start = compressedXmpStart(part);
  if (!start) return part.toString("latin1", 0, 4) === "IDAT" ? part : blanked(part);
  try {
    const text = inflateSync(part.subarray(start), { maxOutputLength: MAX_XMP_BYTES });
    const cleaned = blanked(text);
    return cleaned === text ? part : Buffer.concat([part.subarray(0, start), deflateSync(cleaned)]);
  } catch {
    // Damaged text is not readable for others either.
    return part;
  }
}

/** Each PNG part carries its length and a checksum, so a changed part needs new ones. */
function blankedPng(bytes) {
  const parts = [bytes.subarray(0, 8)];
  let changed = false;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 8 + bytes.readUInt32BE(at);
    if (end + 4 > bytes.length) break;
    const part = bytes.subarray(at + 4, end);
    const cleaned = blankedPngPart(part);
    if (cleaned === part) parts.push(bytes.subarray(at, end + 4));
    else {
      changed = true;
      const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
      length.writeUInt32BE(cleaned.length - 4);
      checksum.writeUInt32BE(crc32(cleaned));
      parts.push(length, cleaned, checksum);
    }
    at = end + 4;
  }
  return changed ? Buffer.concat([...parts, bytes.subarray(at)]) : bytes;
}

/** The same image without its GPS position. An image without one is returned as it is. */
function withoutPosition(buffer) {
  return buffer.subarray(0, 8).equals(PNG_SIGNATURE) ? blankedPng(buffer) : blanked(buffer);
}

module.exports = { withoutPosition };
