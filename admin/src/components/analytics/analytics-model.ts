import type {
  AnalyticsAudience,
  AnalyticsList,
  AnalyticsPeriod,
  AnalyticsReport,
  AnalyticsSource,
  AnalyticsUnderwriting,
  AnalyticsUnderwritingRow,
} from "../../../../packages/content-core/src/analytics";
import { postSlugForPath } from "../../../../packages/content-core/src/post-slugs";

export const VIEWS = ["overview", "content", "audience", "newsletter", "delivery", "underwriting"] as const;
export type AnalyticsView = (typeof VIEWS)[number];
export const VIEW_LABELS: Record<AnalyticsView, string> = {
  overview: "Overview",
  content: "Content performance",
  audience: "Audience",
  newsletter: "Newsletters",
  delivery: "Website delivery",
  underwriting: "Underwriting",
};
export const parseView = (value: string | null): AnalyticsView =>
  VIEWS.includes(value as AnalyticsView) ? (value as AnalyticsView) : "overview";
export const ready = <T>(source: AnalyticsSource<T>): T | null =>
  source.status === "ready" && source.data !== null ? source.data : null;
const valid = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percentage = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
export const count = (value: number | null | undefined): string => (valid(value) ? integer.format(value) : "—");
export const percent = (value: number | null | undefined): string => (valid(value) ? percentage.format(value) : "—");
export function duration(value: number | null | undefined): string {
  if (!valid(value)) return "—";
  const seconds = Math.max(0, Math.round(value));
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}
export function bytes(value: number | null | undefined): string {
  if (!valid(value)) return "—";
  if (value < 1000) return `${count(value)} B`;
  const exponent = Math.min(4, Math.floor(Math.log10(value) / 3));
  return `${(value / 1000 ** exponent).toFixed(2)} ${["B", "KB", "MB", "GB", "TB"][exponent]}`;
}
export function dateLabel(value: string, monthly = false): string {
  const iso = /^\d{4}-\d{2}$/.test(value) ? `${value}-01` : value;
  const date = new Date(`${iso}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    ...(monthly ? { year: "numeric" } : { day: "numeric", year: "numeric" }),
    timeZone: "UTC",
  }).format(date);
}
export const periodLabel = (period: AnalyticsPeriod): string =>
  `${dateLabel(period.start)} – ${dateLabel(period.end)} · ${period.timezone}`;
export function reportTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unknown update time";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
    timeZoneName: "short",
  }).format(date);
}
export interface Delta {
  text: string;
  direction: "up" | "down" | "flat";
  tone: "positive" | "negative" | "neutral";
}
export function delta(current: number, previous: number, hasBaseline: boolean, rate = false): Delta {
  if (!hasBaseline || !valid(current) || !valid(previous) || (!rate && previous === 0 && current !== 0))
    return { text: "No prior baseline", direction: "flat", tone: "neutral" };
  const change = rate ? (current - previous) * 100 : previous === 0 ? 0 : ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.05) return { text: "No change", direction: "flat", tone: "neutral" };
  return {
    text: `${change > 0 ? "+" : "−"}${Math.abs(change).toFixed(1)}${rate ? " percentage points" : "%"}`,
    direction: change > 0 ? "up" : "down",
    tone: change > 0 ? "positive" : "negative",
  };
}
export interface Metric {
  key: string;
  label: string;
  value: string;
  source: string;
  detail: string;
  change?: Delta;
  /** The period the value covers, when it is not the reporting period. */
  period?: string;
}
export function audienceMetrics(audience: AnalyticsAudience | null, compare: boolean): Metric[] {
  const t = audience?.totals;
  return [
    ["activeUsers", "People reached", "GA4 active users, deduplicated for the period. Not broadcast viewers."],
    ["engagedSessions", "Engaged visits", "GA4 engaged sessions. A visit is not a unique person."],
    ["engagementRate", "Engagement rate", "Share of GA4 sessions that were engaged. Changes are percentage points."],
    ["views", "Page views", "GA4 page views, including repeat views and service pages."],
  ].map(([key, label, detail]) => {
    const field = key as "activeUsers" | "engagedSessions" | "engagementRate" | "views";
    return {
      key,
      label,
      detail,
      source: "GA4",
      value: field === "engagementRate" ? percent(t?.[field]) : count(t?.[field]),
      change:
        audience && compare
          ? delta(
              audience.totals[field],
              audience.previousTotals[field],
              audience.hasPreviousBaseline,
              field === "engagementRate",
            )
          : undefined,
    };
  });
}
export function overviewMetrics(report: AnalyticsReport, compare: boolean): Metric[] {
  const email = ready(report.mailchimp),
    edge = ready(report.cloudflare);
  return [
    ...audienceMetrics(ready(report.ga4), compare),
    {
      key: "subscribed",
      label: "Subscribed audience",
      value: count(email?.audience.subscribed),
      source: "Mailchimp",
      detail: "Current subscribed audience. Not the subscriber total at the end of the selected date range.",
    },
    {
      key: "clickRate",
      label: "Campaign click rate",
      value: email && email.totals.delivered > 0 ? percent(email.totals.clickRate) : "—",
      source: "Mailchimp",
      detail:
        "Unique clickers per delivered email, weighted by delivery. Cumulative results for selected sends; not deduplicated across campaigns.",
    },
    {
      key: "requests",
      label: "Website requests",
      value: count(edge?.totals.requests),
      source: "Cloudflare",
      detail: "Public-host edge requests, including bots and files. Not page views or people.",
    },
    {
      key: "errors",
      label: "Server errors",
      value: count(edge?.totals.errors),
      source: "Cloudflare",
      detail: "HTTP 5xx responses. No previous-period series is supplied; no change is inferred.",
    },
  ];
}
export interface Insight {
  title: string;
  body: string;
  action: string;
  view: AnalyticsView;
  tone: "neutral" | "warning";
}
export function insights(report: AnalyticsReport, compare: boolean): Insight[] {
  const output: Insight[] = [],
    audience = ready(report.ga4),
    email = ready(report.mailchimp),
    edge = ready(report.cloudflare);
  if (audience) {
    const change = compare
      ? delta(audience.totals.activeUsers, audience.previousTotals.activeUsers, audience.hasPreviousBaseline)
      : null;
    output.push(
      change
        ? {
            title:
              change.direction === "flat"
                ? "Check audience reach"
                : `Audience reach ${change.direction === "down" ? "fell" : "rose"} ${change.text.replace(/^[+−]/, "")}`,
            body:
              change.direction === "flat"
                ? `${count(audience.totals.activeUsers)} active users in the selected period. ${change.text}.`
                : "Compared with the prior equal-length period. Review channels before attributing the change.",
            action: "Review audience",
            view: "audience",
            tone: change.direction === "down" ? "warning" : "neutral",
          }
        : {
            title: `${count(audience.totals.activeUsers)} active users`,
            body: "GA4 audience for the selected period. Review channels for more context.",
            action: "Review audience",
            view: "audience",
            tone: "neutral",
          },
    );
  }
  if (email)
    output.push({
      title: `${count(email.audience.subscribed)} subscribed contacts`,
      body: "Current audience size. Campaign delivery and monthly audience totals use separate reporting windows.",
      action: "Review newsletters",
      view: "newsletter",
      tone: "neutral",
    });
  if (edge) {
    const missing = edge.statuses.find((row) => row.name === "404");
    output.push({
      title: missing
        ? `${count(missing.requests)} not-found responses`
        : `${count(edge.totals.requests)} edge requests`,
      body: missing
        ? "Includes automated traffic. Inspect paths and referrers before treating these as reader-facing errors."
        : "Includes files and automated traffic. Do not equate this count with readership.",
      action: "Inspect delivery",
      view: "delivery",
      tone: missing && missing.requests > 0 ? "warning" : "neutral",
    });
  }
  return output.slice(0, 3);
}
const LIST_WORDS: Record<AnalyticsList, [items: string, order: string]> = {
  pages: ["pages", "most views"],
  channels: ["channel groups", "most visits"],
  sources: ["sources", "most visits"],
  landingPages: ["entry pages", "most visits"],
  regions: ["regions", "most active users"],
  countries: ["countries", "most active users"],
  devices: ["device types", "most active users"],
  events: ["events", "highest counts"],
};
/** Says where a list stops, or null when the list holds every row that Google reported. */
export function listLimit(audience: AnalyticsAudience, list: AnalyticsList): string | null {
  const total = audience.limitedLists?.[list];
  if (total === undefined) return null;
  const [items, order] = LIST_WORDS[list];
  return `This report has only the ${count(audience[list].length)} ${items} with the ${order}. Google Analytics counted ${count(total)} ${items}.`;
}
export type PageRow = AnalyticsAudience["pages"][number];
export function engagementPerUser(row: PageRow): number | null {
  return valid(row.engagementSeconds) && valid(row.activeUsers) && row.activeUsers > 0
    ? row.engagementSeconds / row.activeUsers
    : null;
}
export type PageSort = "name" | "views" | "activeUsers" | "engagementSeconds";
export type PageKind = "all" | "posts" | "service";
export function isPostPath(name: string): boolean {
  const path = name.replace(/[?#].*$/, "");
  return postSlugForPath(path.endsWith("/") ? path : `${path}/`) !== undefined;
}
export function filterPages(
  rows: PageRow[],
  query: string,
  kind: PageKind,
  sort: PageSort,
  ascending: boolean,
): PageRow[] {
  const needle = query.trim().toLocaleLowerCase("en-US");
  return rows
    .filter(
      (row) =>
        (!needle ||
          row.name.toLocaleLowerCase("en-US").includes(needle) ||
          pageLabel(row.name).toLocaleLowerCase("en-US").includes(needle)) &&
        (kind === "all" || (kind === "posts" ? isPostPath(row.name) : !isPostPath(row.name))),
    )
    .slice()
    .sort((a, b) => {
      const aValue = sort === "engagementSeconds" ? engagementPerUser(a) : a[sort],
        bValue = sort === "engagementSeconds" ? engagementPerUser(b) : b[sort];
      if (aValue === null || bValue === null) return aValue === bValue ? 0 : aValue === null ? 1 : -1;
      const order =
        typeof aValue === "number" && typeof bValue === "number"
          ? aValue - bValue
          : String(aValue).localeCompare(String(bValue), "en");
      return (ascending ? order : -order) || a.name.localeCompare(b.name, "en");
    });
}
export function pageLabel(path: string): string {
  const known: Record<string, string> = {
    "/": "Homepage",
    "/schedule/": "Broadcast schedule",
    "/posts/": "Posts",
    "/staff/": "Staff",
    "/about/": "About NJ PBS",
    "/support/": "Support NJ PBS",
    "/give/": "Give",
    "/faq/": "Frequently asked questions",
    "/passport/": "Passport",
  };
  return known[path] || path;
}
export function publicPageUrl(path: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f]/.test(path)) return null;
  try {
    const url = new URL(path, "https://njpbs.org");
    return url.origin === "https://njpbs.org" ? url.href : null;
  } catch {
    return null;
  }
}
export const barWidth = (value: number, max: number): number =>
  valid(value) && valid(max) && max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
export function niceMaximum(values: number[]): number {
  const max = Math.max(0, ...values.filter(Number.isFinite));
  if (max <= 0) return 1;
  const scale = 10 ** Math.floor(Math.log10(max));
  const factor = max / scale;
  return (factor <= 1 ? 1 : factor <= 2 ? 2 : factor <= 2.5 ? 2.5 : factor <= 5 ? 5 : 10) * scale;
}
export type CsvValue = string | number;
/** All string cells are quoted. Neutralize formulas after leading whitespace/control characters. */
export function encodeCsv(rows: CsvValue[][]): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          let text = String(value);
          if (typeof value === "string" && (/^[\s\u0000-\u001f]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)))
            text = `'${text}`;
          return `"${text.replace(/"/g, '""')}"`;
        })
        .join(","),
    )
    .join("\r\n");
}
/** Long-format export: scope/coverage belongs on every row, not just the browser. */
export function exportRows(report: AnalyticsReport): CsvValue[][] {
  const rows: CsvValue[][] = [
    ["Source", "Start", "End", "Timezone", "Scope / coverage", "Group", "Item", "Metric", "Value", "Generated at"],
  ];
  const add = (
    source: string,
    period: AnalyticsPeriod | null,
    coverage: string,
    group: string,
    item: string,
    metric: string,
    value: CsvValue,
  ) =>
    rows.push([
      source,
      period?.start ?? "",
      period?.end ?? "",
      period?.timezone ?? "",
      coverage,
      group,
      item,
      metric,
      value,
      report.generatedAt,
    ]);
  const ga = ready(report.ga4),
    cf = ready(report.cloudflare),
    mc = ready(report.mailchimp);
  const hosts = `Public hosts: ${report.hosts.join(", ")}`;
  for (const [name, source] of [
    ["GA4", report.ga4],
    ["Cloudflare", report.cloudflare],
    ["Mailchimp", report.mailchimp],
  ] as const)
    add(
      name,
      null,
      source.status,
      "Source",
      "",
      "status",
      source.status + (source.message ? `: ${source.message}` : ""),
    );
  if (ga) {
    const put = (group: string, item: string, metric: string, value: CsvValue, limit: string | null = null) =>
      add(
        "GA4",
        ga.period,
        `${hosts}; tagged browser activity; not broadcast audience${limit ? `; ${limit}` : ""}`,
        group,
        item,
        metric,
        value,
      );
    Object.entries(ga.totals).forEach(([key, value]) => put("Totals", "", key, value));
    if (ga.hasPreviousBaseline)
      Object.entries(ga.previousTotals).forEach(([key, value]) =>
        add("GA4", ga.previousPeriod, "Previous equal-length period", "Previous totals", "", key, value),
      );
    for (const group of [
      "pages",
      "channels",
      "sources",
      "landingPages",
      "regions",
      "countries",
      "devices",
      "events",
      "daily",
    ] as const) {
      const limit = group === "daily" ? null : listLimit(ga, group);
      ga[group].forEach((row) =>
        Object.entries(row).forEach(([key, value]) => {
          if (key !== "name" && key !== "date") put(group, "name" in row ? row.name : row.date, key, value, limit);
        }),
      );
    }
    ga.notes.forEach((note) => put("Notes", "", "note", note));
    if (ga.underwriting) {
      const uwScope = underwritingExportScope(report, ga, ga.underwriting.rows);
      ga.underwriting.rows.forEach((row) => {
        const item = `${row.month} | ${row.bookingId} | ${row.site} | ${row.spot}`;
        add("GA4", ga.underwriting!.period, uwScope, "Underwriting", item, "impressions", row.impressions);
        add("GA4", ga.underwriting!.period, uwScope, "Underwriting", item, "clicks", row.clicks);
        add(
          "GA4",
          ga.underwriting!.period,
          uwScope,
          "Underwriting",
          item,
          "clickThroughRate",
          row.clickThroughRate ?? "Unavailable",
        );
      });
    }
  }
  if (cf) {
    const scope = cf.complete
      ? `${hosts}; available complete UTC days; estimated; includes bots and assets`
      : `${hosts}; PARTIAL requested window; estimated; includes bots and assets`;
    const put = (group: string, item: string, metric: string, value: CsvValue) =>
      add("Cloudflare", cf.period, scope, group, item, metric, value);
    Object.entries(cf.totals).forEach(([key, value]) => put("Totals", "", key, value));
    cf.daily.forEach((row) => {
      put("Daily", row.date, "requests", row.requests);
      put("Daily", row.date, "bytes", row.bytes);
    });
    cf.statuses.forEach((row) => put("Response status", row.name, "requests", row.requests));
    cf.cache.forEach((row) => put("Cache status", row.name, "requests", row.requests));
    cf.notes.forEach((note) => put("Notes", "", "note", note));
  }
  if (mc) {
    const coverage = `Cumulative campaign results for selected UTC send dates${mc.truncated ? "; TRUNCATED latest campaigns" : ""}`;
    Object.entries(mc.audience).forEach(([key, value]) =>
      add("Mailchimp", null, "CURRENT audience, not historical", "Audience", mc.audienceName, key, value),
    );
    Object.entries(mc.totals).forEach(([key, value]) =>
      add("Mailchimp", mc.period, coverage, "Campaign totals", "", key, value),
    );
    mc.campaigns.forEach((row) =>
      Object.entries(row).forEach(([key, value]) => {
        if (key !== "title") add("Mailchimp", mc.period, coverage, "Campaign", row.title, key, value);
      }),
    );
    mc.growth.forEach((row) => {
      add(
        "Mailchimp",
        null,
        "Completed calendar month; not selected campaign window",
        "Month-end audience",
        row.month,
        "subscribed",
        row.subscribed,
      );
      add(
        "Mailchimp",
        null,
        "Departures during completed calendar month",
        "Monthly activity",
        row.month,
        "unsubscribed",
        row.unsubscribed,
      );
    });
    mc.notes.forEach((note) => add("Mailchimp", mc.period, coverage, "Notes", "", "note", note));
  }
  return rows;
}
export function exportFilteredPages(report: AnalyticsReport, pages: PageRow[]): CsvValue[][] {
  const audience = ready(report.ga4);
  if (!audience) return [];
  const { start, end, timezone } = audience.period;
  const limit = listLimit(audience, "pages");
  const scope = `Public hosts: ${report.hosts.join(", ")}; filtered returned page paths, not all site pages${limit ? `; ${limit}` : ""}`;
  return [
    [
      "Source",
      "Start",
      "End",
      "Timezone",
      "Scope / coverage",
      "Page path",
      "Views",
      "Active users",
      "Total engagement seconds",
      "Engagement seconds per active user",
      "Generated at",
    ],
    ...pages.map((page) => [
      "GA4",
      start,
      end,
      timezone,
      scope,
      page.name,
      page.views,
      page.activeUsers,
      page.engagementSeconds,
      engagementPerUser(page) ?? "Unavailable",
      report.generatedAt,
    ]),
  ];
}
/** Staff and sponsors read this next to the counts, on screen and in the file. */
export const UNDERWRITING_MINIMUM_NOTE = "These numbers are a minimum: readers who decline analytics are not counted.";
export const UNDERWRITING_COUNT_RULE =
  "A view is at least half of the sponsor image on screen for one second. Each page visit counts at most one view and one click per spot.";

/** The first full month that counts by the one-second rule. Before it, a view needed no minimum time. */
const UNDERWRITING_RULE_FIRST_MONTH = "2027-01";
/** Shown while the report still reaches back to months with the earlier count. */
export function underwritingRuleNote(underwriting: AnalyticsUnderwriting): string | null {
  return underwriting.period.start.slice(0, 7) < UNDERWRITING_RULE_FIRST_MONTH
    ? "The one-second rule started in December 2026. January 2027 is its first full month. Do not compare views from before and after."
    : null;
}

export function underwritingMonthLabel(month: string): string {
  if (!month) return "All months";
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T12:00:00Z`),
  );
}

const clickRateFormat = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
/** Sponsor click rates are often below 1%, so they keep two decimals when those say something. */
export function underwritingClickRate(rate: number | null, missing: string): string {
  return rate === null ? missing : clickRateFormat.format(rate);
}

/** Google can change its counts for two days, so the file of a month is ready on the third day of the next month. */
export function underwritingReadyDate(month: string): string {
  const ready = new Date(`${month}-03T12:00:00Z`);
  ready.setUTCMonth(ready.getUTCMonth() + 1);
  return ready.toISOString().slice(0, 10);
}
export function underwritingMonthReady(month: string, periodEnd: string): boolean {
  const today = new Date(`${periodEnd}T12:00:00Z`);
  if (!month || !Number.isFinite(today.getTime())) return false;
  today.setUTCDate(today.getUTCDate() + 1);
  return today.toISOString().slice(0, 10) >= underwritingReadyDate(month);
}

/** A month is complete when the report reaches past its last day. */
export function underwritingMonthComplete(month: string, periodEnd: string): boolean {
  const next = new Date(`${periodEnd}T12:00:00Z`);
  if (!Number.isFinite(next.getTime())) return false;
  next.setUTCDate(next.getUTCDate() + 1);
  return month < next.toISOString().slice(0, 7);
}

/** The month a sponsor file is due for: the newest complete month, or the newest month with counts. */
export function underwritingDefaultMonth(underwriting: AnalyticsUnderwriting): string {
  const months = [...new Set(underwriting.rows.map((row) => row.month))].sort((a, b) => b.localeCompare(a));
  return months.find((month) => underwritingMonthComplete(month, underwriting.period.end)) ?? months[0] ?? "";
}

export function underwritingSiteLabel(site: string): string {
  if (site === "njpbs") return "NJ PBS";
  if (site === "spotlight") return "NJ Spotlight News";
  return site;
}

export function underwritingSpotLabel(spot: string): string {
  if (spot === "banner") return "Premium banner";
  if (spot === "rail") return "Standard right rail";
  if (spot === "in-article") return "In-article";
  return spot;
}

export function filterUnderwritingRows(
  rows: readonly AnalyticsUnderwritingRow[],
  month: string,
  query: string,
): AnalyticsUnderwritingRow[] {
  const needle = query.trim().toLocaleLowerCase("en-US");
  return rows
    .filter((row) => {
      if (month && row.month !== month) return false;
      if (!needle) return true;
      return (
        row.bookingId.toLocaleLowerCase("en-US").includes(needle) ||
        (row.advertiser ?? "").toLocaleLowerCase("en-US").includes(needle) ||
        underwritingSiteLabel(row.site).toLocaleLowerCase("en-US").includes(needle) ||
        underwritingSpotLabel(row.spot).toLocaleLowerCase("en-US").includes(needle)
      );
    })
    .slice()
    .sort(
      (a, b) =>
        b.month.localeCompare(a.month) || b.impressions - a.impressions || a.bookingId.localeCompare(b.bookingId, "en"),
    );
}

export function underwritingMetrics(rows: readonly AnalyticsUnderwritingRow[] | null, month = ""): Metric[] {
  const impressions = rows ? rows.reduce((sum, row) => sum + row.impressions, 0) : null;
  const clicks = rows ? rows.reduce((sum, row) => sum + row.clicks, 0) : null;
  const ctr = impressions !== null && clicks !== null && impressions > 0 ? clicks / impressions : null;
  const bookings = rows ? new Set(rows.map((row) => row.bookingId)).size : null;
  const metrics: Metric[] = [
    {
      key: "uw-impressions",
      label: "Views",
      value: count(impressions),
      source: "GA4",
      detail:
        "At least half of the sponsor image was on screen for one second. A minimum: readers who decline analytics are not counted.",
    },
    {
      key: "uw-clicks",
      label: "Clicks",
      value: count(clicks),
      source: "GA4",
      detail: "Clicks on the sponsor image, at most one per spot in each page visit.",
    },
    {
      key: "uw-ctr",
      label: "Click rate",
      value: underwritingClickRate(ctr, "—"),
      source: "GA4",
      detail: "Clicks divided by views for the shown rows.",
    },
    {
      key: "uw-bookings",
      label: "Bookings with counts",
      value: count(bookings),
      source: "GA4",
      detail: "Bookings with at least one view or click in the shown rows.",
    },
  ];
  return metrics.map((metric) => ({ ...metric, period: underwritingMonthLabel(month) }));
}

function underwritingExportScope(
  report: AnalyticsReport,
  audience: AnalyticsAudience | null,
  rows: readonly AnalyticsUnderwritingRow[],
): string {
  const parts = [`Public hosts: ${report.hosts.join(", ")}`, UNDERWRITING_MINIMUM_NOTE, UNDERWRITING_COUNT_RULE];
  const ruleNote = audience?.underwriting && underwritingRuleNote(audience.underwriting);
  if (ruleNote) parts.push(ruleNote);
  const periodEnd = audience?.underwriting?.period.end ?? "";
  const open = [...new Set(rows.map((row) => row.month))].filter((month) => !underwritingMonthReady(month, periodEnd));
  if (open.length) parts.push(`NOT FINAL (counts can still change: ${open.map(underwritingMonthLabel).join(", ")})`);
  if (audience?.underwriting?.truncated) {
    parts.push("TRUNCATED (GA4 row limit reached; older rows may be omitted)");
  }
  const qualityNotes = (audience?.notes ?? []).filter((note) =>
    /privacy thresholds|other row|sampled data/i.test(note),
  );
  if (qualityNotes.length) parts.push(...qualityNotes);
  return parts.join("; ");
}

export function exportUnderwritingProofOfPerformance(
  report: AnalyticsReport,
  rows: readonly AnalyticsUnderwritingRow[],
): CsvValue[][] {
  const audience = ready(report.ga4);
  const period = audience?.underwriting?.period ?? audience?.period;
  const scope = underwritingExportScope(report, audience, rows);
  return [
    [
      "Month",
      "Booking ID",
      "Advertiser",
      "Site",
      "Spot",
      "Views",
      "Clicks",
      "Click rate",
      "Source",
      "Period start",
      "Period end",
      "Timezone",
      "Scope / coverage",
      "Generated at",
    ],
    ...rows.map((row) => [
      row.month,
      row.bookingId,
      row.advertiser ?? "",
      underwritingSiteLabel(row.site),
      underwritingSpotLabel(row.spot),
      row.impressions,
      row.clicks,
      underwritingClickRate(row.clickThroughRate, "Unavailable"),
      "GA4",
      period?.start ?? "",
      period?.end ?? "",
      period?.timezone ?? "",
      scope,
      report.generatedAt,
    ]),
  ];
}

export function downloadCsv(rows: CsvValue[][], filename: string): void {
  const url = URL.createObjectURL(new Blob(["\uFEFF", encodeCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
