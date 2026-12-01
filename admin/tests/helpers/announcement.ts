import { politeAnnouncer } from "../../src/lib/polite-announcer";

// What the polite announcer is speaking now (#720). The test setup leaves the announcer out of
// text queries and text matchers, so read its text directly.
export function spoken(): string {
  return (politeAnnouncer().textContent ?? "").replace(/\s+/g, " ").trim();
}
