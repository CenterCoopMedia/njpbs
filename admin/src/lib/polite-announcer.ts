// One polite live region for results that appear together with their message (#720).
//
// Most success and warning messages mount only when a result arrives, so a live role on the
// message itself enters the DOM together with its text. Some screen reader and browser
// combinations announce only changes to a live region that already exists, and miss those
// results. This region is created at boot, before any result, and each announcement replaces
// its content, so the change is reported even when the same text repeats.

let region: HTMLElement | null = null;

export function politeAnnouncer(): HTMLElement {
  if (region?.isConnected) return region;
  region = document.createElement("div");
  region.className = "sr-only";
  region.setAttribute("aria-live", "polite");
  region.setAttribute("aria-atomic", "true");
  region.dataset.politeAnnouncer = "";
  document.body.append(region);
  return region;
}

// Speaks `text` and returns a function that withdraws it, so a message that leaves the page
// does not stay readable in the region.
export function announcePolitely(text: string): () => void {
  const node = document.createElement("p");
  node.textContent = text;
  politeAnnouncer().replaceChildren(node);
  return () => node.remove();
}
