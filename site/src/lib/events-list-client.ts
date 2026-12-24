export function sortEventsByNow(): void {
  // Static builds cannot know when an event will pass. Reclassify the already
  // published cards at visit time; the build-time HTML remains usable without JS.
  const upcoming = document.getElementById("upcoming-events");
  const past = document.getElementById("past-event-list");
  if (upcoming && past) {
    const cards = [...upcoming.querySelectorAll("li"), ...past.querySelectorAll("li")];
    const now = Date.now();
    const start = (card: HTMLElement) => Date.parse(card.dataset.start || "");
    const end = (card: HTMLElement) => Date.parse(card.dataset.end || "");
    const coming = cards.filter((card) => end(card) >= now).sort((a, b) => start(a) - start(b));
    const finished = cards.filter((card) => end(card) < now).sort((a, b) => start(b) - start(a));
    upcoming.replaceChildren(...coming);
    past.replaceChildren(...finished);
    const hide = (id: string, hidden: boolean) => {
      document.getElementById(id)!.hidden = hidden;
    };
    hide("no-upcoming", coming.length > 0);
    hide("no-past", finished.length > 0);
    hide("past-events-link", finished.length === 0);
    hide("past-events", finished.length === 0);
  }
}
