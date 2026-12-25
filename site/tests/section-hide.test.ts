import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCHEDULE_SCRIPT } from "../../packages/content-core/src/schedule-script";
import { parseBlocks, type PageBlock } from "../../packages/content-core/src/content-model";
import { validateSection } from "../../packages/content-core/src/editor-admin";
import { contentBlockHtml, renderContentGroups } from "../../packages/content-core/src/content-row-render";
import { groupLinkCardDirectories } from "../../packages/content-core/src/link-card-directory-groups";
import { currentSections, sectionHasEnded } from "../../packages/content-core/src/section-hide";
import { projectCmsServicePage } from "../src/lib/cms-service-page";
import { renderServiceBody } from "../src/lib/cms-service-render";
import { launchFallbackPages } from "../src/data/launch-fallback";
import { projectCmsPage, type CmsPageDoc } from "../src/lib/cms-loader";
import { mediaAsset, now as fixtureNow, pageDocument } from "./fixtures/published-pages/fixtures";

const require = createRequire(import.meta.url);
const reader = require("../../functions/lib/page-reader-contract.js");
const server = require("../../functions/lib/editor-section-contract.js");
const { createPublishedSnapshot } = require("../../functions/lib/publish-snapshot.js");
const { createPreviewSnapshot } = require("../../functions/lib/preview-snapshot.js");
const { validateNoBuildPageSnapshot } = require("../../functions/lib/no-build-page-contract.js");
const { projectPublicPageDocument } = require("../../functions/lib/public-content-projection.js");

const END = "2027-01-01T04:59:00.000Z";
const LATER = "2027-01-02T04:59:00.000Z";
const end = Date.parse(END);

const text = (id: string, extra: Record<string, unknown> = {}, words = id) =>
  ({
    id,
    type: "prose",
    order: 0,
    visible: true,
    data: { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] } },
    ...extra,
  }) as unknown as PageBlock;
const divider = (id: string) => ({ id, type: "divider", order: 0, visible: true, data: {} }) as unknown as PageBlock;
const row = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, type: "row", order: 0, visible: true, data: { columns: [6, 6] }, ...extra }) as unknown as PageBlock;
const placed = (...blocks: PageBlock[]) => blocks.map((block, order) => ({ ...block, order }));
const ids = (blocks: readonly { id: string }[]) => blocks.map((block) => block.id).join(" ");

describe("hide time rules", () => {
  it("accepts one stored form on a top section or a row and refuses the rest", () => {
    const parse = (block: PageBlock, ...rest: PageBlock[]) => parseBlocks(placed(block, ...rest)).ok;
    expect(parse(text("a", { hideAfter: END }))).toBe(true);
    expect(parse(row("r", { hideAfter: END }), text("a", { layout: { rowId: "r", column: 0 } }))).toBe(true);
    for (const hideAfter of [
      "2026-12-31",
      "2027-01-01T04:59:00Z",
      "",
      null,
      1,
      "tomorrow",
      "+010000-01-01T00:00:00.000Z",
    ])
      expect(parse(text("a", { hideAfter }))).toBe(false);
    expect(parse(row("r"), text("a", { hideAfter: END, layout: { rowId: "r", column: 0 } }))).toBe(false);
    expect(parse(text("a", { hideAfter: END, section: "home-passport-copy" }))).toBe(false);
  });

  it("belongs to Pages, not Posts", () => {
    const blocks = placed(text("a", { hideAfter: END }));
    expect(validateSection("genericPage", blocks)).toBeNull();
    expect(validateSection("post", blocks)?.reason).toMatch(/only on Pages/);
    expect(validateSection("post", placed(text("a")))).toBeNull();
    // The save check of the server says the same.
    expect(server.validateSection("post", blocks)?.reason).toBe(validateSection("post", blocks)?.reason);
    expect(server.validateSection("genericPage", blocks)).toBeNull();
    expect(server.validateSection("post", placed(text("a")))).toBeNull();
  });

  it("needs the reader that knows the field", () => {
    const blocks = placed(text("a", { hideAfter: END }));
    expect(reader.pageReaderSupports(blocks, "contact", 3)).toBe(false);
    expect(reader.pageReaderSupports(blocks, "contact", 4)).toBe(true);
    expect(reader.pageReaderSupports(placed(text("a")), "contact", 0)).toBe(true);
  });
});

describe("sections at a time", () => {
  it("ends at the time itself, before and after", () => {
    const blocks = placed(text("a"), text("notice", { hideAfter: END }), text("b"));
    expect(ids(currentSections(blocks, end - 1))).toBe("a notice b");
    expect(ids(currentSections(blocks, end))).toBe("a b");
    expect(ids(currentSections(blocks, end + 1))).toBe("a b");
    expect(sectionHasEnded({}, end)).toBe(false);
  });

  it("returns a page without hide times as it was", () => {
    const blocks = [text("a"), divider("d1"), divider("d2"), text("b")];
    expect(currentSections(blocks, end)).toEqual(blocks);
  });

  it("removes a whole row and keeps the row grammar", () => {
    const blocks = placed(
      row("r1", { hideAfter: END }),
      text("a", { layout: { rowId: "r1", column: 0 } }),
      row("r2"),
      text("b", { layout: { rowId: "r2", column: 1 } }),
    );
    const left = currentSections(blocks, end);
    expect(ids(left)).toBe("r2 b");
    expect(parseBlocks(left).ok).toBe(true);
  });

  it.each([
    ["between two dividers", "a | N | b", "a | b"],
    ["first, with a divider below", "N | a", "a"],
    ["last, with a divider above", "a | N", "a"],
    ["alone between the ends", "N", ""],
    ["two in a row", "a | N N | b", "a | b"],
    ["only one of two is timed", "a | N b | c", "a | b | c"],
    ["dividers that already touched", "a | | b N", "a | | b"],
  ])("leaves no divider without content: %s", (_name, before, after) => {
    const build = (value: string) =>
      placed(
        ...value
          .split(" ")
          .filter(Boolean)
          .map((part, index) =>
            part === "|" ? divider(`d${index}`) : text(`${part}${index}`, part === "N" ? { hideAfter: END } : {}),
          ),
      );
    const shape = (blocks: readonly PageBlock[]) =>
      blocks.map((block) => (block.type === "divider" ? "|" : block.id[0])).join(" ");
    expect(shape(currentSections(build(before), end - 1))).toBe(before);
    expect(shape(currentSections(build(before), end))).toBe(after);
  });

  it("removes one divider at a time when neighbors end at different times", () => {
    const blocks = placed(
      divider("d1"),
      text("n1", { hideAfter: END }),
      divider("d2"),
      text("n2", { hideAfter: LATER }),
      text("z"),
    );
    expect(ids(currentSections(blocks, end))).toBe("d1 n2 z");
    expect(ids(currentSections(blocks, Date.parse(LATER)))).toBe("d1 z");
  });

  it("leaves one divider when a divider has its own time", () => {
    const line = (id: string, hideAfter: string) => ({ ...divider(id), hideAfter }) as PageBlock;
    const notice = text("n", { hideAfter: END });
    const at = (blocks: PageBlock[], time: string) => ids(currentSections(blocks, Date.parse(time)));
    const later = placed(text("a"), line("d1", LATER), notice, divider("d2"), text("b"));
    expect(at(later, END)).toBe("a d2 b");
    expect(at(later, LATER)).toBe("a d2 b");
    const laterBelow = placed(text("a"), divider("d1"), notice, line("d2", LATER), text("b"));
    expect(at(laterBelow, END)).toBe("a d1 b");
    expect(at(laterBelow, LATER)).toBe("a d1 b");
    const earlier = placed(text("a"), line("d1", END), text("n", { hideAfter: LATER }), divider("d2"), text("b"));
    expect(at(earlier, END)).toBe("a n d2 b");
    expect(at(earlier, LATER)).toBe("a d2 b");
    const doubleAtEnd = placed(text("a"), divider("d1"), divider("d2"), notice);
    expect(at(doubleAtEnd, END)).toBe("a");
  });
});

describe("the page projection", () => {
  const NOW = new Date("2026-12-24T17:00:00.000Z");
  const doc = (blocks: PageBlock[]): CmsPageDoc =>
    ({
      id: "contact",
      title: "Contact",
      description: "Reach us",
      template: "genericPage",
      status: "published",
      publishAt: NOW.toISOString(),
      version: 4,
      blocks,
      published: {
        blocks,
        metadata: { title: "Contact", description: "Reach us" },
        publishedAt: NOW.toISOString(),
        publishedBy: "editor-1",
        sourceVersion: 4,
      },
    }) as unknown as CmsPageDoc;
  it("drops the section at the time in the published page and in Preview, and keeps the title", () => {
    const saved = doc(placed(text("notice", { hideAfter: END })));
    for (const options of [{ mode: "published" as const }, { mode: "draft" as const, pageId: "contact" as const }]) {
      expect(projectCmsPage(saved, { ...options, now: new Date(end - 1) })?.blocks).toHaveLength(1);
      const after = projectCmsPage(saved, { ...options, now: new Date(end) });
      expect(after).toMatchObject({ title: "Contact", description: "Reach us", blocks: [] });
      expect(JSON.stringify(after)).not.toContain("notice");
    }
  });
});

describe("from a saved page to readers", () => {
  const saved = () => {
    const document = pageDocument("contact") as CmsPageDoc & { blocks: PageBlock[] };
    const blocks = placed(...document.blocks, text("notice", { hideAfter: END }));
    return { ...document, blocks };
  };
  it("keeps the time in the published snapshot, Preview and the reader projection", () => {
    const published = createPublishedSnapshot({
      collection: "cmsPages",
      document: { ...saved(), template: "genericPage" },
      publishedAt: fixtureNow.toISOString(),
      publishedBy: "fixture-editor",
    });
    expect(published.blocks.at(-1).hideAfter).toBe(END);
    expect(validateNoBuildPageSnapshot({ pageId: "contact", snapshot: published }).path).toBe("/contact/");
    expect(createPreviewSnapshot("contact", saved()).blocks.at(-1).hideAfter).toBe(END);
    const projection = projectPublicPageDocument({
      pageId: "contact",
      document: { ...saved(), published },
      now: fixtureNow,
      assets: new Map([[mediaAsset.id, mediaAsset]]),
    });
    expect(projection.page.blocks.at(-1)).toMatchObject({ id: "notice", hideAfter: END });
  });

  it("still renders the page when the ended section held a dataset figure", () => {
    const document = pageDocument("contact");
    const figure = {
      id: "figure-jobs",
      type: "data_figure",
      order: 0,
      visible: true,
      hideAfter: END,
      data: { datasetId: "jobs-rate", version: { mode: "pinned", releaseId: "september-2026" }, display: "expanded" },
    };
    Object.assign(document.published as object, {
      blocks: [figure],
      datasetFigures: {
        figures: [{ blockId: "figure-jobs", datasetId: "jobs-rate", withdrawn: true }],
        releases: [],
      },
    });
    const at = (now: number) => projectCmsPage(document, { mode: "published", now: new Date(now) })?.blocks;
    expect(at(end - 1)).toHaveLength(1);
    expect(at(end)).toEqual([]);
  });
});

describe("markup", () => {
  const render = (blocks: PageBlock[]) =>
    renderContentGroups(blocks, (block) => ({ html: `<p>${block.id}</p>` }))
      .map(contentBlockHtml)
      .join("");

  it("does not change a section without a time", () => {
    expect(render(placed(text("a")))).toBe(
      '<div class="cms-block cms-block--prose" data-block-id="a" data-block-type="prose"><p>a</p></div>',
    );
  });

  it("marks a timed section, keeps it out of search and puts the script last inside it", () => {
    expect(render(placed(text("a", { hideAfter: END })))).toBe(
      `<div class="cms-block cms-block--prose" data-block-id="a" data-block-type="prose" data-hide-after="${END}" data-schedule-pending data-pagefind-ignore="all"><p>a</p><script data-hide-section>${SCHEDULE_SCRIPT}</script></div>`,
    );
  });

  it("keeps a timed link card out of a directory", () => {
    const card = (id: string, extra = {}) =>
      ({ id, type: "link_card", order: 0, visible: true, data: {}, ...extra }) as unknown as PageBlock;
    const kinds = (blocks: PageBlock[]) =>
      groupLinkCardDirectories(blocks.map((block) => ({ block, html: "" }))).map((group) =>
        group.kind === "block" ? "card" : group.groups.length,
      );
    expect(kinds([card("a"), card("b"), card("c", { hideAfter: END }), card("d"), card("e")])).toEqual([2, "card", 2]);
    expect(kinds([card("a"), card("b")])).toEqual([2]);
  });

  it("marks every kind of section on a service page", () => {
    const service = (extra: Record<string, unknown>) =>
      projectCmsServicePage({
        frame: launchFallbackPages.watch!,
        title: "Watch",
        description: "Summary",
        assets: {},
        blocks: placed(
          {
            id: "cta",
            type: "cta_row",
            order: 0,
            visible: true,
            data: { ctas: [{ label: "Go", href: "/live/" }] },
            ...extra,
          } as unknown as PageBlock,
          text("copy", extra),
          divider("line"),
          text("note", extra),
        ),
      });
    const html = (page: ReturnType<typeof service>) =>
      renderServiceBody(page)
        .map((run) => ("html" in run ? run.html : ""))
        .join("");
    expect(html(service({}))).not.toMatch(/hide-after|<script/);
    expect(html(service({ hideAfter: END })).match(/data-hide-after="/g)).toHaveLength(2);
    expect(service({ hideAfter: END }).actionsHideAfter).toBe(END);
    expect(renderServiceBody(service({ hideAfter: END })).filter((run) => "html" in run && run.timed)).toHaveLength(2);
  });
});

describe("the script in the page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });
  function open(now: number, hideAfter = END) {
    vi.setSystemTime(now);
    document.body.innerHTML = `<main><p id="before"></p><div id="notice" data-hide-after="${hideAfter}" data-schedule-pending><p>Tonight</p><script type="text/plain" data-hide-section></script></div></main>`;
    const listeners: Record<string, () => void> = {};
    const shim = {
      currentScript: document.querySelector("script"),
      addEventListener: (name: string, listener: () => void) => (listeners[name] = listener),
    };
    new Function("document", "window", "addEventListener", SCHEDULE_SCRIPT)(
      shim,
      {},
      (name: string, listener: () => void) => (listeners[name] = listener),
    );
    return { notice: () => document.getElementById("notice"), listeners };
  }

  it("shows the section before the time and removes it at the time in an open tab", () => {
    const { notice } = open(end - 60_000);
    expect(notice()?.hasAttribute("data-schedule-pending")).toBe(false);
    expect(document.querySelector("script")).toBeNull();
    vi.advanceTimersByTime(59_999);
    expect(notice()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(notice()).toBeNull();
    expect(document.getElementById("before")).not.toBeNull();
  });

  it("removes a passed section at once", () => {
    expect(open(end).notice()).toBeNull();
  });

  it("waits for a time further away than one browser timer", () => {
    const far = 60 * 86_400_000;
    const { notice } = open(end - far);
    vi.advanceTimersByTime(far - 1);
    expect(notice()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(notice()).toBeNull();
  });

  it("checks the time again when a sleeping tab comes back", () => {
    const { notice, listeners } = open(end - 60_000);
    vi.setSystemTime(end + 5);
    listeners.visibilitychange();
    expect(notice()).toBeNull();
  });
});
