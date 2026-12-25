// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { datasetDownloadHref } from "../../packages/content-core/src/dataset-downloads";
import { describe, expect, it } from "vitest";
import {
  applyHubElectricity,
  hubElectricityEmbed,
  hubElectricityProblem,
  readHubElectricity,
} from "../../packages/content-core/src/data-hub-electricity";
import { renderDataFigure } from "../../packages/content-core/src/data-figure-render";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import {
  defaultDataHubBlocks,
  isDefaultDataHubComposition,
} from "../../packages/content-core/src/data-hub-composition";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { electricityProjection as projection } from "./fixtures/hub-electricity";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { dataHubSectionHtml } from "../src/lib/data-hub-composition-render";
import { hubReleaseBinding } from "../src/lib/data-hub-figure-binding";
import { currentSections } from "../../packages/content-core/src/section-hide";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const tokens = readFileSync(new URL("../src/styles/design-tokens.css", import.meta.url), "utf8");
const DEFINITION =
  "Average price is residential revenue divided by kilowatt-hours sold. It is not a tariff or a monthly bill.";
const seedOf = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
// The price compiled into the reader. It must not show once a release replaces it.
const compiled = seedOf(reader).metrics.find((item: { id: string }) => item.id === "electricity");
const page = (figure: DatasetPublicProjection, visible = true) => ({
  dataHubCompositionVersion: 1 as const,
  blocks: [
    ...defaultDataHubBlocks(),
    {
      id: "price",
      type: "data_figure" as const,
      order: 25,
      visible,
      data: { datasetId: figure.datasetId, version: { mode: "latestApproved" as const }, display: "expanded" as const },
    },
  ],
  datasetFigures: {
    figures: [
      {
        blockId: "price",
        datasetId: figure.datasetId,
        releaseId: figure.releaseId,
        revision: 1,
        digest: figure.digest,
      },
    ],
    releases: [figure],
  },
});
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
async function embed(path: string, hub: string | null | Response | Error, method = "GET") {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/${path}`, { method }),
    async (asset) => {
      const found = pages.find(
        (item) =>
          `/data/figures/${item.id}/embed/${item.snapshot ? `${item.snapshot}/` : ""}` === new URL(asset.url).pathname,
      );
      return new Response(found?.html ?? "missing", {
        status: found ? 200 : 404,
        headers: { "content-type": "text/html" },
      });
    },
    async () => {
      if (hub instanceof Error) throw hub;
      if (hub instanceof Response) return hub.clone();
      return hub === null ? null : new Response(hub, { headers: { "content-type": "text/html" } });
    },
    // Before the 2027 minimum wage starts, so every latest embed is the built one.
    () => Date.parse("2026-12-22T17:00:00Z"),
  );
  return { status: response!.status, html: await response!.text(), headers: response!.headers };
}
const built = (id: string, snapshot?: string) =>
  pages.find((item) => item.id === id && item.snapshot === snapshot)!.html;

function mount(html: string, url = "https://njpbs.org/data-hub/") {
  const window = new Window({ url, settings: { disableIframePageLoading: true } });
  window.document.head.innerHTML = `<style>${tokens}</style>`;
  window.document.body.innerHTML = `<main class="data-hub">${html}</main>`;
  window.eval(
    'Date = class extends Date { constructor(...args) { super(...(args.length ? args : ["2026-12-22T17:00:00Z"])); } };',
  );
  window.eval(html.match(/<script>([\s\S]*?)<\/script>/i)![1]);
  return window;
}

describe("Data Hub electricity price from an approved dataset release", () => {
  it("shows the release in the Hub record, the finding list and the no-script table", () => {
    const html = applyHubElectricity(reader, projection());
    const metric = readHubElectricity(html)!;
    expect(metric).toMatchObject({
      value: 31.25,
      display: "31.25¢/kWh",
      period: "February 2027",
      checked: "2027-04-25",
      released: "2027-04-24",
      electricityComparison: [
        { year: 2026, nj: 33, us: 18.9 },
        { year: 2027, nj: 31.25, us: 18.4 },
      ],
      datasetRelease: { approvedOn: "2027-04-25" },
    });
    expect(metric.insight).toBe(
      "In February, New Jersey's average residential electricity price declined 5.3% year over year, while the U.S. average declined 2.6%. New Jersey remained 69.8% above the U.S. price per kWh.",
    );
    expect(html).toContain("<td>31.25¢/kWh</td><td>February 2027</td>");
    expect(html.match(/<li data-latest-metric="electricity">[\s\S]*?<\/li>/)![0]).toContain(
      "Source released Apr 24, 2027",
    );
    for (const text of [compiled.display, compiled.period, compiled.nextCheck])
      expect(JSON.stringify(metric)).not.toContain(text);
    const { metrics: before, releaseCalendar: datesBefore } = seedOf(reader),
      { metrics: after, releaseCalendar: datesAfter } = seedOf(html);
    expect(after.filter((item: { id: string }) => item.id !== "electricity")).toEqual(
      before.filter((item: { id: string }) => item.id !== "electricity"),
    );
    expect(datesAfter).toEqual(datesBefore.filter((row: { dataset: string }) => row.dataset !== "electricity"));
  });

  it.each([
    ["a fall above the 30-cent axis", projection()],
    ["a rise below the U.S. price", projection({ now: ["2026-09", 17, 18.5], before: ["2025-09", 16.5, 18.5] })],
  ])("draws the same embed as the Hub reader for %s", async (_name, figure) => {
    const html = applyHubElectricity(reader, figure);
    const metric = readHubElectricity(html)!;
    const window = mount(html);
    try {
      (window.document.querySelector('[data-open-figure="electricity"]') as unknown as { click(): void }).click();
      for (const view of ["chart", "number"] as const) {
        (
          window.document.querySelector(`input[name="figure-view"][value="${view}"]`) as unknown as { click(): void }
        ).click();
        const drawn = (window.document.querySelector("#figure-frame") as unknown as { srcdoc: string }).srcdoc;
        // The page stylesheet supplies the palette, so compare the document body without its resolved colors.
        expect(
          hubElectricityEmbed(built("electricity", view === "number" ? "number" : undefined), metric, view)
            .replace(/(fill|stroke)="[^"]*"/g, "")
            .match(/<main>[\s\S]*<\/main>/)![0],
        ).toBe(drawn.replace(/(fill|stroke)="[^"]*"/g, "").match(/<main>[\s\S]*<\/main>/)![0]);
      }
    } finally {
      await window.happyDOM.close();
    }
  });

  it("says equal prices are the same on the Hub page, in the reader's chart and in the embed", async () => {
    const html = applyHubElectricity(reader, projection({ now: ["2026-09", 18.5, 18.5], before: ["2025-09", 17, 18] }));
    const metric = readHubElectricity(html)!;
    expect(metric.insight).toContain("New Jersey's price per kWh was the same as the U.S. price.");
    expect(html).toContain("NJ electricity prices were the same as the U.S. average</a>");
    expect(metric.comparisonsPublic).toContainEqual(
      expect.objectContaining({ kind: "difference", label: "NJ and U.S. prices", value: "The same" }),
    );
    const window = mount(html);
    try {
      (window.document.querySelector('[data-open-figure="electricity"]') as unknown as { click(): void }).click();
      const drawn = (window.document.querySelector("#figure-frame") as unknown as { srcdoc: string }).srcdoc;
      const embedded = hubElectricityEmbed(built("electricity"), metric, "chart");
      for (const text of [drawn, embedded]) {
        expect(text).toContain("In September 2026, New Jersey's price was the same as the U.S. price.</p>");
        expect(text.match(/<main>[\s\S]*<\/main>/)![0]).not.toMatch(/\b(above|below)\b/);
      }
    } finally {
      await window.happyDOM.close();
    }
  });

  it("keeps staff text in the CSV from running as a formula and leaves negative numbers as they are", async () => {
    const figure = projection();
    const csv = async (html: string, id: string) => {
      const window = mount(html);
      const downloads: Blob[] = [];
      Object.defineProperty(window.URL, "createObjectURL", {
        value: (blob: Blob) => {
          downloads.push(blob);
          return "blob:test";
        },
      });
      Object.defineProperty(window.URL, "revokeObjectURL", { value: () => {} });
      try {
        const click = (selector: string) =>
          (window.document.querySelector(selector) as unknown as { click(): void }).click();
        click(`[data-open-figure="${id}"]`);
        click('[data-export-format="csv"]');
        return await downloads[0].text();
      } finally {
        await window.happyDOM.close();
      }
    };
    for (const start of ["-", "=", "+", "@", "\t", "\r"]) {
      const text = await csv(
        applyHubElectricity(reader, {
          ...figure,
          release: {
            ...figure.release,
            methodNote: `${start}1+1 note`,
            source: { ...figure.release.source, publisher: `${start}3+3 publisher` },
            comparators: figure.release.comparators.map((item) => ({
              ...item,
              source: { ...item.source, publisher: `${start}3+3 publisher` },
            })),
            reuse: { ...figure.release.reuse, note: `${start}2+2 credit` },
          },
        }),
        "electricity",
      );
      expect(text.match(/,"'[^"]3\+3 publisher, /g)).toHaveLength(4);
      expect(text).toContain(`,"'${start}1+1 note ${DEFINITION}","'${start}2+2 credit"\r\n`);
    }
    expect(await csv(applyHubElectricity(reader, figure), "electricity")).toContain(
      `,"Average price <per> kWh. ${DEFINITION}","Example <credit>"\r\n`,
    );
    const planned = await csv(
      applyHubElectricity(reader, { ...figure, release: { ...figure.release, nextReleaseOn: "2027-05-25" } }),
      "electricity",
    );
    expect(planned).toContain(',"credit","next_release_on"\r\n');
    expect(planned.match(/,"2027-05-25"\r\n/g)).toHaveLength(4);
    const licensed = await csv(
      applyHubElectricity(reader, {
        ...figure,
        release: { ...figure.release, reuse: { ...figure.release.reuse, license: "=Public domain" } },
      }),
      "electricity",
    );
    expect(licensed).toContain(',"credit","license"\r\n');
    expect(licensed).toContain(`,"Average price <per> kWh. ${DEFINITION}","Example <credit>","'=Public domain"\r\n`);
    const withLicense = {
      ...figure,
      release: { ...figure.release, reuse: { ...figure.release.reuse, license: "Public domain" } },
    };
    expect(applyHubElectricity(reader, withLicense)).toContain(
      ` · Download the data: <a href="https://njpbs.org${datasetDownloadHref(figure, "csv")}" download>CSV</a> ` +
        `<a href="https://njpbs.org${datasetDownloadHref(figure, "json")}" download>JSON</a> · License: Public domain</td></tr>`,
    );
    // A release without a license still has its files.
    const unlicensed = applyHubElectricity(reader, figure);
    expect(unlicensed).toContain(datasetDownloadHref(figure, "csv"));
    expect(unlicensed).toContain(datasetDownloadHref(figure, "json"));
    expect(await csv(reader, "industryjobs")).toMatch(/,"-\d/);
  });

  it("serves the Hub's price in the latest embed and leaves every other embed byte-identical", async () => {
    const hub = applyHubElectricity(reader, projection());
    for (const view of ["chart", "number"]) {
      const result = await embed(`electricity/embed/?view=${view}`, hub);
      expect(result.html).toContain("31.25¢/kWh");
      expect(result.html).not.toContain(compiled.display);
      expect(result.html).not.toMatch(/preliminary|<script/i);
      expect(result.html).toContain("Example &lt;credit&gt;");
      expect(result.headers.get("cache-control")).toBe("no-cache");
    }
    // The 2027-01-01 pages stay closed until that day; data-hub-embed.test.ts covers them.
    const open = pages.filter((item) => !item.snapshot?.startsWith("2027-01-01/"));
    for (const item of open.filter((item) => item.snapshot?.includes("/") || item.id !== "electricity")) {
      expect((await embed(`${item.id}/embed/${item.snapshot ? `${item.snapshot}/` : ""}`, hub)).html).toBe(item.html);
    }
  });

  it("keeps the direct number address and the base address in agreement", async () => {
    const hub = applyHubElectricity(reader, projection());
    const html = (await embed("electricity/embed/number/", hub)).html;
    expect(html).toBe((await embed("electricity/embed/?view=number", hub)).html);
    expect(html).toContain("31.25¢/kWh");
  });

  it("keeps the built embed when the Hub has no approved release", async () => {
    expect((await embed("electricity/embed/", reader)).html).toBe(built("electricity"));
    expect((await embed("electricity/embed/?view=number", reader)).html).toBe(built("electricity", "number"));
  });

  it.each([
    ["withdrawn", new Response(null, { status: 410 }), 404],
    ["missing", new Response(null, { status: 404 }), 404],
    ["unavailable", new Response(null, { status: 503 }), 503],
    ["redirected", new Response(null, { status: 302 }), 503],
    ["unreachable", new Error("Page authority unavailable"), 503],
    ["unserved", null, 503],
  ])("shows no price in the latest embed while the Hub is %s", async (_name, hub, status) => {
    for (const path of ["electricity/embed/", "electricity/embed/?view=number", "electricity/embed/number/"]) {
      for (const method of ["GET", "HEAD"]) {
        const result = await embed(path, hub, method);
        expect(result.status).toBe(status);
        expect(result.html).not.toContain(compiled.display);
        expect(result.headers.get("content-security-policy")).toContain("frame-ancestors *");
        if (status === 503) expect(result.headers.get("cache-control")).toBe("no-store");
        else if (method === "GET") expect(result.html).toContain("Figure not found");
      }
    }
    expect((await embed("electricity/embed/?revision=2026-11-19", hub)).html).toBe(
      built("electricity", "2026-11-19/chart"),
    );
  });

  it("reads only a visible frozen release and keeps the reviewed page layout", () => {
    const figure = projection();
    const bound = hubReleaseBinding(page(figure))!;
    expect(bound.projections).toEqual([figure]);
    expect(isDefaultDataHubComposition(bound.blocks)).toBe(true);
    expect(hubReleaseBinding(page(figure, false))).toBeUndefined();
    expect(hubReleaseBinding({ ...page(figure), datasetFigures: undefined })).toBeUndefined();
    expect(hubReleaseBinding({ ...page(figure), dataHubCompositionVersion: undefined })).toBeUndefined();
  });
});

describe("Data Hub figure with a hide time", () => {
  it("stays its own section, so an open tab and a kept page can remove it", () => {
    const figure = projection();
    const hub = page(figure);
    const hideAfter = "2027-01-01T04:59:00.000Z";
    const blocks = hub.blocks.map((block) => (block.id === "price" ? { ...block, hideAfter } : block));
    // The built-in chart keeps its own numbers, and the release draws as an ordinary figure.
    expect(hubReleaseBinding({ ...hub, blocks })).toBeUndefined();
    expect(currentSections(blocks, Date.parse(hideAfter)).some((block) => block.id === "price")).toBe(false);
  });

  it("stays in its row when the row has the hide time", () => {
    const hub = page(projection());
    const price = hub.blocks.find((block) => block.id === "price")!;
    const inRow = (time: { hideAfter?: string }) => {
      const row = { id: "row", type: "row" as const, order: 0, visible: true, data: { columns: [12] }, ...time };
      const child = { ...price, layout: { rowId: "row", column: 0 } };
      const blocks = [...hub.blocks.filter((block) => block !== price), row, child];
      return { ...hub, blocks: blocks.map((block, order) => ({ ...block, order })) };
    };
    const timed = inRow({ hideAfter: "2027-01-01T04:59:00.000Z" });
    expect(hubReleaseBinding(timed)).toBeUndefined();
    expect(currentSections(timed.blocks, Date.parse("2027-01-01T04:59:00.000Z")).some(({ id }) => id === "price")).toBe(
      false,
    );
    expect(hubReleaseBinding(inRow({}))?.projections).toHaveLength(1);
  });
});

describe("Data Hub electricity credit, layout and refusals", () => {
  it.each([
    ["https://njpbs.org", "https://njpbs.org"],
    ["https://preview.example.org", "https://njpbs.org"],
    ["https://dev-preview.example.org", "https://dev-public.example.org"],
  ])("links release files on %s to %s", (pageOrigin, publicOrigin) => {
    const figure = projection();
    const licensed = {
      ...figure,
      release: { ...figure.release, reuse: { ...figure.release.reuse, license: "Public domain" } },
    };
    const html = applyHubElectricity(reader, licensed, publicOrigin);
    const csv = `${publicOrigin}${datasetDownloadHref(figure, "csv")}`;
    const json = `${publicOrigin}${datasetDownloadHref(figure, "json")}`;
    expect(html.match(/Download the data: <a[^\n]+?(?=<\/td>)/)?.[0]).toBe(
      `Download the data: <a href="${csv}" download>CSV</a> <a href="${json}" download>JSON</a> · License: Public domain`,
    );
    const window = mount(html, `${pageOrigin}/data-hub/`);
    try {
      (window.document.querySelector('[data-focus-metric="electricity"]') as unknown as { click(): void }).click();
      const links = [...window.document.querySelectorAll(".v7-focus-downloads a")].map((link) => [
        link.textContent,
        link.getAttribute("href"),
      ]);
      expect(links).toEqual([
        ["CSV", csv],
        ["JSON", json],
      ]);
    } finally {
      void window.happyDOM.close();
    }
  });
  it("shows the license in the words of the figure block, on the card and without JavaScript, only when there is one", async () => {
    const figure = projection();
    const license = 'State "terms" <b> https://example.org/terms';
    const licensed = {
      ...figure,
      release: { ...figure.release, reuse: { ...figure.release.reuse, license: ` ${license} ` } },
    };
    const html = applyHubElectricity(reader, licensed);
    const block = renderDataFigure(
      "price",
      { datasetId: figure.datasetId, version: { mode: "latestApproved" }, display: "compact" },
      licensed,
    );
    const words = block.match(/<span>(License: [^<]*)<\/span>/)![1];
    expect(dataHubSectionHtml(html, { sectionId: "electricity", heading: "", introduction: "" }, 2)).toContain(words);
    expect(html.match(/<noscript>[\s\S]*?<\/noscript>/)![0].split(` · ${words}</td>`)).toHaveLength(2);
    for (const [page, expected] of [
      [html, [`License: ${license}`]],
      [applyHubElectricity(reader, figure), []],
    ] as const) {
      const window = mount(page);
      try {
        const lines = [...window.document.querySelectorAll(".measure__license")].map((line) => line.textContent);
        expect(lines).toEqual(expected);
      } finally {
        await window.happyDOM.close();
      }
    }
  });

  it("shows the release's credit on the card, without JavaScript and in every download", async () => {
    const figure = projection();
    const note = `Example <credit> ${"W".repeat(700)}`;
    const html = applyHubElectricity(reader, {
      ...figure,
      release: { ...figure.release, reuse: { ...figure.release.reuse, note } },
    });
    const window = mount(html);
    const downloads: Blob[] = [];
    Object.defineProperty(window.URL, "createObjectURL", {
      value: (blob: Blob) => {
        downloads.push(blob);
        return "blob:test";
      },
    });
    Object.defineProperty(window.URL, "revokeObjectURL", { value: () => {} });
    try {
      expect(html.match(/<noscript>[\s\S]*?<\/noscript>/)![0]).toContain("Example &lt;credit&gt;");
      expect(dataHubSectionHtml(html, { sectionId: "electricity", heading: "", introduction: "" }, 2)).toContain(
        "Example &lt;credit&gt;",
      );
      const click = (selector: string) =>
        (window.document.querySelector(selector) as unknown as { click(): void }).click();
      expect(window.document.querySelector("#metric-electricity .measure__source")!.textContent).toContain(note);
      click('[data-open-figure="electricity"]');
      expect(window.document.querySelector<never>('input[name="figure-revision"][value="pinned"]')).toMatchObject({
        disabled: true,
      });
      for (const view of ["chart", "number"]) {
        click(`input[name="figure-view"][value="${view}"]`);
        for (const format of ["csv", "json", "html", "svg"]) {
          downloads.length = 0;
          click(`[data-export-format="${format}"]`);
          // An image shows its text elements only.
          const download = await downloads[0].text();
          const text = format === "svg" ? download.replace(/<(desc|title)\b[\s\S]*?<\/\1>/gi, "") : download;
          expect(text.replaceAll("&lt;", "<").replaceAll("&gt;", ">"), `${view} ${format}`).toContain(
            "Example <credit>",
          );
          if (format === "svg") {
            const longest = Math.max(
              ...[...text.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map(
                (match) => match[1].replace(/&[#a-z0-9]+;/g, "x").length,
              ),
            );
            expect(longest, `${view} svg line length`).toBeLessThanOrEqual(102);
            const credit = [...text.matchAll(/<text\b[^>]*>([^<]*W{5}[^<]*)<\/text>/g)].map((match) => match[1].length);
            expect(Math.max(...credit), `${view} credit line`).toBeLessThanOrEqual(50);
          }
          if (format === "csv") expect(text).toContain("Average price <per> kWh.");
        }
      }
    } finally {
      await window.happyDOM.close();
    }
  });

  it("names the source once and explains the average once on the card", () => {
    const figure = projection();
    const credited = (note: string) =>
      applyHubElectricity(reader, {
        ...figure,
        release: { ...figure.release, reuse: { ...figure.release.reuse, note } },
      });
    const publisher = figure.release.source.publisher;
    const credit = (note: string) => readHubElectricity(credited(note))!.datasetRelease.credit;
    expect(credit(`Source: ${publisher} (Apr. 2027). Preliminary 2027 values.`)).toBe("Preliminary 2027 values.");
    for (const note of [`Source: ${publisher}.`, `Source: ${publisher}`]) expect(credit(note)).toBe("");
    for (const note of [
      `Source: ${publisher} and Example Lab. Shared.`,
      `Source: ${publisher} (via Example Lab).`,
      "Source: Example Lab. Shared.",
    ])
      expect(credit(note)).toBe(note);
    const window = mount(credited(`Source: ${publisher} (Apr. 2027). Preliminary 2027 values.`));
    try {
      const card = window.document.querySelector("#metric-electricity")!.textContent!;
      expect(card.split(publisher)).toHaveLength(2);
      expect(card.split(DEFINITION)).toHaveLength(2);
      expect(card.split("Average price <per> kWh.")).toHaveLength(2);
    } finally {
      void window.happyDOM.close();
    }
  });

  it("keeps the reviewed next date until the source publishes again, then shows none", () => {
    const next: string = compiled.nextCheck;
    const released = (releasedOn: string) => {
      const figure = projection();
      return applyHubElectricity(reader, { ...figure, release: { ...figure.release, releasedOn } });
    };
    const dates = (html: string) =>
      seedOf(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "electricity");
    const card = (html: string) => {
      const window = mount(html);
      try {
        return window.document.querySelector("#metric-electricity")!.textContent!;
      } finally {
        void window.happyDOM.close();
      }
    };
    const waiting = released(compiled.released);
    expect(readHubElectricity(waiting)!.nextCheck).toBe(next);
    expect(dates(waiting)).toEqual(dates(reader));
    expect(card(waiting)).toContain("Next review:");
    const published = released(next);
    expect(readHubElectricity(published)!.nextCheck).toBeUndefined();
    expect(dates(published)).toEqual([]);
    expect(card(published)).not.toMatch(/Next review:|Date pending/);
    const figure = projection();
    const planned = applyHubElectricity(reader, {
      ...figure,
      release: { ...figure.release, nextReleaseOn: "2027-05-25" },
    });
    expect(dates(planned)).toEqual([{ ...dates(reader)[0], date: "2027-05-25" }]);
    expect(card(planned)).toContain("Next release: May 25, 2027");
    const early = applyHubElectricity(reader, {
      ...figure,
      release: { ...figure.release, releasedOn: compiled.released, nextReleaseOn: "2027-01-05" },
    });
    expect(JSON.stringify(readHubElectricity(early))).not.toContain(compiled.nextReleaseLabel);
  });

  it("changes the notes guidance only on a page with a connected release", () => {
    const guidance = "or “Method and limitations.”";
    expect(reader).not.toContain(guidance);
    expect(applyHubElectricity(reader, projection())).toContain(guidance);
  });

  it("says was, not remained, when New Jersey crosses the U.S. price", () => {
    const html = applyHubElectricity(reader, projection({ now: ["2026-09", 19, 18.5], before: ["2025-09", 17, 18] }));
    expect(readHubElectricity(html)!.insight).toContain("New Jersey was 2.7% above the U.S. price per kWh.");
  });

  it("keeps the data figure as a chart when the electricity section is hidden", () => {
    const hidden = page(projection());
    const bound = hubReleaseBinding({
      ...hidden,
      blocks: hidden.blocks.map((block) =>
        block.type === "data_hub_section" && block.data.sectionId === "electricity"
          ? { ...block, visible: false }
          : block,
      ),
    })!;
    expect(bound.projections).toEqual([projection()]);
    expect(bound.blocks.some((block) => block.id === "price")).toBe(true);
  });

  it("refuses a release without the four matched prices", () => {
    const release = projection().release;
    expect(hubElectricityProblem(release)).toBeNull();
    expect(hubElectricityProblem({ ...release, comparators: release.comparators.slice(0, 1) })).toContain(
      "U.S. comparison",
    );
    expect(hubElectricityProblem({ ...release, points: release.points.slice(1) })).toContain("New Jersey observation");
    expect(hubElectricityProblem({ ...release, value: 30 })).toContain("must equal");
    expect(hubElectricityProblem({ ...release, period: { ...release.period, end: "2027-03-31" } })).toContain(
      "one calendar month",
    );
    expect(hubElectricityProblem({ ...release, period: { ...release.period, start: "2027-02-02" } })).toContain(
      "one calendar month",
    );
    expect(hubElectricityProblem({ ...release, reuse: { ...release.reuse, exports: "denied" } })).toContain(
      "export rights",
    );
    expect(
      hubElectricityProblem({ ...release, source: { ...release.source, url: "https://www.eia.gov/other" } }),
    ).toMatch(/^source\.url: .*epmt_5_6_a/);
    const credited = (note: string) => hubElectricityProblem({ ...release, reuse: { ...release.reuse, note } });
    for (const note of [
      "\u2e3b".repeat(50),
      "\u0d5d".repeat(50),
      "cre\u0301dito \u0301",
      "Credit\u000bAgency",
      "Credit\u000cAgency",
    ])
      expect(credited(note)).toMatch(/^reuse\.note: Use Latin letters/);
    for (const note of [
      "Fuente: Administración de Información Energética — “año”",
      "Administracio\u0301n",
      "Two\tlines\r\nof credit",
    ])
      expect(credited(note)).toBeNull();
    const [current, prior] = release.comparators;
    for (const change of [
      { adjustment: "seasonally_adjusted" as const },
      { source: { ...current.source, url: "https://example.org/other" } },
      { source: { ...current.source, seriesId: "EIA-EPM-5.6.A-US-COM" } },
      { period: { ...current.period, end: "2027-02-14" } },
    ]) {
      expect(hubElectricityProblem({ ...release, comparators: [{ ...current, ...change }, prior] })).toContain(
        "U.S. comparison",
      );
    }
    // Another cents-per-kWh New Jersey series stays an ordinary data figure.
    expect(
      hubReleaseBinding(
        page({ ...projection(), release: { ...release, source: { ...release.source, seriesId: "commercial" } } }),
      ),
    ).toBeUndefined();
  });
});
