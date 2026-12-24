import { postFunction } from "./functions";
import type { MediaAssetRef } from "./media-identity";
import type { CommentFilter } from "./media-comment-threads";
import type { MediaApprovalRendition, MediaApprovalVersions } from "./source-media";

export const MEDIA_FEEDBACK_SCHEMA_VERSION = 1;

export interface MediaReview {
  moreLikeThis: boolean;
  notes: string;
  version: number;
  updatedAt: string | null;
}

export type MediaApprovalPurpose = "editorial" | "technical";
type MediaApprovalSelection = { rendition: MediaApprovalRendition; purpose: MediaApprovalPurpose; version: string };

export interface MediaApproval extends MediaApprovalSelection {
  id: string;
  originalName: string;
  approvedByName: string;
  approvedAt: string;
}

export interface MediaApprovalPage {
  success: true;
  versions: MediaApprovalVersions;
  current: MediaApproval[];
  history: MediaApproval[];
  nextCursor: string | null;
}

export function listMediaApprovals(token: string, ref: MediaAssetRef, cursor?: string, signal?: AbortSignal) {
  return postFunction<MediaApprovalPage>(
    "cmsGetMediaReview",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ref, approvalHistory: { cursor } },
    {},
    { signal, operation: "media-read" },
  );
}

export function saveMediaApproval(
  token: string,
  ref: MediaAssetRef,
  approval: MediaApprovalSelection,
  signal: AbortSignal,
) {
  return postFunction<{ success: true; approval: MediaApproval }>(
    "cmsSaveMediaReview",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ref, approval },
    {},
    { appCheck: true, signal, operation: "media-write" },
  );
}

/** Frames are null when the video had no usable frame rate; endMs ends the last frame. */
export interface MediaCommentTime {
  startFrame: number | null;
  endFrame: number | null;
  rateNum: number | null;
  rateDen: number | null;
  startMs: number;
  endMs: number | null;
  /** False when the comment was made on an earlier version of the file. */
  currentVersion: boolean;
}

export type MediaCommentTimeInput = (
  { startFrame: number; endFrame?: number } | { startMs: number; endMs?: number }
) & { fileVersion: string };

/** The passage a comment is about, in the transcript version that was open. */
export interface MediaCommentPassageInput {
  transcriptId: string;
  revision: number;
  /** Position of the passage in the whole transcript, from 0. */
  index: number;
  quote: string;
}

export interface MediaCommentPassage {
  transcriptId: string;
  index: number;
  /** The words of the passage when the comment was made, shortened when long. */
  quote: string;
  /** False when the transcript or the file changed after the comment. */
  current: boolean;
}

/** A staff member named on a comment. The name is read from the staff directory at request time. */
export interface MediaCommentPerson {
  uid: string;
  name: string;
}

export interface MediaCommentFile {
  /** Null when the file was replaced before the comment was saved. */
  name: string | null;
  /** False when the item has a newer file. */
  current: boolean;
  /** The same for every comment made on one file. Two earlier files can have the same name. */
  key: string;
}

export interface MediaComment {
  id: string;
  authorUid: string;
  authorName: string;
  text: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  time?: MediaCommentTime;
  passage?: MediaCommentPassage;
  /** The first comment of the thread for a reply; null for a first comment. */
  parentId?: string | null;
  mentions?: MediaCommentPerson[];
  mentionsYou?: boolean;
  resolvedAt?: string | null;
  resolvedBy?: MediaCommentPerson | null;
  /** True when the reader may resolve, reopen or assign this thread. Always false for a reply. */
  canResolve?: boolean;
  /** The staff member who is asked to deal with this thread. */
  assignee?: MediaCommentPerson | null;
  assignedBy?: MediaCommentPerson | null;
  assignedAt?: string | null;
  /** The file the comment is about. Null when no file version was recorded with it. */
  file?: MediaCommentFile | null;
  /** A first comment with at least one reply, including replies on pages not loaded yet. */
  hasReplies?: boolean;
}

export function getMediaReview(token: string, ref: MediaAssetRef, signal?: AbortSignal) {
  return postFunction<{ success: true; review: MediaReview | null }>(
    "cmsGetMediaReview",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ref },
    {},
    { signal, operation: "media-read" },
  );
}

export function saveMediaReview(
  token: string,
  input: {
    ref: MediaAssetRef;
    baseVersion: number;
    moreLikeThis: boolean;
    notes: string;
  },
  signal?: AbortSignal,
) {
  return postFunction<{ success: true; review: MediaReview }>(
    "cmsSaveMediaReview",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ...input },
    {},
    { appCheck: true, signal, operation: "media-write" },
  );
}

export function listMediaComments(
  token: string,
  input: { ref: MediaAssetRef; cursor?: string; limit?: number },
  signal?: AbortSignal,
) {
  return postFunction<{
    success: true;
    comments: MediaComment[];
    nextCursor: string | null;
  }>(
    "cmsListMediaComments",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ...input },
    {},
    { signal, operation: "media-read" },
  );
}

/** An open thread assigned to the reader, with the item it belongs to. */
export interface AssignedMediaComment {
  ref: MediaAssetRef;
  itemName: string;
  itemKind: "image" | "document" | "audio" | "video";
  /** A small copy of an image. Other kinds show their type icon. */
  itemThumbnail: string | null;
  comment: MediaComment;
}

/** The reader's own list, newest assignment first, across every item they can open. */
export function listAssignedMediaComments(token: string, cursor?: string, signal?: AbortSignal) {
  return postFunction<{ success: true; assigned: AssignedMediaComment[]; nextCursor: string | null }>(
    "cmsListMediaComments",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, assigned: true, ...(cursor ? { cursor } : {}) },
    {},
    { signal, operation: "media-read" },
  );
}

/** One change that concerns the reader: a comment to open, or a collection shared with them. */
export type MediaAlert = { id: string; itemName: string; by: MediaCommentPerson; createdAt: string } & (
  | {
      kind: "assignment" | "mention" | "reply" | "resolved" | "reopened";
      ref: MediaAssetRef;
      itemKind: "image" | "document" | "audio" | "video";
      /** A small copy of an image. Other kinds show their type icon. */
      itemThumbnail: string | null;
      commentId: string;
      text: string;
    }
  | { kind: "collection_shared"; collectionId: string }
  /** The reader's own request for a new file or viewing copy, or to restore the one before it. */
  | {
      kind: "video_version";
      ref: MediaAssetRef & { backend: "s3" };
      itemKind: "video";
      itemThumbnail: null;
      outcome: "review" | "in_use" | "failed";
      scope: "file" | "viewing_copy";
      restores: boolean;
      errorCode: string | null;
    }
);

/** The reader's own alerts, newest first. `more` says that older alerts are not in the list. */
export function listMediaAlerts(token: string, signal?: AbortSignal) {
  return postFunction<{ success: true; alerts: MediaAlert[]; more: boolean }>(
    "cmsListMediaComments",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, alerts: true },
    {},
    { signal, operation: "media-read" },
  );
}

/** Turns email about the reader's own alerts on or off. */
export function saveMediaAlertEmail(token: string, alertEmail: boolean) {
  return postFunction<{ success: true }>(
    "cmsMutateMediaComment",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, alertEmail },
    {},
    { appCheck: true, operation: "media-write" },
  );
}

/** The kinds a person can choose for alert email, as functions/lib/media-feedback.js names them. */
export type MediaAlertEmailKind = "assignment" | "mention" | "reply" | "resolved" | "collection_shared";

/** Saves the kinds of alert the reader does not want by email. */
export function saveMediaAlertEmailSkip(token: string, alertEmailSkip: MediaAlertEmailKind[]) {
  return postFunction<{ success: true }>(
    "cmsMutateMediaComment",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, alertEmailSkip },
    {},
    { appCheck: true, operation: "media-write" },
  );
}

export function clearMediaAlerts(token: string, clearAlerts: string[]) {
  return postFunction<{ success: true }>(
    "cmsMutateMediaComment",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, clearAlerts },
    {},
    { appCheck: true, operation: "media-write" },
  );
}

/** Complete filtered comments; the server commits the export audit before answering. */
export async function exportMediaComments(
  token: string,
  ref: MediaAssetRef,
  filter: CommentFilter,
  signal: AbortSignal,
) {
  const result = await postFunction<{ success: true; exported: true; comments: MediaComment[] }>(
    "cmsListMediaComments",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ref, export: filter },
    {},
    { appCheck: true, signal, operation: "media-write" },
  );
  if (result.exported !== true) throw new Error("Comment export is not available. Reload and try again.");
  return result.comments;
}

/** Active staff that can be mentioned. The server answers only readers of the item. */
export function listMentionStaff(token: string, ref: MediaAssetRef, signal?: AbortSignal) {
  return postFunction<{ success: true; staff: MediaCommentPerson[] }>(
    "cmsListMediaComments",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ref, staff: true },
    {},
    { signal, operation: "media-read" },
  );
}

export type MediaCommentMutation =
  | {
      ref: MediaAssetRef;
      action: "create";
      requestId: string;
      text: string;
      time?: MediaCommentTimeInput;
      passage?: MediaCommentPassageInput;
      parentId?: string;
      mentions?: string[];
      /** The `approvalVersions.original` token of the file that was open. */
      originalVersion?: string;
    }
  | {
      ref: MediaAssetRef;
      action: "assign";
      requestId: string;
      commentId: string;
      baseVersion: number;
      assignee: string | null;
    }
  | {
      ref: MediaAssetRef;
      action: "edit";
      requestId: string;
      commentId: string;
      baseVersion: number;
      text: string;
      mentions?: string[];
    }
  | {
      ref: MediaAssetRef;
      action: "delete" | "resolve" | "reopen";
      requestId: string;
      commentId: string;
      baseVersion: number;
    };

export function mutateMediaComment(token: string, input: MediaCommentMutation, signal?: AbortSignal) {
  return postFunction<{ success: true; comment: MediaComment | null }>(
    "cmsMutateMediaComment",
    token,
    { schemaVersion: MEDIA_FEEDBACK_SCHEMA_VERSION, ...input },
    {},
    { appCheck: true, signal, operation: "media-write" },
  );
}
