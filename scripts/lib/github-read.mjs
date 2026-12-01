// Read-only GitHub REST calls for the scripts that read CI and release history.

/** A get(path) that returns the parsed body of https://api.github.com/<path>. */
export function githubGet(token) {
  return async (path) => {
    const reply = await fetch(`https://api.github.com/${path}`, {
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    if (!reply.ok) {
      const error = new Error(`GitHub HTTP ${reply.status} for ${path.split("?")[0]}`);
      error.status = reply.status;
      throw error;
    }
    return reply.json();
  };
}

// GitHub lists newest first; with since, paging stops at the first older item.
export async function list(get, path, key, since) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const body = await get(`${path}${sep}per_page=100&page=${page}`);
    const items = key ? body?.[key] ?? [] : body ?? [];
    all.push(...items);
    if (items.length < 100 || (since && items.at(-1).created_at < since)) return since ? all.filter((i) => i.created_at >= since) : all;
  }
  throw new Error(`more than 1000 items at ${path}; pass a later --since`);
}
