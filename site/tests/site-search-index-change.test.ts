import { afterEach, expect, it, vi } from "vitest";

// Pagefind keeps the index that it loaded first. A publish removes the files of that index.
const site = vi.hoisted(() => ({ entry: "first", loaded: "", restarts: 0 }));
vi.mock("/pagefind/pagefind.js", () => ({
  destroy: async () => {
    site.restarts += 1;
    site.loaded = "";
  },
  filters: async () => {
    site.loaded ||= site.entry;
    return {};
  },
  search: async () => {
    site.loaded ||= site.entry;
    const name = site.loaded;
    const data = async () => ({ url: `/${name}/`, meta: { title: name }, excerpt: "Text" });
    // With an old index, Pagefind reports no error and finds nothing.
    return { results: name === site.entry ? [{ id: "en_1", data }] : [] };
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
    <p class="search-status"></p><p data-meaning-status></p><ol></ol><button data-search-more></button><p data-search-recovery hidden></p></section>`;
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
  site.entry = "second";
  await finds("second");
  await finds("second");
  expect(site.restarts).toBe(1);
  // Without an answer about the index, the search goes on with the one that it has.
  entryFails = true;
  await finds("second");
  expect(site.restarts).toBe(1);
});
