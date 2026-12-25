// What the database holds about the stories and files of the NJ Spotlight archive. A run for the
// whole archive reads each list once. A run for some stories reads only the records that it names.

import { createRequire } from "node:module";
import { archiveMediaAssetId, archivePostId } from "./wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { IMPORT_RECORDS, STORIES } = require("../../functions/lib/spotlight-archive.js");
const { ARCHIVE_MEDIA } = require("../../functions/lib/spotlight-archive-media.js");

const LABEL = "published.metadata.spotlightNews";
const POST_FIELDS = [
  "slug",
  "previousSlugs",
  "publiclyVisible",
  "published.metadata.title",
  "published.metadata.date",
  LABEL,
];
const STORY_FIELDS = [
  "slug",
  "sha256",
  "record.sourceRef",
  "record.sourceRevision",
  // The search of the archive in Boardwalk shows these.
  ...["title", "date", "credits", "slug"].map((field) => `published.metadata.${field}`),
];
const RECORD_FIELDS = ["postId", "sourceRef", "sourceRevision"];
/** Firestore takes at most 30 values in one `in` filter. */
const IN_VALUES = 30;
const GET_DOCUMENTS = 1000;

function chunks(values, size) {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, n) => values.slice(n * size, (n + 1) * size));
}

const byId = (docs) => new Map(docs.map((doc) => [doc.id, doc]));

/** The documents that hold one of these values. A document can come more than one time. */
export async function holders(query, field, operator, values, ...fields) {
  const found = await Promise.all(
    chunks([...values], IN_VALUES).map((some) =>
      query
        .where(field, operator, some)
        .select(...fields)
        .get(),
    ),
  );
  return found.flatMap(({ docs }) => docs);
}

/** The documents at these ids that exist. */
export async function documents(firestore, collection, ids, fieldMask) {
  const found = [];
  for (const some of chunks([...new Set(ids)], GET_DOCUMENTS))
    found.push(
      ...(await firestore.getAll(
        ...some.map((id) => firestore.collection(collection).doc(id)),
        ...(fieldMask ? [{ fieldMask }] : []),
      )),
    );
  return found.filter((doc) => doc.exists);
}

/** Stories whose text went into an NJ PBS Post of the same story, with the id of that Post. */
export const replacedBy = (records) =>
  new Map(records.map((doc) => [doc.id, doc.data().postId]).filter(([id, postId]) => postId && postId !== id));

/** Each list, read once. */
export async function readArchiveLists(firestore, source, { archive }) {
  const list = async (query, ...fields) => byId((await (fields.length ? query.select(...fields) : query).get()).docs);
  const [posts, stories, records, library, copies] = await Promise.all([
    list(firestore.collection("cmsPosts"), ...POST_FIELDS),
    list(firestore.collection(STORIES), ...STORY_FIELDS),
    list(firestore.collection(IMPORT_RECORDS), ...RECORD_FIELDS),
    list(firestore.collection("media_assets").where("archiveImport.source", "==", source)),
    archive ? list(firestore.collection(ARCHIVE_MEDIA).where("record.archiveImport.source", "==", source)) : new Map(),
  ]);
  const shown = library.size ? (await firestore.collection("media_assets_public").select().get()).docs : [];
  const slugs = new Set(
    [...stories.values(), ...posts.values()].flatMap((doc) => {
      const { slug, previousSlugs = [] } = doc.data();
      return [slug, ...previousSlugs];
    }),
  );
  const joined = new Set(replacedBy([...records.values()]).values());
  return {
    posts,
    stories,
    records,
    library,
    copies,
    publicMedia: new Set([...shown.map(({ id }) => id), ...copies.keys()]),
    labeled: async () => [...posts.values()].filter((doc) => doc.get(LABEL) === true),
    holdsSlug: async (slug) => slugs.has(slug),
    joinedPosts: async () => joined,
  };
}

/** The same answers for some stories and files. `read` adds the records of more WordPress ids. */
export function archiveRecords(firestore, source) {
  const facts = {
    posts: new Map(),
    stories: new Map(),
    records: new Map(),
    library: new Map(),
    copies: new Map(),
    publicMedia: new Set(),
  };
  const add = async (into, collection, ids, fields) => {
    for (const doc of await documents(firestore, collection, ids, fields)) into.set(doc.id, doc);
  };
  const seen = new Set();
  const unseen = (ids) => {
    const fresh = ids.filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    return fresh;
  };
  let labeled;
  const slugs = new Map();
  const slugHeld = async (slug) => {
    const posts = firestore.collection("cmsPosts");
    const found = await Promise.all(
      [
        firestore.collection(STORIES).where("slug", "==", slug),
        posts.where("slug", "==", slug),
        posts.where("previousSlugs", "array-contains", slug),
      ].map((query) => query.limit(1).select().get()),
    );
    return found.some(({ empty }) => !empty);
  };
  return {
    ...facts,
    async read({ stories, files }) {
      const ids = unseen([...stories].map((postId) => archivePostId(source, postId)));
      const assets = unseen([...files].map((postId) => archiveMediaAssetId(source, postId)));
      await Promise.all([
        add(facts.posts, "cmsPosts", ids, POST_FIELDS),
        add(facts.stories, STORIES, ids, STORY_FIELDS),
        add(facts.records, IMPORT_RECORDS, ids, RECORD_FIELDS),
        add(facts.library, "media_assets", assets),
        add(facts.copies, ARCHIVE_MEDIA, assets),
      ]);
      const targets = replacedBy(ids.map((id) => facts.records.get(id)).filter(Boolean)).values();
      await add(facts.posts, "cmsPosts", unseen([...targets]), POST_FIELDS);
      const library = assets.filter((id) => facts.library.has(id));
      for (const doc of await documents(firestore, "media_assets_public", library, ["id"]))
        facts.publicMedia.add(doc.id);
      for (const id of assets) if (facts.copies.has(id)) facts.publicMedia.add(id);
    },
    /** The Posts with the label. A story can be one of them under another id, so all of them count. */
    labeled: () =>
      (labeled ??= firestore
        .collection("cmsPosts")
        .where(LABEL, "==", true)
        .select(...POST_FIELDS)
        .get()
        .then(({ docs }) => {
          // A story that joins one of them takes its address.
          for (const doc of docs) facts.posts.set(doc.id, doc);
          return docs;
        })),
    holdsSlug: (slug) => {
      if (!slugs.has(slug)) slugs.set(slug, slugHeld(slug));
      return slugs.get(slug);
    },
    joinedPosts: async (postIds) =>
      new Set(
        replacedBy(await holders(firestore.collection(IMPORT_RECORDS), "postId", "in", postIds, "postId")).values(),
      ),
  };
}
