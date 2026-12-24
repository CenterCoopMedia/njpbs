import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { expect, it } from "vitest";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const policy = SECURITY_HEADER_BASELINE["content-security-policy-report-only"];
// The Data Hub page and the coverage map still have large inline scripts. Do not add a page here:
// put the script in a file, or add its hash to the policy.
const KNOWN = /^(?:data-hub|coverage)\//;
// Only a preview build has these staff pages (name-atlas-exclusion-dist.test.ts).
const INTERNAL = /^atlas\//;

function inlineScripts(html: string): string[] {
  const found: string[] = [];
  const visit = (node: DefaultTreeAdapterTypes.Node) => {
    if ("tagName" in node && node.tagName === "script") {
      const attrs = new Map(node.attrs.map((attr) => [attr.name, attr.value]));
      const type = attrs.get("type") ?? "";
      if (!attrs.has("src") && /^(?:|module|text\/javascript)$/.test(type))
        found.push(node.childNodes.map((child) => ("value" in child ? child.value : "")).join(""));
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  return found;
}

it("allows every inline script of the built public pages by hash", () => {
  const refused = readdirSync(dist, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".html") && !KNOWN.test(file) && !INTERNAL.test(file))
    .flatMap((file) =>
      inlineScripts(readFileSync(dist + file, "utf8"))
        .map((script) => [script, `sha256-${createHash("sha256").update(script).digest("base64")}`])
        .filter(([, hash]) => !policy.includes(`'${hash}'`))
        .map(([script, hash]) => `${file}: ${hash} ${script.trim().slice(0, 80)}`),
    );
  expect(refused).toEqual([]);
});
