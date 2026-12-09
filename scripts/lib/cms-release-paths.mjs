// The paths whose last change names the commit of the preview renderer and of its pin in the preview Functions.
// deploy-cms.mjs labels each deploy with it; check-release-drift.mjs compares the live renderer with it.
const contract = [
  "scripts/functions-contract-sources.json",
  "scripts/lib/functions-contracts.mjs",
  "scripts/compile-functions-contracts.mjs",
  "packages",
  "package.json",
  "package-lock.json",
];
export const functionsPaths = ["functions"];
export const rendererPaths = [
  "preview-renderer",
  "site",
  "functions",
  "config/development-inputs.json",
  "scripts/render-development-config.mjs",
  "scripts/prepare-preview-renderer.mjs",
  ...contract,
];
