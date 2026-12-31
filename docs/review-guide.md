# Review guide

This page is for the reviewer of each pull request in this repository. Read
it from the base commit of the pull request. It tells the reviewer where a
finding matters here and where it does not. Contributor rules are in [AGENTS.md](../AGENTS.md). This page does
not repeat them, and it does not override them.

## The project

This repository holds the NJ PBS public website, Boardwalk (the staff CMS), the
publisher, and the release and deploy scripts. NJ PBS staff use Boardwalk to
write, edit and publish. Agents write all of the code under a coordinator. When
a finding says that "someone" could change a setting or skip a step, that
someone is one of our own agents. Treat it as a process question for the
coordinator, not a code finding.

## Where a finding matters

- Credentials and keys in logs, browser traces, console output, build
  artifacts, fixtures or pull request text.
- Unpublished drafts or private member data that can reach a reader or
  published content.
- Staff sign-in, staff roles, and the boundary between staff and member
  identity.
- The production publish path and the release and deploy scripts. Watch for
  code that runs with production keys, and for unreviewed code that can reach
  production.
- Deletion of live content or saved staff work. Example: a cleanup job that
  removes the image the site serves.
- Public input: reader forms, public endpoints and uploaded files.
- Writes to an outside service above its documented limits.
- Work without a reason: a new timer, polling loop or always-on instance, or a
  full read of a collection for one changed item. It is a finding unless the
  pull request names the real event or person that needs it (Dec. 25, 2026).
  `tests/functions/database-read-counts.json` shows a higher count.
- A step that acts because time passed, or because a provider said "ready",
  without a signal that proves the thing works (owner rule, Dec. 31, 2026). A
  new or changed sleep, delay or timeout needs the signal it stands in for, or
  the reason that none can exist.
- A deleted or weakened test with no other coverage.

## What is not a finding here

- Compatibility with old Boardwalk tabs, old response shapes or old record
  formats. When we move to a new method, we keep no code for the old one
  (owner rule, Nov. 5, 2026).
- A request to restore or keep removed code. Raise it only when you can name a
  live caller or reader at the base commit, or a stored record that the new code
  cannot read.
- A problem that the base commit already has. Show that the base commit behaves
  differently, or write one line for a follow-up issue instead of a finding.
- Development runs that continue to the end and then list their failures. Dev
  runs are rehearsals (owner rule, Nov. 24, 2026).
- A missing timer, retry cap, stop or check on an unproven process with no
  observed failure behind it (owner rule, Nov. 24, 2026). New checks belong only
  at the boundaries listed above.
- Rollback paths, off switches or a parallel old system for a committed change.
  We fix forward (owner rule, Oct. 10, 2026).
- Media rules for rights, license, category or duplicates that warn instead of
  blocking. They warn on purpose (owner rule, Sept. 23, 2026).
- Requests for CI logs, production readbacks or other proof outside the diff.
  CI and the merge gate own that proof.
- Ruled design numbers, such as repeat windows and size budgets.

Staff-facing wording and owner product decisions need a ruling, not another
review round. Raise each one once, as a question for the coordinator.

## Rulings that reviewers keep raising

- Boardwalk error reports (#1131): report status in the dedupe key, the
  11-minute repeat window, and the stale-tab report allowance. Each was ruled.
  Do not raise them again.
- PBS video catalog (#702): the owner decided the catalog limits. "Preserve all
  video pages" is not a finding.

The coordinator adds a line here when a ruling sets a pattern.

## How to raise a P1

A P1 states four things: the input or state that causes the failure, the code
path from that input to the harm, why the base commit does not already do the
same, and what is harmed (data, keys, the live site, staff work). A P1 without
all four is a P2 for the coordinator's list.

## Pull request body sections

The reviewer reads these sections when the body has them:

- **Scope**: what the change includes and leaves out.
- **Stack**: the previous and next pull requests. A gap that the next pull
  request names is covered.
- **Follow-ups**: issue numbers for P3 items and for problems that the base
  commit already has and the diff leaves unchanged. A listed item of that kind
  is covered. A P0, P1 or P2 problem that the diff introduces is never a
  follow-up.
- **Rulings**: links to coordinator rulings on this pull request. A ruled
  finding at the same place, or a reworded copy, is not raised again.
- **Removal**: code or behavior that the change deletes on purpose, and why
  nothing at the base commit still calls or reads it.
