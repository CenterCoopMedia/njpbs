import { rateLimitMessage } from "./rate-limit";
import { useCallback, useEffect, useRef, useState } from "react";
import { HttpError, postFunction } from "./functions";
import { BULK_SAVE_INTERVAL_MS, type MetadataPatch } from "./source-media-bulk";

export type BatchEntry<P = MetadataPatch> = { assetId: string; expectedVersion: number; changes: P };
type BatchItem = {
  assetId: string;
  name?: string;
  originalName?: string;
  status: "pending" | "saved" | "unchanged" | "stale" | "unavailable" | "canceled";
};
export type MetadataBatch = {
  operationKey: number;
  status: "active" | "completed" | "canceled";
  items: BatchItem[];
};
type BatchRequest =
  | { action: "inspect" }
  | { action: "start"; operationKey: number; entries: BatchEntry<object>[] }
  | { action: "advance"; operationKey: number; assetId: string }
  | { action: "cancel"; operationKey: number };
type Command =
  | Exclude<BatchRequest, { action: "advance" | "start" }>
  | { action: "resume"; operationKey: number }
  | (Extract<BatchRequest, { action: "start" }> & {
      onStarted: (batch: MetadataBatch) => void;
      /** The server answered that this start is not the batch for its key (409); nothing started. */
      onRejected?: () => void;
    });

type Activity = "checking" | "saving" | "canceling";
type BatchView = {
  scope: string;
  batch?: MetadataBatch | null;
  activity?: Activity;
  error?: string;
  pausing?: boolean;
};
// The advance each scope lost its response to. The server may commit it after the client refreshed,
// so an inspect that shows the item settled refreshes again and only then forgets it. A mounted
// session re-inspects until then; after the longest batch function timeout (60 s) it cannot commit.
const unsettledAdvances = new Map<string, { operationKey: number; assetId: string; lostAt: number }>();
const ADVANCE_SETTLE_MS = 90_000;
const SETTLE_CHECK_MS = 5_000;

// The mounted library's handler for each scope. A late advance answer goes to the library shown
// now, which restarts what it clears; with none mounted, the ended session's handler clears caches.
const mountedHandlers = new Map<string, { current?: (recovered: boolean) => void }>();
function answerLate(scope: string, ended?: (recovered: boolean) => void) {
  (mountedHandlers.get(scope) ?? { current: ended }).current?.(true);
}

/** Waits for a request that keeps running when the signal aborts; a later answer reaches `answered`. */
function outliveAbort<T>(reply: Promise<T>, signal: AbortSignal, answered: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abandon = () => {
      reject(signal.reason);
      reply.then(answered, () => undefined);
    };
    signal.addEventListener("abort", abandon, { once: true });
    reply.then(
      (value) => {
        signal.removeEventListener("abort", abandon);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abandon);
        reject(error);
      },
    );
  });
}

type Session = {
  scope: string;
  controller: AbortController;
  busy?: boolean;
  stop?: () => void;
  refreshNeeded?: boolean;
};

/** Where a library's batch lives: its endpoint, the request scope it adds and its item noun. */
export interface MetadataBatchTarget {
  endpoint: "cmsSourceMediaMetadataBatch" | "cmsMediaMetadataBatch";
  scope: { sourceId?: string };
  noun: string;
  /** Saved items changed. `recovered` marks an earlier lost advance found settled outside a run. */
  onAdvanced?: (recovered: boolean) => void;
}

export function useMetadataBatch(
  userId: string,
  canEdit: boolean,
  getIdToken: () => Promise<string>,
  target: MetadataBatchTarget,
) {
  const { endpoint, noun } = target;
  const sourceId = target.scope.sourceId;
  const onAdvanced = useRef(target.onAdvanced);
  onAdvanced.current = target.onAdvanced;
  const scope = JSON.stringify([userId, endpoint, sourceId, canEdit]);
  const session = useRef<Session>();
  const getToken = useRef(getIdToken);
  getToken.current = getIdToken;
  const [view, setView] = useState<BatchView>();
  const runRef = useRef<(command: Command) => Promise<void>>();

  const run = useCallback(
    async (command: Command) => {
      const owner = session.current;
      if (!owner || owner.scope !== scope || owner.busy) return;
      owner.busy = true;
      const { signal } = owner.controller;
      const activity = command.action === "inspect" ? "checking" : command.action === "cancel" ? "canceling" : "saving";
      let paused = false;
      let wake: (() => void) | undefined;
      function stop() {
        paused = true;
        wake?.();
      }
      owner.stop = stop;
      signal.addEventListener("abort", stop, { once: true });
      const update = (patch: Partial<BatchView>) => {
        if (!signal.aborted)
          setView((previous) => ({ ...(previous?.scope === scope ? previous : { scope }), ...patch }));
      };
      update({ activity, error: undefined, pausing: false });
      let advanced = false;
      let started = false;
      let inFlight: { operationKey: number; assetId: string } | undefined;
      try {
        const token = await getToken.current();
        const send = async (request: BatchRequest) => {
          signal.throwIfAborted();
          const { batch } = await postFunction<{ batch: MetadataBatch | null }>(
            endpoint,
            token,
            { ...(sourceId ? { sourceId } : {}), ...request },
            {},
            { appCheck: true, signal },
          );
          signal.throwIfAborted();
          update({ batch });
          return batch;
        };
        // Runs on after the session ends (the loop checks `paused` first); a late answer means items changed.
        const sendAdvance = async (operationKey: number, assetId: string) => {
          const changed = onAdvanced.current;
          const request = { ...(sourceId ? { sourceId } : {}), action: "advance", operationKey, assetId };
          const reply = postFunction<{ batch: MetadataBatch | null }>(endpoint, token, request, {}, { appCheck: true });
          const { batch } = await outliveAbort(reply, signal, () => answerLate(scope, changed));
          update({ batch });
          return batch;
        };
        if (paused) return;
        if (command.action === "inspect" || command.action === "cancel") {
          const batch = await send(command);
          const unsettled = unsettledAdvances.get(scope);
          const stillPending =
            batch?.operationKey === unsettled?.operationKey &&
            batch?.items.some((item) => item.assetId === unsettled?.assetId && item.status === "pending");
          if (unsettled && !stillPending) {
            unsettledAdvances.delete(scope);
            owner.refreshNeeded = true;
            onAdvanced.current?.(true);
          } else if (unsettled && Date.now() - unsettled.lostAt > ADVANCE_SETTLE_MS) {
            unsettledAdvances.delete(scope);
          }
          return;
        }

        const { operationKey } = command;
        let batch =
          command.action === "start"
            ? await send({ action: "start", operationKey, entries: command.entries })
            : await send({ action: "inspect" });
        if (!batch || batch.operationKey !== operationKey) {
          update({ error: `The latest ${noun} batch changed. Check its results before continuing.` });
          return;
        }
        started = true;
        if (command.action === "start") {
          if (batch.items.some((item) => item.status === "stale" || item.status === "unavailable"))
            owner.refreshNeeded = true;
          command.onStarted(batch);
        }
        // An item the server holds (409, still pending) waits while the others advance.
        const held: string[] = [];
        for (const { assetId } of batch.items) {
          if (paused || batch.status !== "active") break;
          if (!batch.items.some((item) => item.assetId === assetId && item.status === "pending")) continue;
          if (advanced) {
            await new Promise<void>((resolve) => {
              const timer = window.setTimeout(() => {
                wake = undefined;
                resolve();
              }, BULK_SAVE_INTERVAL_MS);
              wake = () => {
                window.clearTimeout(timer);
                wake = undefined;
                resolve();
              };
            });
          }
          if (paused) break;
          advanced = true;
          owner.refreshNeeded = true;
          try {
            inFlight = { operationKey, assetId };
            batch = await sendAdvance(operationKey, assetId);
            inFlight = undefined;
            // A completed advance settles any earlier lost one; this run refreshes when it ends.
            unsettledAdvances.delete(scope);
          } catch (error) {
            if (!(error instanceof HttpError && error.status === 409)) throw error;
            inFlight = undefined;
            batch = await send({ action: "inspect" });
            const stillPending =
              batch?.operationKey === operationKey &&
              batch.items.some((item) => item.assetId === assetId && item.status === "pending");
            if (!stillPending) throw error;
            held.push(assetId);
          }
          if (!batch || batch.operationKey !== operationKey) {
            throw new Error("Batch advance returned a different operation");
          }
        }
        if (held.length && !paused) {
          update({
            error: `${held.length} ${noun}${held.length === 1 ? " is" : "s are"} waiting for another change to finish. Resume the batch later to save ${held.length === 1 ? "it" : "them"}.`,
          });
        }
      } catch (error) {
        if (command.action === "start" && !started && error instanceof HttpError && error.status === 409)
          command.onRejected?.();
        const message =
          error instanceof HttpError && error.status === 429
            ? (rateLimitMessage(error) ?? "The request limit was reached. Wait, then check the batch status.")
            : "The batch status could not be confirmed. Check the latest results before continuing.";
        update({ error: message });
      } finally {
        if (advanced) onAdvanced.current?.(false);
        if (inFlight) unsettledAdvances.set(scope, { ...inFlight, lostAt: Date.now() });
        const unsettled = unsettledAdvances.get(scope);
        if (unsettled && !signal.aborted && Date.now() - unsettled.lostAt <= ADVANCE_SETTLE_MS) {
          const timer = window.setTimeout(() => void runRef.current?.({ action: "inspect" }), SETTLE_CHECK_MS);
          signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
        }
        signal.removeEventListener("abort", stop);
        owner.busy = false;
        owner.stop = undefined;
        update({ activity: undefined, pausing: false });
      }
    },
    [endpoint, noun, scope, sourceId],
  );
  runRef.current = run;

  useEffect(() => {
    if (!userId || !canEdit) return;
    const owner = { scope, controller: new AbortController() };
    session.current = owner;
    mountedHandlers.set(scope, onAdvanced);
    // Clear the last receipt when access changes, including a change away and back.
    setView({ scope });
    void run({ action: "inspect" });
    return () => {
      owner.controller.abort();
      session.current = undefined;
      if (mountedHandlers.get(scope) === onAdvanced) mountedHandlers.delete(scope);
    };
  }, [canEdit, run, scope, userId]);

  const current = view?.scope === scope ? view : undefined;
  return {
    ...current,
    run,
    takeRefresh() {
      const owner = session.current;
      if (owner?.scope !== scope || !owner.refreshNeeded) return false;
      owner.refreshNeeded = false;
      return true;
    },
    pause() {
      session.current?.stop?.();
      setView((previous) => (previous?.scope === scope ? { ...previous, pausing: true } : previous));
    },
  };
}

/**
 * A mark for each selected item that changes each time the item is selected again. A batch
 * records the marks of the items it read; a receipt that saves one of them clears it from the
 * selection only while it keeps that mark, whichever record or receipt the library shows.
 */
export function useSelectionMarks(selectedIds: readonly string[]): ReadonlyMap<string, symbol> {
  const [marks] = useState(() => new Map<string, symbol>());
  const selected = new Set(selectedIds);
  for (const id of marks.keys()) if (!selected.has(id)) marks.delete(id);
  for (const id of selected) if (!marks.has(id)) marks.set(id, Symbol(id));
  return marks;
}
