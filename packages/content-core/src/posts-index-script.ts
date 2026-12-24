// A static Posts page learns its archive view from the URL. Keep that view
// out of the first paint until parsing finishes and its final rows are in place.
// The Worker sends one page of a filter, with its own count of all matching Posts.
// The unfiltered page paints immediately. Tag archives omit underwriting.
export const POSTS_INDEX_SCRIPT = `(function () {
  const root = document.currentScript.parentElement;
  const params = new URLSearchParams(location.search);
  const filter = ['category', 'tag', 'by'].find(key => params.has(key));
  const value = filter ? params.get(filter).trim() : '';
  if (filter !== 'tag' || !value) root.setAttribute('data-underwriting-shown', '');
  const sections = root.dataset.archiveLayout;
  if (!value || !sections) return;
  root.setAttribute('data-post-index-filter', '');
  root.setAttribute('aria-busy', 'true');
  document.addEventListener('readystatechange', function applyFilter() {
    if (document.readyState === 'loading') return;
    document.removeEventListener('readystatechange', applyFilter);
    try {
      const list = root.querySelector('[data-post-index-sections]');
      if (filter === 'tag') root.querySelectorAll('[data-post-index-underwriting]').forEach(node => node.remove());
      if (filter !== 'by' && list) {
        const archive = JSON.parse(sections);
        root.dataset.archiveColumns = String(archive.columns);
        const rendered = new Map([...list.querySelectorAll('[data-post-index-section]')].map(section => [section.dataset.postIndexSection, section]));
        for (const section of rendered.values()) section.hidden = true;
        for (const name of archive.sections) {
          const section = rendered.get(name);
          if (!section) continue;
          section.hidden = false;
          list.append(section);
        }
      }
      const attribute = { category: 'postCategories', tag: 'postTags', by: 'postCredits' }[filter];
      const expected = value.toLocaleLowerCase('en-US');
      let visible = 0;
      root.querySelectorAll('[data-post-index-item]').forEach(item => {
        const values = JSON.parse(item.dataset[attribute] || '[]');
        const matches = values.some(candidate => candidate.toLocaleLowerCase('en-US').trim() === expected);
        item.hidden = !matches;
        if (matches) visible += 1;
      });
      root.querySelector('[data-post-index-title]').textContent =
        filter === 'category' ? value : filter === 'tag' ? 'Posts tagged “' + value + '”' : 'Posts by ' + value;
      const count = root.querySelector('[data-post-index-count]');
      if (count && !root.hasAttribute('data-post-index-counted')) count.textContent = visible + (visible === 1 ? ' Post' : ' Posts');
      root.querySelector('[data-post-index-clear]').hidden = false;
      root.querySelector('[data-post-index-intro]').hidden = true;
      const empty = root.querySelector('[data-post-index-empty]');
      if (empty) empty.hidden = visible !== 0;
    } finally {
      root.removeAttribute('aria-busy');
    }
  });
})();`;

export const POSTS_INDEX_SCRIPT_HASH = "sha256-45dKX8V+UmoWa6jEMQHn6ssQ4aOcRd+KdjKTw/HSnY4=";
