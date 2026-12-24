// Kept apart from content-model.ts so that code that only checks a status does not load the blocks (#2229).

// Publication lifecycle of an editorial record. Publishers publish or schedule a
// draft directly. `approved` is the content-frozen resting state that only election
// results, Spanish editions and library cards use before publication; editing approved
// content returns it to draft, so a later content save cannot silently keep stale
// approval. The server transitions live in functions/lifecycle-transition.js. This
// const is the single source of truth (matching EDITORIAL_TYPES and BLOCK_TYPES).
export const CONTENT_STATUSES = ["draft", "approved", "scheduled", "published", "archived"] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];
export type AssignableContentStatus = Exclude<ContentStatus, "published" | "archived">;

const NON_ASSIGNABLE_CONTENT_STATUSES: ReadonlySet<ContentStatus> = new Set(["published", "archived"]);

// Assignment represents active editorial work. Derive its accepted vocabulary from the
// canonical lifecycle list so the editor and workflow reducer cannot grow independent copies.
export const ASSIGNABLE_CONTENT_STATUSES: readonly AssignableContentStatus[] = Object.freeze(
  CONTENT_STATUSES.filter((status): status is AssignableContentStatus => !NON_ASSIGNABLE_CONTENT_STATUSES.has(status)),
);

export function isAssignableContentStatus(value: unknown): value is AssignableContentStatus {
  return typeof value === "string" && (ASSIGNABLE_CONTENT_STATUSES as readonly string[]).includes(value);
}
