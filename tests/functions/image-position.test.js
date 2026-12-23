import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const functionsRequire = createRequire(new URL("../../functions/package.json", import.meta.url));
const sharp = functionsRequire("sharp");
const { withoutPosition } = functionsRequire("./lib/image-position");
const { readImageCredits } = functionsRequire("./lib/image-credits");
const { inspectUpload, processUploadImage } = functionsRequire("./media");

const GPS = {
  GPSLatitudeRef: "N",
  GPSLatitude: "40/1 44/1 9/1",
  GPSLongitudeRef: "W",
  GPSLongitude: "74/1 10/1 20/1",
};
const CREDITS = { Artist: "Pat Photographer", Copyright: "NJ PBS" };
const xmp = (inner) =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${inner}</rdf:RDF></x:xmpmeta>`;
const NAMESPACES = 'xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"';

function photo(format, { exif, xmpText } = {}) {
  let image = sharp({ create: { width: 32, height: 16, channels: 3, noise: { type: "gaussian", mean: 120, sigma: 30 } } });
  if (exif) image = image.withExif(exif);
  if (xmpText) image = image.withXmp(xmpText);
  return image[format]().toBuffer();
}
const pixels = (buffer) => sharp(buffer).raw().toBuffer();
const holds = (buffer, value) => buffer.includes(Buffer.from(value, "latin1"));
/** The latitude 40/1 as EXIF stores it, in both byte orders. */
const latitude = [Buffer.from([40, 0, 0, 0, 1, 0, 0, 0, 44, 0, 0, 0]), Buffer.from([0, 0, 0, 40, 0, 0, 0, 1, 0, 0, 0, 44])];
const holdsLatitude = (buffer) => latitude.some((value) => buffer.includes(value));

describe("the GPS position of an image that is published unchanged", () => {
  it.each(["jpeg", "png", "webp", "avif"])("leaves a %s file, but not its picture, credit or size", async (format) => {
    const original = await photo(format, { exif: { IFD0: CREDITS, IFD3: GPS } });
    expect(holdsLatitude(original)).toBe(true);
    const cleaned = withoutPosition(original);
    expect(holdsLatitude(cleaned)).toBe(false);
    expect(cleaned).toHaveLength(original.length);
    expect((await pixels(cleaned)).equals(await pixels(original))).toBe(true);
    expect(readImageCredits(await sharp(cleaned).metadata())).toEqual(readImageCredits(await sharp(original).metadata()));
    expect(readImageCredits(await sharp(cleaned).metadata())).toMatchObject({ credit: "Pat Photographer", copyright: "NJ PBS" });
    // Nothing is left to remove, and the first file was not changed in place.
    expect(withoutPosition(cleaned)).toBe(cleaned);
    expect(holdsLatitude(original)).toBe(true);
  });

  it("leaves both ways that XMP writes a position, and keeps its other fields", async () => {
    const attributes = `<rdf:Description ${NAMESPACES} exif:GPSLatitude="40,44.15N" exif:GPSLongitude='74,10.33W' dc:source="Shore desk"/>`;
    const elements = `<rdf:Description ${NAMESPACES}><exif:GPSLatitude>40,44.15N</exif:GPSLatitude><dc:source>Shore desk</dc:source></rdf:Description>`;
    for (const format of ["jpeg", "png", "webp"]) {
      for (const inner of [attributes, elements]) {
        const original = await photo(format, { xmpText: xmp(inner) });
        // sharp writes the XMP of a PNG compressed.
        expect((await sharp(original).metadata()).xmp.toString()).toContain("40,44.15N");
        const cleaned = withoutPosition(original);
        expect(holds(cleaned, "40,44.15N") || holds(cleaned, "74,10.33W")).toBe(false);
        const kept = (await sharp(cleaned, { failOn: "warning" }).metadata()).xmp.toString();
        expect(kept).toContain("Shore desk");
        expect(kept).not.toMatch(/40,44|74,10/);
        expect((await pixels(cleaned)).equals(await pixels(original))).toBe(true);
      }
    }
  });

  it.each([
    ["another prefix as attributes", `<rdf:Description xmlns:camera="http://ns.adobe.com/exif/1.0/" camera:GPSLatitude="40,44.15N"\n camera:GPSLongitude = '74,10.33W' camera:Note="Shore desk"/>`],
    ["another prefix as elements", `<rdf:Description xmlns:c-1='http://ns.adobe.com/exif/1.0/'><c-1:GPSLatitude>40,44.15N</c-1:GPSLatitude><c-1:GPSLongitude>74,10.33W</c-1:GPSLongitude><c-1:Note>Shore desk</c-1:Note></rdf:Description>`],
    ["the default namespace", `<rdf:Description><GPSLatitude xmlns="http://ns.adobe.com/exif/1.0/">40,44.15N</GPSLatitude><GPSLongitude xmlns="http://ns.adobe.com/exif/1.0/">74,10.33W</GPSLongitude><rdf:value>Shore desk</rdf:value></rdf:Description>`],
    ["a value with a description around it", `<rdf:Description ${NAMESPACES}><exif:GPSLatitude rdf:parseType="Resource"><rdf:value>40,44.15N</rdf:value></exif:GPSLatitude><exif:GPSLongitude>74,10.33W</exif:GPSLongitude><dc:source>Shore desk</dc:source></rdf:Description>`],
    ["two prefixes in one file", `<rdf:Description ${NAMESPACES} exif:GPSLatitude="40,44.15N"/><rdf:Description xmlns:b="http://ns.adobe.com/exif/1.0/" b:GPSLongitude="74,10.33W" b:Note="Shore desk"/>`],
  ])("finds the position in XMP with %s", async (_name, inner) => {
    for (const format of ["jpeg", "png"]) {
      const original = await photo(format, { xmpText: xmp(inner) });
      expect((await sharp(original).metadata()).xmp.toString()).toMatch(/40,44\.15N[^]*74,10\.33W/);
      const kept = (await sharp(withoutPosition(original)).metadata()).xmp.toString();
      expect(kept).toContain("Shore desk");
      expect(kept).not.toMatch(/40,44|74,10/);
      expect(kept).toHaveLength(xmp(inner).length);
    }
  });

  it("leaves a field of the same name in another namespace", async () => {
    const other = `<rdf:Description xmlns:app="https://example.org/app/" app:GPSNote="Shore desk"/>`;
    const original = await photo("jpeg", { xmpText: xmp(other) });
    expect(withoutPosition(original)).toBe(original);
  });

  it("returns the same file when it has no position or its details are damaged", async () => {
    const plain = await photo("jpeg", { exif: { IFD0: CREDITS } });
    expect(withoutPosition(plain)).toBe(plain);
    const whole = await photo("jpeg", { exif: { IFD0: CREDITS, IFD3: GPS } });
    for (let length = 0; length < 700; length += 1) expect(withoutPosition(whole.subarray(0, length))).toHaveLength(length);
  });

  it("is removed when Optimize is off, and the changed file passes the upload check", async () => {
    const original = await photo("jpeg", { exif: { IFD0: CREDITS, IFD3: GPS } });
    const stored = await processUploadImage(original, "image/jpeg", undefined, { width: 32, height: 16 });
    expect(stored).toMatchObject({ mimeType: "image/jpeg", credits: null });
    expect(holdsLatitude(stored.buffer)).toBe(false);
    expect(await inspectUpload(stored.buffer, "image/jpeg")).toMatchObject({ width: 32, height: 16 });
    // A PDF is not read as an image.
    expect((await processUploadImage(original, "application/pdf", "", {})).buffer).toBe(original);
  });
});
