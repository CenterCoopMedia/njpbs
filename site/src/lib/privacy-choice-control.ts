import type { PageBlock } from "../../../packages/content-core/src/content-model";
import type { RenderedContentGroup } from "../../../packages/content-core/src/content-row-render";

export const PRIVACY_CHOICES_ID = "your-privacy-choices";

const controlHtml = (id = ""): string =>
  `<p class="privacy-choice-control"${id} data-pagefind-ignore><button class="btn btn--ghost" type="button" data-consent-open>Change analytics and newsletter choice</button></p>`;

const container = (block: PageBlock): string => (block.layout ? `${block.layout.rowId}:${block.layout.column}` : "");

/**
 * The privacy page must always offer the control that the consent prompt and the
 * footer promise, whatever words staff publish. It follows the text below the
 * "Your privacy choices" heading. Without that heading it ends the page and
 * takes the anchor that the footer link uses.
 */
export function withPrivacyChoiceControl(leaves: readonly RenderedContentGroup[]): {
  leaves: RenderedContentGroup[];
  endHtml: string;
} {
  const result = leaves.map((leaf) => ({ ...leaf }));
  const anchor = `id="${PRIVACY_CHOICES_ID}"`;
  const start = result.findIndex((leaf) => leaf.id === PRIVACY_CHOICES_ID || leaf.html.includes(anchor));
  if (start === -1) return { leaves: result, endHtml: controlHtml(` ${anchor}`) };

  let target = result[start];
  const anchorAt = target.html.indexOf(anchor);
  const heading = /<h([1-6])[\s>]/g;
  heading.lastIndex = anchorAt === -1 ? 0 : target.html.lastIndexOf("<h", anchorAt);
  const level = Number(heading.exec(target.html)?.[1] ?? 2);
  if (insertBeforeHeading(target, heading.lastIndex, level)) return { leaves: result, endHtml: "" };

  for (const leaf of result.slice(start + 1)) {
    // Text with a hide time (#2305) would take the control with it.
    if (leaf.block.hideAfter !== undefined) break;
    if (leaf.block.type !== "prose" || container(leaf.block) !== container(target.block)) break;
    if (nextHeading(leaf.html, 0, level) === 0) break;
    if (insertBeforeHeading(leaf, 0, level)) return { leaves: result, endHtml: "" };
    target = leaf;
  }
  target.html += controlHtml();
  return { leaves: result, endHtml: "" };
}

function insertBeforeHeading(leaf: RenderedContentGroup, from: number, level: number): boolean {
  const at = nextHeading(leaf.html, from, level);
  if (at === -1) return false;
  leaf.html = leaf.html.slice(0, at) + controlHtml() + leaf.html.slice(at);
  return true;
}

/** The renderer escapes staff text, so a heading tag in the HTML is a real heading. */
function nextHeading(html: string, from: number, level: number): number {
  const offset = html.slice(from).search(new RegExp(`<h[1-${level}][\\s>]`));
  return offset === -1 ? -1 : from + offset;
}
