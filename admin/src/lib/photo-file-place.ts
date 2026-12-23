import { shootLocationProblem } from "../../../packages/content-core/src/shoot-location";
import { newJerseyTown } from "./shoot-location";

// The city that a photographer or an agency saved in a JPEG (#832), as a place name. The file's
// GPS position and its street or building are never read: both can point to a private home.

// Photo details come before the picture itself, so the start of the file is enough.
const HEAD_BYTES = 1024 * 1024;
const PHOTOSHOP = "Photoshop 3.0\0";
const XMP = "http://ns.adobe.com/xap/1.0/\0";
const PHOTOSHOP_NAMESPACE = "http://ns.adobe.com/photoshop/1.0/";
const RDF_NAMESPACE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const IPTC_RESOURCE = 0x0404;

interface FilePlace {
  city: string;
  state: string;
  country: string;
}

const clean = (text: string | null | undefined) => (text ?? "").replaceAll("\0", "").replace(/\s+/gu, " ").trim();
const startsWith = (bytes: Uint8Array, text: string) =>
  bytes.length >= text.length && [...text].every((letter, index) => bytes[index] === letter.charCodeAt(0));

/** The application segments of a JPEG, up to the picture data. */
function jpegSegments(bytes: Uint8Array): { marker: number; data: Uint8Array }[] {
  const segments: { marker: number; data: Uint8Array }[] = [];
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return segments;
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    // A marker can have fill bytes before it.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > bytes.length) break;
    segments.push({ marker, data: bytes.subarray(at + 4, at + 2 + length) });
    at += 2 + length;
  }
  return segments;
}

/** The IPTC block inside the Photoshop resources, which can run over several segments. */
function iptcBlock(resources: Uint8Array): Uint8Array | null {
  const view = new DataView(resources.buffer, resources.byteOffset, resources.byteLength);
  let at = 0;
  while (at + 12 <= resources.length && startsWith(resources.subarray(at), "8BIM")) {
    const id = view.getUint16(at + 4);
    // The name and the data are each padded to an even length.
    const nameLength = resources[at + 6] + 1;
    const sizeAt = at + 6 + nameLength + (nameLength % 2);
    if (sizeAt + 4 > resources.length) return null;
    const size = view.getUint32(sizeAt);
    const end = sizeAt + 4 + size;
    if (end > resources.length) return null;
    if (id === IPTC_RESOURCE) return resources.subarray(sizeAt + 4, end);
    at = end + (size % 2);
  }
  return null;
}

function decodeIptc(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function iptcPlace(block: Uint8Array): FilePlace {
  const found = new Map<number, string>();
  let at = 0;
  while (at + 5 <= block.length && block[at] === 0x1c) {
    const size = (block[at + 3] << 8) | block[at + 4];
    // Larger values use another length form. No place name needs it.
    if (size & 0x8000 || at + 5 + size > block.length) break;
    const field = block[at + 2];
    if (block[at + 1] === 2 && !found.has(field)) {
      found.set(field, clean(decodeIptc(block.subarray(at + 5, at + 5 + size))));
    }
    at += 5 + size;
  }
  return { city: found.get(90) ?? "", state: found.get(95) ?? "", country: found.get(101) ?? "" };
}

function xmpPlace(xml: string): FilePlace {
  const document = new DOMParser().parseFromString(xml.replaceAll("\0", ""), "application/xml");
  // XMP writes a simple value as an attribute or as an element of the description.
  const value = (name: string) => {
    for (const description of document.getElementsByTagNameNS(RDF_NAMESPACE, "Description")) {
      const text =
        clean(description.getAttributeNS(PHOTOSHOP_NAMESPACE, name)) ||
        clean(description.getElementsByTagNameNS(PHOTOSHOP_NAMESPACE, name)[0]?.textContent);
      if (text) return text;
    }
    return "";
  };
  return { city: value("City"), state: value("State"), country: value("Country") };
}

const isNewJersey = (state: string) => /^(new jersey|n\.?\s?j\.?)$/iu.test(state);
const isUnitedStates = (country: string) => /^(united states( of america)?|u\.?\s?s\.?(\s?a\.?)?)$/iu.test(country);

function placeName({ city, state, country }: FilePlace): string {
  if (!city) return "";
  const town = isNewJersey(state) ? newJerseyTown(city) : null;
  const name =
    town ??
    [city, isNewJersey(state) ? "New Jersey" : state, isUnitedStates(country) ? "" : country]
      .filter(Boolean)
      .join(", ");
  return shootLocationProblem(name) ? "" : name;
}

/** The place name saved in a JPEG, or empty text when it has none or cannot be read. */
export async function photoFilePlace(file: File): Promise<string> {
  if (file.type !== "image/jpeg") return "";
  try {
    const segments = jpegSegments(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
    const resources = segments
      .filter(({ marker, data }) => marker === 0xed && startsWith(data, PHOTOSHOP))
      .flatMap(({ data }) => [...data.subarray(PHOTOSHOP.length)]);
    const block = iptcBlock(Uint8Array.from(resources));
    const xmp = segments.find(({ marker, data }) => marker === 0xe1 && startsWith(data, XMP));
    return (
      (block && placeName(iptcPlace(block))) ||
      (xmp ? placeName(xmpPlace(new TextDecoder().decode(xmp.data.subarray(XMP.length)))) : "")
    );
  } catch {
    // The place is an extra. A file with damaged details still uploads.
    return "";
  }
}
