"use strict";

// The author pages of the NJ Spotlight archive: /authors/<name>/ lists that person's stories.
// One document holds all rows of one author. The archive is closed, and the largest author
// (about 3,000 stories) fits in one document.
//
// Development only until management approves the move (#1395).

const { archiveAuthorSlug, archiveTitleKey } = require("./archive-authors-contract");
const { IMPORT_RECORDS, STORIES, STORY_ID, takenOver } = require("./spotlight-archive");

const AUTHORS = "spotlightArchiveAuthors";
const AUTHOR_PAGE_SIZE = 50;
const AUTHOR_BYTES = 900_000;
/** /authors/<name>/, /authors/<name>/2/. A person with a staff page has the stories at /authors/<name>/njspotlight/. */
const AUTHOR_PATH = /^\/authors\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(njspotlight\/)?(?:([1-9]\d{0,2})\/)?$/;

const authorPath = ({ slug, staff }, page = 1) =>
  `/authors/${slug}/${staff ? "njspotlight/" : ""}${page > 1 ? `${page}/` : ""}`;

/** Newest first. `ids` finds the authors that list a story. */
function authorDocument({ rows, ...author }) {
  const sorted = rows.toSorted((a, b) => b[2].localeCompare(a[2]) || a[0].localeCompare(b[0]));
  const document = { ...author, total: rows.length, ids: sorted.map(([id]) => id), rows: JSON.stringify(sorted) };
  if (Buffer.byteLength(JSON.stringify(document)) > AUTHOR_BYTES)
    throw new Error(`${author.name} has too many stories`);
  return document;
}

/** The authors of a story that have no staff page as their credit: that page lists the Post already. */
const customNames = ({ credits = [] }) => [...new Set(credits.flatMap(({ name }) => name ?? []))];

/**
 * One document for each person. `map` is the list that a person checked: `same` joins two
 * spellings of one person, and `staff` names the staff page of a person. A name alone never leads
 * to a staff page. The other addresses of a person get a document that names the right page,
 * because bylines and author boxes make their link from the name.
 */
function authorDocuments(stories, { same = {}, staff = {} }, staffSlugs) {
  // A staff member keeps a document without stories, because it says that the two are one person.
  const authors = new Map(Object.entries(staff).map(([name, slug]) => [name, { name, slug, staff: true, rows: [] }]));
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
  return [...[...authors.values()].map(authorDocument), ...moved];
}

/** Some stories are in the archive two times, with one title on one day. The page shows the lowest number. */
function withoutDoubles(stories) {
  const number = ({ id }) => Number(id.split("-").at(-1));
  const same = (a, b) => a.date === b.date && archiveTitleKey(a.title) === archiveTitleKey(b.title);
  return stories.filter((story) => !stories.some((other) => same(story, other) && number(other) < number(story)));
}

/** The first page of each author with more than one story, for the sitemap. */
async function archiveAuthorPaths(firestore) {
  const found = await firestore.collection(AUTHORS).where("total", ">", 1).select("slug", "staff").get();
  return found.docs.map((doc) => authorPath(doc.data())).sort();
}

/** One page of an author's stories as readers see them now, or null. */
async function readArchiveAuthor(firestore, path) {
  const [, slug, atStaff, number = "1"] = AUTHOR_PATH.exec(path) ?? [];
  if (!slug) return null;
  const author = (await firestore.doc(`${AUTHORS}/${slug}`).get()).data();
  const page = Number(number);
  if (author?.moved) {
    // The last story of the person can be gone since the index run.
    const target = path === `/authors/${slug}/` && firestore.doc(`${AUTHORS}/${AUTHOR_PATH.exec(author.moved)[1]}`);
    return target && (await target.get()).data()?.total ? { moved: author.moved } : null;
  }
  // The Worker asks for this address only when no staff page answers it, for example after a withdrawal.
  if (author?.staff && author.total && path === `/authors/${slug}/`)
    return { moved: authorPath(author), temporary: true };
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
    return post === null ? [] : [{ id, title: post?.title ?? title, date, slug: post?.slug ?? storySlug }];
  });
  return {
    name: author.name,
    path: authorPath(author),
    total: author.total,
    page,
    pages,
    stories: withoutDoubles(stories).map(({ title, date, slug }) => ({ title, date, slug })),
  };
}

/**
 * Bring the author lists in line with one story after staff published, corrected or removed its
 * Post. It reads the current state, so a late or repeated call gives the same result. A new name
 * that a staff page or another author holds gets no list: a person must first confirm that both
 * are the same person.
 */
async function followStory(firestore, postId) {
  const authors = firestore.collection(AUTHORS);
  await firestore.runTransaction(async (tx) => {
    const records = firestore.collection(IMPORT_RECORDS);
    const storyId = STORY_ID.test(postId)
      ? postId
      : (await tx.get(records.where("postId", "==", postId).limit(1))).docs[0]?.id;
    if (!storyId) return;
    const [copy, own, record] = await tx.getAll(
      firestore.doc(`${STORIES}/${storyId}`),
      firestore.doc(`cmsPosts/${storyId}`),
      records.doc(storyId),
    );
    const owner = record.data()?.postId;
    const target = owner && owner !== storyId ? await tx.get(firestore.doc(`cmsPosts/${owner}`)) : null;
    const post = takenOver(own.data(), target?.data());
    const story = post === undefined ? copy.data()?.published.metadata : post;
    const lists = new Map(
      (await tx.get(authors.where("ids", "array-contains", storyId))).docs.map((doc) => [doc.id, doc.data()]),
    );
    const wanted = new Set();
    for (const name of story ? customNames(story) : []) {
      let slug = archiveAuthorSlug(name);
      if (!slug) continue;
      let list = lists.get(slug) ?? (await tx.get(authors.doc(slug))).data();
      if (list?.moved) {
        slug = AUTHOR_PATH.exec(list.moved)[1];
        list = lists.get(slug) ?? (await tx.get(authors.doc(slug))).data();
      } else if (list && !list.staff && list.name !== name) {
        if (list.ids.some((id) => id !== storyId)) continue;
        // Only this story had the old spelling, so the list takes the corrected one.
        list = { ...list, name };
      }
      if (!list && (await tx.get(firestore.doc(`cmsAuthorSlugs/${slug}`))).exists) continue;
      lists.set(slug, list ?? { name, slug, staff: false, ids: [], rows: "[]" });
      wanted.add(slug);
    }
    for (const [slug, { name, staff, rows }] of lists) {
      const others = JSON.parse(rows).filter(([id]) => id !== storyId);
      const row = wanted.has(slug) ? [[storyId, story.title, story.date, story.slug]] : [];
      const next = authorDocument({ name, slug, staff, rows: [...others, ...row] });
      // An empty list of a staff member still says that the two are the same person.
      if (next.total || staff) tx.set(authors.doc(slug), next);
      else tx.delete(authors.doc(slug));
    }
  });
}

module.exports = {
  AUTHORS,
  authorDocuments,
  customNames,
  followStory,
  archiveAuthorPaths,
  authorPath,
  readArchiveAuthor,
};
