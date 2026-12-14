// Browser Back closes the top layer (#1490). A layer is a viewer or sheet that opens over the page
// without changing the URL: the photo viewer, and the Clip and Details sheets. Opening one pushes
// a history entry at the same URL whose state lists the open layers; Back pops it and the layer
// that entry no longer lists closes. Closing a layer by its own button steps back past its entry,
// so the page under it stays exactly one Back away. Because the URL never changes, the route focus
// manager and the leave guards treat these entries as no move.
import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

export interface HistoryLayers {
  /** Layers the current entry lists, bottom first. */
  layers: readonly string[];
  /** Changes on every history move. */
  key: string;
  push(name: string): void;
  /** Drops a layer that is not on top, without moving. */
  remove(name: string): void;
  back(steps?: number): void;
}

export function readLayers(state: unknown): string[] {
  const value = (state as { mediaLayers?: unknown } | null | undefined)?.mediaLayers;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** For a route that owns layers. Components outside a route get no context and keep local state. */
export function useHistoryLayersOwner(): HistoryLayers {
  const location = useLocation();
  const navigate = useNavigate();
  return useMemo(() => {
    const here = { pathname: location.pathname, search: location.search, hash: location.hash };
    const layers = readLayers(location.state);
    return {
      layers,
      key: location.key,
      push: (name) => navigate(here, { state: { mediaLayers: [...layers.filter((item) => item !== name), name] } }),
      remove: (name) =>
        navigate(here, { replace: true, state: { mediaLayers: layers.filter((item) => item !== name) } }),
      back: (steps = 1) => navigate(-steps),
    };
  }, [location, navigate]);
}

export const HistoryLayersContext = createContext<HistoryLayers | null>(null);

/**
 * Ties one layer's open state to history. `onBack` runs when Back pops the layer; it returns false
 * when the layer stays open (unsaved edits asked about), and the entry is pushed again.
 * `popOnUnmount` steps back past this layer and any above it when the component goes away while
 * its entry is still current (a viewer closed by its own button).
 */
export function useHistoryLayer(
  name: string,
  open: boolean,
  onBack: () => boolean,
  options: { popOnUnmount?: boolean } = {},
) {
  const history = useContext(HistoryLayersContext);
  const latest = useRef({ history, open, onBack });
  latest.current = { history, open, onBack };
  const seen = useRef(false);

  useEffect(() => {
    const current = latest.current.history;
    if (!current) return;
    const index = current.layers.indexOf(name);
    if (open && index < 0) current.push(name);
    else if (!open && index >= 0 && index === current.layers.length - 1) current.back();
    else if (!open && index >= 0) current.remove(name);
    if (!open) seen.current = false;
  }, [name, open]);

  useEffect(() => {
    if (!history || !latest.current.open) return;
    if (history.layers.includes(name)) {
      seen.current = true;
      return;
    }
    if (!seen.current) return;
    seen.current = false;
    if (!latest.current.onBack()) history.push(name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history?.key, name]);

  const popOnUnmount = options.popOnUnmount === true;
  useEffect(
    () => () => {
      const current = latest.current.history;
      if (!popOnUnmount || !current) return;
      // Read the live entry, not the last render: when the whole route is leaving, the entry is
      // already the next page's and nothing must step back.
      const layers = readLayers((window.history.state as { usr?: unknown } | null)?.usr);
      const index = layers.indexOf(name);
      if (index >= 0) current.back(layers.length - index);
    },
    [name, popOnUnmount],
  );
}
