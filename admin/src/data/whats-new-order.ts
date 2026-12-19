export interface WhatsNewNote {
  date: string;
  kind: "new" | "improved" | "fixed";
  title: string;
  body: string;
  prs: readonly number[];
  order?: number;
  requires?: "video-replacement";
}

function shownEntries(fragments: Record<string, WhatsNewNote>, videoReplacementEnabled: boolean) {
  return Object.entries(fragments).filter(
    ([, note]) => note.requires !== "video-replacement" || videoReplacementEnabled,
  );
}

/** File names of the notes this build shows, sorted, so any added note changes the list. */
export function shownWhatsNewFiles(fragments: Record<string, WhatsNewNote>, videoReplacementEnabled = false): string[] {
  return shownEntries(fragments, videoReplacementEnabled)
    .map(([file]) => file)
    .sort();
}

export function sortWhatsNewNotes(
  fragments: Record<string, WhatsNewNote>,
  videoReplacementEnabled = false,
): WhatsNewNote[] {
  return shownEntries(fragments, videoReplacementEnabled)
    .sort(
      ([leftFile, left], [rightFile, right]) =>
        right.date.localeCompare(left.date) ||
        (right.order ?? 0) - (left.order ?? 0) ||
        leftFile.localeCompare(rightFile, "en"),
    )
    .map(([, note]) => note);
}
