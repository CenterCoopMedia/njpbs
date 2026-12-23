import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { logDeleteUsageError } from "../../lib/media-delete";
import { InspectorSection } from "../ui/Inspector";
import { Button, InlineMessage } from "../ui/Primitives";
import type { MediaUsagePost, MediaUsageSummary } from "./DeleteMediaDialog";
import { hasUse, HiddenUse } from "./MediaUsageCheck";
import "./MediaUsageSection.css";

interface MediaUsageSectionProps {
  noun: string;
  load: (signal: AbortSignal) => Promise<MediaUsageSummary>;
}

/** What differs from the library's current file, or null when the row needs no note. */
function versionNote(post: MediaUsagePost): string | null {
  if (post.earlierWebCopy) return "Readers still get an earlier web copy. A newer one exists.";
  if (post.earlierFile === undefined) return null;
  const saved = post.earlierFile
    ? `Last saved with ${post.earlierFile}, an earlier file.`
    : "Last saved with an earlier file.";
  return `${saved} It now shows the current file.`;
}

function MediaUsageList({ noun, load }: MediaUsageSectionProps) {
  const [attempt, setAttempt] = useState(0);
  const [usage, setUsage] = useState<MediaUsageSummary | "loading" | "failed">("loading");
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const controller = new AbortController();
    setUsage("loading");
    loadRef.current(controller.signal).then(
      (summary) => {
        if (!controller.signal.aborted) setUsage(summary);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        logDeleteUsageError(error, noun === "video" ? "cmsSourceVideoBin" : "cmsListMediaUsage");
        setUsage("failed");
      },
    );
    return () => controller.abort();
  }, [attempt, noun]);

  return (
    // One height from the first frame, so the list arriving late never moves the sections below.
    <div
      className="media-usage-list"
      role="region"
      aria-label={`Content that uses this ${noun}`}
      aria-busy={usage === "loading"}
      tabIndex={0}
    >
      {usage === "loading" ? (
        <p>{`Checking what uses this ${noun}…`}</p>
      ) : usage === "failed" ? (
        <InlineMessage tone="error">
          <span>The list could not be loaded.</span>
          <Button size="compact" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </InlineMessage>
      ) : !hasUse(usage) ? (
        <p>{usage.more ? "The list is incomplete. No use was found so far." : `Nothing uses this ${noun}.`}</p>
      ) : (
        <ul>
          {usage.posts.map((post, index) => {
            const note = versionNote(post);
            return (
              <li key={`${post.title}-${index}`}>
                <span>{post.path ? <Link to={post.path}>{post.title}</Link> : post.title}</span>
                <small>
                  {post.inRecycleBin ? "In the recycle bin" : post.published ? "Published" : "Not published"}
                </small>
                {note ? <small>{note}</small> : null}
              </li>
            );
          })}
          {usage.more ? <li>and more</li> : null}
          <HiddenUse usage={usage} />
        </ul>
      )}
    </div>
  );
}

/** Lists the content that uses a library item and marks each one tied to an earlier file (#396). */
export function MediaUsageSection(props: MediaUsageSectionProps) {
  return (
    <InspectorSection id="media-usage" title="Used in" defaultOpen={false} mountWhenOpen>
      <MediaUsageList {...props} />
    </InspectorSection>
  );
}
