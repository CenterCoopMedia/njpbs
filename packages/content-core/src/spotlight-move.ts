/**
 * NJ Spotlight News moves in two steps, and each step adds "production" to one list (#1395, #1414).
 *
 * 1. PAGES: the section, its stories and its archive in Boardwalk are a part of this site. The old site
 *    stays open, and search engines still see its stories as the main ones.
 * 2. MOVED: this site is the home of the section. The home page and the Data Hub read its stories, and each
 *    story names its own address as the main one.
 */
const PAGES: readonly string[] = ["development"];
const MOVED: readonly string[] = ["development"];

type Environment = string | null | undefined;

/** Functions and Boardwalk have no environment name on production. `null` is a refused environment. */
const has = (list: readonly string[], environment: Environment) =>
  environment !== null && list.includes(environment || "production");

export const spotlightPages = (environment: Environment, list = PAGES): boolean => has(list, environment);
export const spotlightMoved = (environment: Environment, list = MOVED): boolean => has(list, environment);

/** The old site. A story keeps its address there as the main one until the section moves. */
export const OLD_SPOTLIGHT_SITE = "https://www.njspotlightnews.org";
