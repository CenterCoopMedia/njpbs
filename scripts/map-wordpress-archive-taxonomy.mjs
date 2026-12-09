#!/usr/bin/env node
// Write the review file that maps an archive's categories and tags onto Boardwalk labels.

import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { readWordPressArchive } from "./lib/wordpress-archive-interchange.mjs";
import { mapArchiveTaxonomy } from "./lib/wordpress-archive-taxonomy.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "njpbs-terms": { type: "string" },
    output: { type: "string" },
  },
});
if (positionals.length !== 1 || !values.output) {
  console.error(
    "Usage: map-wordpress-archive-taxonomy.mjs <archive.ndjson> --output <map.json> [--njpbs-terms <terms.json>]",
  );
  process.exit(64);
}

const njpbs = values["njpbs-terms"] ? JSON.parse(await readFile(values["njpbs-terms"], "utf8")) : {};
const stories = [];
let source;
for await (const item of readWordPressArchive(createReadStream(positionals[0]))) {
  source = item.source;
  if (item.row.kind === "story") stories.push({ kind: "story", taxonomy: item.row.taxonomy });
}
const map = mapArchiveTaxonomy(stories, { njpbs });
await writeFile(
  values.output,
  `${JSON.stringify({ format: "wordpress-archive-taxonomy", version: 1, source, ...map }, null, 1)}\n`,
  { flag: "wx", mode: 0o600 },
);
console.log(JSON.stringify(map.summary));
