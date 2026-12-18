// Functions test group: unit
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import pluginIcon from "../../functions/lib/plugin-icon.js";

const { readPluginIcon } = pluginIcon;

/** A plain PNG of the given size, with a text chunk that must not survive. */
const png = (width, height = width) => sharp({ create: { width, height, channels: 4, background: { r: 20, g: 60, b: 160, alpha: 1 } } })
  .png().withMetadata({ exif: { IFD0: { ImageDescription: "plugin-secret" } } }).toBuffer();
const refused = async bytes => {
  try { await readPluginIcon(bytes); } catch (error) { return error.message; }
  throw new Error("expected a refusal");
};

describe("plugin icon", () => {
  it("keeps only the pixels of a square PNG, in Boardwalk's own encoding", async () => {
    const input = await png(256);
    const icon = await readPluginIcon(input);
    expect(icon).toMatchObject({ contentType: "image/png", size: 256 });
    expect(icon.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(icon.data.includes(Buffer.from("plugin-secret"))).toBe(false);
    expect(input.includes(Buffer.from("plugin-secret"))).toBe(true);
    expect((await sharp(icon.data).metadata()).width).toBe(256);
  });

  it("refuses a file that is not a PNG, a PNG that is not square, a size outside 128 to 1024, and an over-limit file", async () => {
    expect(await refused(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe("The icon is not a PNG file.");
    expect(await refused(await png(256, 200))).toBe("The icon must be square.");
    expect(await refused(await png(64))).toBe("The icon must be 128 to 1024 pixels on each side.");
    expect(await refused(await png(1100))).toMatch(/128 to 1024 pixels|Boardwalk can read/);
    expect(await refused(Buffer.concat([await png(128), Buffer.alloc(256 * 1024)]))).toBe("The icon is over 256 KB.");
    const truncated = (await png(256)).subarray(0, 60);
    expect(await refused(truncated)).toBe("The icon is not a PNG file Boardwalk can read.");
  });
});
