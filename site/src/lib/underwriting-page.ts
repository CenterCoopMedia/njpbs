import { parse, parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { HTML_FRAME_RESIZE_SOURCE } from "../../../packages/content-core/src/content-render";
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
 * underwriting out: a video player, deferred or not. It reads parsed elements,
 * so text that only looks like markup (a caption, a creative's alt text) does
 * not count, and an AP results map is not a player. Analytics keeps its own,
 * broader detector in video-page.ts.
 *
 * A Custom HTML block is the whole document of a srcdoc frame, so the check
 * parses that document as the browser does. A player there counts, and so
 * does any code: a script other than the renderer's height script, an event
 * handler attribute, a javascript: URL, a meta refresh or a plugin element.
 * Code can build a player that no scan can rule out. So does a link or form
 * whose target is not a new tab: clicking it can load a player into the
 * Custom HTML frame or a frame inside it, with no code. A frame inside it counts
 * unless it comes from a chart or map host, since a frame of any other page
 * (one of our Watch pages, say) can hold a player. Code-free Custom HTML
 * (markup, images, chart frames) keeps underwriting (#1127).
 */
export function blocksUnderwriting(html: string, nonce: string): boolean {
  return blocksIn(parseFragment(withoutUnderwriting(html, nonce)), false);
}

function blocksIn(root: DefaultTreeAdapterTypes.ParentNode, frame: boolean): boolean {
  const target = frame ? baseTarget(root) : undefined;
  const pending: DefaultTreeAdapterTypes.ParentNode[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue;
      if (blocksAsElement(child)) return true;
      if (frame && (runsCode(child) || isUnreviewedFrame(child) || navigatesInPlace(child, target))) return true;
      const srcdoc = child.tagName === "iframe" ? attributeOf(child, "srcdoc") : undefined;
      if (srcdoc !== undefined && blocksIn(parse(srcdoc), true)) return true;
      pending.push(child.tagName === "template" ? (child as DefaultTreeAdapterTypes.Template).content : child);
    }
  }
  return false;
}

function attributeOf(element: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

// Browsers drop ASCII tabs and newlines anywhere in a URL and leading control
// characters and spaces, so "java\tscript:" still runs.
const JAVASCRIPT_URL = /^javascript:/i;
function isJavascriptUrl(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return JAVASCRIPT_URL.test(value.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, ""));
}

// The target of the document's first base element that has one, as browsers
// choose it. The renderer's own base sends links to a new tab.
function baseTarget(node: DefaultTreeAdapterTypes.ParentNode): string | undefined {
  for (const child of node.childNodes) {
    if (!("tagName" in child)) continue;
    const target = child.tagName === "base" ? attributeOf(child, "target") : baseTarget(child);
    if (target !== undefined) return target;
  }
  return undefined;
}

// A link, form or submit button that loads into a frame on this page rather
// than a new tab. Only the exact keyword opens a new tab; " _blank " names a
// frame. A "#" link counts too, since a staff base URL can resolve it to a player.
function navigatesInPlace(element: DefaultTreeAdapterTypes.Element, base: string | undefined): boolean {
  const newTab = (target: string | undefined) => target?.toLowerCase() === "_blank";
  const submitTarget = attributeOf(element, "formtarget");
  if (submitTarget !== undefined && !newTab(submitTarget)) return true;
  const href = ["a", "area"].includes(element.tagName) ? attributeOf(element, "href") : undefined;
  const navigates = element.tagName === "form" || href !== undefined;
  return navigates && !newTab(attributeOf(element, "target") ?? base);
}

// Chart and map hosts whose frames play no video.
const STILL_FRAME_HOSTS: ReadonlySet<string> = new Set([
  "flo.uri.sh",
  "datawrapper.dwcdn.net",
  "interactives.apelections.org",
]);
function isUnreviewedFrame(element: DefaultTreeAdapterTypes.Element): boolean {
  const source = element.tagName === "iframe" ? attributeOf(element, "src") : undefined;
  if (source === undefined) return false;
  try {
    return !STILL_FRAME_HOSTS.has(new URL(source.trim(), "https://njpbs.org").hostname);
  } catch {
    return true;
  }
}

function runsCode(element: DefaultTreeAdapterTypes.Element): boolean {
  if (["embed", "object", "applet"].includes(element.tagName)) return true;
  if (element.tagName === "meta" && attributeOf(element, "http-equiv")?.trim().toLowerCase() === "refresh") return true;
  if (element.tagName === "script") {
    const text = element.childNodes.map((child) => ("value" in child ? child.value : "")).join("");
    return attributeOf(element, "src") !== undefined || text !== HTML_FRAME_RESIZE_SOURCE;
  }
  return element.attrs.some((attr) => attr.name.toLowerCase().startsWith("on") || isJavascriptUrl(attr.value));
}

function blocksAsElement(element: DefaultTreeAdapterTypes.Element): boolean {
  const attribute = (name: string) => attributeOf(element, name);
  switch (element.tagName) {
    case "video":
      return true;
    case "section":
      return attribute("data-post-lead-player") !== undefined || attribute("data-home-newscast-player") !== undefined;
    case "iframe":
      return isVideoSource(attribute("src")) || isVideoSource(attribute("data-deferred-youtube-src"));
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
