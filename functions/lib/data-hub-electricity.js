// Generated from packages/content-core/src/data-hub-electricity.ts.
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// contract:packages/content-core/src/data-hub-electricity.ts
var data_hub_electricity_exports = {};
__export(data_hub_electricity_exports, {
  HUB_ELECTRICITY_SERIES: () => HUB_ELECTRICITY_SERIES,
  HUB_ELECTRICITY_SOURCE: () => HUB_ELECTRICITY_SOURCE,
  HUB_ELECTRICITY_US_SERIES: () => HUB_ELECTRICITY_US_SERIES,
  applyHubElectricity: () => applyHubElectricity,
  hubElectricityEmbed: () => hubElectricityEmbed,
  hubElectricityProblem: () => hubElectricityProblem,
  isHubElectricity: () => isHubElectricity,
  readHubElectricity: () => readHubElectricity
});
module.exports = __toCommonJS(data_hub_electricity_exports);

// contract:packages/content-core/src/datasets.ts
var MAX_DATASET_BYTES = 200 * 1024;
function datasetReleaseDownloadable(reuse) {
  return reuse.exports === "allowed" && Boolean(reuse.license?.trim());
}

// contract:packages/content-core/src/dataset-downloads.ts
var DATASET_DOWNLOAD_PREFIX = "/api/v1/datasets/";
function datasetDownloadHref(projection, format) {
  return `${DATASET_DOWNLOAD_PREFIX}${projection.datasetId}/${projection.releaseId}.${format}?revision=${projection.revision}`;
}

// contract:packages/content-core/src/public-pages.ts
var PUBLIC_SITE_ORIGIN = "https://njpbs.org";
var PUBLIC_PAGES = [
  {
    id: "home",
    title: "Home",
    path: "/",
    family: "home",
    area: "station",
    editorTemplate: "home"
  },
  {
    id: "watch",
    title: "Watch NJ PBS",
    path: "/watch/",
    family: "service",
    area: "watch",
    editorTemplate: "programLanding"
  },
  {
    id: "live",
    title: "PBS Livestream",
    path: "/live/",
    family: "service",
    area: "watch",
    editorTemplate: "programLanding"
  },
  {
    id: "schedule",
    title: "Schedule",
    path: "/schedule/",
    family: "schedule",
    area: "watch",
    editorTemplate: "programLanding"
  },
  {
    id: "kids",
    title: "Kids",
    path: "/kids/",
    family: "service",
    area: "watch",
    editorTemplate: "programLanding"
  },
  {
    id: "support",
    title: "Support NJ PBS",
    path: "/support/",
    family: "service",
    area: "support",
    editorTemplate: "programLanding"
  },
  {
    id: "give",
    title: "Give to NJ PBS",
    path: "/give/",
    aliases: ["/donate/"],
    family: "service",
    area: "support",
    editorTemplate: "programLanding"
  },
  {
    id: "passport",
    title: "NJ PBS Passport",
    path: "/passport/",
    family: "service",
    area: "support",
    editorTemplate: "programLanding"
  },
  {
    id: "about",
    title: "About NJ PBS",
    path: "/about/",
    family: "service",
    area: "station",
    editorTemplate: "programLanding"
  },
  {
    id: "staff",
    title: "Staff",
    path: "/staff/",
    family: "staff",
    area: "station",
    editorTemplate: "genericPage"
  },
  {
    id: "contact",
    title: "Contact NJ PBS",
    path: "/contact/",
    family: "article",
    area: "station",
    editorTemplate: "genericPage"
  },
  {
    id: "faq",
    title: "NJ PBS transition FAQ",
    path: "/faq/",
    family: "article",
    area: "support",
    editorTemplate: "genericPage"
  },
  {
    id: "accessibility",
    title: "Accessibility statement",
    path: "/accessibility/",
    family: "article",
    area: "compliance",
    editorTemplate: "genericPage"
  },
  {
    id: "closed-captioning",
    title: "Closed captioning",
    path: "/closed-captioning/",
    family: "article",
    area: "compliance",
    editorTemplate: "genericPage"
  },
  {
    id: "privacy",
    title: "Privacy policy",
    path: "/privacy/",
    family: "article",
    area: "compliance",
    editorTemplate: "genericPage"
  },
  {
    id: "public-file",
    title: "FCC public inspection files",
    path: "/public-file/",
    family: "article",
    area: "compliance",
    editorTemplate: "genericPage"
  },
  {
    id: "eeo",
    title: "FCC EEO report",
    path: "/eeo/",
    family: "article",
    area: "compliance",
    editorTemplate: "genericPage"
  },
  {
    id: "public-meetings",
    title: "Meeting notices",
    path: "/meeting-notices/",
    aliases: ["/public-meetings/"],
    family: "article",
    area: "compliance",
    editorTemplate: "genericPage"
  },
  {
    id: "data-hub",
    title: "New Jersey by the Numbers",
    path: "/data-hub/",
    family: "dataHub",
    area: "station",
    editorTemplate: "genericPage"
  }
];
var PUBLIC_PAGE_IDS = PUBLIC_PAGES.map((page) => page.id);

// contract:packages/content-core/src/data-hub-electricity.ts
var HUB_ELECTRICITY_SERIES = "EIA-EPM-5.6.A-NJ-RES";
var HUB_ELECTRICITY_SOURCE = "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a";
var HUB_ELECTRICITY_US_SERIES = "EIA-EPM-5.6.A-US-RES";
var MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
var SOURCE_DATA = /(<script id="source-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
function isHubElectricity(release) {
  return release.source.seriesId === HUB_ELECTRICITY_SERIES && release.unit === "cents_kwh" && release.geography.level === "state" && release.geography.code === "NJ";
}
function rows(release) {
  const month = release.period.start.slice(0, 7);
  const fullMonth = (period, key) => period.start === `${key}-01` && period.end === new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5)), 0)).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}$/.test(month) || !fullMonth(release.period, month))
    return "period.start: The Data Hub electricity price needs a reporting period of one calendar month.";
  if (release.source.url !== HUB_ELECTRICITY_SOURCE)
    return `source.url: The Data Hub electricity price needs the address ${HUB_ELECTRICITY_SOURCE}.`;
  const year = Number(month.slice(0, 4));
  const pair = [year - 1, year].map((value) => {
    const key = `${value}${month.slice(4)}`;
    const nj = release.points.filter((point) => point.period.slice(0, 7) === key && point.value !== null);
    const us = release.comparators.filter(
      (item) => item.geography.level === "nation" && item.geography.code === "US" && fullMonth(item.period, key) && item.source.seriesId === HUB_ELECTRICITY_US_SERIES && item.adjustment === release.adjustment && item.source.publisher === release.source.publisher && item.source.url === release.source.url
    );
    return nj.length === 1 && us.length === 1 && nj[0].value > 0 && us[0].value > 0 ? { year: value, nj: nj[0].value, us: us[0].value } : null;
  });
  if (!pair[0] || !pair[1])
    return "points: The Data Hub electricity price needs one New Jersey observation and one U.S. comparison for this month and for the same month last year, with the same source and adjustment and the source series " + HUB_ELECTRICITY_US_SERIES + ".";
  if (pair[1].nj !== release.value)
    return "value: The electricity price must equal the New Jersey observation for its reporting month.";
  if (release.reuse.exports !== "allowed")
    return "reuse.exports: Clear export rights before the Data Hub shows this price.";
  if (!/^[\t\n\r\u0020-\u007e\u00a0-\u017e\u2013\u2014\u2018-\u201d\u2022\u2026\u20ac\u2122]*$/.test(
    release.reuse.note.normalize("NFC")
  )) {
    return "reuse.note: Use Latin letters, digits and common punctuation in the public credit. Image downloads cannot draw other characters reliably.";
  }
  return [pair[0], pair[1]];
}
function hubElectricityProblem(release) {
  const result = isHubElectricity(release) ? rows(release) : null;
  return typeof result === "string" ? result : null;
}
var cents = (value) => value.toFixed(2);
var percent = (to, from) => ((to / from - 1) * 100).toFixed(1);
var signed = (value, minus = "-") => Number(value) > 0 ? `+${value}` : value.replace("-", minus);
var size = (value) => value.replace("-", "");
var side = (nj, us) => cents(nj) === cents(us) ? "the same as" : nj > us ? "above" : "below";
var moved = (value) => Number(value) === 0 ? "was unchanged" : `${Number(value) > 0 ? "increased" : "declined"} ${size(value)}%`;
function applyHubElectricity(html, projection, downloadOrigin = PUBLIC_SITE_ORIGIN) {
  const { release } = projection;
  const pair = rows(release);
  if (typeof pair === "string") throw new Error(pair);
  const seed = JSON.parse(SOURCE_DATA.exec(html)[2]);
  const base = seed.metrics.find((metric2) => metric2.id === "electricity");
  const metric = hubElectricityMetric(base, projection, pair, downloadOrigin);
  const index = seed.metrics.indexOf(base);
  seed.metrics[index] = metric;
  seed.releaseCalendar = seed.releaseCalendar.filter((row2) => row2.dataset !== "electricity");
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const released = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(/* @__PURE__ */ new Date(`${release.releasedOn}T00:00:00Z`));
  const gap = side(pair[1].nj, pair[1].us);
  const finding = `<li data-latest-metric="electricity"><time datetime="${release.releasedOn}">Source released ${released}</time><h3><a href="#metric-electricity" data-go-figure="electricity">NJ electricity prices were ${gap} the U.S. average</a></h3><p>${escape(metric.insight)} This is not an average bill.</p><p class="latest-findings__period">Data: ${metric.period}</p></li>`;
  const row = `<tr><th scope="row">${escape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${escape(metric.sourceUrl)}">${escape(metric.source)}</a>${credit(metric)}${downloads(metric)}</td></tr>`;
  return swap(
    swap(
      swap(html, SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
      /<li data-latest-metric="electricity">[\s\S]*?<\/li>/,
      () => finding
    ),
    /<tr><th scope="row">Residential electricity price<\/th>[\s\S]*?<\/tr>/,
    () => row
  );
}
function swap(html, pattern, next) {
  if (!pattern.test(html)) throw new Error("The compiled Data Hub electricity slot is missing.");
  return html.replace(pattern, next);
}
function hubElectricityMetric(base, projection, pair, downloadOrigin) {
  const { release } = projection;
  const [before, now] = pair;
  const month = MONTHS[Number(release.period.start.slice(5, 7)) - 1];
  const period = `${month} ${now.year}`, priorPeriod = `${month} ${before.year}`;
  const nj = percent(now.nj, before.nj), us = percent(now.us, before.us);
  const gap = cents(Math.abs(now.nj - now.us)), gapPercent = size(percent(now.nj, now.us)), above = side(now.nj, now.us), same = above === "the same as";
  const source = `${release.source.publisher}, ${release.source.title}`, sourceUrl = release.source.url;
  const public_ = (label, value, detail, when, kind) => ({
    label,
    value,
    detail,
    period: when,
    kind,
    sourceUrl
  });
  const kept = Object.fromEntries(
    Object.entries(base).filter(([field]) => field !== "nextCheck" && field !== "nextReleaseLabel")
  );
  return {
    ...kept,
    id: "electricity",
    title: String(base.title),
    checked: release.verifiedOn,
    released: release.releasedOn,
    value: now.nj,
    display: `${cents(now.nj)}\xA2/kWh`,
    period,
    description: `Average New Jersey residential electricity price per kilowatt-hour in ${period}, not a household's monthly electricity bill.`,
    insight: `In ${month}, New Jersey's average residential electricity price ${moved(nj)} year over year, while the U.S. average ${moved(us)}. ${same ? "New Jersey's price per kWh was the same as the U.S. price." : `New Jersey was ${gapPercent}% ${above} the U.S. price per kWh.`}`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    points: [
      { label: priorPeriod, value: before.nj },
      { label: period, value: now.nj }
    ],
    history: pair.map((row) => ({ date: String(row.year), value: row.nj })),
    chartTitle: `Average residential price \xB7 ${priorPeriod} vs. ${period}`,
    historyChartNote: release.chartText,
    methodNote: release.methodNote,
    comparisonsPublic: [
      public_(
        "U.S. residential average",
        `${cents(now.us)}\xA2/kWh`,
        `Same source and sector \xB7 ${period}`,
        period,
        "national"
      ),
      public_(
        same ? "NJ and U.S. prices" : `NJ ${above} U.S.`,
        same ? "The same" : `${above === "above" ? "+" : "\u2212"}${gap}\xA2/kWh (${above === "above" ? "+" : "\u2212"}${gapPercent}%)`,
        "Same month, source table and sector",
        period,
        "difference"
      ),
      public_(
        `NJ change since ${priorPeriod}`,
        `${signed(nj, "\u2212")}%`,
        `${cents(before.nj)}\xA2/kWh to ${cents(now.nj)}\xA2/kWh`,
        `${priorPeriod}\u2013${period}`,
        "historical"
      ),
      public_(
        `U.S. change since ${priorPeriod}`,
        `${signed(us, "\u2212")}%`,
        `${cents(before.us)}\xA2/kWh to ${cents(now.us)}\xA2/kWh`,
        `${priorPeriod}\u2013${period}`,
        "historical"
      )
    ],
    electricityComparison: pair,
    datasetRelease: {
      releaseId: projection.releaseId,
      revision: projection.revision,
      credit: release.reuse.note.normalize("NFC"),
      approvedOn: new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(new Date(projection.approvedAt)),
      ...release.reuse.license?.trim() ? { license: release.reuse.license.normalize("NFC") } : {},
      ...datasetReleaseDownloadable(release.reuse) ? {
        downloads: {
          csv: new URL(datasetDownloadHref(projection, "csv"), downloadOrigin).href,
          json: new URL(datasetDownloadHref(projection, "json"), downloadOrigin).href
        }
      } : {}
    }
  };
}
function readHubElectricity(html) {
  const json = SOURCE_DATA.exec(html)?.[2];
  const metric = json && JSON.parse(json).metrics.find((item) => item.id === "electricity");
  return metric?.datasetRelease ? metric : null;
}
function escape(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );
}
var credit = (metric) => metric.datasetRelease.credit ? ` \xB7 ${escape(metric.datasetRelease.credit)}` : "";
var downloads = (metric) => metric.datasetRelease.downloads ? ` \xB7 Download the data: <a href="${escape(metric.datasetRelease.downloads.csv)}" download>CSV</a> <a href="${escape(metric.datasetRelease.downloads.json)}" download>JSON</a>` : "";
var dateLabel = (value) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
  /* @__PURE__ */ new Date(`${value}T12:00:00Z`)
);
var f = (value) => value.toFixed(1);
function builtPalette(shell) {
  const fills = (tag) => [...shell.matchAll(new RegExp(`<${tag} [^>]*fill="([^"]+)"`, "g"))].map((match) => match[1]);
  const text = fills("text"), rect = fills("rect");
  return {
    ink: text[0],
    secondary: text[1],
    track: rect[0],
    highlight: rect[1],
    data: rect[3],
    grid: /<line [^>]*stroke="([^"]+)"/.exec(shell)[1]
  };
}
function chart(pair, month, compact, color) {
  const W = compact ? 480 : 1e3, H = compact ? 365 : 370, start = compact ? 130 : 172, end = compact ? 380 : 870, width = end - start;
  const max = Math.max(30, Math.ceil(Math.max(...pair.flatMap((row) => [row.nj, row.us])) / 10) * 10);
  const text = (x, y, value, fontSize, weight, anchor, fill) => `<text x="${f(x)}" y="${f(y)}" fill="${fill}" text-anchor="${anchor}" font-size="${fontSize}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${escape(value)}</text>`;
  const rect = (x, y, w, h, fill) => `<rect x="${f(x)}" y="${f(y)}" width="${f(Math.max(0, w))}" height="${f(Math.max(0, h))}" fill="${fill}" />`;
  let parts = "";
  for (const [i, row] of pair.entries()) {
    const groupY = 34 + i * 149;
    parts += text(9, groupY, `${month} ${row.year}`, compact ? 22 : 24, 750, "start", color.ink);
    for (let j = 0; j < 2; j++) {
      const value = j === 0 ? row.nj : row.us, y = groupY + 22 + j * 49;
      parts += text(
        9,
        y + 20,
        j === 0 ? "New Jersey" : "United States",
        compact ? 17 : 20,
        550,
        "start",
        color.secondary
      );
      parts += rect(start, y, width, 24, color.track) + rect(start, y, width * value / max, 24, j === 0 ? color.highlight : color.data);
      parts += text(W - 7, y + 20, `${cents(value)}\xA2`, compact ? 18 : 22, 750, "end", color.ink);
    }
  }
  parts += `<line x1="${f(start)}" y1="333.0" x2="${f(end)}" y2="333.0" stroke="${color.grid}" stroke-width="1" />`;
  for (const [i, v] of [0, max / 2, max].entries())
    parts += text(
      start + width * v / max,
      362,
      `${v}\xA2`,
      compact ? 17 : 18,
      450,
      ["start", "middle", "end"][i],
      color.secondary
    );
  const id = `electricity-page-${compact ? "mobile" : "desktop"}`;
  const detail = pair.map((row) => `${month} ${row.year}: NJ ${cents(row.nj)}\xA2/kWh, U.S. ${cents(row.us)}\xA2/kWh`).join("; ");
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">New Jersey and U.S. residential electricity prices, ${month} ${pair[0].year} and ${pair[1].year}</title><desc id="${id}-desc">${escape(detail)}. Source: EIA Table 5.6.A, residential sector. The bars begin at zero.</desc>${parts}</svg>`;
}
function hubElectricityEmbed(shell, metric, view) {
  const pair = metric.electricityComparison, [before, now] = pair;
  const month = metric.period.split(" ")[0], color = view === "chart" ? builtPalette(shell) : void 0, link = escape(metric.sourceUrl);
  const opens = '<span class="sr-only"> (opens in new tab)</span></a>';
  const gap = side(now.nj, now.us);
  const body = view === "number" ? "" : `<p class="context">${escape(metric.insight)}</p><div class="history-block v7-history"><div class="history-block__head"><p class="history-block__title">${month} electricity prices: ${before.year} and ${now.year}</p><p class="history-block__unit">New Jersey vs. United States \xB7 residential cents per kilowatt-hour</p></div><div class="history-plot">${chart(pair, month, false, color)}${chart(pair, month, true, color)}</div><p class="v7-reading">Since ${month} ${before.year}, NJ's average price changed ${signed(percent(now.nj, before.nj))}%; the U.S. price changed ${signed(percent(now.us, before.us))}%. In ${month} ${now.year}, ${gap === "the same as" ? "New Jersey's price was the same as the U.S. price." : `New Jersey was ${cents(Math.abs(now.nj - now.us))}\xA2/kWh (${size(percent(now.nj, now.us))}%) ${gap} the U.S.`}</p><p class="v7-reading">Prices per kilowatt-hour, not average monthly utility bills.</p><details><summary>View all four source prices as a table</summary><div class="history-table-scroller"><table><caption>${month} residential electricity prices \xB7 EIA Table 5.6.A \xB7 cents per kilowatt-hour</caption><thead><tr><th scope="col">Month</th><th scope="col">New Jersey</th><th scope="col">United States</th></tr></thead><tbody>${pair.map((row) => `<tr><th scope="row">${month} ${row.year}</th><td>${cents(row.nj)}\xA2/kWh</td><td>${cents(row.us)}\xA2/kWh</td></tr>`).join("")}</tbody></table></div></details><details class="v7-source-notes"><summary>Method and limitations</summary><p>${escape(metric.methodNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">Official EIA source${opens}</p></details></div>`;
  const main = `<main><h1>${escape(metric.title)}</h1><p class="value">${escape(metric.display)}</p><p class="period">${escape(metric.period)}</p>${body}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${escape(metric.source)}${opens}</p><p><strong>Checked:</strong> ${dateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${credit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${metric.datasetRelease.approvedOn}">${dateLabel(metric.datasetRelease.approvedOn)}</time> \xB7 <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  return swap(shell, /<main>[\s\S]*<\/main>/, () => main);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  HUB_ELECTRICITY_SERIES,
  HUB_ELECTRICITY_SOURCE,
  HUB_ELECTRICITY_US_SERIES,
  applyHubElectricity,
  hubElectricityEmbed,
  hubElectricityProblem,
  isHubElectricity,
  readHubElectricity
});
