// The build setting of the static site, the Posts and the compiled pages. The private preview
// has its own policy and keeps the default. Scripts stay files, so the public security
// policy allows them as 'self' and needs no hash. Other small assets keep Vite's default.
export function assetsInlineLimit(file) {
  if (/\.[cm]?js$/.test(file)) return false;
}
