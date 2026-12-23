"use strict";

// The author pages of the NJ Spotlight archive: /authors/<name>/ lists that person's stories.
// One document holds all rows of one author. The archive is closed, and the largest author
// (about 3,000 stories) fits in one document.
//
// Development only until management approves the move (#1395).

const { archiveAuthorSlug } = require("./archive-authors-contract");

const AUTHORS = "spotlightArchiveAuthors";
const AUTHOR_PAGE_SIZE = 50;
const AUTHOR_BYTES = 900_000;
/** /authors/<name>/, /authors/<name>/2/. A person with a staff page has the stories at /authors/<name>/njspotlight/. */
const AUTHOR_PATH = /^\/authors\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(njspotlight\/)?(?:([1-9]\d{0,2})\/)?$/;

const authorPath = ({ slug, staff }, page = 1) =>
  `/authors/${slug}/${staff ? "njspotlight/" : ""}${page > 1 ? `${page}/` : ""}`;

/**
 * One document for each person. `map` is the list that a person checked: `same` joins two
 * spellings of one person, and `staff` names the staff page of a person. A name alone never leads
 * to a staff page. The other addresses of a person get a document that names the right page,
 * because bylines and author boxes make their link from the name.
 */
function authorDocuments(stories, { same = {}, staff = {} }, staffSlugs) {
  const authors = new Map();
  for (const { id, title, date, slug: storySlug, names } of stories) {
    for (const name of new Set(names.map((written) => same[written] ?? written))) {
      const slug = staff[name] ?? archiveAuthorSlug(name);
      if (!slug) continue;
      const author = authors.get(name) ?? {
        name,
        slug,
        staff: name in staff,
        rows: [],
      };
      author.rows.push([id, title, date, storySlug]);
      authors.set(name, author);
    }
  }
  const held = new Map();
  for (const author of authors.values()) {
    if (held.has(author.slug))
      throw new Error(`Two authors have the address ${author.slug}: ${author.name}, ${held.get(author.slug)}`);
    if (!author.staff && staffSlugs.has(author.slug))
      throw new Error(`A staff page has the address of ${author.name}. Add this person to the staff list.`);
    held.set(author.slug, author.name);
  }
  const moved = [...Object.entries(same), ...Object.keys(staff).map((name) => [name, name])].flatMap(
    ([written, name]) => {
      const slug = archiveAuthorSlug(written);
      const author = authors.get(name);
      return author && slug !== author.slug ? [{ slug, moved: `/authors/${author.slug}/` }] : [];
    },
  );
  for (const { slug } of moved) if (held.has(slug)) throw new Error(`Another author has the address ${slug}`);
  const documents = [...authors.values()].map(({ rows, ...author }) => {
    const sorted = rows.sort((a, b) => b[2].localeCompare(a[2]) || a[0].localeCompare(b[0]));
    const document = { ...author, total: rows.length, rows: JSON.stringify(sorted) };
    if (Buffer.byteLength(document.rows) > AUTHOR_BYTES) throw new Error(`${author.name} has too many stories`);
    return document;
  });
  return [...documents, ...moved];
}

/** One page of an author's stories as readers see them now, or null. */
async function readArchiveAuthor(firestore, path) {
  const [, slug, atStaff, number = "1"] = AUTHOR_PATH.exec(path) ?? [];
  if (!slug) return null;
  const author = (await firestore.doc(`${AUTHORS}/${slug}`).get()).data();
  const page = Number(number);
  if (author?.moved) return path === `/authors/${slug}/` ? { moved: author.moved } : null;
  if (!author || author.staff !== Boolean(atStaff) || path !== authorPath(author, page)) return null;
  const pages = Math.ceil(author.total / AUTHOR_PAGE_SIZE);
  if (page > pages) return null;
  const rows = JSON.parse(author.rows).slice((page - 1) * AUTHOR_PAGE_SIZE, page * AUTHOR_PAGE_SIZE);
  // Once staff publish the Post made from a story, that Post alone decides what readers see. A
  // story that they remove leaves the list now, and the number of stories at the next index run.
  const posts = await firestore.getAll(...rows.map(([id]) => firestore.doc(`cmsPosts/${id}`)), {
    fieldMask: ["firstPublishedAt", "publiclyVisible", "published.metadata.title", "published.metadata.slug"],
  });
  const stories = rows.flatMap(([, title, date, storySlug], index) => {
    const post = posts[index].data();
    if (!post?.firstPublishedAt) return [{ title, date, slug: storySlug }];
    return post.publiclyVisible ? [{ date, ...post.published.metadata }] : [];
  });
  return { name: author.name, path: authorPath(author), total: author.total, page, pages, stories };
}

module.exports = { AUTHORS, authorDocuments, authorPath, readArchiveAuthor };
