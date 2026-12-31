// The lint rules whose old findings stay legal. eslint-suppressions.json records how many each file still has, and
// .github/scripts/report-code-health.mjs refuses a new one, a disable comment and a number that is too high.
import { historyComment } from "./history-comments.mjs";
import { rawTimer } from "./raw-timers.mjs";

const rules = { "raw-timer": rawTimer, "history-comment": historyComment };

export const COUNTED_RULES = Object.keys(rules).map((name) => `njpbs/${name}`);

export const countedRules = {
  files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,astro}"],
  ignores: ["**/{test,tests,tests-e2e,render-tests,browser-tests,e2e,fixtures,__tests__}/**", "**/*.{test,spec}.*"],
  plugins: { njpbs: { rules } },
  rules: Object.fromEntries(COUNTED_RULES.map((rule) => [rule, "error"])),
};
