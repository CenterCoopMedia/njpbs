import { visibleLayoutBlocks } from "./content-layout";
import { renderRichText, safeHref, type CtaRowData, type PageBlock } from "./content-model";
import type { ResolvedRenderAsset } from "./content-render";
import { type LaunchFallbackPage, type LaunchLink } from "./launch-fallback";

export interface CmsServiceCard {
  label?: string;
  title: string;
  bodyHtml?: string;
  href?: string;
  external: boolean;
  imageAssetId?: string;
  image?: ResolvedRenderAsset;
}

export interface CmsServiceAction extends LaunchLink {
  variant?: CtaRowData["ctas"][number]["variant"];
}

/** One part of a page that follows the saved block order. Other blocks use the shared block renderer. */
export type CmsServiceBodyPart =
  | { kind: "copy" | "section" | "note"; id: string; hideAfter?: string; html: string }
  | { kind: "links"; id: string; hideAfter?: string; actions: CmsServiceAction[] }
  | { kind: "cards"; id: string; hideAfter?: string; cards: CmsServiceCard[] }
  | { kind: "blocks"; blocks: PageBlock[]; preceding: PageBlock[] };

export interface CmsServicePageProjection {
  page: LaunchFallbackPage;
  summary: string;
  /** The buttons at the top of the page: the first visible block, when it is a row of buttons. */
  actions: CmsServiceAction[];
  actionsBlockId?: string;
  actionsHideAfter?: string;
  body: CmsServiceBodyPart[];
}

interface CmsServicePageInput {
  frame: LaunchFallbackPage;
  title: string;
  description: string;
  blocks: PageBlock[];
  assets: Record<string, ResolvedRenderAsset>;
}

function externalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function actionLinks(block: Extract<PageBlock, { type: "cta_row" }> | undefined): CmsServiceAction[] {
  return (block?.data.ctas ?? []).flatMap((action) => {
    const href = safeHref(action.href);
    return href === null
      ? []
      : [
          {
            label: action.label,
            href,
            external: externalHref(href),
            ...(action.variant ? { variant: action.variant } : {}),
          },
        ];
  });
}

function serviceCards(
  block: Extract<PageBlock, { type: "card_grid" }>,
  assets: CmsServicePageInput["assets"],
): CmsServiceCard[] {
  return block.data.cards.map((card) => {
    const href = safeHref(card.href);
    const image = card.imageAssetId ? assets[card.imageAssetId] : undefined;
    return {
      ...(card.label ? { label: card.label } : {}),
      title: card.title,
      ...(card.body ? { bodyHtml: renderRichText(card.body) } : {}),
      ...(href !== null ? { href } : {}),
      external: href !== null && externalHref(href),
      ...(image && card.imageAssetId ? { imageAssetId: card.imageAssetId, image } : {}),
    };
  });
}

const sectionTextOptions = { externalLinksNewTab: true, standaloneLinkClass: "public-page__section-links" };

/** The type and the position of a block select its look, so staff can move every block. */
function serviceBodyParts(blocks: PageBlock[], { frame, assets }: CmsServicePageInput): CmsServiceBodyPart[] {
  const parts: CmsServiceBodyPart[] = [];
  for (const [index, block] of blocks.entries()) {
    const owner = { id: block.id, ...(block.hideAfter === undefined ? {} : { hideAfter: block.hideAfter }) };
    if (block.type === "prose" && !block.layout) {
      if (block.data.content.content[0]?.type === "heading") {
        parts.push({ kind: "section", ...owner, html: renderRichText(block.data.content, sectionTextOptions) });
      } else {
        parts.push({
          kind: parts.length === 0 ? "copy" : "note",
          ...owner,
          html: renderRichText(block.data.content),
        });
      }
    } else if (block.type === "cta_row" && !block.layout) {
      parts.push({ kind: "links", ...owner, actions: actionLinks(block) });
    } else if (block.type === "card_grid" && !block.layout && frame.destinationCards) {
      parts.push({ kind: "cards", ...owner, cards: serviceCards(block, assets) });
    } else {
      const last = parts.at(-1);
      if (last?.kind === "blocks") last.blocks.push(block);
      else parts.push({ kind: "blocks", blocks: [block], preceding: blocks.slice(0, index) });
    }
  }
  return parts;
}

export function projectCmsServicePage(input: CmsServicePageInput): CmsServicePageProjection {
  const blocks = visibleLayoutBlocks(input.blocks);
  const lead = blocks[0]?.type === "cta_row" ? blocks[0] : undefined;
  const actions = actionLinks(lead);
  return {
    page: {
      ...input.frame,
      title: input.title,
      description: input.description,
      body: [],
      // LaunchFallbackPage retains its required fallback CTA type, while the
      // component receives the exact zero-or-more saved action list separately.
      primaryAction: actions[0] ?? input.frame.primaryAction,
      secondaryAction: actions[1],
    },
    summary: input.description,
    actions,
    ...(lead ? { actionsBlockId: lead.id } : {}),
    ...(lead?.hideAfter ? { actionsHideAfter: lead.hideAfter } : {}),
    body: serviceBodyParts(lead ? blocks.slice(1) : blocks, input),
  };
}
