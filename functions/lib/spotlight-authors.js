"use strict";

// The author pages of the NJ Spotlight archive: /authors/<name>/ lists that person's stories.
// One document holds all rows of one author. The archive is closed, and the largest author
// (about 3,000 stories) fits in one document.
//
// Development only until management approves the move (#1395).

const { archiveAuthorSlug } = require("./archive-authors-contract");
const { IMPORT_RECORDS } = require("./spotlight-archive");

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
  for (const { slug, moved: path } of moved) {
    if (held.has(slug) && held.get(slug) !== path) throw new Error(`Another author has the address ${slug}`);
    held.set(slug, path);
  }
  const documents = [...authors.values()].map(({ rows, ...author }) => {
    const sorted = rows.sort((a, b) => b[2].localeCompare(a[2]) || a[0].localeCompare(b[0]));
    const document = { ...author, total: rows.length, rows: JSON.stringify(sorted) };
    if (Buffer.byteLength(document.rows) > AUTHOR_BYTES) throw new Error(`${author.name} has too many stories`);
    return document;
  });
  return [...documents, ...moved];
}

/**
 * What readers see of an archive story: the fields of the Post that took it over, null when staff
 * removed it, or undefined while the archive copy counts. `own` is the Post made from the story
 * and `target` the NJ PBS Post that replaces it as soon as staff publish the replacement.
 */
function takenOver(own, target) {
  if (target?.publiclyVisible && target.published.metadata.spotlightNews) return target.published.metadata;
  if (own?.firstPublishedAt) return own.publiclyVisible ? own.published.metadata : null;
  return target && !target.publiclyVisible ? null : undefined;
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
  const read = async (collection, ids, fieldMask) =>
    ids.length
      ? (await firestore.getAll(...ids.map((id) => firestore.doc(`${collection}/${id}`)), { fieldMask })).map((doc) => [
          doc.id,
          doc.data(),
        ])
      : [];
  const fields = ["title", "slug", "spotlightNews"].map((field) => `published.metadata.${field}`);
  const readPosts = (ids) => read("cmsPosts", ids, ["firstPublishedAt", "publiclyVisible", ...fields]);
  const ids = rows.map(([id]) => id);
  const [own, records] = await Promise.all([readPosts(ids), read(IMPORT_RECORDS, ids, ["postId"])]);
  const replaced = records.flatMap(([id, record]) => (record?.postId && record.postId !== id ? [record.postId] : []));
  const posts = new Map([...own, ...(await readPosts(replaced))]);
  const owners = new Map(records.map(([id, record]) => [id, record?.postId]));
  // A story that staff remove leaves the list now, and the number of stories at the next index run.
  const stories = rows.flatMap(([id, title, date, storySlug]) => {
    const owner = owners.get(id);
    const post = takenOver(posts.get(id), owner === id ? undefined : posts.get(owner));
    return post === null ? [] : [{ title: post?.title ?? title, date, slug: post?.slug ?? storySlug }];
  });
  return { name: author.name, path: authorPath(author), total: author.total, page, pages, stories };
}

module.exports = { AUTHORS, authorDocuments, authorPath, readArchiveAuthor, takenOver };
