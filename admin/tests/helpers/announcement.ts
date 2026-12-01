// What the polite announcers are speaking now (#720). The test setup leaves announcer regions out
// of text queries and text matchers, so read their announcements directly.
export function spoken(): string {
  return [...document.querySelectorAll("[data-polite-announcer] > *")]
    .map((announcement) => announcement.textContent ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
