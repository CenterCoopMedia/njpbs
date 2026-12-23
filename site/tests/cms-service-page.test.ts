import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import {
  pageCompositionSeed,
  pageSeedAsset,
  pageSeedAssetIds,
} from "../../packages/content-core/src/page-composition-seeds";
import type { PageBlock } from "../../packages/content-core/src/content-model";
import type { PublicPageId } from "../../packages/content-core/src/public-pages";
import { projectCmsServicePage } from "../src/lib/cms-service-page";
import { renderServiceBody, servicePageClass } from "../src/lib/cms-service-render";
import { njDecidesServiceHeading } from "../../packages/content-core/src/nj-decides-page";
import { launchFallbackPages } from "../src/data/launch-fallback";

function serviceInput(pageId: PublicPageId = "watch") {
  const seed = pageCompositionSeed(pageId);
  if (!seed) throw new Error(`${pageId} composition seed is missing`);
  const assets = Object.fromEntries(
    pageSeedAssetIds().map((assetId) => {
      const asset = pageSeedAsset(assetId);
      if (!asset) throw new Error(`Watch seed asset ${assetId} is missing`);
      return [
        assetId,
        {
          url: asset.sourceUrl,
          mimeType: asset.mimeType,
          width: asset.width,
          height: asset.height,
        },
      ];
    }),
  );
  return {
    frame: launchFallbackPages[pageId]!,
    title: String(seed.metadata.title),
    description: String(seed.metadata.description),
    blocks: seed.blocks,
    assets,
  };
}

describe("CMS service public-page projection", () => {
  it("preserves saved hero button variants independently of their position", () => {
    const input = serviceInput();
    const actions = input.blocks.find((block) => block.section === "hero-actions");
    if (actions?.type !== "cta_row") throw new Error("Missing hero actions");
    actions.data.ctas = [
      { label: "First secondary", href: "/live/", variant: "secondary" },
      { label: "Second primary", href: "/watch/", variant: "primary" },
      { label: "Default", href: "/about/" },
    ];
    expect(projectCmsServicePage(input).actions.map((action) => action.variant)).toEqual([
      "secondary",
      "primary",
      undefined,
    ]);
  });

  const kinds = (input: ReturnType<typeof serviceInput>) =>
    projectCmsServicePage(input).body.map((part) =>
      part.kind === "blocks" ? part.blocks.map((block) => block.id) : [part.kind, part.id],
    );
  const reorder = (blocks: PageBlock[]) => blocks.map((block, order) => ({ ...block, order }));
  const markup = (input: ReturnType<typeof serviceInput>) =>
    renderServiceBody(projectCmsServicePage(input))
      .map((run) => ("html" in run ? `<div class="${run.className}">${run.html}</div>` : ""))
      .join("");
  const cardsOf = (pageId: PublicPageId = "watch") => {
    const cards = projectCmsServicePage(serviceInput(pageId)).body.find((part) => part.kind === "cards");
    if (cards?.kind !== "cards") throw new Error(`The ${pageId} seed has no cards`);
    return cards.cards;
  };

  it.each([
    ["watch", ["copy", "cards", "note"]],
    ["live", ["copy", "section", "links", "note", "cards"]],
    ["kids", ["copy", "section", "links", "cards"]],
    ["about", ["copy", ...Array.from({ length: 6 }, () => "section"), "links", "note"]],
  ] as const)("keeps the present parts of the %s seed in their order", (pageId, expected) => {
    const input = serviceInput(pageId);
    const projected = projectCmsServicePage(input);
    expect(projected.page).toMatchObject({ slug: pageId, body: [] });
    expect(projected.actionsBlockId).toBe(input.blocks[0]!.id);
    expect(projected.actions.length).toBeGreaterThan(0);
    expect(kinds(input).map(([kind]) => kind)).toEqual(expected);
  });

  describe.each(["watch", "live", "kids", "about"] as const)("%s follows the saved block order", (pageId) => {
    it("moves, hides and removes parts without the old section names", () => {
      const input = serviceInput(pageId);
      const [lead, first, ...rest] = input.blocks;
      const moved = reorder([lead!, ...rest.reverse(), first!]);
      const expected = moved.slice(1).map((block) => block.id);
      const ids = (blocks: PageBlock[]) => kinds({ ...input, blocks }).map(([, id]) => id);
      expect(ids(moved)).toEqual(expected);
      expect(kinds({ ...input, blocks: moved.map((block) => ({ ...block, section: undefined })) })).toEqual(
        kinds({ ...input, blocks: moved }),
      );
      expect(ids(moved.map((block, index) => (index === 1 ? { ...block, visible: false } : block)))).toEqual(
        expected.slice(1),
      );
      expect(ids(moved.filter((block) => block.id !== first!.id))).toEqual(expected.slice(0, -1));
      const empty = projectCmsServicePage({ ...input, blocks: [] });
      expect(empty).toMatchObject({ actions: [], body: [] });
      expect(empty).not.toHaveProperty("actionsBlockId");
    });

    it("keeps an added block at its place", () => {
      const input = serviceInput(pageId);
      const divider = { id: "added", type: "divider", order: 0, visible: true, data: {} } as PageBlock;
      const blocks = reorder([...input.blocks.slice(0, 2), divider, ...input.blocks.slice(2)]);
      const runs = renderServiceBody(projectCmsServicePage({ ...input, blocks }));
      expect(runs[0]).toMatchObject({ className: "public-page__copy" });
      expect(runs[1]).toMatchObject({ kind: "blocks", blocks: [{ id: "added" }], preceding: [{ id: blocks[1]!.id }] });
      expect(runs[2]).toHaveProperty("html");
    });

    it("shows buttons as text links when they are not first", () => {
      const input = serviceInput(pageId);
      const [lead, ...rest] = input.blocks;
      const projected = projectCmsServicePage({ ...input, blocks: reorder([...rest, lead!]) });
      expect(projected.actions).toEqual([]);
      expect(projected.body.at(-1)).toMatchObject({ kind: "links", id: lead!.id });
    });
  });

  it("uses the page card look only on a page that declares destination cards", () => {
    const watch = serviceInput("watch");
    const cards = watch.blocks.find((block) => block.type === "card_grid")!;
    expect(kinds({ ...watch, blocks: [cards] })).toEqual([["cards", cards.id]]);
    expect(kinds({ ...serviceInput("about"), blocks: [cards] })).toEqual([[cards.id]]);
    expect(servicePageClass(serviceInput("about").frame)).toBe("public-page");
    expect(servicePageClass(watch.frame)).toContain("public-page--wide-cards");
    expect(markup(watch)).toContain(
      '<div class="public-page__side"><div class="public-page__cards public-page__cards--four"',
    );
  });

  it("keeps editor-authored rich-text links outside the card destination link", () => {
    const html = markup(serviceInput());
    expect(html).not.toMatch(/<a\s+class="public-page__card"/);
    expect(html).toContain("public-page__card-title-link");
    expect(html).toContain('</a></strong><div class="public-page__card-description">');
  });

  it("styles the rendered Live card links as standalone 24-pixel targets", async () => {
    const window = new Window();
    try {
      const css = readFileSync(join(process.cwd(), "src/styles/service-page.css"), "utf8");
      window.document.head.innerHTML = `<style>${css}</style>`;
      window.document.body.innerHTML = markup(serviceInput("live"));
      const links = [...window.document.querySelectorAll(".public-page__card strong a")];
      expect(links).toHaveLength(3);
      for (const link of links) {
        const style = window.getComputedStyle(link);
        expect(style.display).toBe("inline-flex");
        expect(style.getPropertyValue("min-block-size")).toBe("24px");
      }
    } finally {
      await window.happyDOM.close();
    }
  });

  it("keeps the space between the paragraphs of an introduction that staff move down", async () => {
    const window = new Window();
    try {
      const css = readFileSync(join(process.cwd(), "src/styles/service-page.css"), "utf8");
      const [lead, intro, ...rest] = serviceInput("watch").blocks;
      window.document.head.innerHTML = `<style>${css}</style>`;
      window.document.body.innerHTML = markup({ ...serviceInput("watch"), blocks: reorder([lead!, ...rest, intro!]) });
      const paragraphs = [...window.document.querySelectorAll(`[data-block-id="${intro!.id}"] p`)];
      expect(paragraphs.length).toBeGreaterThan(1);
      for (const paragraph of paragraphs.slice(1)) expect(window.getComputedStyle(paragraph).marginTop).toBe("16px");
    } finally {
      await window.happyDOM.close();
    }
  });

  it("carries the saved Watch words, buttons and cards", () => {
    const projected = projectCmsServicePage(serviceInput());
    expect(projected.page).toMatchObject({
      title: "Watch NJ PBS",
      description: "Find NJ PBS programs, PBS series, full episodes, specials, and Passport video on demand.",
    });
    expect(projected.actions).toEqual([
      { label: "Open PBS video portal", href: "https://watch.njpbs.org/", external: true, variant: "primary" },
      { label: "Watch live", href: "/live/", external: false, variant: "secondary" },
    ]);
    const cards = cardsOf();
    expect(cards).toHaveLength(4);
    expect(cards[0]).toMatchObject({
      label: "Watch",
      title: "Programs on demand",
      href: "https://watch.njpbs.org/",
      image: {
        url: "https://njpbs.org/brand/spotlight/watch.jpg",
        mimeType: "image/jpeg",
        width: 640,
        height: 360,
      },
      imageAssetId: "launch-watch",
    });
    expect(cards[0]?.bodyHtml).toContain("Open the PBS-hosted video portal");
    const html = markup(serviceInput());
    expect(html).toContain("Use Watch for NJ PBS video you can play on demand");
    expect(html).toContain("PBS handles the player, app, account sign-in, and video availability.");
  });

  it("routes Watch card art through the shared responsive descriptor renderer", () => {
    const route = readFileSync(join(process.cwd(), "src/pages/[...slug].astro"), "utf8");
    const input = serviceInput();
    input.assets["launch-watch"] = {
      ...input.assets["launch-watch"]!,
      srcset: "https://njpbs.org/small.jpg 320w, https://njpbs.org/large.jpg 640w",
    } as (typeof input.assets)[string];
    const html = markup(input);
    expect(route).toContain("resolveCmsResponsiveAssets");
    expect(route).toContain('responsiveImageKey(card.imageAssetId, "grid")');
    expect(html).toContain('srcset="https://njpbs.org/small.jpg 320w, https://njpbs.org/large.jpg 640w"');
    expect(html).toContain('loading="lazy"');
  });
});

describe("NJ Decides legacy service heading", () => {
  it("preserves all saved hero actions outside the band's two-link limit", () => {
    const input = serviceInput("watch");
    const actions = input.blocks.find((block) => block.section === "hero-actions")!;
    const projected = projectCmsServicePage({
      ...input,
      blocks: [
        {
          ...actions,
          type: "cta_row",
          data: {
            ctas: [1, 2, 3].map((number) => ({
              label: `Saved action ${number}`,
              href: `/saved-${number}/`,
              variant: "primary" as const,
            })),
          },
        },
      ],
    });
    const heading = njDecidesServiceHeading(projected);
    expect(heading.description).toBe(projected.summary);
    expect(heading.actionsHtml.match(/<a /g)).toHaveLength(3);
    expect(heading.actionsHtml.indexOf("Saved action 1")).toBeLessThan(heading.actionsHtml.indexOf("Saved action 3"));
    expect(renderServiceBody(projected)).toEqual([]);
  });
  it("keeps Live introduction and actions together below the player exactly once", () => {
    const service = projectCmsServicePage(serviceInput("live"));
    expect(njDecidesServiceHeading(service)).toEqual({ description: "", actionsHtml: "" });
    const [first] = renderServiceBody(service);
    if (!first || !("html" in first)) throw new Error("Live has no introduction");
    expect(first.html.split(service.summary)).toHaveLength(2);
    expect(first.html.indexOf(service.summary)).toBeLessThan(first.html.indexOf(service.actions[0]!.label));
  });
});
