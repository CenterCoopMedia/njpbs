import { describe, expect, it } from "vitest";
import { photoFilePlace } from "../src/lib/photo-file-place";
import { newJerseyTown } from "../src/lib/shoot-location";
import { iptcJpeg, jpegFile, jpegSegment, photoOf, xmpJpeg } from "./helpers/jpeg-details";

const NJ = { 95: "New Jersey", 101: "United States" };

describe("the place saved in a photo file (#832)", () => {
  it.each([
    ["names the listed town of a New Jersey city", { 90: "Newark", ...NJ }, "Newark City, Essex County"],
    ["reads a short state name", { 90: "Atlantic City", 95: "N.J." }, "Atlantic City, Atlantic County"],
    ["keeps the city when its name is in more than one county", { 90: "Washington", ...NJ }, "Washington, New Jersey"],
    ["keeps a place that is not a listed town", { 90: "Cape May Court House", ...NJ }, "Cape May Court House, New Jersey"],
    ["leaves out the United States", { 90: "Philadelphia", 95: "Pennsylvania", 101: "USA" }, "Philadelphia, Pennsylvania"],
    ["keeps another country", { 90: "San José", 101: "Costa Rica" }, "San José, Costa Rica"],
    ["ignores a state without a city", NJ, ""],
    ["never uses the street or building", { 92: "12 Main Street", ...NJ }, ""],
    ["refuses coordinates in the city field", { 90: "40.7357, -74.1724" }, ""],
  ])("%s", async (_name, fields, expected) => {
    expect(await photoFilePlace(iptcJpeg(fields))).toBe(expected);
  });

  it("reads XMP when the file has no IPTC city, as attributes or as elements", async () => {
    const attributes = `<rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:City="Trenton" photoshop:State="NJ"/>`;
    const elements = `<rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"><photoshop:City>Trenton</photoshop:City><photoshop:State>New Jersey</photoshop:State></rdf:Description>`;
    expect(await photoFilePlace(xmpJpeg(attributes))).toBe("Trenton City, Mercer County");
    expect(await photoFilePlace(xmpJpeg(elements))).toBe("Trenton City, Mercer County");
  });

  it("reads old text that is not UTF-8", async () => {
    expect(await photoFilePlace(iptcJpeg({ 90: Uint8Array.of(0x4c, 0xe9, 0x72, 0x79) }))).toBe("Léry");
  });

  it("gives no place for a GPS position, a damaged file or another file type", async () => {
    expect(await photoFilePlace(jpegFile([jpegSegment(0xe1, "Exif\0\0II*\0GPS 40.7357 -74.1724")]))).toBe("");
    const whole = new Uint8Array(await iptcJpeg({ 90: "Newark", ...NJ }).slice().arrayBuffer());
    for (let length = 0; length < whole.length - 2; length += 1) {
      expect(await photoFilePlace(photoOf(whole.slice(0, length)))).toBe("");
    }
    expect(await photoFilePlace(photoOf(whole, "photo.png", "image/png"))).toBe("");
  });

  it("matches a town by its full or short name only when one town has it", () => {
    expect(newJerseyTown("princeton")).toBe("Princeton, Mercer County");
    expect(newJerseyTown("Jersey City")).toBe("Jersey City, Hudson County");
    expect(newJerseyTown("Egg Harbor")).toBeNull();
    expect(newJerseyTown("Gotham")).toBeNull();
  });
});
