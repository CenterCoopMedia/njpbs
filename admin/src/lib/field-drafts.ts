// Where a record form keeps the text its controls hold and the record does not (#850), keyed by
// field path. It rides inside the live record so every draft check the form and the workspace
// already make sees it: the form stays unsaved, the workspace draft carries it through a surface
// switch, and the restored form seeds each control from it. It is editor state, never content:
// the save strips it, so no request and no saved baseline ever holds it.
export const FIELD_DRAFTS = "_fieldDrafts";

export function withoutFieldDrafts(record: Record<string, unknown>): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(record, FIELD_DRAFTS)) return record;
  const content = { ...record };
  delete content[FIELD_DRAFTS];
  return content;
}

export function fieldDraftsOf(record: Record<string, unknown>): Readonly<Record<string, string>> {
  const drafts = record[FIELD_DRAFTS];
  return drafts && typeof drafts === "object" ? (drafts as Record<string, string>) : {};
}

// The record with one field's kept text set, or removed when `text` is null. The same object comes
// back when nothing changes, so a repeated report is not an edit.
export function withFieldDraft(
  record: Record<string, unknown>,
  key: string,
  text: string | null,
): Record<string, unknown> {
  const drafts = fieldDraftsOf(record);
  if ((drafts[key] ?? null) === text) return record;
  const next: Record<string, string> = { ...drafts };
  if (text === null) delete next[key];
  else next[key] = text;
  const content = withoutFieldDrafts(record);
  return Object.keys(next).length > 0 ? { ...content, [FIELD_DRAFTS]: next } : content;
}
