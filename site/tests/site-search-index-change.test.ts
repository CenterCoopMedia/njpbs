import { afterEach, expect, it, vi } from "vitest";

// Pagefind keeps the index that it loaded first. A publish removes the files of that index.
// The site can name the old index until a read of a file that is gone.
const site = vi.hoisted(() => ({
  entry: "first",
  files: "first",
  stays: false,
  loaded: "",
  restarts: 0,
  searches: 0,
  filterReads: 0,
}));
vi.mock("/pagefind/pagefind.js", () => ({
  destroy: async () => {
    site.restarts += 1;
    site.loaded = "";
  },
  filters: async () => {
    site.loaded ||= site.entry;
    site.filterReads += 1;
    if (site.loaded !== site.files) {
      if (!site.stays) site.entry = site.files;
      throw new Error("invalid gzip data");
    }
    return {};
  },
  search: async () => {
    site.loaded ||= site.entry;
    const name = site.loaded;
    const data = async () => ({ url: `/${name}/`, meta: { title: name }, excerpt: "Text" });
    site.searches += 1;
    if (name !== site.files) {
      if (!site.stays) site.entry = site.files;
      throw new Error("invalid gzip data");
    }
    return { results: [{ id: "en_1", data }] };
  },
}));
vi.mock("../src/lib/analytics-consent", () => ({ recordSiteSearch: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("searches in the present index when a publish replaced the one that the page loaded", async () => {
  let entryFails = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/pagefind/pagefind-entry.json" && !entryFails
        ? new Response(site.entry)
        : new Response(null, { status: 503 }),
    ),
  );
  const { mountSiteSearch } = await import("../src/lib/site-search");
  document.body.innerHTML = `<section><form><input /><fieldset data-search-filters></fieldset><p data-search-filter-status></p></form>
    <p class="search-status"></p><ol></ol><button data-search-more></button><p data-search-recovery hidden></p></section>`;
  const root = document.querySelector("section")!;
  mountSiteSearch(root);
  const finds = async (title: string) => {
    root.querySelector("input")!.value = "station";
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector(".search-status")!.textContent).toContain("1 result"));
    expect(root.querySelector("ol a")!.textContent).toBe(title);
  };
  await finds("first");
  await finds("first");
  expect(site.restarts).toBe(0);
  site.entry = site.files = "second";
  await finds("second");
  await finds("second");
  expect(site.restarts).toBe(1);
  // Without an answer about the index, the search goes on with the one that it has.
  entryFails = true;
  await finds("second");
  expect(site.restarts).toBe(1);
  entryFails = false;
  // The site still names the second index, and its files are gone.
  site.files = "third";
  site.searches = 0;
  await finds("third");
  expect(site).toMatchObject({ restarts: 2, searches: 2 });
  // A second failure ends the search. The page must not say that the word has no results.
  site.files = "fourth";
  site.stays = true;
  site.searches = 0;
  root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(root.querySelector(".search-status")!.textContent).toContain("Search could not load."));
  expect(site.searches).toBe(2);
  expect(root.querySelector<HTMLElement>("[data-search-recovery]")!.hidden).toBe(false);
  site.stays = false;
  await finds("fourth");
  // A page that opens while the site names an index whose files are gone reads its filters a second time.
  site.files = "fifth";
  site.filterReads = 0;
  const opened = root.cloneNode(true) as HTMLElement;
  opened.querySelector("input")!.value = "";
  opened.querySelector<HTMLElement>("[data-search-recovery]")!.hidden = true;
  mountSiteSearch(opened);
  await vi.waitFor(() => expect(site.filterReads).toBe(2));
  await new Promise((resolve) => setTimeout(resolve));
  expect(opened.querySelector("[data-search-filter-status]")!.textContent).toBe("");
  expect(opened.querySelector<HTMLElement>("[data-search-recovery]")!.hidden).toBe(true);
});
