import { escapeHtml, parseBlocks, type NewsletterSignupBlock } from "./content-model.ts";
import { isHomeSelectionReceipt } from "./home-source-selection.ts";
import { resolveHomeNewsletter, type HomeEditorialCatalog } from "./home-source-catalog.ts";
import { homeBandBackground, type HomeBandAssets } from "./home-band-background.ts";
import { DEFAULT_PUBLIC_SITE_CHROME_SETTINGS } from "./cms-settings.ts";

/** The band's signup target: the header newsletter link setting, so one setting controls both. */
export interface HomeNewsletterSignup {
  href: string;
  opensInNewTab: boolean;
}
const DEFAULT_SIGNUP: HomeNewsletterSignup = {
  href: DEFAULT_PUBLIC_SITE_CHROME_SETTINGS.newsletterHref,
  opensInNewTab: DEFAULT_PUBLIC_SITE_CHROME_SETTINGS.newsletterOpensInNewTab,
};

/** A new tab follows the setting, as the header newsletter link does. */
function signupLink({ href, opensInNewTab }: HomeNewsletterSignup, label: string): string {
  const external = opensInNewTab && /^https?:\/\//i.test(href);
  return `<a class="btn newsletter-band__signup" href="${escapeHtml(href)}"${external ? ' rel="noopener" target="_blank"' : ""}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 6 9 7 9-7" /></svg>${escapeHtml(label)}${external ? '<span class="sr-only"> (opens in new tab)</span>' : ""}</a>`;
}

/** Today's standard band, shared by the template and empty saved Home sections. */
export function renderStandardHomeNewsletter(
  blockId?: string,
  backgroundUrl = "/brand/newsletter/abstract-blue-folds.webp",
  signup: HomeNewsletterSignup = DEFAULT_SIGNUP,
): string {
  const headingId = blockId ? `${blockId}-heading` : "newsletter-band-heading";
  return `<section class="newsletter-band"${blockId ? ' data-home-section="home-newsletter"' : ""} aria-labelledby="${escapeHtml(headingId)}">
    <img class="newsletter-band__backdrop" src="${escapeHtml(backgroundUrl)}" alt="" width="2172" height="724" loading="lazy" fetchpriority="low" decoding="async" />
    <div class="newsletter-band__inner"><div class="newsletter-band__copy"><span class="newsletter-band__eyebrow">Stay connected</span>
      <h2 id="${escapeHtml(headingId)}">Get the NJ PBS email newsletter</h2>
      <p>Station news and programming updates, delivered to your inbox.</p></div>
      ${signupLink(signup, "Sign up by email")}
    </div></section>`;
}

export function createHomeNewsletterBlock(id: string): NewsletterSignupBlock {
  return {
    id,
    type: "newsletter_signup",
    section: "home-newsletter",
    order: 0,
    visible: true,
    data: { newsletterIds: [], actionLabel: "Sign up by email" },
  };
}
export function homeNewsletterDataError(data: NewsletterSignupBlock["data"], complete: boolean): string | null {
  if (
    data.newsletterIds.length > 1 ||
    data.newsletterIds.some((id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id)) ||
    typeof data.actionLabel !== "string" ||
    data.actionLabel.length > 120 ||
    (data.heading ?? "").length > 120 ||
    (data.intro ?? "").length > 2000 ||
    /[\u0000-\u001f\u007f]/.test((data.heading ?? "") + (data.intro ?? "") + data.actionLabel) ||
    data.newsletterIds.length > 0 !== (data.selectionReceipt !== undefined) ||
    (data.selectionReceipt !== undefined && !isHomeSelectionReceipt(data.selectionReceipt)) ||
    (complete && data.newsletterIds.length > 0 && !data.actionLabel.trim())
  ) {
    return "Home Newsletter requires an empty slot or one published selection with plain-text copy and button text.";
  }
  return null;
}
/** Identical inert escaped bar for public Home and the component phone preview. */
export function renderHomeNewsletter(
  block: NewsletterSignupBlock,
  catalog: HomeEditorialCatalog | undefined,
  {
    complete = true,
    assets = {},
    signup = DEFAULT_SIGNUP,
  }: { complete?: boolean; assets?: HomeBandAssets; signup?: HomeNewsletterSignup } = {},
): string {
  if (
    !parseBlocks([block], { complete: false }).ok ||
    block.section !== "home-newsletter" ||
    homeNewsletterDataError(block.data, complete && block.visible)
  )
    throw new Error("Invalid Home Newsletter bar.");
  if (!block.visible) return "";
  const background = homeBandBackground(block.data.backgroundImageAssetId, assets);
  if (block.data.newsletterIds.length === 0) {
    return renderStandardHomeNewsletter(block.id, background, signup);
  }
  if (!block.data.actionLabel?.trim() || !catalog) return "";
  const source = resolveHomeNewsletter(block, catalog),
    card = source.cards[0];
  if (!card) return "";
  const backgroundUrl = background ?? card.image?.url ?? "/brand/newsletter/abstract-blue-folds.webp";
  const headingId = `${block.id}-heading`;
  return `<section class="newsletter-band" data-home-section="home-newsletter" aria-labelledby="${escapeHtml(headingId)}">
    <img class="newsletter-band__backdrop" src="${escapeHtml(backgroundUrl)}" alt="${escapeHtml(background ? "" : (card.image?.alt ?? ""))}" width="2172" height="724" loading="lazy" fetchpriority="low" decoding="async" />
    <div class="newsletter-band__inner"><div class="newsletter-band__copy"><span class="newsletter-band__eyebrow">Stay connected</span>
      <h2 id="${escapeHtml(headingId)}">${escapeHtml(source.heading ?? card.title)}</h2>
      ${(source.intro ?? card.summary) ? `<p>${escapeHtml(source.intro ?? card.summary ?? "")}</p>` : ""}</div>
      ${signupLink({ href: card.signupHref, opensInNewTab: true }, card.actionLabel)}
    </div></section>`;
}
