import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  keyword: vi.fn(),
  filters: vi.fn(),
  meaning: vi.fn(),
  analytics: vi.fn(),
  ready: true,
  onReady: () => {},
  started: vi.fn(),
}));
vi.mock("/pagefind/pagefind.js", () => ({ search: mocks.keyword, filters: mocks.filters }));
vi.mock("../src/lib/analytics-consent", () => ({
  recordSiteSearch: mocks.analytics,
}));
vi.mock("../src/lib/meaning-search", () => ({
  createPageMeaningSearch: (_scope: string, _onStatus: (message: string) => void, onReady: () => void) => {
    mocks.onReady = onReady;
    mocks.started();
    return {
      get ready() {
        return mocks.ready;
      },
      search: mocks.meaning,
      dispose: vi.fn(),
    };
  },
}));
import { mountSiteSearch } from "../src/lib/site-search";
import { SPOTLIGHT_ARCHIVE_LABEL } from "../src/lib/spotlight-archive";
const addressScript = readFileSync("public/search-address.js", "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
function mount(spotlightSearch?: string) {
  document.body.innerHTML =
    '<section data-site-search><form><input /><fieldset data-search-filters><select data-search-filter="show" disabled><option value="">All programs</option></select><select data-search-filter="genre" disabled><option value="">All genres</option></select></fieldset><p data-search-filter-status></p></form><p class="search-status"></p><ol></ol><button data-search-more></button><p data-search-recovery hidden></p></section>';
  const root = document.querySelector("section")!;
  if (spotlightSearch) root.dataset.spotlightSearch = spotlightSearch;
  // The page runs this file before the search script.
  new Function(addressScript)();
  mountSiteSearch(root);
  return {
    root,
    input: root.querySelector("input")!,
    form: root.querySelector("form")!,
    program: root.querySelector<HTMLSelectElement>('[data-search-filter="show"]')!,
    genre: root.querySelector<HTMLSelectElement>('[data-search-filter="genre"]')!,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.ready = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 503 })),
  );
  mocks.filters.mockResolvedValue({
    show: { "News: NJ, today": 1, "Arts NJ": 1 },
    genre: { News: 1, Arts: 1 },
  });
  mocks.keyword.mockImplementation(async (term) => ({
    results: [
      {
        data: async () => ({
          url: "/keyword/",
          meta: { title: `Keyword ${term}` },
          excerpt: "Exact result",
        }),
      },
    ],
  }));
});
afterEach(() => {
  document.body.innerHTML = "";
});
describe("NJ Spotlight stories in the site search", () => {
  const search = async (address?: string, answer = new Response(null, { status: 503 })) => {
    const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(async () => answer);
    // Each search also asks if the search index changed. Only the archive counts here.
    vi.stubGlobal("fetch", async (url: string, options?: RequestInit) =>
      url.startsWith("/pagefind/") ? new Response(null, { status: 503 }) : fetch(url, options),
    );
    mocks.meaning.mockResolvedValue([]);
    const { root, input, form } = mount(address);
    input.value = "river & sea";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    return { root, input, fetch };
  };
  afterEach(() => vi.unstubAllGlobals());
  const page = '<ol class="search-results"><li>One</li><li>Two</li><li>Three</li><li>Four</li></ol>';

  it("shows the first three in their own group, and takes them away with the next search", async () => {
    const { root, input, fetch } = await search("/search/spotlight-archive/", new Response(page));
    expect(fetch).toHaveBeenCalledWith("/search/spotlight-archive/?q=river+%26+sea", expect.anything());
    const group = root.querySelector("button + section")!;
    expect(group.querySelector("h2")!.textContent).toBe("More from NJ Spotlight News");
    expect([...group.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["One", "Two", "Three"]);
    expect(group.querySelector("a")!.getAttribute("href")).toBe("/search/spotlight-archive/?q=river+%26+sea");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector("section")).toBeNull();
  });

  it("has no group when the archive does not answer, and never asks on a site without that search", async () => {
    const failed = await search("/search/spotlight-archive/");
    expect(failed.root.querySelector("section")).toBeNull();
    expect(failed.root.querySelector("ol")!.textContent).toContain("Keyword river & sea");
    const without = await search();
    expect(without.fetch).not.toHaveBeenCalled();
  });
});
describe("the large files of the search by meaning", () => {
  const connect = (connection?: { saveData?: boolean; effectiveType?: string }) =>
    Object.defineProperty(navigator, "connection", { configurable: true, value: connection });
  afterEach(() => connect());

  it("load with the first search words, once, and not when the page opens or a filter is set", async () => {
    mocks.meaning.mockResolvedValue([]);
    const { input, form, program } = mount();
    await settle();
    program.value = "Arts NJ";
    program.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(mocks.started).not.toHaveBeenCalled();
    program.value = "";
    for (const term of ["budget", "schools"]) {
      input.value = term;
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      await settle();
    }
    expect(mocks.started).toHaveBeenCalledOnce();
  });

  it("keep the results and the focus of a reader who asked for more before the model was ready", async () => {
    mocks.ready = false;
    mocks.meaning.mockResolvedValue([]);
    mocks.keyword.mockResolvedValue({
      results: Array.from({ length: 25 }, (_, id) => ({
        data: async () => ({ url: `/story-${id}/`, excerpt: "Result", meta: { title: `Story ${id}` } }),
      })),
    });
    const { root, input, form } = mount();
    input.value = "budget";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    root.querySelector<HTMLButtonElement>("[data-search-more]")!.click();
    await settle();
    expect(document.activeElement!.textContent).toBe("Story 10");
    const searches = mocks.keyword.mock.calls.length;
    mocks.onReady();
    await settle();
    expect(mocks.keyword).toHaveBeenCalledTimes(searches);
    mocks.ready = true;
    mocks.onReady();
    await settle();
    expect(mocks.meaning).toHaveBeenCalledWith("budget");
    expect(root.querySelectorAll("ol li")).toHaveLength(20);
    expect(document.activeElement!.textContent).toBe("Story 10");
  });

  it.each([{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "3g" }])(
    "never load with %j, and the keyword search still answers",
    async (connection) => {
      connect(connection);
      const { root, input, form } = mount();
      input.value = "budget";
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      await settle();
      expect(root.querySelector("ol")!.textContent).toContain("Keyword budget");
      expect(mocks.started).not.toHaveBeenCalled();
    },
  );
});

describe("a search address", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("fills the box and shows the results of the words in the address", async () => {
    mocks.ready = false;
    window.history.replaceState(null, "", "/search/?q=+housing+%26+rent");
    const { root, input } = mount();
    expect(root.hasAttribute("data-searching")).toBe(true);
    await settle();
    expect(input.value).toBe("housing & rent");
    expect(root.querySelector("ol")!.textContent).toContain("Keyword housing & rent");
    // The reader did not submit this search.
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("waits for the reader when the address has no words", async () => {
    window.history.replaceState(null, "", "/search/?q=+");
    const { root } = mount();
    await settle();
    expect(root.hasAttribute("data-searching")).toBe(false);
    expect(mocks.keyword).not.toHaveBeenCalled();
  });
});
describe("progressive public search", () => {
  const match = (id: number, state: "shown" | "withdrawn" | "failed" = "shown") => ({
    data: async () => {
      if (state === "failed") throw new Error("Result file unavailable");
      return state === "withdrawn"
        ? { url: "/", content: "", excerpt: "", meta: { withdrawn: "true" } }
        : { url: `/story-${id}/`, excerpt: "Result", meta: { title: `Story ${id}` } };
    },
  });
  const links = (root: Element) => [...root.querySelectorAll("ol a")].map((link) => link.textContent);

  it("leaves withdrawn results out and fills the page with the next matches", async () => {
    mocks.ready = false;
    const results = Array.from({ length: 13 }, (_, id) => match(id, id < 2 ? "withdrawn" : "shown"));
    mocks.keyword.mockResolvedValue({ results });
    const { root, input, form } = mount();
    input.value = "budget";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(links(root)).toEqual(Array.from({ length: 10 }, (_, id) => `Story ${id + 2}`));
    expect(root.querySelector(".search-status")!.textContent).toBe("11 results for “budget”. Showing 10.");
    root.querySelector<HTMLButtonElement>("[data-search-more]")!.click();
    await settle();
    expect(links(root)).toHaveLength(11);
    expect(root.querySelector<HTMLElement>("[data-search-more]")!.hidden).toBe(true);
  });

  it("shows the other results when one result file fails", async () => {
    mocks.ready = false;
    mocks.keyword.mockResolvedValue({ results: [match(0), match(1, "failed"), match(2)] });
    const { root, input, form } = mount();
    input.value = "budget";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(links(root)).toEqual(["Story 0", "Story 2"]);
    expect(root.querySelector(".search-status")!.textContent).toBe(
      "3 results for “budget”. Showing 2. Some results could not load.",
    );
    // Every match was read, so another request cannot add a result.
    expect(root.querySelector<HTMLElement>("[data-search-more]")!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>("[data-search-recovery]")!.hidden).toBe(true);
  });

  it("does not report an empty search when the only public result file fails", async () => {
    mocks.ready = false;
    mocks.keyword.mockResolvedValue({ results: [match(0, "withdrawn"), match(1, "failed")] });
    const { root, input, form } = mount();
    input.value = "budget";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(root.querySelector(".search-status")!.textContent).toContain("Search could not load");
  });

  it("says that search could not load when every result file fails", async () => {
    mocks.ready = false;
    const results = Array.from({ length: 40 }, (_, id) => match(id, "failed"));
    const reads = results.map((result) => vi.spyOn(result, "data"));
    mocks.keyword.mockResolvedValue({ results });
    const { root, input, form } = mount();
    input.value = "budget";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(root.querySelector(".search-status")!.textContent).toContain("Search could not load");
    expect(reads.filter((read) => read.mock.calls.length > 0)).toHaveLength(10);
  });

  it("finds the public matches behind a long run of withdrawn ones in few rounds", async () => {
    mocks.ready = false;
    let rounds = 0;
    let open = 0;
    const results = Array.from({ length: 110 }, (_, id) => {
      const { data } = match(id, id < 100 ? "withdrawn" : "shown");
      return {
        data: async () => {
          if (!open++) rounds++;
          await Promise.resolve();
          open--;
          return data();
        },
      };
    });
    mocks.keyword.mockResolvedValue({ results });
    const { root, input, form } = mount();
    input.value = "budget";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(links(root)).toEqual(Array.from({ length: 10 }, (_, id) => `Story ${id + 100}`));
    expect(root.querySelector(".search-status")!.textContent).toBe("10 results for “budget”. Showing 10.");
    expect(rounds).toBe(4);
  });

  it("shows the ready results before the search limit when one result file never answers", async () => {
    vi.useFakeTimers();
    try {
      mocks.ready = false;
      const silent = { data: () => new Promise<never>(() => {}) };
      mocks.keyword.mockResolvedValue({ results: [match(0), silent, match(2)] });
      const { root, input, form } = mount();
      input.value = "budget";
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(links(root)).toEqual(["Story 0", "Story 2"]);
      expect(root.querySelector(".search-status")!.textContent).toContain("Some results could not load.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says whether a result is a program or one of its videos", async () => {
    mocks.ready = false;
    const urls = ["/watch/programs/", "/watch/programs/liberty/", "/watch/programs/liberty/liberty-a1/"];
    mocks.keyword.mockResolvedValue({
      results: urls.map((url) => ({ data: async () => ({ url, meta: { title: "Liberty" }, excerpt: "A film." }) })),
    });
    const { root, input, form } = mount();
    input.value = "liberty";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    const labels = [...root.querySelectorAll("li")].map((item) => item.querySelector("small")?.textContent);
    expect(labels).toEqual([undefined, "Program", "Video"]);
  });
  it("shows keyword results without waiting for meaning inference and rejects stale completion", async () => {
    let resolve!: (value: unknown[]) => void;
    mocks.meaning.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { root, input, form } = mount();
    input.value = "first";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(root.querySelector("ol")?.textContent).toContain("Keyword first");
    expect(mocks.meaning).toHaveBeenCalledWith("first");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    resolve([
      {
        id: "old",
        url: "/old/",
        title: "Old semantic result",
        text: "Outdated",
      },
    ]);
    await settle();
    expect(root.querySelector("ol")?.textContent).toBe("");
  });
  it("keeps meaning fallback when keyword lookup fails", async () => {
    mocks.keyword.mockRejectedValue(new Error("unavailable"));
    mocks.meaning.mockResolvedValue([
      {
        id: "semantic",
        url: "/related/",
        title: "Related result",
        text: "Related text",
      },
    ]);
    const { root, input, form } = mount();
    input.value = "topic";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(root.querySelector("ol")?.textContent).toContain("Related result");
    expect(root.querySelector(".search-status")?.textContent).toContain("Keyword search is unavailable");
  });
  it("records a submitted zero-result keyword query once, but not live typing", async () => {
    mocks.keyword.mockResolvedValue({ results: [] });
    mocks.meaning.mockResolvedValue([]);
    const { input, form } = mount();
    input.value = "missing topic";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 230));
    expect(mocks.analytics).not.toHaveBeenCalled();

    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mocks.analytics).toHaveBeenCalledOnce();
    expect(mocks.analytics).toHaveBeenCalledWith("missing topic", 0);
  });
  it("does not record a stale keyword lookup", async () => {
    let resolve!: (value: { results: unknown[] }) => void;
    mocks.keyword.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { input, form } = mount();
    input.value = "first";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    input.value = "second";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    resolve({ results: [] });
    await settle();
    expect(mocks.analytics).not.toHaveBeenCalled();
    // Cancel this case's pending typeahead before the next case starts.
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  it("records the keyword count before the meaning model becomes ready", async () => {
    mocks.keyword.mockResolvedValue({ results: [] });
    mocks.ready = false;
    const { input, form } = mount();
    input.value = "topic";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mocks.analytics).toHaveBeenCalledOnce();
    expect(mocks.analytics).toHaveBeenCalledWith("topic", 0);
  });
  it("keeps a submitted event when the meaning model becomes ready during Pagefind", async () => {
    let resolve!: (value: { results: unknown[] }) => void;
    mocks.keyword.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    mocks.ready = false;
    mocks.meaning.mockResolvedValue([]);
    const { input, form } = mount();
    input.value = "topic";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    mocks.ready = true;
    mocks.onReady();
    expect(mocks.keyword).toHaveBeenCalledOnce();
    resolve({ results: [] });
    await settle();
    expect(mocks.analytics).toHaveBeenCalledOnce();
    expect(mocks.analytics).toHaveBeenCalledWith("topic", 0);
  });
  it("does not call a failed keyword search a zero-result query", async () => {
    mocks.keyword.mockRejectedValue(new Error("index unavailable"));
    mocks.meaning.mockResolvedValue([]);
    const { input, form } = mount();
    input.value = "topic";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("browses programs without search words and combines program and genre filters", async () => {
    mocks.keyword.mockImplementation(async (_term, options) => ({
      results:
        options?.filters?.show === "News: NJ, today" && options?.filters?.genre !== "Arts"
          ? [
              {
                data: async () => ({
                  url: "/programs/news/",
                  meta: { title: "News: NJ, today" },
                  excerpt: "Local reporting",
                }),
              },
            ]
          : [],
    }));
    mocks.meaning.mockResolvedValue([{ url: "/unrelated/", title: "Unrelated", text: "Outside filter" }]);
    const { root, program, genre } = mount();
    await settle();
    expect(program.disabled).toBe(false);
    expect([...program.options].map((option) => option.value)).toEqual(["", "Arts NJ", "News: NJ, today"]);
    program.value = "News: NJ, today";
    program.dispatchEvent(new Event("change"));
    await settle();
    expect(root.querySelector("ol")?.textContent).toContain("News: NJ, today");
    expect(mocks.keyword).toHaveBeenLastCalledWith(null, { filters: { show: "News: NJ, today" } });
    genre.value = "Arts";
    genre.dispatchEvent(new Event("change"));
    await settle();
    expect(root.querySelector("ol")?.textContent).toBe("");
    expect(root.querySelector(".search-status")?.textContent).toContain("No results for the selected filters");
  });

  it("rejects late meaning matches after a facet change and resets both filters", async () => {
    let resolveMeaning!: (value: unknown[]) => void;
    mocks.meaning.mockImplementation(
      () =>
        new Promise((done) => {
          resolveMeaning = done;
        }),
    );
    const { root, input, form, program, genre } = mount();
    await settle();
    expect(root.hasAttribute("data-searching")).toBe(false);
    input.value = "news";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(root.hasAttribute("data-searching")).toBe(true);
    await settle();
    program.value = "News: NJ, today";
    genre.value = "News";
    program.dispatchEvent(new Event("change"));
    await settle();
    resolveMeaning([{ url: "/outside/#section", title: "Outside the program", text: "Unrelated meaning hit" }]);
    await settle();
    expect(root.querySelector("ol")?.textContent).toContain("Keyword news");
    expect(root.querySelector("ol")?.textContent).not.toContain("Outside the program");
    form.dispatchEvent(new Event("reset", { cancelable: true }));
    expect([input.value, program.value, genre.value]).toEqual(["", "", ""]);
    expect(root.hasAttribute("data-searching")).toBe(false);
    expect(root.querySelector("ol")?.textContent).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("shows a filtered keyword failure without admitting unfiltered meaning results", async () => {
    mocks.keyword.mockRejectedValue(new Error("index unavailable"));
    mocks.meaning.mockResolvedValue([{ url: "/outside/", title: "Outside", text: "Unrelated" }]);
    const { root, program } = mount();
    await settle();
    program.value = "News: NJ, today";
    program.dispatchEvent(new Event("change"));
    await settle();
    expect(root.querySelector("ol")?.textContent).toBe("");
    expect(root.querySelector(".search-status")?.textContent).toContain("Search could not load");
    expect(root.querySelector<HTMLElement>("[data-search-recovery]")!.hidden).toBe(false);
  });

  it("does not record filtered submissions as unfiltered keyword gaps", async () => {
    mocks.keyword.mockResolvedValue({ results: [] });
    const { input, form, program } = mount();
    await settle();
    program.value = "Arts NJ";
    input.value = "weather";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("keeps archive browsing, search and keyboard pagination within the filtered corpus", async () => {
    mocks.filters.mockResolvedValue({
      archive: { [SPOTLIGHT_ARCHIVE_LABEL]: 11 },
      "archive-topic": { Transit: 11 },
      "archive-year": { 2012: 11 },
    });
    mocks.keyword.mockResolvedValue({
      results: Array.from({ length: 11 }, (_item, index) => ({
        data: async () => ({
          url: `/posts/archive-fixture-${index + 1}/`,
          excerpt: "Archive reporting",
          meta: { title: `Archive fixture ${index + 1}`, archive: SPOTLIGHT_ARCHIVE_LABEL, archiveDate: "2012-02-29" },
        }),
      })),
    });
    document.body.innerHTML = `
      <section data-archive-search><form><input><fieldset data-search-filters>
      <select data-search-filter="archive-topic" disabled><option value="">All topics</option></select>
      <select data-search-filter="archive-year" disabled><option value="">All years</option></select>
      </fieldset><p data-search-filter-status></p></form><p class="search-status"></p><ol></ol>
      <button data-search-more></button><p data-search-recovery hidden></p></section>`;
    const root = document.querySelector("section")!;
    mountSiteSearch(root);
    await vi.waitFor(() => expect(root.querySelectorAll("ol li")).toHaveLength(10));
    expect(mocks.keyword).toHaveBeenCalledWith(null, { filters: { archive: SPOTLIGHT_ARCHIVE_LABEL } });
    const [topic, year] = root.querySelectorAll("select");
    topic.value = "Transit";
    year.value = "2012";
    root.querySelector("input")!.value = "rail";
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector("ol time")?.getAttribute("datetime")).toBe("2012-02-29"));
    expect(mocks.keyword).toHaveBeenLastCalledWith("rail", {
      filters: { archive: SPOTLIGHT_ARCHIVE_LABEL, "archive-topic": "Transit", "archive-year": "2012" },
    });
    root.querySelector<HTMLButtonElement>("[data-search-more]")!.click();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Archive fixture 11"));
    expect(root.querySelectorAll("ol li")).toHaveLength(11);
    expect(mocks.meaning).not.toHaveBeenCalled();
  });

  it("keeps keyword search available when filter options fail to load", async () => {
    mocks.filters.mockRejectedValue(new Error("filters unavailable"));
    mocks.meaning.mockResolvedValue([]);
    const { root, input, form } = mount();
    await settle();
    expect(root.querySelector("[data-search-filter-status]")?.textContent).toContain("Program filters could not load");
    input.value = "support";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(root.querySelector("ol")?.textContent).toContain("Keyword support");
    expect(root.querySelector<HTMLElement>("[data-search-recovery]")!.hidden).toBe(false);
  });
});
