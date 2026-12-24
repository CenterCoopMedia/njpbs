// The build setting of every Astro configuration. Scripts stay files, so the security
// policy allows them as 'self' and needs no hash. Other small assets keep Vite's default.
export function assetsInlineLimit(file) {
  if (/\.[cm]?js$/.test(file)) return false;
}
