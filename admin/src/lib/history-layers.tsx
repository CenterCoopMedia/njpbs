// Browser Back closes the top layer (#1490). A layer is a viewer or sheet that opens over the page
// without changing the URL, such as the photo viewer. Opening one pushes a history entry at the
// same URL whose state lists the open layers; Back pops it, and the layer that entry no longer
// lists closes. Closing a layer by its own button steps back past its entry, so the page under it
// stays one Back away. The URL never changes, so the route focus manager and the leave guards treat
// these entries as no move, and the success-notice scope stays on the entry under the layers.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";

interface HistoryLayers {
  /** Layers the current entry lists, bottom first. */
  layers: readonly string[];
  /** Changes on every history move. */
  key: string;
  /** Layers the current entry lists, read at call time (an unmount cleanup sees the live entry). */
  liveLayers(): readonly string[];
  push(name: string): void;
  /** Drops a layer that is not on top, without moving. */
  remove(name: string): void;
  back(steps: number): void;
  /** Marks a layer as shown on screen until the returned function runs. */
  show(name: string): () => void;
}

/** The layers that a history entry lists, bottom first. */
export function openLayers(state: unknown): string[] {
  const value = (state as { historyLayers?: unknown } | null | undefined)?.historyLayers;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const HistoryLayersContext = createContext<HistoryLayers | null>(null);

export function HistoryLayersProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const layers = useMemo(() => openLayers(location.state), [location.state]);
  // Assigned during render: when a route leaves, its layers unmount after this provider has
  // rendered the next entry, so they see that entry's layers (none) and do not step back.
  const live = useRef(layers);
  live.current = layers;
  const shown = useRef(new Map<string, number>());
  // A push waits for the router to show its entry. StrictMode replays effects before that render,
  // so without this a replayed open would push the same layer twice.
  const pending = useRef(new Set<string>());
  for (const name of pending.current) if (layers.includes(name)) pending.current.delete(name);

  const show = useCallback((name: string) => {
    shown.current.set(name, (shown.current.get(name) ?? 0) + 1);
    return () => {
      const count = (shown.current.get(name) ?? 1) - 1;
      if (count > 0) shown.current.set(name, count);
      else shown.current.delete(name);
    };
  }, []);

  // Back or Forward can land on an entry whose layer is gone (the viewer was open when the reader
  // left the page). Keep moving the same way, one entry at a time, until an entry shows what it
  // lists. The first step's direction comes from the entry we left: the same page means Forward
  // from under the layer, another page means Back. Layer effects run before this one, so a layer
  // still on screen has already said so.
  const previousPage = useRef<string | null>(null);
  const skipping = useRef<1 | -1 | null>(null);
  useEffect(() => {
    const page = `${location.pathname}${location.search}${location.hash}`;
    const cameFromSamePage = previousPage.current === page;
    previousPage.current = page;
    const top = layers[layers.length - 1];
    if (navigationType !== "POP" || top === undefined || shown.current.has(top)) {
      skipping.current = null;
      return;
    }
    skipping.current ??= cameFromSamePage ? 1 : -1;
    navigate(skipping.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  const value = useMemo<HistoryLayers>(() => {
    const here = { pathname: location.pathname, search: location.search, hash: location.hash };
    const base = { ...((location.state as object | null) ?? {}) };
    return {
      layers,
      key: location.key,
      liveLayers: () => live.current,
      push: (name) => {
        if (layers.includes(name) || pending.current.has(name)) return;
        pending.current.add(name);
        navigate(here, { state: { ...base, historyLayers: [...layers, name] } });
      },
      remove: (name) =>
        navigate(here, { replace: true, state: { ...base, historyLayers: layers.filter((item) => item !== name) } }),
      back: (steps) => navigate(-steps),
      show,
    };
  }, [layers, location, navigate, show]);

  return <HistoryLayersContext.Provider value={value}>{children}</HistoryLayersContext.Provider>;
}

/** The location key of the entry under any layers: layer entries do not start a new page visit. */
export function useBaseLocationKey(): string {
  const location = useLocation();
  const base = useRef(location.key);
  if (openLayers(location.state).length === 0) base.current = location.key;
  return base.current;
}

/**
 * Ties one layer's open state to history. `onBack` runs when Back pops the layer; it returns false
 * when the layer stays open (unsaved edits asked about), and the entry is pushed again. A layer that
 * unmounts while its entry is current steps back past it and any layer above it. Outside a
 * HistoryLayersProvider (gallery, tests) the hook does nothing.
 */
export function useHistoryLayer(name: string, open: boolean, onBack: () => boolean) {
  const history = useContext(HistoryLayersContext);
  const latest = useRef({ history, open, onBack });
  latest.current = { history, open, onBack };
  const listed = useRef(false);

  useEffect(() => {
    if (!history || !open) return;
    return history.show(name);
  }, [history, name, open]);

  useEffect(() => {
    const current = latest.current.history;
    if (!current) return;
    const index = current.layers.indexOf(name);
    if (open && index < 0) current.push(name);
    else if (!open && index >= 0 && index === current.layers.length - 1) current.back(1);
    else if (!open && index >= 0) current.remove(name);
    if (!open) listed.current = false;
  }, [name, open]);

  useEffect(() => {
    const current = latest.current.history;
    if (!current || !latest.current.open) return;
    if (current.layers.includes(name)) {
      listed.current = true;
      return;
    }
    if (!listed.current) return;
    listed.current = false;
    if (!latest.current.onBack()) current.push(name);
  }, [history?.key, name]);

  useEffect(
    () => () => {
      const current = latest.current.history;
      if (!current || !latest.current.open) return;
      const layers = current.liveLayers();
      const index = layers.indexOf(name);
      if (index >= 0) current.back(layers.length - index);
    },
    [name],
  );
}
