import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { refusedInlineScripts } from "./refused-inline-scripts";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
// The Data Hub page and the coverage map still have large inline scripts. Do not add a page here:
// put the script in a file, or add its hash to the policy.
const KNOWN = /^(?:data-hub|coverage)\//;
// Only a preview build has these staff pages (name-atlas-exclusion-dist.test.ts).
const INTERNAL = /^atlas\//;

it("allows every inline script of the built public pages by hash", () => {
  const refused = readdirSync(dist, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".html") && !KNOWN.test(file) && !INTERNAL.test(file))
    .flatMap((file) => refusedInlineScripts(readFileSync(dist + file, "utf8")).map((script) => `${file}: ${script}`));
  expect(refused).toEqual([]);
});
