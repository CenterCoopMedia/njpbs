// Prototype switch for the media library fix round (#1490): "current" keeps today's layout,
// "proposed" shows the redesign. One stored choice for the whole media library, so Joe can flip
// between them on any screen. ?ui=proposed or ?ui=current in the address also sets it.
import { useSyncExternalStore } from "react";

/** "sheets" is Proposed plus bottom sheets for the complex tools at phone and narrow iPad widths. */
export type MediaUiVariant = "current" | "proposed" | "sheets";

const KEY = "njpbs-admin:media-ui-variant";
const EVENT = "njpbs-admin:media-ui-variant";

function read(): MediaUiVariant {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("ui");
    if (fromUrl === "proposed" || fromUrl === "current" || fromUrl === "sheets") {
      window.localStorage.setItem(KEY, fromUrl);
      return fromUrl;
    }
    const stored = window.localStorage.getItem(KEY);
    return stored === "proposed" || stored === "sheets" ? stored : "current";
  } catch {
    return "current";
  }
}

export function setMediaUiVariant(variant: MediaUiVariant) {
  try {
    window.localStorage.setItem(KEY, variant);
  } catch {
    // Storage refused: the switch still applies for this page.
  }
  current = variant;
  mark(variant);
  window.dispatchEvent(new Event(EVENT));
}

let current: MediaUiVariant | undefined;

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

/** Shared styles (disclosures in every media viewer) key on this root attribute. */
function mark(variant: MediaUiVariant) {
  if (typeof document === "undefined") return;
  // Sheets builds on Proposed, so shared Proposed styles key on "proposed" for both.
  document.documentElement.dataset.mediaUi = variant === "current" ? "current" : "proposed";
  if (variant === "sheets") document.documentElement.dataset.mediaSheets = "true";
  else delete document.documentElement.dataset.mediaSheets;
}

function snapshot(): MediaUiVariant {
  if (current === undefined) {
    current = read();
    mark(current);
  }
  return current;
}

export function useMediaUiVariant(): MediaUiVariant {
  return useSyncExternalStore(subscribe, snapshot, () => "current");
}

/** True for both redesigns (Proposed and Sheets). */
export function useProposedMediaUi(): boolean {
  return useMediaUiVariant() !== "current";
}
