// Marks the Posts page for underwriting before its slots parse, so the first
// paint already holds their space (PostIndex.astro shows the slots only under
// the mark). A view of one tag gets no mark: a booking's excluded tags stay out
// of public markup, so that view carries no underwriting. The category filter
// takes precedence over the tag filter, as in the page's filter script. Both
// policies allow the script by hash, so it keeps running after enforcement.
export const POSTS_UNDERWRITING_SCRIPT = `(function () {
  var params = new URLSearchParams(location.search);
  if (params.has('category') || !(params.get('tag') || '').trim()) {
    document.currentScript.parentElement.setAttribute('data-underwriting-shown', '');
  }
})();`;

export const POSTS_UNDERWRITING_SCRIPT_HASH = "sha256-OWboyhnYadEQ1O9n4FyhAZ6qV/LUObFJV9qZRDXyyW8=";
