import { escapeHtml } from "./safe-href.ts";
import type { BlockLayout, LayoutBlock } from "./content-layout";

// "Hide after" on a page section (#2305). `hideAfter` is an optional UTC instant
// on the block envelope. The site build, the Worker and Preview drop a section
// whose time has passed; HIDE_SECTION_SCRIPT does the same in an open tab and
// on a page that was built or kept before the time.

export interface TimedBlock extends LayoutBlock {
  hideAfter?: string;
}

interface HideTimeOwner {
  type: string;
  section?: string;
  layout?: BlockLayout;
  hideAfter?: string;
}

/** The one stored form: `toISOString` output with a four-digit year, so text order is time order. */
export function hideAfterInstant(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

/** Why this section cannot hold a hide time, or null when it can. */
export function hideAfterPlacementError(block: HideTimeOwner): string | null {
  if (block.layout !== undefined) return "Set the hide time on the row, not on content inside it.";
  if (block.section !== undefined || block.type === "promotion_playlist" || block.type === "data_hub_section") {
    return "This section is a fixed part of the page and cannot have a hide time.";
  }
  return null;
}

export function hideAfterError(block: HideTimeOwner): string | null {
  if (block.hideAfter === undefined) return null;
  if (hideAfterInstant(block.hideAfter) === null) return "The hide time is not a valid date and time.";
  return hideAfterPlacementError(block);
}

export function sectionHasEnded(block: { hideAfter?: string }, now: number): boolean {
  const instant = hideAfterInstant(block.hideAfter);
  return instant !== null && now >= instant;
}

function latest(blocks: readonly TimedBlock[]): string | undefined {
  // Every time has the same ISO form, so text order is time order.
  return blocks.reduce<string | undefined>(
    (last, block) => (last === undefined || block.hideAfter! > last ? block.hideAfter : last),
    undefined,
  );
}

/**
 * A divider next to timed sections would stand beside another divider, or at
 * the start or end of the page, after they hide. Give it the time at which that
 * happens, so every reader path removes both together.
 */
function withDividerTimes<B extends TimedBlock>(blocks: readonly B[]): B[] {
  const top = blocks.filter((block) => block.layout === undefined);
  const times = new Map<string, string>();
  const isDivider = (block: B) => block.type === "divider" && block.hideAfter === undefined;
  top.forEach((block, index) => {
    if (!isDivider(block)) return;
    let start = index;
    while (start > 0 && !isDivider(top[start - 1])) start -= 1;
    const before = top.slice(start, index);
    const after = top.slice(index + 1).filter((item) => !isDivider(item));
    const ends = [before, after]
      .filter((run) => run.length > 0 && run.every((item) => item.hideAfter !== undefined))
      .map((run) => latest(run)!);
    if (ends.length) times.set(block.id, ends.sort()[0]);
  });
  return times.size === 0
    ? [...blocks]
    : blocks.map((block) => (times.has(block.id) ? { ...block, hideAfter: times.get(block.id) } : block));
}

/** The sections readers see at `now`. A page without hide times comes back as it was. */
export function currentSections<B extends TimedBlock>(blocks: readonly B[], now: number): B[] {
  if (!blocks.some((block) => block.hideAfter !== undefined)) return [...blocks];
  const timed = withDividerTimes(blocks);
  const ended = new Set(timed.filter((block) => sectionHasEnded(block, now)).map((block) => block.id));
  const current = timed.filter((block) => !ended.has(block.id) && !(block.layout && ended.has(block.layout.rowId)));
  // The row grammar needs order to match position.
  return current.some((block) => block.type === "row") ? current.map((block, order) => ({ ...block, order })) : current;
}

export function timedSectionIds(blocks: readonly { id: string; hideAfter?: string }[]): Set<string> {
  return new Set(blocks.filter((block) => block.hideAfter !== undefined).map((block) => block.id));
}

// Runs as the last child of a timed section. The section stays out of the page
// (data-schedule-pending, public-site.css) until the reader's clock is checked,
// so a passed notice never paints. A passed section is removed, not hidden, so
// neighbor styles see the page without it.
export const HIDE_SECTION_SCRIPT = `(function () {
  var script = document.currentScript;
  var section = script.closest('[data-hide-after]');
  script.remove();
  if (!section) return;
  var end = Date.parse(section.dataset.hideAfter);
  var timer;
  var update = function () {
    clearTimeout(timer);
    var left = end - Date.now();
    if (left <= 0) {
      section.remove();
      removeEventListener('pageshow', update);
      document.removeEventListener('visibilitychange', update);
    } else if (left) timer = setTimeout(update, Math.min(2147483647, left));
  };
  addEventListener('pageshow', update);
  document.addEventListener('visibilitychange', update);
  update();
  section.removeAttribute('data-schedule-pending');
})();`;

export const HIDE_SECTION_SCRIPT_HASH = "sha256-AcWwg+FVA6qcl2IcOAtd/tsOlFUF9NL4lL7L0RaXZGc=";

/** Attributes for the section's own element, or nothing for a section without a time. */
export function hideAfterAttributes(block: { hideAfter?: string }): Record<string, string> {
  return block.hideAfter === undefined
    ? {}
    : { "data-hide-after": block.hideAfter, "data-schedule-pending": "", "data-pagefind-ignore": "all" };
}

export function hideAfterAttributesHtml(block: { hideAfter?: string }): string {
  return Object.entries(hideAfterAttributes(block))
    .map(([name, value]) => (value === "" ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join("");
}

/** Goes last inside the section's element. */
export function hideAfterScriptHtml(block: { hideAfter?: string }): string {
  return block.hideAfter === undefined ? "" : `<script>${HIDE_SECTION_SCRIPT}</script>`;
}
