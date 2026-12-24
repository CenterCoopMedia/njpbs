import { useCallback, useRef, useState } from "react";
import { useDisplayStore } from "./account-display";
import {
  DEFAULT_MEDIA_DISPLAY,
  DEFAULT_VIDEO_MEDIA_DISPLAY,
  readMediaDisplay,
  resetMediaDisplay,
  writeMediaDisplay,
  type MediaDisplayPreferencesFor,
  type MediaDisplaySurface,
} from "./media-display";

// A media tab's display choices as React state. They are read once on mount, so a choice made on
// another computer never moves the page under the person, and stored on each change (see
// account-display.ts).

function defaults<Surface extends MediaDisplaySurface>(surface: Surface): MediaDisplayPreferencesFor<Surface> {
  const value = surface === "video" ? DEFAULT_VIDEO_MEDIA_DISPLAY : DEFAULT_MEDIA_DISPLAY;
  return { ...value, fields: { ...value.fields } } as MediaDisplayPreferencesFor<Surface>;
}

export function useMediaDisplay<Surface extends MediaDisplaySurface = "images">(
  surface: Surface = "images" as Surface,
) {
  const store = useDisplayStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const [display, setState] = useState<MediaDisplayPreferencesFor<Surface>>(() => readMediaDisplay(surface, store));

  const setDisplay = useCallback(
    (next: MediaDisplayPreferencesFor<Surface>) => {
      setState(next);
      writeMediaDisplay(surface, storeRef.current, next);
    },
    [surface],
  );

  const resetDisplay = useCallback(() => {
    setState(defaults(surface));
    resetMediaDisplay(surface, storeRef.current);
  }, [surface]);

  return { display, setDisplay, resetDisplay };
}

/** How many items a page holds. The first choice is the default. */
export function useItemsPerPage<Count extends number>(key: string, choices: readonly [Count, ...Count[]]) {
  const store = useDisplayStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const [perPage, setState] = useState<Count>(() => {
    let raw: string | null = null;
    try {
      raw = store.getItem(key);
    } catch {
      // Blocked storage reads as no choice.
    }
    return choices.find((choice) => String(choice) === raw) ?? choices[0];
  });
  const setPerPage = useCallback(
    (next: Count) => {
      setState(next);
      try {
        storeRef.current.setItem(key, String(next));
      } catch {
        // Blocked storage keeps the choice for this visit only.
      }
    },
    [key],
  );
  return [perPage, setPerPage] as const;
}
