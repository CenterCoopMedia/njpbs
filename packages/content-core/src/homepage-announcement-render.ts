import {
  DEFAULT_STANDARD_HOMEPAGE_BANNER_COLORS,
  validateStandardHomepageBannerPresentation,
  type StandardHomepageBannerColors,
} from "./cms-settings";
import type { HomepageBannerArtwork } from "./homepage-banner-artwork";
import { escapeHtml, safeHref } from "./safe-href";

interface AnnouncementLink {
  label: string;
  href: string;
}

export interface HomepageAnnouncementOptions {
  message: string;
  link?: AnnouncementLink;
  secondLink?: AnnouncementLink;
  colors?: Partial<StandardHomepageBannerColors>;
  artwork?: HomepageBannerArtwork;
}

function renderLink(link?: AnnouncementLink): string {
  const href = safeHref(link?.href);
  if (!href || !link?.label.trim()) return "";
  const external = /^https?:\/\//i.test(href);
  return `<a class="announcement__link" href="${escapeHtml(href)}"${external ? ' rel="noopener" target="_blank"' : ""}>${escapeHtml(link.label)}<span class="announcement__arrow" aria-hidden="true" data-pagefind-ignore>→</span>${external ? '<span class="sr-only"> (opens in new tab)</span>' : ""}</a>`;
}

export function renderHomepageAnnouncement({
  message,
  link,
  secondLink,
  colors,
  artwork,
}: HomepageAnnouncementOptions): string {
  const primary = renderLink(link);
  const secondary = primary ? renderLink(secondLink) : "";
  let style = "";
  if (
    colors &&
    (colors.backgroundColor || colors.textColor || colors.linkColor) &&
    !validateStandardHomepageBannerPresentation(colors)
  ) {
    const defaults = DEFAULT_STANDARD_HOMEPAGE_BANNER_COLORS;
    const background = colors.backgroundColor?.toLowerCase() ?? defaults.backgroundColor;
    const text = colors.textColor?.toLowerCase() ?? defaults.textColor;
    const link = colors.linkColor?.toLowerCase() ?? defaults.linkColor;
    if (background !== defaults.backgroundColor || text !== defaults.textColor || link !== defaults.linkColor) {
      const properties = `--announcement-background:${background};--announcement-text:${text};--announcement-link:${link}`;
      style = ` style="${escapeHtml(properties)}"`;
    }
  }
  // The attributes carry the shown size, so the banner keeps its height while the image loads.
  const scale = artwork ? Math.min(1, 160 / artwork.width, 56 / artwork.height) : 1;
  const shown = (pixels: number) => Math.max(1, Math.round(pixels * scale));
  const image = artwork
    ? `<img class="announcement__artwork" src="${escapeHtml(artwork.url)}" alt="${escapeHtml(artwork.alt)}" width="${shown(artwork.width)}" height="${shown(artwork.height)}">`
    : "";
  return `<aside class="announcement" aria-label="Homepage announcement"${style}>
    <div class="announcement__inner${secondary ? " announcement__inner--two-links" : ""}${artwork ? " announcement__inner--artwork" : ""}">
      ${image}<p class="announcement__message"><span class="announcement__eyebrow">Announcement</span> <span class="announcement__heading">${escapeHtml(message)}</span></p>
      ${primary ? `<div class="announcement__links">${primary}${secondary}</div>` : ""}
    </div>
  </aside>`;
}
