export const POSTS_PER_PAGE = 40;

export interface PostIndexView {
  filter?: { filter: "category" | "tag" | "by"; value: string };
  page: number;
}

/** The part of the Post list that an address names, such as `?category=News&page=2`. The first filter counts, as in the
 * script of the page. Without a filter, page 2 has its own address, `/posts/page/2/`. */
export function postIndexView(params: URLSearchParams): PostIndexView {
  const filter = (["category", "tag", "by"] as const).find((key) => params.has(key));
  const value = filter ? params.get(filter)!.trim() : "";
  if (!filter || !value) return { page: 1 };
  const page = params.get("page") ?? "";
  return { filter: { filter, value }, page: /^[1-9]\d{0,3}$/.test(page) ? Number(page) : 1 };
}
