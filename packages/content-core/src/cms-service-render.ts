import { escapeHtml, safeHref } from "./content-model";
import { ctaVariantClass, renderResolvedImage } from "./content-render";
import { hideAfterAttributesHtml, hideAfterScriptHtml } from "./section-hide";
import type { LaunchFallbackPage, LaunchLink } from "./launch-fallback";
import type {
  CmsServiceAction,
  CmsServiceBodyPart,
  CmsServiceCard,
  CmsServicePageProjection,
} from "./cms-service-page";

const externalNotice = '<span class="sr-only"> (opens in new tab)</span>';

function link(action: LaunchLink, className?: string): string {
  const href = safeHref(action.href);
  if (href === null) return escapeHtml(action.label);
  const external = action.external === true && /^https?:\/\//i.test(href);
  return `<a href="${escapeHtml(href)}"${className ? ` class="${className}"` : ""}${external ? ' rel="noopener" target="_blank"' : ""}>${escapeHtml(action.label)}${external ? externalNotice : ""}</a>`;
}

interface PartOwner {
  id?: string;
  hideAfter?: string;
}

function ownerAttributes(owner: PartOwner): string {
  return `${owner.id ? ` data-block-id="${escapeHtml(owner.id)}"` : ""}${hideAfterAttributesHtml(owner)}`;
}

export function renderServiceActions(service: CmsServicePageProjection, below = false): string {
  if (service.actions.length === 0) return "";
  const owner = { id: service.actionsBlockId, hideAfter: service.actionsHideAfter };
  return `<div class="public-page__actions${below ? " public-page__actions--below" : ""}"${ownerAttributes(owner)}>${service.actions.map((action) => link(action, `btn ${ctaVariantClass(action.variant)}`)).join("")}${hideAfterScriptHtml(owner)}</div>`;
}

export function renderServiceIntroduction(service: CmsServicePageProjection, below = false): string {
  return `<p${below ? ' class="public-page__summary"' : ""}>${escapeHtml(service.summary)}</p>${renderServiceActions(service, below)}`;
}

function renderServiceSection(owner: PartOwner, html: string): string {
  return `<section class="public-page__section public-page__cms-section"${ownerAttributes(owner)}>${html}${hideAfterScriptHtml(owner)}</section>`;
}

function renderServiceLinks(owner: PartOwner, actions: readonly CmsServiceAction[]): string {
  return `<p class="public-page__section-links"${ownerAttributes(owner)}>${actions.map((action) => link(action)).join("")}${hideAfterScriptHtml(owner)}</p>`;
}

function renderServiceCards(cards: readonly CmsServiceCard[]): string {
  return cards
    .map((card) => {
      const image = card.image
        ? `<span class="public-page__card-media" aria-hidden="true">${renderResolvedImage(card.imageAssetId ?? "", "", card.image, { className: "public-page__card-image" })}</span>`
        : "";
      const label = card.label ? `<span class="public-page__card-label">${escapeHtml(card.label)}</span>` : "";
      const title = card.href
        ? link({ label: card.title, href: card.href, external: card.external }, "public-page__card-title-link")
        : escapeHtml(card.title);
      const body = card.bodyHtml ? `<div class="public-page__card-description">${card.bodyHtml}</div>` : "";
      return `<article class="public-page__card public-page__card--static">${image}${label}<strong>${title}</strong>${body}</article>`;
    })
    .join("");
}

type BlockRun = Extract<CmsServiceBodyPart, { kind: "blocks" }>;
type FramedPart = Exclude<CmsServiceBodyPart, BlockRun>;
interface FramedRun {
  className: "public-page__copy" | "public-page__side";
  html: string;
  /** Holds a section with a hide time, so the frame can go when it is empty. */
  timed?: true;
}

function renderFramedPart(part: FramedPart): string {
  if (part.kind === "section") return renderServiceSection(part, part.html);
  if (part.kind === "links") return renderServiceLinks(part, part.actions);
  if (part.kind === "cards") {
    const className = `public-page__cards${part.cards.length === 4 ? " public-page__cards--four" : ""}`;
    return `<div class="${className}"${ownerAttributes(part)}>${renderServiceCards(part.cards)}${hideAfterScriptHtml(part)}</div>`;
  }
  const className = part.kind === "copy" ? "public-page__cms-copy" : "public-page__note public-page__cms-note";
  return `<div class="${className}"${ownerAttributes(part)}>${part.html}${hideAfterScriptHtml(part)}</div>`;
}

/** Join neighboring text and neighboring cards; other blocks stay in place for the shared renderer. */
export function renderServiceBody(service: CmsServicePageProjection): Array<FramedRun | BlockRun> {
  const runs: Array<FramedRun | BlockRun> = [];
  // The player is the first thing on Live, so its introduction and buttons come below it.
  if (service.page.slug === "live")
    runs.push({ className: "public-page__copy", html: renderServiceIntroduction(service, true) });
  for (const part of service.body) {
    if (part.kind === "blocks") {
      runs.push(part);
      continue;
    }
    const className = part.kind === "cards" ? "public-page__side" : "public-page__copy";
    const last = runs.at(-1);
    if (last && "html" in last && last.className === className) last.html += renderFramedPart(part);
    else runs.push({ className, html: renderFramedPart(part) });
    const run = runs.at(-1);
    if (part.hideAfter !== undefined && run && "html" in run) run.timed = true;
  }
  return runs;
}

export function servicePageClass(page: LaunchFallbackPage): string {
  return [
    "public-page",
    page.slug === "live" ? "public-page--with-player" : "",
    page.destinationCards ? "public-page--wide-cards" : "",
  ]
    .filter(Boolean)
    .join(" ");
}
