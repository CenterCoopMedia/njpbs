/** Filters the Watch programs list as a reader types, and hides the letter links during a search. */
export function installVideoProgramFinder(): void {
  const finder = document.querySelector<HTMLInputElement>("[data-video-finder]");
  const status = document.querySelector<HTMLElement>("[data-video-finder-status]");
  const letters = document.querySelector<HTMLElement>("[data-video-finder-letters]");
  if (finder && status && letters) {
    const plain = (text: string) =>
      text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[’‘]/g, "'")
        .toLowerCase();
    const items = [...document.querySelectorAll<HTMLElement>("[data-video-finder-list] > li")].map((item) => ({
      item,
      text: plain(item.textContent ?? ""),
    }));
    const find = () => {
      const words = plain(finder.value).split(/\s+/).filter(Boolean);
      let found = 0;
      for (const { item, text } of items) {
        item.hidden = !words.every((word) => text.includes(word));
        if (!item.hidden) found += 1;
      }
      letters.hidden = words.length > 0;
      status.textContent =
        found === 0 ? "No program matches. Try fewer words." : `${found} program${found === 1 ? "" : "s"}`;
    };
    finder.addEventListener("input", find);
    // The browser puts the typed text back when a reader returns from a program.
    addEventListener("pageshow", find);
  }
}
