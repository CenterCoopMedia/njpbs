// Renders the embed pages of every superseded Data Hub snapshot and stores them for the build.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = new URL("../src/data/data-hub-embed-pages/", import.meta.url);
// The module reads the reader with Vite's ?raw and glob imports, so Vite loads it.
const server = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true } });
try {
  const { renderSupersededSnapshots } = await server.ssrLoadModule("/src/lib/data-hub-embed-pages.ts");
  await mkdir(target, { recursive: true });
  for (const [revision, pages] of Object.entries(await renderSupersededSnapshots())) {
    await writeFile(new URL(`${revision}.json`, target), `${JSON.stringify(pages, null, 2)}\n`);
    console.log(`Stored ${pages.length} embed pages for ${revision}`);
  }
} finally {
  await server.close();
}
