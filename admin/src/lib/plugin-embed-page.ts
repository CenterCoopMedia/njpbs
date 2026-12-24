import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import {
  fillPluginEmbed,
  MAX_PLUGIN_EMBED_FILE_BYTES,
  MAX_PLUGIN_EMBED_REPLY_BYTES,
} from "../../../packages/content-core/src/plugin-embed";
import { pluginFileUrl } from "./functions";
import { pluginNonce } from "./plugin-bridge";
import type { PluginEmbedOption } from "./plugins";

const bytes = (text: string) => new Blob([text]).size;

/**
 * The document of a staff preview, before the data is public: the reviewed page with the approved values, as the public
 * address fills it. The policy allows only files in the page's own folder, as that address does, and no script.
 * Returns null when the plugin's page cannot show this release; readers then see Boardwalk's chart.
 */
export async function embedPreviewDocument(
  embed: PluginEmbedOption,
  projection: DatasetPublicProjection,
): Promise<string | null> {
  if (!embed.digest) return null;
  const address = pluginFileUrl(embed.plugin, embed.digest, embed.entry, pluginNonce());
  const response = await fetch(address, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error("The plugin's chart could not be loaded. Try again.");
  const page = await response.text();
  const html = bytes(page) <= MAX_PLUGIN_EMBED_FILE_BYTES && fillPluginEmbed(page, embed.datasetKey, projection);
  if (!html || bytes(JSON.stringify(html)) > MAX_PLUGIN_EMBED_REPLY_BYTES) return null;
  const folder = new URL(".", address).href;
  const policy = `default-src 'none'; style-src ${folder} 'unsafe-inline'; img-src ${folder} data:; font-src ${folder}; form-action 'none'`;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><base href="${folder}">${html}`;
}
