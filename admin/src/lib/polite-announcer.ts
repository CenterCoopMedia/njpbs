// Polite live regions for results that appear together with their message (#720).
//
// Most success and warning messages mount only when a result arrives, so a live role on the
// message itself enters the DOM together with its text. Some screen reader and browser
// combinations announce only changes to a live region that already exists, and miss those
// results. The page region is created at boot, before any result. Each announcement is added
// as its own node, so results that arrive together are all kept and a repeated result is a new
// addition.
//
// A modal dialog makes the rest of the page inert, so a message inside a dialog announces
// through a region inside that dialog. That region is created on the dialog's first
// announcement and receives the text one frame later, so it exists before its content changes.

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

// Speaks `text` from `source`'s place in the page and returns a function that withdraws it, so
// a message that leaves the page does not stay readable in the region.
export function announcePolitely(text: string, source?: Element | null): () => void {
  const node = document.createElement("p");
  node.textContent = text;
  const dialog = source?.closest("dialog");
  const existing = dialog?.querySelector(":scope > [data-polite-announcer]");
  if (!dialog || existing) {
    (existing ?? politeAnnouncer()).append(node);
    return () => node.remove();
  }
  const region = createRegion(dialog);
  let withdrawn = false;
  requestAnimationFrame(() => {
    if (!withdrawn && region.isConnected) region.append(node);
  });
  return () => {
    withdrawn = true;
    node.remove();
  };
}
