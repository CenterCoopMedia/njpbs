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
  requestAnimationFrame(() => requestAnimationFrame(() => {
    priming.delete(region);
    if (region.isConnected) region.append(...queued);
  }));
  return region;
}

// Speaks `text` from `source`'s place in the page and returns a function that withdraws it, so
// a message that leaves the page does not stay readable in the region.
export function announcePolitely(text: string, source?: Element | null): () => void {
  const node = document.createElement("p");
  node.textContent = text;
  const modal = source?.closest(MODAL);
  const region = modal
    ? modal.querySelector<HTMLElement>(":scope > [data-polite-announcer]") ?? primeRegion(modal)
    : politeAnnouncer();
  const queue = priming.get(region);
  if (queue) queue.add(node);
  else region.append(node);
  return () => {
    queue?.delete(node);
    node.remove();
  };
}
