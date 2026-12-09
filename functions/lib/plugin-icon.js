"use strict";
// A plugin's icon (#879, docs/cms/plugins.md): one square PNG that the manifest's `icon` names.
// Boardwalk decodes it and keeps its own PNG encoding of the pixels, so no other chunk or byte of
// the plugin's file passes through. Staff read it through the cmsPlugins `icon` action.
const { createHash } = require("node:crypto");
const sharp = require("sharp");

const MAX_PLUGIN_ICON_BYTES = 256 * 1024;
const ICON_MIN_PIXELS = 128;
const ICON_MAX_PIXELS = 1024;
// A Firestore record holds at most 1 MiB; a stored icon stays well under it.
const MAX_STORED_ICON_BYTES = 768 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The record that holds one version's icon, beside the version record. */
const pluginIconPath = (versionId) => `cmsPluginVersions/${versionId}/assets/icon`;

class PluginIconError extends Error {
  constructor(message) {
    super(message);
    this.name = "PluginIconError";
  }
}

/** Checks one icon file and returns Boardwalk's own encoding of it. */
async function readPluginIcon(bytes) {
  const input = Buffer.from(bytes);
  if (input.length > MAX_PLUGIN_ICON_BYTES) throw new PluginIconError("The icon is over 256 KB.");
  if (!input.subarray(0, 8).equals(PNG_SIGNATURE)) throw new PluginIconError("The icon is not a PNG file.");
  let size;
  let data;
  try {
    const image = sharp(input, { limitInputPixels: ICON_MAX_PIXELS * ICON_MAX_PIXELS, failOn: "warning" });
    const metadata = await image.metadata();
    if (metadata.format !== "png") throw new PluginIconError("The icon is not a PNG file.");
    if (metadata.width !== metadata.height) throw new PluginIconError("The icon must be square.");
    if (metadata.width < ICON_MIN_PIXELS || metadata.width > ICON_MAX_PIXELS) {
      throw new PluginIconError(`The icon must be ${ICON_MIN_PIXELS} to ${ICON_MAX_PIXELS} pixels on each side.`);
    }
    size = metadata.width;
    // A new encoding from decoded pixels; sharp writes no metadata unless asked to.
    data = await image.png({ compressionLevel: 9 }).toBuffer();
  } catch (error) {
    if (error instanceof PluginIconError) throw error;
    throw new PluginIconError("The icon is not a PNG file Boardwalk can read.");
  }
  if (data.length > MAX_STORED_ICON_BYTES)
    throw new PluginIconError("The icon is too large to store. Use a smaller PNG.");
  return { contentType: "image/png", data, size, digest: createHash("sha256").update(data).digest("hex") };
}

module.exports = { MAX_PLUGIN_ICON_BYTES, PluginIconError, pluginIconPath, readPluginIcon };
