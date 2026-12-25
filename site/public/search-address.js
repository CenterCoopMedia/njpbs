/* global document: readonly, location: readonly */
// The search page loads this file right after its form, before it shows the links under the form.
// An address such as /search/?q=housing then has its words in the box and the room for its results
// from the first paint, and site-search.ts starts the search when it loads.
(function () {
  var root = document.querySelector("[data-site-search]");
  var query = (new URLSearchParams(location.search).get("q") || "").trim().slice(0, 200);
  if (!root || !query) return;
  root.querySelector("form input").value = query;
  root.setAttribute("data-searching", "");
})();
