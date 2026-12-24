// Kept apart from editor-admin.ts so that a link or a list label does not load the form fields (#2229).

// The typed record collections represented by the shared form contract. Generic
// Staff records remain here only so stored legacy rows and server parity can be
// read safely; active routing and every write boundary retire them below.
// long-form record carries one continuous rich-text body, so a paragraph is never
// fragmented and typing a long story does not lag (issue #201). `program` is
// included per issue #392 gap 1, so routine show metadata edits need no developer.
//
// Article has no contract. Staff retains a legacy read descriptor, but is also in
// RETIRED_RECORD_KINDS: callers must exclude retired kinds before offering a route
// or mutation. New staff identities live only in cmsAuthorProfiles (#1227).
export type RecordKind = "program" | "staff" | "event" | "sponsor" | "newsletter" | "post";

// Kinds that existed in a shipped model and may still be stored, but that no
// boundary accepts a write for. Staff remains a RecordKind only for legacy shape
// compatibility; active route vocabularies exclude every member of this list.
export const RETIRED_RECORD_KINDS = ["article", "staff"] as const;

export type RetiredRecordKind = (typeof RETIRED_RECORD_KINDS)[number];

/** A stored kind that predates a retirement decision (Article, issue #1039). */
export function isRetiredRecordKind(value: string): value is RetiredRecordKind {
  return (RETIRED_RECORD_KINDS as readonly string[]).includes(value);
}

const RETIRED_RECORD_LABELS: Record<RetiredRecordKind, string> = {
  article: "Article (retired)",
  staff: "Staff record (retired — use Staff profiles)",
};

/**
 * The staff-facing name for a stored record of a retired kind. The label says the
 * kind is retired so an editor who finds one knows why it opens nowhere, rather
 * than reading it as a type they could make another of.
 */
export function retiredRecordLabel(kind: RetiredRecordKind): string {
  return RETIRED_RECORD_LABELS[kind];
}
