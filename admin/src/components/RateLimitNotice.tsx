import { useEffect, useState, useSyncExternalStore } from "react";
import { rateLimitPause, tooManyTries } from "../lib/rate-limit";
import { InlineMessage } from "./ui/Primitives";
import "./RateLimitNotice.css";

/** One countdown for every request the CMS gateway refused for a short time. */
export function RateLimitNotice() {
  const pause = useSyncExternalStore(rateLimitPause.subscribe, rateLimitPause.get);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!pause) return;
    const tick = () => {
      setNow(Date.now());
      if (Date.now() >= pause.until) rateLimitPause.clear();
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [pause]);

  if (!pause) return null;
  const left = Math.min(pause.seconds, Math.max(1, Math.ceil((pause.until - now) / 1_000)));
  const next = pause.automatic ? " Boardwalk will try again by itself." : "";
  return (
    <InlineMessage className="rate-limit-notice" tone="warning" role="status">
      {/* The number changes every second. A screen reader hears the first one only. */}
      <span className="sr-only">
        {tooManyTries(pause.seconds)}
        {next}
      </span>
      <span aria-hidden="true">
        {tooManyTries(left)}
        {next}
      </span>
    </InlineMessage>
  );
}
