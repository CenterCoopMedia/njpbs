/** Bylines of the NJ Spotlight archive that name an organization. They have no author page. */
const ORGANIZATIONS = new Set([
  "America Public Media",
  "Associated Press",
  "Grist reporters",
  "Grist staff",
  "National Public Radio",
  "New Jersey Arts News Staff",
  "New Jersey State House News Service",
  "New Jersey Urban Mayors Association",
  "Newsworks",
  "NJ ArtsNews",
  "NJ Communities United",
  "NJ Spotlight News",
  "NJ Staff",
  "NJ Utility Scale Solar Association",
  "NJPR",
  "NJTV News",
  "NorthJersey.com",
  "NPR National Public Radio",
  "Partners",
  "philly.com",
  "PolitiFact",
  "Pro Publica, NPR",
  "PSE&G",
  "Route 40",
  "Rutgers Today",
  "School Meals for All New Jersey Coalition",
  "South Jersey Climate News",
  "WBGO News",
  "WHYY News",
  "WNYC",
]);

const slug = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[\p{M}’'.]/gu, "")
    .toLowerCase()
    .replace(/ø/g, "o")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The address name of an archive author, or null for an organization. */
export const archiveAuthorSlug = (name: string): string | null => (ORGANIZATIONS.has(name) ? null : slug(name) || null);

/** The letters and digits of a title. The two copies of a story can differ in capitals, spaces and dashes. */
export const archiveTitleKey = (title: string): string =>
  title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** The organization that had this address name as an author on the old site. */
export const archiveOrganization = (login: string): string | undefined =>
  [...ORGANIZATIONS].find((name) => archiveTitleKey(name) === archiveTitleKey(login));
