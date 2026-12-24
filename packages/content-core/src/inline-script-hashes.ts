// Hashes of the inline scripts that the site itself writes into its pages. The scripts live in
// site/src/lib/page-start-scripts.ts, site/src/lib/analytics-consent-head.ts and, for the header
// menu, site/src/layouts/PublicSiteLayout.astro. site/tests/inline-script-policy.test.ts compares
// each hash with its script and prints the new value after a change. site/public/_headers holds
// the same hashes.
export const PAGE_START_SCRIPT_HASH = "sha256-wkxTM8qI7GQhmkl2NPjStz9yEuZH2lOZWGTgoRE5xU0=";
export const READER_START_SCRIPT_HASH = "sha256-3BhNI4yT19JkMHhgXozMSueNyEavqWlRTGFvG/TZecM=";
export const HEADER_MENU_SCRIPT_HASH = "sha256-TwP35UxT8v0VuQTvU/IdzCXzfzlzUXHMS2OtJH7R5rY=";
export const ANALYTICS_DEFAULT_SCRIPT_HASH = "sha256-qDpFwvvGJJJrd2AxvYdlGxs5ESTDpDkB9/gHgz/Z8p0=";
export const MAILCHIMP_CONSENT_SCRIPT_HASH = "sha256-M3ZEmlP9XH1WETkvGCKaQgUmW8UrKjMw+pv2kZZthQY=";
export const WISEPOPS_CONSENT_SCRIPT_HASH = "sha256-GpfnIqd3/SzgaQiHnE9tKG3Rl/Ub7ysAKsMjxIelhj0=";
