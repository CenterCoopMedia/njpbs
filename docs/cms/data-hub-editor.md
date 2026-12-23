# Data Hub figure editing foundation

The Data Hub needs rapid, reviewed data updates. Merged
[PR 668](https://github.com/CenterCoopMedia/njpbs/pull/668) already connects an
approved electricity dataset to the Hub and its latest embeds through the existing
dataset refresh and Page owner. Boardwalk's dataset library handles draft, review
and approval; the Page editor handles composition and related reporting. The
minimum wage, unemployment, jobs, metro inflation, SNAP, housing permits, precipitation, temperature,
FamilyCare, property tax, graduation, median rent, household income, uninsured, chronic absence,
state budget and voter registration figures use the same path. A figure uses the compiled source until its
Page holds an approved dataset.

This increment adds a stricter private review-input contract and a read-only
migration inventory. The contract is not wired into existing save/approve actions:
it establishes the metadata boundary for the future dedicated editor without
changing current dataset workflows. The full feature remains in
[issue 213](https://github.com/CenterCoopMedia/njpbs/issues/213).

## Scope and acceptance criteria

- The shared electricity input requires source, release date, vintage, methodology,
  monthly periods, geographic series IDs, preliminary/final status for every value,
  review date, chart text and reuse evidence. Unknown fields, including client-supplied
  approval, digest and publication state, fail closed.
- NJ and US observations cover the same month and the same month a year earlier.
  The EIA source and geographic series IDs reuse the existing electricity profile.
  Historical comparisons retain each geography's series ID. One source, vintage,
  methodology, residential sector, unit and adjustment apply to all four values.
  No explanation field can override an incompatible comparison.
- Shared TypeScript and compiled Functions validators accept and reject the same cases. Reuse
  decisions remain explicit: unknown/denied can be retained in private input, but
  both display and exports must be allowed at the review gate. Recorded decisions
  are claims for a reviewer to verify, not proof of rights or approval.
- The inventory verifies the embedded source against its dated JSON and identifies
  exactly the existing 18 figures. It retains every specialized field and the whole
  source envelope, with explicit metadata gaps and candidate renderer dependencies.
  It creates no approved revisions and does not infer final status or cleared reuse.
- The reader, historical JSON, visuals, page model, reporting editor, generic dataset
  workflows, RBAC, publication selectors and deployment configuration stay unchanged.

Only electricity has a typed review input in this increment. Other IDs are inventoried
and remain blocked until reviewed figure-specific profiles exist. The inventory is
not a schema validator for legacy payloads, an importer into the CMS, or a complete
analysis of all data-bearing renderer literals. A person must review captions,
no-script content, accessible descriptions and exports before each adapter lands.
The inventory covers the checked-in compiled source only; it does not read CMS
bindings, approved electricity dataset releases or actual production output.

## Local checks

Use Node 22 and the locked dependencies described in the root README. Compile the
shared contract before running the inventory or parity tests:

```sh
npm run functions:build
node scripts/inventory-data-hub-data.mjs
npm --prefix site test -- tests/data-hub-data-contract.test.ts tests/data-hub-data-migration.test.ts
```

The inventory prints JSON to standard output and makes no network or CMS calls.
Its source hashes identify the files inspected; they do not attest source accuracy,
terms compliance or approval. Test values and sources are synthetic.

## Immediate safe turnaround

For electricity, first establish whether the approved Hub Page already has the
authorized latest-approved dataset binding described in PR 668. If it does, use
the dataset library under the existing editorial process. Record all four matched
prices and the metadata below; independently verify the draft before approval.
Current dataset approval can queue a Hub refresh, so treat it as a publication
action requiring explicit editorial signoff. Do not approve a live dataset merely
to inspect a draft. The existing private preview shows the approved price, not the
draft; a draft preview and separate approval/publication are still future work.
Creating a new Page binding and publishing it also requires explicit authorization.
Source capability does not prove which binding is currently configured in production.

The minimum wage can use the same path. Its release holds one rate for each January 1.
An announced rate shows as announced until its first day in New Jersey, then becomes the
current rate without another approval. The author guide lists the rules for its dataset.
When a release supplies the wage, the page and the latest embeds stop using the compiled rate.

The unemployment rate can use the same path. Its release holds each monthly rate for five years
or more, and the U.S. rate for the newest month. A month that the source did not publish stays
in the list with a reason and no value, and the chart shows a gap there.

The jobs figure can use the same path. Its release holds the monthly change in jobs for a year or
more, the number of jobs in the newest month, and the change in each industry as categories. The
release also updates the text of the featured finding. A heading or an introduction that staff wrote
for that section stays, so check both after each release.

The metro inflation rate can use the same path. Its release holds the 12-month rate for each of
the last 12 months or more, and the U.S. rate for the newest month. The release also updates its
entry under **Latest findings**.

The SNAP figure can use the same path. Its release holds the number of people for each month from
January of the year before to the newest month. The chart compares each month of the newest year with
the same month a year before. The federal policy dates and their text stay in the compiled source,
so check them after each release. A release does not show the number of households.

The housing permits figure can use the same path. Its release holds the units for each month from
January of the year before to the newest month, and the total for the newest year so far. The year in
the title changes with the release. A heading that staff wrote for that section stays, so check it
after the first release of a year. Every month needs a number, because the figure adds the months.

The precipitation figure can use the same path. Its release holds the inches for each month from
January of the year before to the newest month, the total for the newest year so far, and the
1991–2020 normal for each of the 12 months as categories. The chart shows how far each month is from
its normal. The year in the title changes with the release. A heading that staff wrote for that
section stays, so check it after the first release of a year.

The temperature figure can use the same path. Its release holds the mean of each month for the last 13
months or more, and the 1991–2020 normal for each of the 12 months as categories. The number is the
newest month. The chart shows how far each month of that year is from its normal.

The FamilyCare figure can use the same path. Its release holds the number of people for each month from
January to the newest month, and the newest month in five eligibility categories. It updates both views
of the figure. A release for January or February also needs every month of the year before, because the
chart then starts in January of that year. A release has one source link for all months, so the table
no longer links to a report for each month.

The property tax figure can use the same path. Its release holds the average bill for the newest year and
for the year before it. It can also hold earlier years, and a year without a bill is left out. Readers see
the newest bill and the change from the year before. The earlier years are in the JSON download.

The graduation figure can use the same path. Its release holds the state four-year rate of each class in a
row, and the newest class in two student groups. It updates both views of the figure. The chart shows the
last six classes at most and measures the change from the first class it shows. A release has one source
link, so the student groups no longer link to their own file.

The median rent figure can use the same path. Its release holds the New Jersey median for one survey year of
the American Community Survey, and the United States, New York and Pennsylvania as comparisons. Each of the
four has its margin of error. It updates both views of the figure. The text says when the margins are large
enough to explain the difference between New Jersey and the United States.

The household income figure can use the same path. Its release holds the New Jersey median for the survey year
and for the year before, and the same three comparisons as the median rent. Every amount is in dollars of the
survey year, and each has its margin of error. It updates both views of the figure. The text says if the
change from the year before is statistically significant.

The uninsured figure can use the same path. Its release holds the New Jersey rate for one survey year, the
United States as a comparison, and two age groups as categories. Each rate has its margin of error. It updates
both views of the figure. The figure shows one survey year, because the Census Bureau changed its questions
in 2025.

The chronic absence figure can use the same path. Its release holds the statewide rate of each school year
from 2024–25, and the 13 grades of the newest year as categories. It updates the chart by grade and the change
from the year before. The state changed which students count in 2024–25, so a release cannot hold an earlier year.
Before you approve a release, check that its method note says that a student needs at least 90 days in the count.
The number-only embed shows no other text about this rule.

The state budget figure can use the same path. Its release holds one enacted budget, with the spending types
and the departments as two lists of categories. It updates both views. Boardwalk refuses a release when a list
does not add up to the total. A budget proposal is not an enacted budget, so do not approve one for this figure.

The voter registration figure can use the same path. Its release holds three dated reports: the newest one, the
one before it, and the report of the same month a year before. Each report has the 21 counties as a list of
categories. Boardwalk refuses a release when the counties do not add up to the total of their report. If the
state publishes a report with counties that do not add up, use another report for the comparison.

For a figure without an approved dataset, or when a reviewed source release is required, use a
narrow data-only source PR under the current release controls:

1. An editor records the official source/table, exact series, period, geography,
   adjustment, vintage, release date, preliminary/final labels, reuse evidence and
   next review date. Compare like series and verify revised prior values from the
   same source vintage. Link supporting evidence in the review record.
2. Update the current source JSON and every affected data-bearing reader literal:
   cards, chart labels, latest findings, no-script tables, accessible text, captions
   and CSV/JSON/image/HTML exports. Add a new dated snapshot that matches the current
   embedded JSON; retain older snapshots. Review all 18 payloads for accidental changes.
3. A second person independently recalculates changes and comparisons, checks units,
   source terms and status, and reviews desktop/narrow previews and exports. Check
   latest and revision-pinned embed output. Do not treat a matching snapshot as an
   accuracy check. The existing build regenerates older embed documents with the
   current renderer, so check their output too; exact artifact freezing is future work.
4. Obtain explicit editorial approval and required code review/CI on the exact
   reviewed commit. The root README also requires review from a different model
   provider, with verified findings fixed before submission. Record missing review
   as a blocker, not a completed check.
5. The release operator follows the current
   [public Worker release procedure](public-worker-deploy.md) and
   [CMS release](deploy.md#releases). Pin renderer, publisher and
   CMS context to the same approved source. Use the existing owner, expected
   predecessor, complete artifact family and release receipts. A PR or source merge
   is not permission to activate production. Do not clear an uncertain release
   journal or substitute an untested promotion path.

Assign a named editorial owner and backup for each figure, with a review queue
based on source release dates. Target verification and approval on the release day;
when verification or rights block an update, surface the old period and the reason
in the editorial queue instead of silently changing its checked date.

## Next increments and release contract

1. **Private electricity pilot.** Add explicit default-off edit, independent validate,
   approve and publish capabilities checked by the trusted API. Use fresh principals,
   scoped ownership, optimistic base revision checks and append-only server records.
   Keep the author separate from the independent validator and editorial approver.
   Bind validation and approval to the exact input digest; any edit invalidates them.
   No direct client writes may trigger Hub publication. The existing generic
   dataset-approval refresh must retain its current behavior until a separately
   reviewed Hub workflow explicitly separates approval from publication.
2. **Review workspace.** Provide value/metadata diffs, source links, history, keyboard
   access, responsive preview and export inspection using the same renderer as the
   candidate. Server-verified reuse gates cover both display and every export type.
   Retain private evidence outside public projections. Approval remains an explicit
   editorial action, separate from publication.
3. **Simulated atomic publication.** Prepare one versioned bundle containing the page,
   all latest-approved embeds and exports, renderer/context pin, revision IDs and
   artifact digests. The existing publication owner validates the complete family
   and swaps one selector against its expected predecessor. Failure leaves the old
   family active; no per-owner partial refresh can expose a mixed Hub revision.
   The existing electricity path reads one served Hub record for latest embeds;
   retain this relationship and its unavailable/withdrawn behavior. Extend the
   complete-bundle proof to all 18 figures. Revision-pinned embeds resolve immutable
   stored bytes and digests, including
   legacy dated URLs, rather than rerendering with new code. Rollback creates a new
   reviewed activation of an eligible prior bundle; history remains append-only.
4. **Migrate the other 17 figures.** Add strict profiles/adapters for the actual legacy
   shapes (including treemaps, cohorts, categories, YTD, county and metro data), with
   lossless fixture comparisons. Move all data-bearing literals into validated
   projections while preserving the current visuals and non-data page workflows.
   Remove hardcoded current values only after preview and export parity pass.
5. **Release readiness.** Test unauthorized actions, stale edits, self-approval,
   revoked grants, digest changes after approval, rights denial, partial preparation,
   concurrent activation, rollback and pinned-artifact immutability. No production
   activation until these pass, independent review is complete, and an operator has
   separately authorized the release under the current controls.

Reader suggestions for energy employment, full-accrual finances and WARN notices
need separate source and methodology review after the existing figures are editable.
WARN notices describe anticipated affected workers, not a complete count of actual
layoffs. Fiscal rankings must name the accounting basis, peer coverage and differing
fiscal periods. Mockup values are not migration or publication inputs.
