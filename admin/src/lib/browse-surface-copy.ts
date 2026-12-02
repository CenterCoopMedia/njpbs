import type { RecordKind } from "../../../packages/content-core/src/editor-admin";
import { recordDestination } from "./content-nav";

// The heading copy of each browse list. The loaded list and its loading shape both read it, so
// the heading keeps its lines while the list code and records arrive.
export type BrowseSurface =
  | { kind: "page-list" }
  | { kind: "library" }
  | { kind: "record-list"; record: RecordKind };

export function browseSurfaceLabel(surface: BrowseSurface): string {
  if (surface.kind === "page-list") return "Site pages";
  if (surface.kind === "library") return "All content";
  if (surface.record === "post") return "Posts";
  return recordDestination(surface.record).label;
}

export function browseSurfaceDescription(surface: BrowseSurface): string {
  if (surface.kind === "page-list") {
    return "Manage the pages on your public website.";
  }
  if (surface.kind === "library") {
    return "Browse records, check their public state, and continue editing.";
  }
  if (surface.record === "post") {
    return "Manage stories without losing track of drafts or live versions.";
  }
  return `Review and continue editing ${recordDestination(surface.record).label.toLocaleLowerCase()}.`;
}
