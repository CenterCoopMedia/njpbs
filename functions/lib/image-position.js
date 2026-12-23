"use strict";

// Removes the GPS position from an image file that is published as staff uploaded it. The
// converted web copy drops the position by itself (functions/media.js). Here only the bytes of
// the position change: the picture data and the credit and copyright fields stay.

const { deflateSync, inflateSync } = require("node:zlib");

const GPS_IFD_TAG = 0x8825;
const TIFF_HEADERS = [Buffer.from("II*\0", "latin1"), Buffer.from("MM\0*", "latin1")];
const EXIF_NAMESPACE = Buffer.from("http://ns.adobe.com/exif/1.0/", "latin1");
const XMP_KEYWORD = Buffer.from("XML:com.adobe.xmp\0", "latin1");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Bytes in one value of each EXIF type.
const TYPE_BYTES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
// How much of the XMP is read for one GPS field. No GPS field is close to this size.
const MAX_FIELD_BYTES = 4096;
const MAX_XMP_BYTES = 4 * 1024 * 1024;
// Far more GPS names than the XMP of a photo has.
const MAX_XMP_NAMES = 1000;

function* positionsOf(bytes, text) {
  for (let at = bytes.indexOf(text); at >= 0; at = bytes.indexOf(text, at + 1)) yield at;
}

/** The entries of an EXIF directory, or null when it does not fit in the file or the budget. */
function directoryAt(tiff, offset, little, budget) {
  if (offset < 8 || offset + 2 > tiff.length) return null;
  const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const count = u16(offset);
  const end = offset + 2 + count * 12;
  if (count < 1 || end > tiff.length) return null;
  budget.exifBytes -= count * 12;
  if (budget.exifBytes < 0) return null;
  const entries = Array.from({ length: count }, (_, index) => {
    const at = offset + 2 + index * 12;
    return { tag: u16(at), type: u16(at + 2), count: u32(at + 4), value: u32(at + 8) };
  });
  return { offset, end, entries };
}

/** The byte ranges that hold a GPS position in the EXIF block that starts here. */
function exifPositionRanges(bytes, start, budget) {
  const tiff = bytes.subarray(start);
  if (tiff.length < 8) return [];
  const little = tiff[0] === 0x49;
  const main = directoryAt(tiff, little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4), little, budget);
  const pointer = main?.entries.find(({ tag, count }) => tag === GPS_IFD_TAG && count === 1);
  const gps = pointer && directoryAt(tiff, pointer.value, little, budget);
  const ranges = gps ? [[start + gps.offset, start + gps.end]] : [];
  for (const { type, count, value } of gps?.entries ?? []) {
    const size = TYPE_BYTES[type] * count;
    // A value of four bytes or fewer is inside its entry.
    if (size > 4 && value >= 8 && value + size <= tiff.length) {
      budget.exifBytes -= size;
      ranges.push([start + value, start + value + size]);
    }
  }
  // Over the budget the directories overlap, which no camera writes. The block loses its header,
  // so nothing in it can be read.
  return budget.exifBytes < 0 ? [[start, start + 4]] : ranges;
}

/** The names that XMP gives the EXIF namespace here. An empty name is the default namespace. */
function exifPrefixes(bytes, budget) {
  const prefixes = new Set();
  for (const at of positionsOf(bytes, EXIF_NAMESPACE)) {
    budget.xmpNames -= 1;
    if (budget.xmpNames < 0) break;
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

/** The byte ranges of every XMP GPS value, or null when the file has too many names to read. */
function xmpPositionRanges(bytes, budget) {
  const prefixes = exifPrefixes(bytes, budget);
  const ranges = [];
  for (const start of ["<GPS", ":GPS"]) {
    for (const at of positionsOf(bytes, Buffer.from(start, "latin1"))) {
      budget.xmpNames -= 1;
      if (budget.xmpNames < 0) return null;
      const before = bytes.toString("latin1", Math.max(0, at - 200), at);
      const prefix = start === "<GPS" ? "" : /[^\s=:"'<>/]*$/.exec(before)[0];
      // The default namespace names elements only.
      const name = prefix ? at - prefix.length : at + 1;
      if (prefixes.has(prefix) && name > 0 && (prefix || start === "<GPS")) ranges.push(...xmpValueRanges(bytes, name));
    }
  }
  return budget.xmpNames < 0 ? null : ranges;
}

/** Blanks every XMP text with a GPS name in it. Text has no control byte and no 0xFF. */
function dropXmp(bytes) {
  const isText = (byte) => (byte >= 0x20 && byte !== 0xff) || byte === 0x09 || byte === 0x0a || byte === 0x0d;
  let done = 0;
  for (let at = bytes.indexOf("GPS"); at >= 0; at = bytes.indexOf("GPS", done)) {
    let start = at;
    let end = at;
    while (start > done && isText(bytes[start - 1])) start -= 1;
    while (end < bytes.length && isText(bytes[end])) end += 1;
    const text = bytes.subarray(start, end);
    const [first, last] = [text.indexOf("<"), text.lastIndexOf(">")];
    if (first >= 0 && last > first) text.fill(" ", first, last + 1);
    done = end;
  }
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
function blanked(bytes, budget) {
  const cleaned = Buffer.from(bytes);
  for (const header of TIFF_HEADERS) {
    for (const start of positionsOf(bytes, header)) {
      for (const [from, to] of exifPositionRanges(bytes, start, budget)) cleaned.fill(0, from, to);
    }
  }
  const xmp = xmpPositionRanges(bytes, budget);
  if (xmp) for (const [from, to] of xmp) cleaned.fill(" ", from, to);
  else dropXmp(cleaned);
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

/** A PNG part, its name first, without a position. Null for XMP that is too large to read. */
function blankedPngPart(part, budget) {
  const start = compressedXmpStart(part);
  if (!start) return part.toString("latin1", 0, 4) === "IDAT" ? part : blanked(part, budget);
  try {
    const text = inflateSync(part.subarray(start), { maxOutputLength: Math.max(1, budget.unpackedBytes) });
    budget.unpackedBytes -= text.length;
    const cleaned = blanked(text, budget);
    return cleaned === text ? part : Buffer.concat([part.subarray(0, start), deflateSync(cleaned)]);
  } catch (error) {
    // Damaged text is not readable for others either. The part holds no picture data.
    return error.code === "ERR_BUFFER_TOO_LARGE" ? null : part;
  }
}

/** Each PNG part carries its length and a checksum, so a changed part needs new ones. */
function blankedPng(bytes, budget) {
  const parts = [bytes.subarray(0, 8)];
  let changed = false;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 8 + bytes.readUInt32BE(at);
    if (end + 4 > bytes.length) break;
    const part = bytes.subarray(at + 4, end);
    const cleaned = blankedPngPart(part, budget);
    if (cleaned === part) parts.push(bytes.subarray(at, end + 4));
    else changed = true;
    if (cleaned && cleaned !== part) {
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
  // The work is limited for the whole file. The parts of an EXIF block do not overlap, so they
  // are never larger than the file.
  const budget = { exifBytes: buffer.length, xmpNames: MAX_XMP_NAMES, unpackedBytes: MAX_XMP_BYTES };
  return buffer.subarray(0, 8).equals(PNG_SIGNATURE) ? blankedPng(buffer, budget) : blanked(buffer, budget);
}

module.exports = { withoutPosition };
