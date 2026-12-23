import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { PUBLICATION_TIME_ZONE } from "../../../packages/content-core/src/publication-schedule";
import { db } from "./firebase";

// The publishing alarm writes system/publishingStatus (functions/lib/publishing-status.js). The shell
// shows a line only while that record proves that new stories do not reach the homepage or the lists. No record, an unreadable or
// malformed one, and one that the alarm stopped refreshing all show nothing.

export interface PublishingDown {
  /** When the first change that did not reach the site was made, in milliseconds. */
  since: number;
  /** What new stories have not reached, in the words staff use. */
  behind: string;
}

const PLACES = [
  ["home", "the homepage"],
  ["listings", "the story lists"],
] as const;

// The alarm refreshes the record every five minutes while publishing is down.
export const STATUS_MAX_AGE_MS = 12 * 60_000;
const CHECK_INTERVAL_MS = 60_000;
const RETRY_MS = 5 * 60_000;

export function readPublishingDown(value: unknown, now: number): PublishingDown | null {
  if (value === null || typeof value !== "object") return null;
  const { down, since, checkedAt, failedAt } = value as Record<string, unknown>;
  if (down !== true || typeof since !== "number" || typeof checkedAt !== "number") return null;
  if (!Number.isFinite(since) || !(Math.abs(now - checkedAt) <= STATUS_MAX_AGE_MS)) return null;
  if (failedAt === null || typeof failedAt !== "object") return null;
  const places = PLACES.flatMap(([output, name]) => (Object.hasOwn(failedAt, output) ? [name] : []));
  // The line names what is behind, so a record that does not say so shows nothing.
  return places.length ? { since, behind: places.join(" and ") } : null;
}

/** "1:40 PM" today, and with the date on any other day. New Jersey time, as on every story. */
export function publishingDownSince(since: number, now: number): string {
  const format = (options: Intl.DateTimeFormatOptions, at = since) =>
    new Intl.DateTimeFormat("en-US", { timeZone: PUBLICATION_TIME_ZONE, ...options }).format(at);
  const day = { month: "short", day: "numeric" } as const;
  const clock = format({ hour: "numeric", minute: "2-digit" });
  return format(day) === format(day, now) ? clock : `${format(day)}, ${clock}`;
}

function watchPublishingStatus(onValue: (value: unknown) => void): () => void {
  let stop = () => {};
  let retry: number | undefined;
  let ended = false;
  const failed = () => {
    if (ended) return;
    onValue(null);
    window.clearTimeout(retry);
    retry = window.setTimeout(attach, RETRY_MS);
  };
  const attach = () => {
    // The shell holds this notice, so a listener that cannot start must not take the shell down.
    try {
      stop = onSnapshot(
        doc(db, "system/publishingStatus"),
        (snapshot) => onValue(snapshot.exists() ? snapshot.data() : null),
        failed,
      );
    } catch {
      failed();
    }
  };
  attach();
  return () => {
    ended = true;
    window.clearTimeout(retry);
    stop();
  };
}

/** An injected record (null for none) skips the listener. Without a session nothing is read. */
export function usePublishingDown(injected: unknown, live: boolean): PublishingDown | null {
  const [stored, setStored] = useState<unknown>(null);
  const [now, setNow] = useState(() => Date.now());
  const watching = live && injected === undefined;
  useEffect(() => {
    if (!watching) return;
    const stop = watchPublishingStatus((value) => {
      setNow(Date.now());
      setStored(value);
    });
    return () => {
      stop();
      setStored(null);
    };
  }, [watching]);
  const down = injected === undefined ? readPublishingDown(stored, now) : readPublishingDown(injected, Date.now());
  // The record can go stale with no new one to say so.
  const waiting = down !== null;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => setNow(Date.now()), CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [waiting]);
  return down;
}
