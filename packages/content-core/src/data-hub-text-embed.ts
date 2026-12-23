import { hubCredit, hubDateLabel, hubEscape, hubSwap, type HubPublished } from "./data-hub-electricity.ts";

/** One line of "Useful comparisons". A line without its own source has no link. */
export interface HubTextComparison {
  label: string;
  value: string;
  detail: string;
  period: string;
  kind: string;
  sourceUrl: string | null;
}
interface HubTextMetric {
  title: string;
  display: string;
  period: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
}

/** Put one figure without a chart into the built embed document for the same view.
 * `lead` stands before the comparisons and `extra` after them. Tests hold this equal to the reader's document. */
export function hubTextEmbed(
  shell: string,
  metric: HubTextMetric,
  view: "chart" | "number",
  { lead = "", heading = "Useful comparisons", extra = "" }: { lead?: string; heading?: string; extra?: string } = {},
): string {
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${hubEscape(label)}<span class="sr-only"> (opens in new tab)</span></a>`;
  const summary =
    view === "number"
      ? ""
      : `<section class="v10-benchmarks" aria-label="${hubEscape(metric.title)} comparisons">${lead}<h4>${heading}</h4><dl>${metric.comparisonsPublic
          .map(
            (row) =>
              `<div class="v10-benchmark"><dt>${row.sourceUrl ? out(row.sourceUrl, row.label) : hubEscape(row.label)}</dt><dd>${row.value}</dd><dd class="v10-benchmark__detail">${row.detail} · ${row.period}</dd></div>`,
          )
          .join("")}</dl>${extra}</section>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${summary}<footer><p><strong>Source:</strong> ${out(metric.sourceUrl, metric.source)}</p><p class="method">${hubEscape(metric.methodNote)}</p><p>Published on NJ PBS${hubCredit(metric)}. Latest published figure.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}
