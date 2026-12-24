// The previous and next buttons of the home page rails.
export function startHomeRails(): void {
  function updateButtonState(track: HTMLElement, prev: HTMLButtonElement | null, next: HTMLButtonElement | null): void {
    if (!prev || !next) return;
    const max = track.scrollWidth - track.clientWidth;
    const hasOverflow = max > 8;
    prev.disabled = track.scrollLeft <= 2;
    next.disabled = track.scrollLeft >= max - 2;
    prev.hidden = !hasOverflow || prev.disabled;
    next.hidden = !hasOverflow || next.disabled;
  }

  document.querySelectorAll<HTMLElement>(".rail__track").forEach((track) => {
    const id = track.id;
    if (!id || track.dataset.railReady === "true") return;
    track.dataset.railReady = "true";
    const prev = document.querySelector<HTMLButtonElement>(`[data-rail-prev="${id}"]`);
    const next = document.querySelector<HTMLButtonElement>(`[data-rail-next="${id}"]`);
    const update = () => updateButtonState(track, prev, next);
    update();
    track.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    if (window.ResizeObserver) new ResizeObserver(update).observe(track);
  });

  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("[data-rail-prev], [data-rail-next]");
    if (!button) return;
    const targetId = button.getAttribute("data-rail-prev") || button.getAttribute("data-rail-next");
    const track = targetId ? document.getElementById(targetId) : null;
    if (!track) return;
    const direction = button.hasAttribute("data-rail-prev") ? -1 : 1;
    const max = track.scrollWidth - track.clientWidth;
    const amount = direction * Math.max(320, track.clientWidth * 0.78);
    const left = Math.max(0, Math.min(max, track.scrollLeft + amount));
    const reduceMotion =
      document.documentElement.dataset.motion === "off" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    track.scrollTo({ left, behavior: reduceMotion ? "auto" : "smooth" });
    track.focus({ preventScroll: true });
  });
}
