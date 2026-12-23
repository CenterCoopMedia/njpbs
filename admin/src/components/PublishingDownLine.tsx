import { useLayoutEffect, useRef } from "react";
import { publishingDownSince, usePublishingDown } from "../lib/publishing-status";
import { Icon } from "./ui/Icon";
import { InlineMessage } from "./ui/Primitives";
import "./PublishingDownLine.css";

// One line at the bottom of every screen in the shell while new stories do not reach the homepage
// or the story lists (#2011). It names what is behind and does not say "publishing is down",
// because a story's own page can still go live. At the bottom it moves nothing that staff look at:
// the page gets the same space after its end, and an editor's panes become shorter from below. It
// holds no control and never takes focus. A screen reader hears it once. The full-screen Studio
// renders outside the shell and has no line: its controls run a live show.

const HEIGHT = "--publishing-line-height";

export function PublishingDownLine({ status, live }: { status?: unknown; live: boolean }) {
  const down = usePublishingDown(status, live);
  const line = useRef<HTMLDivElement>(null);
  const shown = down !== null;

  useLayoutEffect(() => {
    const element = line.current;
    if (!shown || !element) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty(HEIGHT, `${element.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(HEIGHT);
    };
  }, [shown]);

  if (!down) return null;
  return (
    <div className="publishing-down-line" ref={line}>
      <Icon name="info" />
      <InlineMessage
        tone="error"
        role="status"
        title={`New stories have not reached ${down.behind} since ${publishingDownSince(down.since, Date.now())}.`}
      >
        <p>You can write and save as usual. This line goes away when it works again.</p>
      </InlineMessage>
    </div>
  );
}
