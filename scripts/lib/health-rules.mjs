// The lint rules whose old findings stay legal. .github/scripts/report-code-health.mjs compares a change with its
// base and refuses a new finding, also behind a disable comment. It matches findings by file, rule and message, so
// each message must quote the code it is about: a new finding then never takes the place of a removed one.
import { historyComment } from "./history-comments.mjs";
import { rawTimer } from "./raw-timers.mjs";

const rules = { "raw-timer": rawTimer, "history-comment": historyComment };

export const HEALTH_RULES = Object.keys(rules).map((name) => `njpbs/${name}`);

export const healthRules = {
  files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,astro}"],
  ignores: ["**/{test,tests,tests-e2e,render-tests,browser-tests,e2e,fixtures,__tests__}/**", "**/*.{test,spec}.*"],
  plugins: { njpbs: { rules } },
  rules: Object.fromEntries(HEALTH_RULES.map((rule) => [rule, "error"])),
};
