#!/usr/bin/env node
// Lists the CI jobs that failed and then passed when the same run was rerun,
// read only from GitHub (#371).
//
//   node scripts/ci-flakes.mjs --repo CenterCoopMedia/njpbs --since 2026-11-24 [--until 2026-12-01] [--workflow ci.yml] [--json]
//
// Auth: GH_TOKEN or GITHUB_TOKEN. A public repository also reads without one,
// at GitHub's lower anonymous rate limit.
//
// The record. Every attempt of a run tests the same commit, so a job that
// failed in one attempt and passed in a later one failed for a reason the code
// did not cause. There is one record per run, job and failed attempt:
// - workflow, job, commit (the run's head SHA), event, run (the run ID)
// - failedAttempt, and passedAttempt: the first later attempt the job passed
// - failedJob: the failed job's ID, to open its log
// - step: the name of the step that failed, or null
// - kind: why it failed, from the failed step:
//   - runner: no step of the job failed, or GitHub's own "Set up job" or
//     "Complete job" step did. The runner failed, not the job's commands.
//   - dependency: the step checks out, sets up, caches, installs or downloads.
//   - test: any other step.
// - alsoFailed: the other jobs that failed in the same attempt. An aggregate
//   gate such as `ci` fails in its own step when another job failed; this names
//   that job. GitHub does not say which jobs a job needs, so the script does
//   not guess.
// A job that failed and never passed later in the run has no record: nothing
// shows that it was not the code.
//
// Retention: the script stores nothing. It reads the run and job history that
// GitHub keeps, so a record lasts as long as GitHub keeps its run. The log
// behind failedJob expires under the repository's log retention (90 days by
// default).
//
// Request volume: one request per 100 runs in the window and one per attempt
// of each run with more than one attempt. GitHub returns at most 1000 runs for
// one window, about one week of CI, so read longer periods one window at a
// time. Nov. 24 to Dec. 1, 2026: 919 runs, 4 rerun, 18 requests.
//
// No schedule: run it when you need the record. It writes nothing.

import { githubGet, list } from "./lib/github-read.mjs";

const FAILED = new Set(["failure", "timed_out"]);
const RUNNER_STEPS = new Set(["Set up job", "Complete job"]);
const DEPENDENCY_STEP = /\b(?:checkout|set ?up|setup|cache|install|download)/i;

function failedStep(job) {
  return job.steps?.find((step) => FAILED.has(step.conclusion) || step.conclusion === "cancelled")?.name ?? null;
}

function kindOf(step) {
  if (step === null || RUNNER_STEPS.has(step)) return "runner";
  return DEPENDENCY_STEP.test(step) ? "dependency" : "test";
}

/** The records for one run, from the jobs each attempt ran (index 0 is attempt 1). */
export function runRecords(run, workflow, attempts) {
  const records = [];
  attempts.forEach((jobs, index) => {
    const attempt = index + 1;
    const failed = jobs.filter((job) => FAILED.has(job.conclusion));
    for (const job of failed) {
      const passed = attempts.findIndex((later, i) => i > index && later.some((other) => other.name === job.name && other.conclusion === "success"));
      if (passed < 0) continue;
      const step = failedStep(job);
      records.push({
        workflow, job: job.name, commit: run.head_sha, event: run.event, run: run.id,
        failedAttempt: attempt, passedAttempt: passed + 1, failedJob: job.id, step, kind: kindOf(step),
        alsoFailed: failed.filter((other) => other !== job).map((other) => other.name),
      });
    }
  });
  return records;
}

/** Every record for workflow runs created from since to until (YYYY-MM-DD, inclusive). */
export async function ciFlakes(get, { repo, workflow, since, until }) {
  const created = encodeURIComponent(until ? `${since}..${until}` : `>=${since}`);
  const runs = await list(get, `repos/${repo}/actions/workflows/${workflow}/runs?created=${created}&exclude_pull_requests=true`, "workflow_runs");
  const records = [];
  for (const run of runs.filter((r) => r.run_attempt > 1)) {
    const attempts = [], ran = new Set();
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const jobs = await list(get, `repos/${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs`, "jobs");
      // A rerun of failed jobs also lists the jobs it kept, under a new ID and
      // attempt but with their first start and end times. Those did not run again.
      const key = (job) => `${job.name}\n${job.started_at}\n${job.completed_at}`;
      attempts.push(jobs.filter((job) => !ran.has(key(job))));
      for (const job of jobs) ran.add(key(job));
    }
    records.push(...runRecords(run, workflow, attempts));
  }
  return { runs: runs.length, reruns: runs.filter((r) => r.run_attempt > 1).length, records };
}

/** Records grouped by job, most records first: the repeated patterns. */
export function byJob(records) {
  const jobs = new Map();
  for (const record of records) {
    const entry = jobs.get(record.job) ?? { job: record.job, records: 0, commits: new Set(), kinds: {} };
    entry.records++;
    entry.commits.add(record.commit);
    entry.kinds[record.kind] = (entry.kinds[record.kind] ?? 0) + 1;
    jobs.set(record.job, entry);
  }
  return [...jobs.values()].map((e) => ({ ...e, commits: e.commits.size })).sort((a, b) => b.records - a.records || a.job.localeCompare(b.job));
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
  const repo = arg("--repo");
  const workflow = arg("--workflow") ?? "ci.yml";
  const since = arg("--since");
  const until = arg("--until");
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const calendar = (value) => day.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "") || !/^[A-Za-z0-9_.-]+\.ya?ml$/.test(workflow) ||
      !calendar(since ?? "") || (until !== undefined && (!calendar(until) || until < since))) {
    throw new Error("usage: ci-flakes.mjs --repo <owner/name> --since YYYY-MM-DD [--until YYYY-MM-DD] [--workflow <file>.yml] [--json]");
  }
  const result = await ciFlakes(githubGet(process.env.GH_TOKEN || process.env.GITHUB_TOKEN), { repo, workflow, since, until });
  if (argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 1));
    return 0;
  }
  console.log(`${result.runs} runs, ${result.reruns} rerun, ${result.records.length} records`);
  for (const job of byJob(result.records)) {
    const kinds = Object.entries(job.kinds).map(([kind, n]) => `${kind} ${n}`).join(", ");
    console.log(`${job.job}: ${job.records} at ${job.commits} commits (${kinds})`);
  }
  for (const r of result.records) {
    const also = r.alsoFailed.length ? `; also failed: ${r.alsoFailed.join(", ")}` : "";
    console.log(`${r.commit.slice(0, 8)} run ${r.run} attempt ${r.failedAttempt}->${r.passedAttempt} ${r.kind}: ${r.job} / ${r.step ?? "(no failed step)"} (job ${r.failedJob})${also}`);
  }
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 2; });
}
