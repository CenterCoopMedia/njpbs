/**
 * The address name of a section or tag of NJ Spotlight News. Spellings that differ only in case,
 * accents, periods, hyphens or "&" are one topic. Empty when a label has no letter or digit.
 */
export const archiveTopicSlug = (label: string): string =>
  label
    .normalize("NFKD")
    .replace(/[\p{M}’'.]/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
