import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { byJob, ciFlakes, runRecords } from "./ci-flakes.mjs";

// GitHub's answers for ci.yml runs from Nov. 30 to Dec. 1, 2026, trimmed to the
// fields the script reads (steps kept only for jobs that did not pass).
const recorded = JSON.parse(readFileSync(new URL("../tests/fixtures/ci-flakes-2026-12-01.json", import.meta.url), "utf8"));

function fake(answers) {
  return async (path) => {
    if (!(path in answers)) throw new Error(`unrecorded read ${path}`);
    return structuredClone(answers[path]);
  };
}

test("Nov. 30 to Dec. 1: three reruns, Functions shard 2 at two commits, each ci gate failing with a test job", async () => {
  const result = await ciFlakes(fake(recorded), { repo: "CenterCoopMedia/njpbs", workflow: "ci.yml", since: "2026-11-30", until: "2026-12-01" });
  assert.equal(result.runs, 394);
  assert.equal(result.reruns, 3);
  assert.deepEqual(result.records[0], {
    workflow: "ci.yml", job: "Firebase / functions (2)", commit: "bb75a215909eaad98ee3de49d561fd3a462583a6", event: "pull_request",
    run: 46626109710, failedAttempt: 1, passedAttempt: 2, failedJob: 142569350430, step: "Functions tests", kind: "test",
    alsoFailed: ["ci"],
  });
  assert.deepEqual(result.records[1].alsoFailed, ["Firebase / functions (2)"]);
  assert.deepEqual(byJob(result.records).map(({ job, records, commits, kinds }) => [job, records, commits, kinds]), [
    ["ci", 3, 3, { test: 3 }],
    ["Firebase / functions (2)", 2, 2, { test: 2 }],
    ["Admin / admin (1)", 1, 1, { test: 1 }],
  ]);
});

const run = { id: 1, head_sha: "a".repeat(40), event: "merge_group" };
const at = (minute) => `2026-12-01T00:${String(minute).padStart(2, "0")}:00Z`;
const job = (name, conclusion, step, start = 0, end = 5) => ({
  id: start * 100 + name.length, name, conclusion, started_at: at(start), completed_at: at(end),
  steps: step === undefined ? [] : [{ name: "Set up job", conclusion: "success" }, { name: step, conclusion: conclusion === "success" ? "success" : "failure" }],
});
const kinds = (attempts) => runRecords(run, "ci.yml", attempts).map((r) => [r.job, r.failedAttempt, r.passedAttempt, r.kind, r.step]);

test("the failed step decides the kind: runner, dependency or test", () => {
  assert.deepEqual(kinds([
    [job("A", "failure"), job("B", "failure", "Set up job"), job("C", "failure", "Run actions/checkout@v7"),
      job("D", "timed_out", "Install site dependencies"), job("E", "failure", "Admin tests")],
    ["A", "B", "C", "D", "E"].map((name) => job(name, "success", "Admin tests")),
  ]), [
    ["A", 1, 2, "runner", null], ["B", 1, 2, "runner", "Set up job"], ["C", 1, 2, "dependency", "Run actions/checkout@v7"],
    ["D", 1, 2, "dependency", "Install site dependencies"], ["E", 1, 2, "test", "Admin tests"],
  ]);
});

test("a record names the other jobs that failed in its attempt", () => {
  const records = runRecords(run, "ci.yml", [
    [job("tests", "failure", "Functions tests"), job("ci", "failure", "Require every selected CI gate"), job("docs", "success", "Docs")],
    [job("tests", "success", "Functions tests"), job("ci", "success", "Require every selected CI gate")],
  ]);
  assert.deepEqual(records.map((r) => [r.job, r.alsoFailed]), [["tests", ["ci"]], ["ci", ["tests"]]]);
});

test("each failed attempt is one record; a job that never passes and a cancelled job have none", () => {
  assert.deepEqual(kinds([
    [job("A", "failure", "Admin tests"), job("B", "failure", "Admin tests"), job("C", "cancelled", "Admin tests")],
    [job("A", "failure", "Admin tests"), job("B", "failure", "Admin tests"), job("C", "success", "Admin tests")],
    [job("A", "success", "Admin tests"), job("B", "failure", "Admin tests")],
  ]), [["A", 1, 3, "test", "Admin tests"], ["A", 2, 3, "test", "Admin tests"]]);
});

test("a job a rerun kept from an earlier attempt does not count again", async () => {
  // GitHub lists a kept job under a new ID and attempt with its first start and end times.
  const jobs = (attempt) => `repos/o/r/actions/runs/7/attempts/${attempt}/jobs?per_page=100&page=1`;
  const ran = (attempt, entry, id) => ({ ...entry, id, run_attempt: attempt });
  const result = await ciFlakes(fake({
    "repos/o/r/actions/workflows/ci.yml/runs?created=%3E%3D2026-12-01&exclude_pull_requests=true&per_page=100&page=1":
      { workflow_runs: [{ id: 7, run_attempt: 3, head_sha: "b".repeat(40), event: "pull_request" }] },
    [jobs(1)]: { jobs: [ran(1, job("A", "failure", "Site tests", 0, 5), 11), ran(1, job("B", "failure", "Docs tests", 0, 6), 12)] },
    // Attempt 2 reran only A; B is kept, still failed.
    [jobs(2)]: { jobs: [ran(2, job("A", "failure", "Site tests", 10, 15), 21), ran(2, job("B", "failure", "Docs tests", 0, 6), 22)] },
    [jobs(3)]: { jobs: [ran(3, job("A", "success", "Site tests", 20, 25), 31), ran(3, job("B", "success", "Docs tests", 20, 26), 32)] },
  }), { repo: "o/r", workflow: "ci.yml", since: "2026-12-01" });
  assert.deepEqual(result.records.map((r) => [r.job, r.failedAttempt, r.passedAttempt, r.failedJob, r.alsoFailed]),
    [["A", 1, 3, 11, ["B"]], ["B", 1, 3, 12, ["A"]], ["A", 2, 3, 21, []]]);
});
