import { defaultValueForField } from "./field-defaults";
import { hasFieldValue, writeFieldValue } from "./field-path";
import { normalizeBlankPostTitleOverrides } from "./post-title-inheritance";
import {
  editorFieldGroupsFor,
  type EditorDocumentKind,
  type EditorField,
} from "../../../packages/content-core/src/editor-admin";
import { readPostLeadMedia } from "../../../packages/content-core/src/post-lead-media";
import { defaultStoryCredits, resolveStoryCredits } from "../../../packages/content-core/src/story-credits";

// The record the form edits, seeded from an existing record when given one. It starts from
// the whole `initial` record, not an empty object, so a save round-trips the fields the
// editor never sees -- the immutable id, and model keys like type, slug, status, and locale
// that are not editor descriptors. Then every descriptor field the record omits is filled
// with its default. Defaulting per kind (not with "") matters: a required rich-text field
// must start as a valid empty document, so an untouched form is already in a shape the save
// boundary can validate.
export function seedRecord(
  kind: EditorDocumentKind,
  fields: readonly EditorField[],
  initial?: Record<string, unknown>,
  byline?: { selfAuthorId?: string | null },
  pageId?: string,
): Record<string, unknown> {
  let record: Record<string, unknown> = initial ? { ...initial } : {};
  if (kind === "post") {
    record = normalizeBlankPostTitleOverrides(record);
  }
  // The byline seed (#1040), before the generic per-kind defaults below, because
  // it is the one field whose starting value depends on the record and the person.
  // Three cases, in order:
  //   - the record already carries credits: open on them;
  //   - it carries only the pre-#1040 free-text `author`: convert that one string
  //     to one custom credit, deterministically, with no name matching;
  //   - it is a brand-new post: credit the signed-in author when they have an
  //     active identity, and otherwise start empty.
  if (fields.some((field) => field.kind === "storyCredits") && !Array.isArray(record.credits)) {
    const legacy = resolveStoryCredits(record);
    const creating = typeof record.id !== "string" || record.id.trim() === "";
    record = {
      ...record,
      credits:
        legacy.length > 0
          ? legacy
          : creating
            ? defaultStoryCredits(
                byline?.selfAuthorId
                  ? {
                      authorId: byline.selfAuthorId,
                      displayName: "",
                      active: true,
                    }
                  : null,
              )
            : [],
    };
  }
  for (const field of fields) {
    // Optional nested metadata is an override. Keep it absent until the editor actually
    // changes the control so “leave blank to use the visible title/summary” remains a true
    // fallback, not an explicitly stored empty value. Root fields retain the established form
    // seeding contract, and required nested fields would still receive a validation-ready value.
    if (field.key !== "coverageLabelId" && !hasFieldValue(record, field) && (!field.path || field.required)) {
      record = writeFieldValue(record, field, defaultValueForField(field));
    }
  }
  // An unselected default image is an explicit empty lead, never an incomplete image.
  if (kind === "post" && record.leadMedia === undefined && !readPostLeadMedia(record)) record.leadMedia = null;
  // Editor-only terms travel with the existing in-memory draft/leave guard.
  // pageMetadataSaveDocument's explicit allowlist keeps them out of every save.
  if (kind === "page" && pageId === "data-hub") record._dataHubReportingDrafts ??= {};
  if (kind === "event" && !record.registrationLabel) record.registrationLabel = "Register";
  return record;
}

/** A stored document as its form opens it, before anybody edits a field. */
export function openedRecord(
  kind: EditorDocumentKind,
  stored: Record<string, unknown>,
  pageId?: string,
): Record<string, unknown> {
  const fields = editorFieldGroupsFor(kind, pageId).flatMap((group) => group.fields);
  return seedRecord(kind, fields, kind === "post" ? { blocks: [], ...stored } : stored, undefined, pageId);
}
