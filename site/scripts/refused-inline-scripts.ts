import { createHash } from "node:crypto";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";

const policy = SECURITY_HEADER_BASELINE["content-security-policy-report-only"];

// The inline scripts of one page that the public security policy does not allow by hash.
export function refusedInlineScripts(html: string): string[] {
  const refused: string[] = [];
  const visit = (node: DefaultTreeAdapterTypes.Node) => {
    if ("tagName" in node && node.tagName === "script") {
      const attrs = new Map(node.attrs.map((attr) => [attr.name, attr.value]));
      if (!attrs.has("src") && /^(?:|module|text\/javascript)$/.test(attrs.get("type") ?? "")) {
        const script = node.childNodes.map((child) => ("value" in child ? child.value : "")).join("");
        const hash = `sha256-${createHash("sha256").update(script).digest("base64")}`;
        if (!policy.includes(`'${hash}'`)) refused.push(`${hash} ${script.trim().slice(0, 80)}`);
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  return refused;
}
