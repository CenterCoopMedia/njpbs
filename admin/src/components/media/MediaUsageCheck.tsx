import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { logDeleteUsageError } from "../../lib/media-delete";
import type { MediaUsageSummary } from "./DeleteMediaDialog";
import "./MediaUsageCheck.css";

export type LoadMediaUsage = (signal: AbortSignal) => Promise<MediaUsageSummary>;
/** "unknown" when the read failed or is not offered; the server still decides. */
export type MediaUsageState = MediaUsageSummary | "loading" | "unknown";

/** Reads what uses an item, once for each time `active` turns on. */
export function useMediaUsageCheck(
  load: LoadMediaUsage | undefined,
  active: boolean,
  onError: (error: unknown) => void = logDeleteUsageError,
): MediaUsageState {
  const [usage, setUsage] = useState<MediaUsageState>(load ? "loading" : "unknown");
  const latest = useRef({ load, onError });
  latest.current = { load, onError };
  useEffect(() => {
    const read = latest.current.load;
    if (!read) return;
    // Also after a check ends, so the next one never starts with the answer of the last one.
    setUsage("loading");
    if (!active) return;
    const controller = new AbortController();
    read(controller.signal).then(
      (summary) => {
        if (!controller.signal.aborted) setUsage(summary);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        latest.current.onError(error);
        setUsage("unknown");
      },
    );
    return () => controller.abort();
  }, [active]);
  return usage;
}

/** Stands in the list for content that the person may not open, so its titles stay private. */
export function HiddenUse({ usage }: { usage: MediaUsageSummary }) {
  if (!usage.hidden) return null;
  const { count } = usage.hidden;
  return <li>{count === 1 ? "1 item that you cannot open uses it" : `${count} items that you cannot open use it`}</li>;
}

export function hasUse(usage: MediaUsageSummary): boolean {
  return usage.posts.length > 0 || usage.hidden !== undefined;
}

/** Links to the content that uses an item. `limit` cuts a list that only informs. */
export function MediaUsageLinks({
  usage,
  limit = Infinity,
  binNote = "in the recycle bin",
}: {
  usage: MediaUsageSummary;
  limit?: number;
  binNote?: string;
}) {
  const shown = usage.posts.slice(0, limit);
  const hidden = usage.posts.length - shown.length;
  return (
    <ul className="media-usage-check-posts">
      {shown.map((post, index) => (
        <li key={`${post.title}-${index}`}>
          {post.path ? <Link to={post.path}>{post.title}</Link> : post.title}
          {post.published || post.inRecycleBin ? (
            <span className="muted">{post.inRecycleBin ? ` (${binNote})` : " (published)"}</span>
          ) : null}
        </li>
      ))}
      {hidden > 0 || usage.more ? (
        <li className="muted">
          {hidden > 0 && usage.more ? `and more than ${hidden} others` : hidden > 0 ? `and ${hidden} more` : "and more"}
        </li>
      ) : null}
      <HiddenUse usage={usage} />
    </ul>
  );
}

/**
 * The area keeps one height from the first frame, so the list arriving on a slow connection never
 * moves the buttons under a pointer (layout shift 0). A long list scrolls.
 */
export function MediaUsageArea({ label, busy, children }: { label: string; busy: boolean; children: ReactNode }) {
  return (
    <div className="media-usage-check" role="region" aria-label={label} aria-busy={busy} tabIndex={0}>
      {children}
    </div>
  );
}

/** The server refuses a new file for an image that published content uses. */
export function publishedUse(usage: MediaUsageState): boolean {
  return typeof usage === "object" && (usage.hidden?.published || usage.posts.some((post) => post.published));
}

/** Says, before a file is replaced, which content shows it and whether the server will allow it. */
export function ReplacedFileUsage({ usage }: { usage: MediaUsageState }) {
  const blocked = publishedUse(usage);
  return (
    <MediaUsageArea label="Content that uses this image" busy={usage === "loading"}>
      {usage === "loading" ? (
        <p className="muted">Checking what uses this image…</p>
      ) : usage === "unknown" ? (
        <p>
          What uses this image could not be checked. If published content uses it, the file is not replaced. If not, all
          content that uses it will show the new file.
        </p>
      ) : !hasUse(usage) && !usage.more ? (
        <p className="muted">Nothing uses this image.</p>
      ) : (
        <>
          <p>
            {blocked
              ? "Published content uses this image, so its file cannot be replaced. Upload the new file as a new image, then choose it in this content:"
              : "This content will show the new file:"}
          </p>
          <MediaUsageLinks usage={usage} />
        </>
      )}
    </MediaUsageArea>
  );
}
