// How many Functions a release of <head> over <base> updates, and which changed files cause it. Information only.
// usage: node scripts/functions-deploy-count.mjs <base> <head>
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { gitSelectionSource, plannedUpdates } from "./lib/functions-deploy-selection.mjs";

const [base, head] = process.argv
  .slice(2)
  .map((name) => execFileSync("git", ["rev-parse", `${name}^{commit}`], { encoding: "utf8" }).trim());
const plan = await plannedUpdates({ base, head, ...gitSelectionSource() });
const count = !plan
  ? "The Functions graph could not be built, so a release updates every Function"
  : plan.all
    ? `This change updates all ${plan.total} Functions (${plan.all}). See docs/cms/deploy.md, "When a change updates all Functions"`
    : `This change updates ${plan.targets.length} of ${plan.total} Functions`;
const causes = (plan?.causes ?? []).slice(0, 5).map(([file, functions]) => `${file} (${functions})`);
const line = causes.length ? `${count}: ${causes.join(", ")}` : count;
console.log(process.env.GITHUB_ACTIONS ? `::notice title=Functions updated by this change::${line}` : line);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
