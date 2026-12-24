export interface PageLinks {
  /** The page on screen, from 1. */
  page: number;
  pages: number;
  /** The address of a page, ready for HTML: `&` is `&amp;`. */
  href: (page: number) => string;
  previous: string;
  next: string;
}

/** The first page, the last page and the pages next to this one. */
export function shownPages(page: number, pages: number): number[] {
  return [...new Set([1, page - 1, page, page + 1, pages])]
    .filter((value) => value >= 1 && value <= pages)
    .sort((a, b) => a - b);
}

/** Links to the pages of a long list, or nothing for a list of one page. Styles: `.page-links` in public-site.css. */
export function pageLinksHtml({ page, pages, href, previous, next }: PageLinks): string {
  if (pages <= 1) return "";
  const step = (to: number, rel: string, label: string) =>
    to < 1 || to > pages ? "" : `<a class="page-links__step" rel="${rel}" href="${href(to)}">${label}</a>`;
  const numbers = shownPages(page, pages).map((value, index, all) => {
    const gap = index && value - all[index - 1] > 1 ? '<li class="page-links__gap" aria-hidden="true">…</li>' : "";
    const label = value.toLocaleString("en-US");
    const link =
      value === page
        ? `<a aria-current="page" href="${href(value)}"><span class="sr-only">Page </span>${label}</a>`
        : `<a href="${href(value)}"><span class="sr-only">Page </span>${label}</a>`;
    return `${gap}<li>${link}</li>`;
  });
  return `<nav class="page-links" aria-label="Pages">${step(page - 1, "prev", previous)}<ol>${numbers.join("")}</ol>${step(page + 1, "next", next)}</nav>`;
}
