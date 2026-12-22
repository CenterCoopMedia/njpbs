import type { MediaSortControlModel, MediaSortModelChange } from "../components/media/MediaSortControl";
import type { MediaCollectionItemOrder } from "./media-collections";

// The order of the items in an open collection. Each person's last choice is kept in this browser
// and applies to every collection they open. The URL never holds it.

export const DEFAULT_COLLECTION_ITEM_ORDER: MediaCollectionItemOrder = Object.freeze({
  sort: "added",
  direction: "desc",
});

const NEWEST = { value: "desc", label: "Newest first" } as const;
const OLDEST = { value: "asc", label: "Oldest first" } as const;

// The first direction is the one a newly chosen sort starts with.
const OPTIONS = [
  { value: "added", label: "Date added", directions: [NEWEST, OLDEST] },
  { value: "modified", label: "Date modified", directions: [NEWEST, OLDEST] },
  {
    value: "name",
    label: "Name",
    directions: [
      { value: "asc", label: "A–Z" },
      { value: "desc", label: "Z–A" },
    ],
  },
  {
    value: "type",
    label: "Type",
    directions: [
      { value: "asc", label: "Images first" },
      { value: "desc", label: "Documents first" },
    ],
  },
] as const satisfies MediaSortControlModel["options"];

function knownOrder(value: { sort?: unknown; direction?: unknown } | null): MediaCollectionItemOrder | null {
  const option = OPTIONS.find((candidate) => candidate.value === value?.sort);
  const direction = option?.directions.find((candidate) => candidate.value === value?.direction);
  return option && direction ? { sort: option.value, direction: direction.value } : null;
}

export function collectionItemSortModel(order: MediaCollectionItemOrder): MediaSortControlModel {
  return { value: order.sort, direction: order.direction, options: OPTIONS };
}

export function collectionItemOrder(
  { value, direction }: MediaSortModelChange,
  current: MediaCollectionItemOrder,
): MediaCollectionItemOrder {
  const first = OPTIONS.find((option) => option.value === value)?.directions[0].value;
  return (
    knownOrder({ sort: value, direction: value === current.sort ? direction : first }) ?? DEFAULT_COLLECTION_ITEM_ORDER
  );
}

export function sameCollectionItemOrder(left: MediaCollectionItemOrder, right: MediaCollectionItemOrder): boolean {
  return left.sort === right.sort && left.direction === right.direction;
}

export function isDefaultCollectionItemOrder(order: MediaCollectionItemOrder): boolean {
  return sameCollectionItemOrder(order, DEFAULT_COLLECTION_ITEM_ORDER);
}

const storageKey = (userId: string) => `njpbs-admin:collection-item-sort:${userId}`;

export function readCollectionItemOrder(userId: string): MediaCollectionItemOrder {
  try {
    return knownOrder(JSON.parse(localStorage.getItem(storageKey(userId)) ?? "null")) ?? DEFAULT_COLLECTION_ITEM_ORDER;
  } catch {
    return DEFAULT_COLLECTION_ITEM_ORDER;
  }
}

export function writeCollectionItemOrder(userId: string, order: MediaCollectionItemOrder): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(order));
  } catch {
    // Private windows and full storage keep the choice for this visit only.
  }
}
