#!/usr/bin/env node
// Fetch the staff-only Boardwalk resource corpus from the private guide bucket before a
// production Admin build. The bucket is the GUIDE_VIDEOS binding whose privacy the deploy's
// guide boundary check proves. Each object is stored at <prefix>/<sha256>/<name> and must match the
// hash in admin/private-resources.lock.json. To change the corpus, upload the new file under
// its new hash and update the lock in the same PR.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPECTED_GUIDE_VIDEOS } from "./check-admin-pages-security.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(join(root, "admin/private-resources.lock.json"), "utf8"));
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
if (!accountId || !token)
  throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required to fetch the private resources.");

const output = join(root, "admin/private-resources");
mkdirSync(output, { recursive: true });
for (const [name, sha256] of Object.entries(lock.files)) {
  const key = `${lock.prefix}/${sha256}/${name}`;
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${EXPECTED_GUIDE_VIDEOS.bucket}/objects/${key}`;
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Private resource ${name}: HTTP ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== sha256) throw new Error(`Private resource ${name}: sha256 ${actual} does not match the lock`);
  writeFileSync(join(output, name), body);
  console.log(`Fetched private resource ${name} (${body.length} bytes)`);
}
