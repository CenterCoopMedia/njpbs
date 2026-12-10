#!/usr/bin/env python3
"""Measure confirmed hosted CI flakes from an immutable Actions snapshot."""

import argparse
from collections import Counter, defaultdict
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import urlencode


REPO = "CenterCoopMedia/njpbs"
WORKFLOW = "413319016"
MERGE = "86bc26a4c4a1f75e1235705e9bd86d53f6db5ab9"
CUTOFF = "2026-12-09T04:20:24Z"  # CI push run 48227723129
CLI = Path.home() / ".local/lib/jawn-ops/current/jawn-ops"
FAIL = {"failure", "timed_out"}
ROLLUPS = {"ci", "Admin / admin-visual-complete"}
LOG_PATTERN = (
    r"(?i)##\[error\]|^\S+ +[0-9]+\) |\| (Regression|Missing or invalid result) \|"
    r"| FAIL +|AssertionError|TimeoutError|ERR_[A-Z]|npm error code|runner .*lost"
    r"|error: |Error \[|expected.*received|operation was cancel| x +[0-9]"
)


def read(cache, name, *args, log=False):
    path = cache / f"{name}.json"
    if not path.exists():
        result = subprocess.run([CLI, *args], stdout=subprocess.PIPE, check=False)
        # Pace uncached metadata and log reads. Each receipt is reused offline.
        time.sleep(1)
        if result.returncode and not log:
            raise SystemExit(f"Inspection failed for {name} (exit {result.returncode})")
        if log and (result.returncode or not result.stdout):
            payload = json.loads(result.stdout) if result.stdout else {}
            payload["read_exit"] = result.returncode
            result.stdout = json.dumps(payload).encode()
        path.write_bytes(result.stdout)
    return json.loads(path.read_bytes())


def api(cache, name, endpoint, projection, *flags):
    envelope = read(cache, name, "gh", "api", f"repos/{REPO}/{endpoint}",
                    "--json", "--jq", projection, *flags)
    if not envelope["complete"] or envelope.get("redacted"):
        raise SystemExit(f"Incomplete metadata: {name}")
    return [json.loads(line) for line in envelope["body"].splitlines()]


def list_runs(cache):
    runs = {}
    page = 1
    newest = None
    while page:
        data = read(cache, f"runs-{page}", "ci", "list", "--repo", REPO,
                    "--workflow", WORKFLOW, "--limit", "50", "--page", str(page), "--json")
        if not data["complete"] or data["truncated"]:
            raise SystemExit(f"Incomplete run page {page}")
        for run in data["items"]:
            newest = newest or run["created_at"]
            if CUTOFF <= run["created_at"] <= newest:
                runs.setdefault(run["id"], run)
        if any(run["created_at"] < CUTOFF for run in data["items"]):
            break
        page = int(data["next_cursor"]) if data["has_more"] else 0
    if not any(run["head_sha"] == MERGE and run["event"] == "push" for run in runs.values()):
        raise SystemExit("The CI push at the merge boundary is missing")
    return runs, newest


def tested_trees(cache, repo_dir, runs, newest):
    query = urlencode({"created": f"{CUTOFF}..{newest}", "per_page": 100})
    projection = ('{total_count,runs:[.workflow_runs[] | [.id,([.referenced_workflows[]?'
                  ' | select(.ref|test("^refs/pull/[0-9]+/merge$")) | .sha] | unique)]]}')
    pages = api(cache, "tested-shas", f"actions/workflows/{WORKFLOW}/runs?{query}",
                projection, "--paginate")
    refs = {run_id: shas for page in pages for run_id, shas in page["runs"]}
    if len(refs) != pages[0]["total_count"] or refs.keys() != runs.keys():
        raise SystemExit("Run list and tested-SHA receipts cover different run IDs")
    tested = {}
    for run_id, run in runs.items():
        if run["event"] != "pull_request":
            tested[run_id] = run["head_sha"]
        elif len(refs[run_id]) == 1:
            tested[run_id] = refs[run_id][0]

    # Resolve trees locally from commit objects. No checkout or test execution.
    shas = sorted(set(tested.values()))
    path = cache / "trees.json"
    if not path.exists():
        git = ["git", "-C", str(repo_dir)]
        local = dict(os.environ, GIT_NO_LAZY_FETCH="1")
        probe = subprocess.check_output(git + ["cat-file", "--batch-check"],
                                        input="\n".join(shas) + "\n", text=True, env=local)
        missing = [row.split()[0] for row in probe.splitlines() if row.endswith(" missing")]
        if missing:
            subprocess.run(git + ["fetch", "--quiet", "--no-tags", "--depth=1",
                                  "--filter=tree:0", "--no-write-fetch-head", "origin", *missing],
                           check=True)
        objects = BytesIO(subprocess.check_output(git + ["cat-file", "--batch"],
                                                 input=("\n".join(shas) + "\n").encode(), env=local))
        commits = {}
        for sha in shas:
            object_id, kind, size = objects.readline().decode().split()
            header = objects.read(int(size)).split(b"\n", 1)[0]
            if object_id != sha or kind != "commit" or not header.startswith(b"tree "):
                raise SystemExit(f"Expected a commit with a tree for {sha}")
            commits[sha] = header.removeprefix(b"tree ").decode()
            objects.read(1)  # cat-file adds one newline between records.
        path.write_text(json.dumps(commits, sort_keys=True) + "\n")
    commits = json.loads(path.read_bytes())
    return {run_id: commits[sha] for run_id, sha in tested.items()}


def load_attempts(cache, runs, run_ids):
    projection = ('{total_count,jobs:[.jobs[] | select(.conclusion == "success" or'
                  ' .conclusion == "failure" or .conclusion == "timed_out") |'
                  ' {id,name,conclusion,runner_name,completed_at,steps:[.steps[] |'
                  ' select(.conclusion == "success" or .conclusion == "failure")'
                  ' | [.name,.conclusion]]}]}')
    jobs = []
    for run_id in sorted(run_ids):
        for attempt in range(1, runs[run_id]["attempt"] + 1):
            [page] = api(cache, f"jobs-{run_id}-{attempt}",
                         f"actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100&page=1",
                         projection)
            if page["total_count"] > 100:
                raise SystemExit(f"Too many jobs in run {run_id} attempt {attempt}")
            names = Counter(job["name"] for job in page["jobs"])
            jobs.extend(dict(job, run=run_id, attempt=attempt) for job in page["jobs"]
                        if job["name"] not in ROLLUPS and names[job["name"]] == 1
                        and (job["runner_name"] or "").startswith("GitHub Actions "))
    return jobs


def find_recoveries(jobs, trees):
    passed = defaultdict(list)
    for job in jobs:
        if job["conclusion"] == "success":
            passed[job["name"]].append(job)
    for job in jobs:
        if job["conclusion"] not in FAIL:
            continue
        failed_steps = {name for name, result in job["steps"] if result == "failure"}
        for later in sorted(passed[job["name"]], key=lambda item: (item["completed_at"], item["id"])):
            if job["run"] == later["run"]:
                match = later["attempt"] > job["attempt"]
            else:
                match = (job["run"] in trees and trees[job["run"]] == trees.get(later["run"])
                         and later["completed_at"] > job["completed_at"] and bool(failed_steps))
            good_steps = {name for name, result in later["steps"] if result == "success"}
            if match and failed_steps <= good_steps:
                yield {"failure": job, "pass": later, "failed_steps": sorted(failed_steps)}
                break


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True, help="Directory for the frozen run and log receipts")
    parser.add_argument("--repo-dir", type=Path, default=Path.cwd(), help="NJ PBS Git checkout")
    parser.add_argument("--inspect-branch", action="append", default=[], help="Also cache unpaired failures on this head branch")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    runs, newest = list_runs(args.cache)
    trees = tested_trees(args.cache, args.repo_dir, runs, newest)
    eligible = {run_id for run_id, run in runs.items()
                if run["conclusion"] in FAIL | {"success"} and run["event"] != "workflow_dispatch"}
    candidates = {run_id for run_id in eligible if runs[run_id]["attempt"] > 1
                  or runs[run_id]["conclusion"] in FAIL}
    candidate_trees = {trees[run_id] for run_id in candidates if run_id in trees}
    comparable = {run_id for run_id, tree in trees.items() if tree in candidate_trees
                  and runs[run_id]["status"] == "completed"}
    jobs = load_attempts(args.cache, runs, candidates | comparable)
    pairs = [pair for pair in find_recoveries(jobs, trees) if pair["failure"]["run"] in eligible]
    confirmed = {pair["failure"]["id"] for pair in pairs}
    logs = {}
    for job in jobs:
        if job["id"] in confirmed or (job["conclusion"] in FAIL
                                     and runs[job["run"]]["head_branch"] in args.inspect_branch):
            logs[job["id"]] = read(args.cache, f"log-{job['id']}", "ci", "log", str(job["id"]),
                                   "--repo", REPO, "--grep", LOG_PATTERN, "--limit", "80", "--json", log=True)
    flakes = {pair["failure"]["run"] for pair in pairs}
    print(json.dumps({
        "after": CUTOFF, "through": newest, "observed": len(runs), "eligible": len(eligible),
        "conclusions": dict(Counter(run["conclusion"] or "unfinished" for run in runs.values())),
        "flaky_runs": len(flakes), "rate_percent": 100 * len(flakes) / len(eligible),
        "flaky_runs_by_job": {name: len({pair["failure"]["run"] for pair in pairs
                                        if pair["failure"]["name"] == name})
                              for name in sorted({pair["failure"]["name"] for pair in pairs})},
        "missing_tested_tree": sorted(eligible - trees.keys()),
        "pairs": [{"job": pair["failure"]["name"], "fail_run": pair["failure"]["run"],
                   "fail_attempt": pair["failure"]["attempt"], "failed_job": pair["failure"]["id"],
                   "pass_run": pair["pass"]["run"], "pass_attempt": pair["pass"]["attempt"],
                   "passed_job": pair["pass"]["id"], "steps": pair["failed_steps"]} for pair in pairs],
        "logs": {job["id"]: {"run": job["run"], "attempt": job["attempt"], "job": job["name"],
                              "complete": logs[job["id"]].get("complete", False),
                              "read_exit": logs[job["id"]].get("read_exit", 0),
                              "cache": f"log-{job['id']}.json"} for job in jobs if job["id"] in logs},
    }, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
