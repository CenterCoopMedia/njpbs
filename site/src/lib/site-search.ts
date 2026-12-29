import { contentLink } from "../../../packages/content-core/src/content-link.ts";
import { pagefindExcerpt, plainExcerpt } from "./search-excerpt";
import { createPageMeaningSearch } from "./meaning-search";
import { recordSiteSearch } from "./analytics-consent";
import { formatEditorialDate } from "./editorial-date-format";
import { readConnection, shouldLoadHeavyEnhancement } from "./network-preference";
import { SPOTLIGHT_ARCHIVE_LABEL } from "./spotlight-archive";
// Pagefind's browser bundle is emitted after Astro builds, not imported by Vite.
interface SearchResult {
  url: string;
  excerpt: string;
  content?: string;
  meta: {
    title?: string;
    /** The Worker sends this in place of a page that is no longer public. */
    withdrawn?: string;
    contentLinkUrl?: string;
    contentLinkNewTab?: string;
    archive?: string;
    archiveDate?: string;
  };
}
interface SearchIndex {
  /** Forgets the index. The next call loads the present one. */
  destroy(): Promise<void>;
  filters(): Promise<Record<string, Record<string, number>>>;
  search(
    term: string | null,
    options?: { filters: Record<string, string> },
  ): Promise<{ results: { id: string; data(): Promise<SearchResult> }[] }>;
}

let indexPromise: Promise<SearchIndex> | undefined;
function loadIndex(): Promise<SearchIndex> {
  const bundlePath = "/pagefind/pagefind.js";
  return (indexPromise ??= import(/* @vite-ignore */ bundlePath).catch((error) => {
    indexPromise = undefined;
    throw error;
  }));
}

let indexEntry: string | undefined;
/** Counts the starts of Pagefind, so two searches that fail together start it again only once. */
let indexStarts = 0;
/**
 * A publish replaces the search index and removes the files of the one before. Pagefind reads the entry
 * file only once, so a page that stays open starts Pagefind again when the entry file changed. A search
 * that failed names the start that it used: Pagefind keeps a failed file, so only a new start reads it again.
 */
async function loadPresentIndex(failedStart?: number): Promise<SearchIndex> {
  const entry = await fetch("/pagefind/pagefind-entry.json", { signal: AbortSignal.timeout(ENTRY_LIMIT_MS) })
    .then((response) => (response.ok ? response.text() : undefined))
    .catch(() => undefined);
  if ((entry && entry !== indexEntry) || failedStart === indexStarts) {
    indexEntry = entry ?? indexEntry;
    indexStarts += 1;
    // The next search waits for this too, so none starts in the index that goes away.
    const loaded = indexPromise;
    indexPromise = loaded
      ?.then(async (index) => {
        await index.destroy();
        return index;
      })
      .catch((error) => {
        indexPromise = undefined;
        throw error;
      });
  }
  return loadIndex();
}

const SEARCH_LIMIT_MS = 10_000;
/** The search goes on with the index that it has when the entry file is late. */
const ENTRY_LIMIT_MS = 2_000;
/** Result files stop here, so the page can still show the files that are ready. */
const RESULT_FILES_LIMIT_MS = 8_000;

async function usePresentIndex<T>(use: (index: SearchIndex) => Promise<T>): Promise<T> {
  let start: number | undefined;
  const run = async () => {
    const index = await loadPresentIndex(start);
    start = indexStarts;
    return use(index);
  };
  // The site can name the old index for some seconds after its files are gone. The failed read of an old
  // file ends that, so the second try gets the present index. A new start for one reader also stops the
  // read of another, so the filters need the second try too.
  return run().catch(run);
}

async function loadResults(term: string, limit: number, filters: Record<string, string>, spanish: boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Search results timed out")), RESULT_FILES_LIMIT_MS);
  });
  expired.catch(() => {});
  try {
    const search = await usePresentIndex((index) =>
      Object.keys(filters).length ? index.search(term || null, { filters }) : index.search(term),
    );
    const matches = spanish ? search.results.filter((result) => result.id.startsWith("es_")) : search.results;
    const results: SearchResult[] = [];
    let next = 0;
    let withdrawn = 0;
    let failure: unknown;
    // A withdrawn page and a result file that fails leave a gap, which the next matches fill.
    // Each batch is larger, so a long run of withdrawn pages needs few rounds.
    for (let size = limit; results.length < limit && next < matches.length; size *= 2) {
      const batch = matches.slice(next, next + size);
      next += batch.length;
      const loads = await Promise.allSettled(batch.map((result) => Promise.race([result.data(), expired])));
      const loaded = loads.flatMap((load) => (load.status === "fulfilled" ? [load.value] : []));
      const shown = loaded.filter((result) => !result.meta.withdrawn);
      results.push(...shown);
      withdrawn += loaded.length - shown.length;
      failure ??= loads.find((load) => load.status === "rejected")?.reason;
      // Nothing in this batch loaded, so more requests would probably fail too.
      if (!loaded.length) break;
    }
    if (failure && !results.length) throw failure;
    return {
      results: results.slice(0, limit),
      total: matches.length - withdrawn,
      partial: Boolean(failure),
      remaining: results.length > limit || next < matches.length,
    };
  } finally {
    clearTimeout(timer);
  }
}

function resultItem(result: SearchResult): HTMLLIElement {
  const url = new URL(result.url, location.origin);
  if (url.origin !== location.origin) throw new Error("Unexpected search result origin");
  const item = document.createElement("li");
  if (url.pathname.startsWith("/es/posts/")) item.lang = "es";
  const heading = document.createElement("h2");
  const link = document.createElement("a");
  const destination = contentLink(
    result.meta.contentLinkUrl
      ? {
          contentLinkMode: "custom",
          contentLinkUrl: result.meta.contentLinkUrl,
          contentLinkNewTab: result.meta.contentLinkNewTab !== "false",
        }
      : {},
    url.pathname + url.hash,
  );
  link.href = destination.href;
  if (destination.newTab) {
    link.target = destination.target!;
    link.rel = destination.rel!;
  }
  link.textContent = result.meta.title || url.pathname;
  if (destination.newTab) {
    const notice = document.createElement("span");
    notice.className = "sr-only";
    notice.textContent = " (opens in new tab)";
    link.append(notice);
  }
  heading.append(link);
  const excerpt = document.createElement("p");
  excerpt.append(pagefindExcerpt(result.excerpt, result.content, result.meta.title));
  item.append(heading);
  // A special has the same title as its program, so the result says which of the two it is.
  const program = /^\/watch\/programs\/[^/]+\/([^/]+\/)?$/.exec(url.pathname);
  if (program) {
    const label = document.createElement("small");
    label.textContent = program[1] ? "Video" : "Program";
    item.append(label);
  }
  if (result.meta.archive === SPOTLIGHT_ARCHIVE_LABEL) {
    const label = document.createElement("small");
    label.textContent = SPOTLIGHT_ARCHIVE_LABEL;
    const date = formatEditorialDate(result.meta.archiveDate);
    if (date && result.meta.archiveDate) {
      const time = document.createElement("time");
      time.dateTime = result.meta.archiveDate;
      time.textContent = date;
      label.append(" · ", time);
    }
    item.append(label);
  }
  item.append(excerpt);
  if (destination.external) {
    const domain = document.createElement("small");
    domain.textContent = new URL(destination.href).hostname;
    item.append(domain);
  }
  return item;
}

export function mountSiteSearch(root: HTMLElement): void {
  const archive = root.hasAttribute("data-archive-search");
  const archiveLink = root.querySelector<HTMLElement>("[data-archive-link]");
  // Only the development Worker sets this address (#1395).
  const spotlightSearch = root.dataset.spotlightSearch;
  const spanish = root.lang === "es";
  const form = root.querySelector<HTMLFormElement>("form")!;
  const input = form.querySelector<HTMLInputElement>("input")!;
  const status = root.querySelector<HTMLElement>(".search-status")!;
  const list = root.querySelector<HTMLOListElement>("ol")!;
  const more = root.querySelector<HTMLButtonElement>("[data-search-more]")!;
  const recovery = root.querySelector<HTMLElement>("[data-search-recovery]")!;
  const filterGroup = form.querySelector<HTMLElement>("[data-search-filters]");
  const filterSelects = [...form.querySelectorAll<HTMLSelectElement>("[data-search-filter]")];
  const filterStatus = form.querySelector<HTMLElement>("[data-search-filter-status]");
  let filtersUnavailable = false;
  function selectedFilters(): Record<string, string> {
    return Object.fromEntries(
      filterSelects.filter((select) => select.value).map((select) => [select.dataset.searchFilter!, select.value]),
    );
  }
  const pageSize = 10;
  let revision = 0;
  let keywordPendingRevision: number | null = null;
  let debounce: ReturnType<typeof setTimeout>;
  let composing = false;
  let meaning: ReturnType<typeof createPageMeaningSearch> | undefined;
  /** The model and its engine are about 38 MB, so they wait for the first search words, and a slow or data-saving
   * connection keeps the keyword search only. */
  function startMeaning() {
    if (meaning || archive || spanish || !shouldLoadHeavyEnhancement(readConnection())) return;
    meaning = createPageMeaningSearch(
      "public",
      // The search status gives the number of results again when this search adds some.
      () => {},
      () => {
        // The passages alone add nothing here. A reader who asked for more results keeps them.
        if (
          meaning?.ready &&
          input.value.trim() &&
          !Object.keys(selectedFilters()).length &&
          keywordPendingRevision !== revision
        )
          void search(Math.max(pageSize, list.children.length));
      },
    );
  }
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) meaning?.dispose();
  });

  let spotlightGroup: HTMLElement | undefined;
  /** The first stories from the NJ Spotlight archive, in their own group. Without an answer there is no group. */
  async function showSpotlight(term: string, request: number) {
    const address = `${spotlightSearch}?${new URLSearchParams({ q: term })}`;
    const response = await fetch(address, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return;
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const stories = [...page.querySelectorAll(".search-results > li")].slice(0, 3);
    if (request !== revision || !stories.length) return;
    const group = document.createElement("section");
    const heading = document.createElement("h2");
    heading.textContent = "More from NJ Spotlight News";
    // A copy of the empty list keeps the design of the results.
    const items = list.cloneNode(false) as HTMLElement;
    items.ariaLabel = "NJ Spotlight News stories";
    items.append(...stories);
    const all = document.createElement("a");
    all.href = address;
    all.textContent = "See all results from NJ Spotlight News";
    group.append(heading, items, all);
    spotlightGroup?.remove();
    more.after(group);
    spotlightGroup = group;
  }

  async function search(limit = pageSize, record = false) {
    clearTimeout(debounce);
    const request = ++revision;
    const term = input.value.trim();
    const filters = selectedFilters();
    if (archive) filters.archive = SPOTLIGHT_ARCHIVE_LABEL;
    const filtered = Object.keys(filters).length > 0;
    if (!term && !filtered) return;
    if (!filtered) startMeaning();
    const previousCount = list.children.length;
    const loadingMore = limit > pageSize;
    more.disabled = true;
    recovery.hidden = !filtersUnavailable;
    status.textContent = spanish
      ? loadingMore
        ? "Cargando más resultados…"
        : "Buscando…"
      : loadingMore
        ? "Loading more results…"
        : "Searching…";
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Pagefind can leave a request pending after a failed index/worker fetch.
      // Bound the wait; a reload starts a fresh worker and clears its failed cache.
      let keywordUnavailable = false;
      let movedFocus = false;
      let partial = false;
      let remaining = false;
      function render(results: SearchResult[], total: number) {
        const focused =
          document.activeElement instanceof HTMLAnchorElement && list.contains(document.activeElement)
            ? document.activeElement.href
            : null;
        const items = results.map(resultItem);
        list.replaceChildren(...items);
        if (focused)
          items
            .map((item) => item.querySelector("a"))
            .find((link) => link?.href === focused)
            ?.focus();
        more.hidden = !remaining || results.length >= total;
        more.disabled = false;
        const queryLabel = term
          ? `for “${term}”`
          : archive && Object.keys(filters).length === 1
            ? "in the archive"
            : "for the selected filters";
        const emptyHint = filtered
          ? archive
            ? "Try a different search term or filter."
            : "Change or clear the program filters."
          : "Try fewer words or a different spelling.";
        status.textContent = spanish
          ? total
            ? `${total} resultados para “${term}”. Se muestran ${results.length}.`
            : `No hay resultados para “${term}”. Prueba con otras palabras.`
          : total
            ? `${total} ${total === 1 ? "result" : "results"} ${queryLabel}. Showing ${results.length}.`
            : `No results ${queryLabel}. ${emptyHint}`;
        if (keywordUnavailable) status.textContent += " Keyword search is unavailable.";
        if (partial)
          status.textContent += spanish
            ? " Algunos resultados no se pudieron cargar."
            : " Some results could not load.";
        if (loadingMore && !movedFocus) {
          items[previousCount]?.querySelector("a")?.focus();
          movedFocus = true;
        }
      }

      keywordPendingRevision = request;
      const keyword = await Promise.race([
        loadResults(term, limit, filters, spanish),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Search timed out")), SEARCH_LIMIT_MS);
        }),
      ]).catch((error) => {
        if (filtered || !meaning?.ready) throw error;
        keywordUnavailable = true;
        return { results: [] as SearchResult[], total: 0, partial: false, remaining: false };
      });
      if (keywordPendingRevision === request) keywordPendingRevision = null;
      clearTimeout(timeout);
      if (request !== revision) return;
      partial = keyword.partial;
      remaining = keyword.remaining;
      if (record && !keywordUnavailable && !filtered) recordSiteSearch(term, keyword.total);
      // Successful keyword results must not wait for local model inference.
      render(keyword.results, keyword.total);
      if (spotlightSearch && !filtered && !loadingMore) void showSpotlight(term, request).catch(() => {});
      let results = keyword.results;
      let total = keyword.total;
      if (meaning?.ready && !filtered) {
        const matches = await meaning.search(term).catch(() => []);
        if (request !== revision) return;
        const merged = new Map<string, { result: SearchResult; score: number }>();
        keyword.results.forEach((result, index) => merged.set(result.url, { result, score: 1 / (60 + index + 1) }));
        matches.forEach((passage, index) => {
          const existing = merged.get(passage.url);
          if (existing) {
            existing.score += 1 / (60 + index + 1);
            return;
          }
          const excerpt = document.createElement("span");
          excerpt.textContent = plainExcerpt(passage.text, 280);
          merged.set(passage.url, {
            result: {
              url: passage.url,
              excerpt: excerpt.innerHTML,
              meta: {
                title: passage.title,
                ...(passage.contentLinkUrl
                  ? {
                      contentLinkUrl: passage.contentLinkUrl,
                      contentLinkNewTab: String(passage.contentLinkNewTab !== false),
                    }
                  : {}),
              },
            },
            score: 1 / (60 + index + 1),
          });
        });
        results = [...merged.values()]
          .sort((a, b) => b.score - a.score)
          .map((hit) => hit.result)
          .slice(0, limit);
        total = Math.max(keyword.total, merged.size);
        remaining ||= merged.size > limit;
        render(results, total);
      }
    } catch {
      if (request !== revision) return;
      status.textContent = spanish
        ? "No se pudo cargar la búsqueda. Comprueba tu conexión e inténtalo de nuevo."
        : "Search could not load. Your connection or the search service may be unavailable.";
      recovery.hidden = false;
      more.hidden = true;
    } finally {
      if (keywordPendingRevision === request) keywordPendingRevision = null;
      clearTimeout(timeout);
      if (request === revision) more.disabled = false;
    }
  }

  function updateQuery(immediate = false, record = false) {
    clearTimeout(debounce);
    // Invalidate on input, before the debounce or any asynchronous work finishes.
    revision += 1;
    list.replaceChildren();
    spotlightGroup?.remove();
    more.hidden = true;
    recovery.hidden = !filtersUnavailable;
    const filtered = Object.keys(selectedFilters()).length > 0;
    const shouldSearch = archive || Boolean(input.value.trim()) || filtered;
    // Reserve room for results in the same reader action that starts the search,
    // so the browse links move with that action and not when results arrive.
    root.toggleAttribute("data-searching", shouldSearch);
    status.textContent = spanish
      ? shouldSearch
        ? "Buscando…"
        : "Escribe una palabra o frase para buscar."
      : shouldSearch
        ? "Searching…"
        : "Enter a word or phrase to search.";
    if (!shouldSearch || composing) return;
    if (immediate) void search(pageSize, record);
    else debounce = setTimeout(() => void search(), 200);
  }

  input.addEventListener("input", () => updateQuery());
  filterSelects.forEach((select) => select.addEventListener("change", () => updateQuery(true)));
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    updateQuery();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    updateQuery(true, true);
  });
  form.addEventListener("reset", (event) => {
    event.preventDefault();
    input.value = "";
    filterSelects.forEach((select) => {
      select.value = "";
    });
    updateQuery();
    input.focus();
  });
  more.addEventListener("click", () => void search(list.children.length + pageSize));
  // The form is visible before this script runs; this marks its controls as wired.
  root.dataset.searchReady = "";
  if (filterGroup) {
    void usePresentIndex((index) => index.filters())
      .then((filters) => {
        if (archiveLink) archiveLink.hidden = !spotlightSearch && !filters.archive?.[SPOTLIGHT_ARCHIVE_LABEL];
        for (const select of filterSelects) {
          const filter = select.dataset.searchFilter!;
          const restored =
            select.value ||
            (filter === "archive-topic" && revision === 0
              ? (new URLSearchParams(location.search).get("topic") ?? "")
              : "");
          const values = Object.keys(filters[filter] ?? {}).sort((a, b) =>
            filter === "archive-year" ? b.localeCompare(a) : a.localeCompare(b),
          );
          values.forEach((value) => {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value;
            select.append(option);
          });
          select.disabled = values.length === 0;
          select.value = values.includes(restored) ? restored : "";
        }
        filterGroup.hidden = filterSelects.every((select) => select.disabled);
      })
      .catch(() => {
        filtersUnavailable = true;
        if (filterStatus)
          filterStatus.textContent = `${archive ? "Archive" : "Program"} filters could not load. Reload search to try again.`;
        recovery.hidden = false;
      })
      .finally(() => {
        if (archive && revision === 0) updateQuery();
      });
  }
  // The address (public/search-address.js) or browser form restoration (back/forward) can supply a query.
  if (!archive || !filterGroup) updateQuery(true);
}
