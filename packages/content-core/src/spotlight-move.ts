/**
 * The deployment environments where NJ Spotlight News is a part of this site: its pages, its stories in
 * the lists, and its story database. On the day of the move, add "production" here (#1395).
 */
const MOVED: readonly string[] = ["development"];

/** Functions and Boardwalk have no environment name on production. `null` is a refused environment. */
export const spotlightMoved = (environment: string | null | undefined, moved = MOVED): boolean =>
  environment !== null && moved.includes(environment || "production");
