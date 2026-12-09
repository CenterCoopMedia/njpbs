import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { VIDEO_HOSTS } from "../../../packages/content-core/src/video-page";

/**
 * Pages that play video or serve children carry no underwriting (PBS video
 * terms and child-directed standards). The layout decides that from the
 * rendered page (blocksUnderwriting), so a video embed, a player inside a row
 * or a child-directed home page all count.
 *
 * Staff text reaches attributes unescaped, so the layout cannot find a slot by
 * its markup. It sets a fresh nonce for each render before its slot renders;
 * each slot sits between comments that carry it, and nothing staff write can
 * guess it. A slot rendered without a nonce renders nothing.
 */
/**
 * Whether the page outside its underwriting slots carries content that rules
 * underwriting out: a video player, deferred or not, or a Custom HTML frame,
 * whose staff scripts can build a player no scan can rule out. It reads parsed
 * elements, so text that only looks like markup (a caption, a creative's alt
 * text) does not count, and an AP results map is not a player. Analytics keeps
 * its own, broader detector in video-page.ts.
 */
export function blocksUnderwriting(html: string, nonce: string): boolean {
  const pending: DefaultTreeAdapterTypes.ParentNode[] = [parseFragment(withoutUnderwriting(html, nonce))];
  for (let node = pending.pop(); node; node = pending.pop()) {
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue;
      if (blocksAsElement(child)) return true;
      pending.push(child.tagName === "template" ? (child as DefaultTreeAdapterTypes.Template).content : child);
    }
  }
  return false;
}

function blocksAsElement(element: DefaultTreeAdapterTypes.Element): boolean {
  const attribute = (name: string) => element.attrs.find((attr) => attr.name === name)?.value;
  switch (element.tagName) {
    case "video":
      return true;
    case "section":
      return attribute("data-post-lead-player") !== undefined || attribute("data-home-newscast-player") !== undefined;
    case "iframe":
      return (
        attribute("srcdoc") !== undefined ||
        isVideoSource(attribute("src")) ||
        isVideoSource(attribute("data-deferred-youtube-src"))
      );
    case "script":
      return isVideoSource(attribute("src"));
    default:
      return false;
  }
}

function isVideoSource(source: string | undefined): boolean {
  if (source === undefined) return false;
  try {
    return VIDEO_HOSTS.has(new URL(source.trim(), "https://njpbs.org").hostname);
  } catch {
    return false;
  }
}

export function underwritingMarkers(nonce: string): { start: string; end: string } {
  return { start: `<!--underwriting:${nonce}-->`, end: `<!--/underwriting:${nonce}-->` };
}

export function withoutUnderwriting(html: string, nonce: string): string {
  const { start, end } = underwritingMarkers(nonce);
  let output = "";
  let index = 0;
  for (let open = html.indexOf(start); open !== -1; open = html.indexOf(start, index)) {
    output += html.slice(index, open);
    const close = html.indexOf(end, open + start.length);
    // An unclosed slot drops the rest of the page's underwriting run, never leaks it.
    index = close === -1 ? html.length : close + end.length;
  }
  return output + html.slice(index);
}
