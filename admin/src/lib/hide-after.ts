import { hideAfterInstant, hideAfterPlacementError } from "../../../packages/content-core/src/section-hide";
import { STATION_TIME_ZONE, instantToStationLocal, zonedParts } from "../../../packages/content-core/src/station-time";
import type { AdminBlock } from "./block-factory";
import { newsroomMonth } from "./newsroom-time";
import { publicationTimeOptions } from "./publication-schedule";

/** "Dec. 31, 11:59 PM" in Eastern time, with the year only when it is another year. */
export function hideAfterTime(instant: number, now: number): string {
  const { year, month, day } = zonedParts(instant, STATION_TIME_ZONE);
  const thisYear = zonedParts(now, STATION_TIME_ZONE).year;
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: STATION_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  }).format(instant);
  return `${newsroomMonth(Number(month) - 1)} ${Number(day)}${year === thisYear ? "" : `, ${year}`}, ${time}`;
}

/** The label on the section in the editor. */
export function hideAfterLabel(hideAfter: string, now: number): string {
  const instant = hideAfterInstant(hideAfter);
  if (instant === null) return "Hide time needs repair";
  return `${now >= instant ? "Hidden since" : "Hides"} ${hideAfterTime(instant, now)}`;
}

export function canSetHideAfter(block: AdminBlock): boolean {
  return hideAfterPlacementError(block) === null;
}

export const TIMED_SECTION_IN_ROW = "Remove the hide time before you move this section into a row.";

/** A section without a time has no field at all, as before the feature. */
export function withHideAfter(block: AdminBlock, hideAfter: string | undefined): AdminBlock {
  const { hideAfter: _prior, ...rest } = block;
  return hideAfter === undefined ? rest : { ...rest, hideAfter };
}

/** The control starts at the stored time, or at the end of today in New Jersey. */
export function hideAfterFieldValue(hideAfter: string | undefined, now: number): string {
  if (hideAfter !== undefined) return instantToStationLocal(hideAfter);
  return `${instantToStationLocal(new Date(now).toISOString()).slice(0, 10)}T23:59`;
}

/** Read the control. An hour that repeats needs a choice; an hour that is skipped is refused. */
export function resolveHideAfter(local: string, occurrence: string, now: number) {
  const options = publicationTimeOptions(local);
  const instant = options.length === 1 ? options[0].instant : options.find((o) => o.instant === occurrence)?.instant;
  let error: string | null = null;
  if (options.length === 0) {
    error = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(local)
      ? "This time does not exist because the clocks move forward. Choose another time."
      : "Choose a date and a time.";
  } else if (!instant) error = "This time occurs twice because the clocks move back. Choose EDT or EST.";
  else if (Date.parse(instant) <= now)
    error = "Choose a time in the future. To hide it now, hide it from the page instead.";
  return { options, instant: error ? null : instant!, error };
}
