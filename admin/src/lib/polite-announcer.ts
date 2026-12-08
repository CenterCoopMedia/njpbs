// Polite live regions for results that appear together with their message (#720).
//
// Most success and warning messages mount only when a result arrives, so a live role on the
// message itself enters the DOM together with its text. Some screen reader and browser
// combinations announce only changes to a live region that already exists, and miss those
// results. The page region is created at boot, before any result. Each announcement is added
// as its own node, so results that arrive together are all kept and a repeated result is a new
// addition.
//
// A modal dialog makes the rest of the page inert, so a message inside a native or custom modal
// announces through a region inside that modal. That region is created on the modal's first
// announcement, and everything announced to it before it has rendered is added after the next
// rendered frame, so the region exists before its content changes.
//
// Settings keeps visited sections mounted and hides the others with `hidden` and `inert` (#875).
// An announcement whose source becomes hidden or inert is withdrawn. One that arrives while its
// source is hidden waits and is added when the source is shown. A result already spoken is not
// added again: the phone navigation drawer also makes the workspace inert, and closing it is not
// a new result.

const MODAL = 'dialog, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';
const priming = new WeakMap<HTMLElement, Set<HTMLElement>>();

let pageRegion: HTMLElement | null = null;

function createRegion(host: Element): HTMLElement {
  const region = document.createElement("div");
  region.className = "sr-only";
  region.setAttribute("aria-live", "polite");
  region.dataset.politeAnnouncer = "";
  host.append(region);
  return region;
}

export function politeAnnouncer(): HTMLElement {
  if (!pageRegion?.isConnected) pageRegion = createRegion(document.body);
  return pageRegion;
}

function primeRegion(modal: Element): HTMLElement {
  const region = createRegion(modal);
  const queued = new Set<HTMLElement>();
  priming.set(region, queued);
  // An animation frame callback runs before that frame renders, so wait for the second one: the
  // empty region has then been rendered before its content arrives.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      priming.delete(region);
      if (region.isConnected) region.append(...queued);
    }),
  );
  return region;
}

interface Announcement {
  source: Element;
  queue?: Set<HTMLElement>;
  spoken?: boolean;
}

const CONCEALED = "[hidden], [inert]";
const announcements = new Map<HTMLElement, Announcement>();
let visibility: MutationObserver | null = null;

function place(node: HTMLElement, announcement: Announcement) {
  const modal = announcement.source.closest(MODAL);
  const region = modal
    ? (modal.querySelector<HTMLElement>(":scope > [data-polite-announcer]") ?? primeRegion(modal))
    : politeAnnouncer();
  announcement.spoken = true;
  announcement.queue = priming.get(region);
  if (announcement.queue) announcement.queue.add(node);
  else region.append(node);
}

function unplace(node: HTMLElement, announcement: Announcement) {
  announcement.queue?.delete(node);
  announcement.queue = undefined;
  node.remove();
}

function syncVisibility() {
  for (const [node, announcement] of announcements) {
    const shown = !announcement.source.closest(CONCEALED);
    const placed = node.isConnected || Boolean(announcement.queue?.has(node));
    if (shown && !placed && !announcement.spoken) place(node, announcement);
    else if (!shown && placed) unplace(node, announcement);
  }
}

// Speaks `text` from `source`'s place in the page and returns a function that withdraws it, so
// a message that leaves the page does not stay readable in the region.
export function announcePolitely(text: string, source?: Element | null): () => void {
  const node = document.createElement("p");
  node.textContent = text;
  const announcement: Announcement = { source: source ?? document.body };
  announcements.set(node, announcement);
  if (!announcement.source.closest(CONCEALED)) place(node, announcement);
  if (!visibility) {
    visibility = new MutationObserver(syncVisibility);
    visibility.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["hidden", "inert"],
      subtree: true,
    });
  }
  return () => {
    unplace(node, announcement);
    announcements.delete(node);
    if (announcements.size === 0) {
      visibility?.disconnect();
      visibility = null;
    }
  };
}

const BLOCKS = new Set(["P", "DIV", "LI", "UL", "OL", "DL", "DT", "DD", "H1", "H2", "H3", "H4", "H5", "H6", "BR"]);

// The words a screen reader should hear for a message: each block or list item as its own
// sentence, without hidden content. textContent would run adjacent blocks together and read
// action labels as part of the result. Button labels are left out unless `actions` is set; then
// each visible label is its own sentence, so a notice such as "Undo removal" names its way out.
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export function spokenText(parts: Array<string | Element | null | undefined>, { actions = false } = {}): string {
  const sentences: string[] = [];
  let current = "";
  const flush = () => {
    const sentence = current.replace(/\s+/g, " ").trim();
    if (sentence) sentences.push(/[.!?:;]$/.test(sentence) ? sentence : `${sentence}.`);
    current = "";
  };
  // nodeType numbers, not the Node and Element globals: the sealed public contract renders without a DOM.
  const walk = (node: Node) => {
    if (node.nodeType === TEXT_NODE) {
      current += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const element = node as Element;
    if (element.matches('[hidden], [aria-hidden="true"]') || (!actions && element.tagName === "BUTTON")) return;
    const block = BLOCKS.has(element.tagName) || element.tagName === "BUTTON";
    if (block) flush();
    element.childNodes.forEach(walk);
    if (block) flush();
  };
  for (const part of parts) {
    if (typeof part === "string") current += ` ${part}`;
    else if (part) walk(part);
    flush();
  }
  return sentences.join(" ");
}
