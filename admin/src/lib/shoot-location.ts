import rules from "../../../functions/lib/shoot-location-rules.json";
import townsByCounty from "../data/nj-towns.json";

// "Where it was shot" on photos and videos (#832): an optional place name, never a position.
// The server reads the same rules in functions/lib/shoot-location.js.

export const MAX_SHOOT_LOCATION_LENGTH = rules.maxLength;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const COORDINATES = rules.coordinates.map(({ pattern }) => new RegExp(pattern, "iu"));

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

/** A house number at the start of a place. Staff see a hint, and the place still saves. */
export function looksLikeAddress(value: string): boolean {
  return /^\s*\d+[a-z]?\s+\p{L}/iu.test(value);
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

const TOWN_KIND = / (city|borough|township|town|village)$/u;
const townKey = (name: string) => wordsOf(name).join(" ");

/** The listed name of a New Jersey town, or null when none or more than one town has this name. */
export function newJerseyTown(name: string): string | null {
  const wanted = townKey(name);
  const towns = Object.entries(townsByCounty).flatMap(([county, names]) =>
    names.map((town) => ({ key: townKey(town), label: `${town}, ${county} County` })),
  );
  const exact = towns.filter(({ key }) => key === wanted);
  const found = exact.length ? exact : towns.filter(({ key }) => key.replace(TOWN_KIND, "") === wanted);
  return found.length === 1 ? found[0].label : null;
}
