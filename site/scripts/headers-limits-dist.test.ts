import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Cloudflare refuses the whole Worker upload when _headers breaks one of its limits. A line of 2,010
// characters stopped the v2.21.0 development release (code 100324) after every other check passed.
// https://developers.cloudflare.com/workers/static-assets/headers/
const MAX_LINE = 2000;
const MAX_RULES = 100;
// The share page puts its real upload origin in the policy line. A build without it keeps the placeholder.
const LONG_UPLOAD_ORIGIN = `https://${"a".repeat(80)}.example.org`;

it("keeps the built _headers file inside Cloudflare's limits", () => {
  const built = readFileSync(fileURLToPath(new URL("../dist/_headers", import.meta.url)), "utf8");
  const lines = built.replaceAll("https://uploads.example.org", LONG_UPLOAD_ORIGIN).split("\n");
  const rules = lines.filter((line) => /^(?:\/|https:\/\/)/.test(line));
  expect(lines.flatMap((line, index) => (line.length > MAX_LINE ? [`line ${index + 1}: ${line.length}`] : []))).toEqual(
    [],
  );
  expect(rules).toContain("/*");
  expect(rules.length).toBeLessThanOrEqual(MAX_RULES);
});
