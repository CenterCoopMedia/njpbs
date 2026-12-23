import townsByCounty from "../data/nj-towns.json";

// "Where it was shot" on photos and videos (#832): an optional place name, never a position.
// The server holds the same check in functions/lib/shoot-location.js.

export const MAX_SHOOT_LOCATION_LENGTH = 200;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
// Coordinates in any precision; the server file says what each one finds.
const COORDINATES = [
  /\d{1,3}\.\d{3,}[^\d.]{1,12}\d{1,3}\.\d{3,}/u,
  /\d\s*[°º]/u,
  /\d{1,3}\.\d{2,}[\s,;/]+[-−–]\d{1,3}\.\d{2,}/u,
  /\d{1,3}\.\d+\s*[NS][\s,;/]+\d{1,3}\.\d+\s*[EW]\b/iu,
  /^[^\p{L}\d]*\d{1,3}\.\d+[\s,;/]+[-+−–]?\d{1,3}\.\d+[^\p{L}\d]*$/u,
];

/** Why a typed place cannot be saved, or null. An empty value clears the place. */
export function shootLocationProblem(value: string | undefined): string | null {
  if (value === undefined) return null;
  if (value.trim().length > MAX_SHOOT_LOCATION_LENGTH) {
    return `Where it was shot must be ${MAX_SHOOT_LOCATION_LENGTH} characters or fewer.`;
  }
  if (LINE_BREAK.test(value.trim())) return "Where it was shot must fit on one line.";
  if (COORDINATES.some((pattern) => pattern.test(value)))
    return "Enter a place name for where it was shot, not coordinates.";
  return null;
}

const wordsOf = (text: string) => text.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}]+/gu) ?? [];

// The 21 counties, then the 564 towns, each with its county: 12 town names are in more than one county.
const PLACES = [
  ...Object.keys(townsByCounty).map((county) => `${county} County`),
  ...Object.entries(townsByCounty).flatMap(([county, towns]) => towns.map((town) => `${town}, ${county} County`)),
].map((label) => ({ label, words: wordsOf(label) }));

/** New Jersey towns and counties in which every typed word starts a word. Names that start with the text come first. */
export function shootLocationMatches(text: string, limit = 8): string[] {
  const typed = wordsOf(text);
  if (!typed.length) return [];
  const starts = ({ words }: { words: string[] }) => typed.every((word, index) => words[index]?.startsWith(word));
  const found = PLACES.filter(({ words }) => typed.every((word) => words.some((part) => part.startsWith(word))));
  return [...found.filter(starts), ...found.filter((place) => !starts(place))]
    .slice(0, limit)
    .map(({ label }) => label);
}
