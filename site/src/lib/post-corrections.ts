import { postCorrections } from "../../../packages/content-core/src/post-corrections.ts";
import { escapeHtml } from "../../../packages/content-core/src/safe-href.ts";
import { formatEditorialDate } from "./editorial-date-format.ts";

const spanishDay = new Intl.DateTimeFormat("es-US", { dateStyle: "long", timeZone: "UTC" });

/** The corrections of a story as readers see them, in the language of the story. */
export function correctionNotes(post: { locale: string; corrections?: unknown }) {
  const spanish = post.locale === "es";
  return postCorrections(post.corrections).map(({ date, text }) => ({
    label: spanish ? "Corrección" : "Correction",
    date,
    day: spanish ? spanishDay.format(new Date(`${date}T00:00:00Z`)) : formatEditorialDate(date)!,
    text,
  }));
}

/** The same notes at the top of a story in a feed. */
export function correctionNotesHtml(post: { locale: string; corrections?: unknown }): string {
  return correctionNotes(post)
    .map(({ label, day, text }) => `<p><strong>${label}, ${escapeHtml(day)}:</strong> ${escapeHtml(text)}</p>`)
    .join("");
}
