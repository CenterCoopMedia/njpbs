/** Data Hub figures with an announced value that takes over on a known day, without a site release. */
export interface HubScheduledChange {
  /** The first New Jersey day of the new value, as YYYY-MM-DD. */
  effectiveOn: string;
  /** The fields of the figure that change on that day. */
  changes: Record<string, unknown>;
}

/**
 * The day each figure's latest embed changes. The Worker reads this list because it has no copy of the
 * figure data. A test holds it equal to the `scheduled` entries in the Data Hub source.
 */
export const HUB_SCHEDULED_FIGURES: Readonly<Record<string, string>> = { minimumwage: "2027-01-01" };

const newJerseyDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The date in New Jersey, as YYYY-MM-DD. */
export function newJerseyDate(now: number): string {
  return newJerseyDay.format(new Date(now));
}

/** The figure as it stands on one New Jersey day. The reader page repeats this rule in its own script. */
export function hubMetricOn<T extends object>(metric: T & { scheduled?: HubScheduledChange }, day: string): T {
  const { scheduled, ...current } = metric;
  return (scheduled && day >= scheduled.effectiveOn ? { ...current, ...scheduled.changes } : current) as T;
}
