#!/usr/bin/env node
// The Firebase CLI with paced function writes: node scripts/paced-firebase.mjs <firebase arguments>
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { paceFunctionWrites } from "./lib/firebase-write-pace.mjs";

const require = createRequire(import.meta.url);
paceFunctionWrites(require);
const manifest = require.resolve("firebase-tools/package.json");
await import(pathToFileURL(join(dirname(manifest), require(manifest).bin.firebase)).href);
