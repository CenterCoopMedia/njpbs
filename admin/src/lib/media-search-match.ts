/** Where a search result matched outside its name. The server leaves it out when the name shows the match. */
export interface MediaSearchMatch {
  field: string;
  /** The quoted words in reading order. `match` marks each piece that matched the search. */
  excerpt: { text: string; match?: true }[];
}

const FIELD_LABELS: Record<string, string> = {
  name: "name",
  tags: "tags",
  altText: "alt text",
  description: "description",
  originalName: "file name",
  credit: "credit",
  license: "license",
  shootLocation: "where it was shot",
  categories: "categories",
  id: "asset ID",
  voiceover: "voiceover details",
  type: "file type",
};

export function mediaSearchFieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

export function mediaSearchMatchLabel({ field }: MediaSearchMatch): string {
  const label = mediaSearchFieldLabel(field);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The match as one sentence for a screen reader. */
export function mediaSearchMatchText(match: MediaSearchMatch): string {
  return `Matched in ${mediaSearchFieldLabel(match.field)}: “${match.excerpt.map(({ text }) => text).join("")}”`;
}
