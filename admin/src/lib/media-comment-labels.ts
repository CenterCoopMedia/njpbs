import type { MediaComment } from "./media-feedback";

const COMMENT_TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});

export function commentTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : `${COMMENT_TIME.format(date)} ET`;
}

/** The file a comment is about, in words, or null when the comment already says so another way. */
export function commentFileLabel(comment: MediaComment): string | null {
  if (comment.file === undefined) return null;
  if (comment.file === null) return comment.time ? null : "File version not recorded";
  const { name, current } = comment.file;
  if (current) return name ? `Current file: ${name}` : "Current file";
  return name ? `Earlier file: ${name}` : "Made on an earlier file";
}
