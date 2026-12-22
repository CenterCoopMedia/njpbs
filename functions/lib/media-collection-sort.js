// The orders a collection's items can be listed in. Membership records hold only when an item was
// added, so the other orders are worked out from what each file says now, after the access check.
const COLLECTION_ITEM_SORTS = Object.freeze(["added", "name", "modified", "type"]);
const SORT_DIRECTIONS = Object.freeze(["asc", "desc"]);
/** A sort by name, modified date or type reads every item once, so it has a size limit. */
const MAX_SORTED_COLLECTION_ITEMS = 1000;

const TYPE_ORDER = ["image", "video", "audio", "document", "subclip"];
const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function sortFacts(record, documentId) {
  const { ref, addedAt, available, asset, subclip } = record;
  const kind = ref.backend === "subclip" ? "subclip" : asset?.kind;
  const type = TYPE_ORDER.indexOf(kind);
  return {
    documentId,
    available,
    name: (subclip ?? asset)?.name ?? "",
    // A saved range has no modified date of its own.
    modified: Date.parse(asset?.updatedAt ?? addedAt) || 0,
    type: type === -1 ? TYPE_ORDER.length : type,
  };
}

/** Entries are `{ documentId, record }`. Items that cannot be opened have no name or type, so they come last. */
function sortCollectionItems(entries, sort, direction) {
  const sign = direction === "desc" ? -1 : 1;
  return entries
    .map((entry) => ({ entry, facts: sortFacts(entry.record, entry.documentId) }))
    .sort(({ facts: left }, { facts: right }) => {
      if (left.available !== right.available) return left.available ? -1 : 1;
      const order = sort === "name" ? names.compare(left.name, right.name) : left[sort] - right[sort];
      return sign * order || names.compare(left.name, right.name) || (left.documentId < right.documentId ? -1 : 1);
    })
    .map(({ entry }) => entry);
}

module.exports = {
  COLLECTION_ITEM_SORTS,
  MAX_SORTED_COLLECTION_ITEMS,
  SORT_DIRECTIONS,
  sortCollectionItems,
};
