// Prototype switch for the media library fix round (#1490): "current" keeps today's layout,
// "proposed" shows the redesign. One stored choice for the whole media library, so Joe can flip
// between them on any screen. ?ui=proposed or ?ui=current in the address also sets it.
import { useSyncExternalStore } from "react";

export type MediaUiVariant = "current" | "proposed";

const KEY = "njpbs-admin:media-ui-variant";
const EVENT = "njpbs-admin:media-ui-variant";

function read(): MediaUiVariant {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("ui");
    if (fromUrl === "proposed" || fromUrl === "current") {
      window.localStorage.setItem(KEY, fromUrl);
      return fromUrl;
    }
    return window.localStorage.getItem(KEY) === "proposed" ? "proposed" : "current";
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
  window.dispatchEvent(new Event(EVENT));
}

let current: MediaUiVariant | undefined;

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

function snapshot(): MediaUiVariant {
  current ??= read();
  return current;
}

export function useMediaUiVariant(): MediaUiVariant {
  return useSyncExternalStore(subscribe, snapshot, () => "current");
}
