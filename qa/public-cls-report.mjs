import { appendFile, readFile } from "node:fs/promises";
import { phases, scenarios, viewports } from "./public-cls-scenarios.mjs";

const results = JSON.parse(await readFile(process.argv[2], "utf8"));
const rows = ["## Public layout shift", "",
  "| Route | Width | Load | First scroll | Main click | Baseline | Result |",
  "| --- | ---: | ---: | ---: | ---: | ---: | --- |"];
let failed = false;

for (const { name: path, baseline } of scenarios) {
  for (const [index, { width }] of viewports.entries()) {
    const matches = results.filter(result => result.path === path && result.width === width);
    const scores = phases.map(phase => matches[0]?.scores?.[phase]);
    const complete = matches.length === 1 && scores.every(score => Number.isFinite(score) && score >= 0);
    const displayed = complete ? scores.map(score => score.toFixed(4)) : ["—", "—", "—"];
    const status = !complete ? "Missing or invalid result" : scores.some(score => score > baseline[index]) ? "Regression" : "Pass";
    if (status !== "Pass") failed = true;
    rows.push(`| \`${path}\` | ${width} | ${displayed.join(" | ")} | ${baseline[index].toFixed(4)} | ${status} |`);
  }
}
if (results.length !== scenarios.length * viewports.length) failed = true;
const summary = `${rows.join("\n")}\n`;
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
process.stdout.write(summary);
if (failed) process.exitCode = 1;
