# Cloud publication contract

The publisher owns public content preparation, activation and exact accepted
work recovery. A CMS save, accepted queue, uploaded candidate or process health
200 is not a public publication receipt. Read current identities through the
[common receipt view](staging-deploy-runbook.md#receipt-view).

The production CMS workflow pins `CMS_PUBLISH_TRANSPORT=serializer`. The Nov. 18
rollout used the serializer. [Hosted deployment evidence](https://github.com/CenterCoopMedia/njpbs/actions/runs/44337773774/job/134922602302)

Development sends GitHub dispatches through the development App. Production
Functions enqueue publication work for the serializer.

## Source and session

Choose one reviewed full 40-character NEW SHA for publisher, public renderer
and subsequent CMS deployment. Normal source is on main and has a passing
`CI / ci` job for its exact SHA from a main push or its landed main merge group.
Later main merges belong to the next release. Keep trusted operator source
separate from application source.
An emergency release needs the separately authorized exact-source procedure;
an old freeze date never grants permission or skips CI/compatibility.

Run credentialed commands only from an immutable, reviewed known-good checkout.
Verify canonical origin, main ancestry, exact HEAD/tree and cleanliness before
installing dependencies or supplying credentials. Prefer the live version for
compatibility only when it is independently trusted. A live receipt can match
compromised bytes. Never execute tooling taken from a live manifest or suspect
artifact; pass supported live identity inputs as data to trusted tools.

Operator wrappers run in their specified Bash/systemd credential session with
private state outside the checkout. A **private operator step** supplies the
approved credential identities, session setup and reviewed release packet
before any credentialed action below. Do not skip it or invent local credential
routing. Private host/packet details are intentionally not published here.

The producer rejects inherited credentials before launching the credential-free
build, requires production environment, and holds an exclusive `site` checkout
lock. A second producer exits 75. SIGINT/TERM stop at a safe point while the
child holds that lock; after forced termination prove no child remains before
retry. Credentials are opened only for their consumer, never in arguments,
logs, source, image layers or the offline renderer.

## Detached preparation

The routine release does not use detached preparation: it stages with
`--apply-runner` (see [Release order](#release-order)). This section describes
the separate `--prepare` mode of
[stage-cms-publication-cloud-release.sh](../../scripts/stage-cms-publication-cloud-release.sh),
which a caller starts only after it has verified the exact NEW source's
[immutable publisher image receipt](../release/publisher-image.md#receipt).

The caller runs it with `--prepare <operation-id> <new-commit-sha> <old-commit-sha>`. Both runtime
controls and active public source must be ready at OLD.
The caller sets `CMS_DEPLOYMENT_ENVIRONMENT` from its run target for prepare,
seal and check. `development` selects every name from the development entry of
[`publication-target.js`](../../functions/lib/publication-target.js): project,
publisher journal, buckets and Worker. The Firebase account must belong to that
project. Unset means production. Any other value refuses before a credential is read.
The immutable preparation records NEW, proposed generation, exact predecessor,
context and server read-time. It reserves no live generation, changes no pin,
traffic or media fence, and creates no wakeable release request.

Freeze published input at that exact cutoff within the existing 60-second
historical-read bound. Checkpoint it for later retries. A changed context or
predecessor requires a new operation ID. The loader admits `preparationId` only
with its exact `cms-{operationId}` batch and no other batch mode. Ordinary and
detached reservation modes cannot reuse each other's identity, even concurrently.

Build offline, compile the same-source renderer, check seals/compatibility and
checkpoint the complete artifact. Restore and byte-verify before marking it
prepared. A partial checkpoint or merely complete local directory is not
uploadable. The [candidate build settings](candidate-build-settings.md) record binds
the effective public compiler inputs to the checkpoint and seal. Restored,
missing or changed inputs must pass that comparison before seal and fresh check.
The optional uploader `--preparation <operation-id>` retains one
exact uploaded provider version without taking the live lease, making it
eligible, registering media or changing traffic. Both receipts, Assets and
restored renderer must belong to that retained directory/source.

Candidate live-blog contract must match exact NEW and version 3 before sealing.
Never seed a missing marker by hand. Once newer live-blog appearance/follow-up
data is published, a lower-contract rollback is unsupported: fix forward.
After a stale final-ready check, the caller retains the receipts and prepares
a fresh operation within its retry limit. A fresh operation
uses the original verified image for the same NEW source and release inputs.
The candidate must take a fresh content cutoff and pass the same checks.

Before preparing a release, read the last-good receipt for each of the six
aggregate outputs (listings, authors, feed, Content API, sitemap and paired
search). Recheck their ages before activation. When a renderer or context
change makes an output stale, its serving cutoff is 24 hours after that
output's `verifiedAt`. An old receipt can expire as soon as the release changes
the renderer. Check that each renderer's retained Assets graph is compatible
and each receipt has enough time left for the replacement to verify. If a
receipt is missing or too old, start the release only after the publisher has
verified a fresh output. Use the [context recovery procedure](#external-inputs-output-recovery-and-health)
for a failed preparation, then read the resulting receipts again.

An existing withdrawal can impose a shorter cutoff. The reader uses the
active withdrawal deadline when present, or 60 seconds from the earlier of
`verifiedAt` and `sourceReadAt` when the latter is recorded. Removal of a Post
that was never listed sets no cutoff: every publication was `noindex` without
a custom content link, and Home does not place it (`everListed: false` on the Post owner).
The same applies to a custom Page that was always `noindex` without a custom
content link and that the header and footer do not link to. A navigation
published after the Page was last published restores the cutoff. The candidate's
preparation read-time and the final-ready check qualify the release itself.
Each output keeps its original serving timestamps through both checks.

While the `programs` output is older than an accepted Program, the reader renders
that Program's page from its published snapshot. Its key art comes from
`/programs/_key-art.json` in the last verified output, and only when every art
field is the same. Changed key art, a missing file, or a fenced output keeps the
wait for the full build. The indexes, search and the publication proof always
wait for the prepared bytes. After the page serves the accepted record, the queue
entry gets `recordPageLive`, and the staff status says that the page is live. That
receipt never settles the publication.

## Release order

Start a release with `jawn-ops njpbs release run --target production --repo CenterCoopMedia/njpbs --source <sha> --json`.
Use the same command for content and code releases, at any hour: staff keep
publishing while it runs. The command runs drift, checkout, image, cms, site, upload, activate,
publisher, wake, check, drift-after and, on production, promote. `cms` deploys
Functions, the preview renderer, the CMS API and Admin through
`scripts/deploy-cms.mjs`. `site` stages on the active control
(`stage-cms-publication-cloud-release.sh --apply-runner`). Runner staging
reserves the next generation, so media lifecycle actions wait from here until
the switch. It keeps its complete build in the runner's local release directory
and writes no R2 checkpoint and no release request; after a stop, the same
command reuses that build. `upload` and `activate` switch the public Worker to
NEW from the runner. The settlement moves
the pointer and the publisher control together. OLD's publisher serves staff
publications until the switch; from the switch until NEW's publisher is deployed
and woken, staff work is queued. After the switch there is no rewind: a failed
step ends the run with the command that finishes it. jawn-ops `docs/release.md`
lists each step and each stop.

## Retried and retired attempts

The producer also supports
`--retry <operation-id> <new-commit-sha> <old-commit-sha>` and
`--retire <operation-id> <commit>` under its own source validation. The release
run creates no release request. A promoted detached preparation
(`prepared-cms-publication-cloud-release.sh --promote`) still creates one, and
`--retry` and the exhausted-request commands below apply to that request and to
any request that an earlier release left.

Retain `dist/`, `artifact-inventory.json`, `prepared-worker.json`,
`public-context.json` and the complete renderer graph/seals. Immutable private
storage readback must succeed for every checkpoint before executable work is
created. Empty-disk recovery restores exact bytes. A complete saved build is
reused; an incomplete build retries from the original frozen input/cutoff.
Public settings must equal the deployed Worker's settings.

A reservation not staged blocks later strict drain. Retirement is available
only before any release request, candidate or publish queue and with the
correct owner/source and no deployment in progress. It retains reservation
and typed receipt, never reuses the batch. Once staged, the original cloud
owner must drive it terminal. Missing the 60-second freeze window needs that
retirement and a fresh operation, not a new cutoff under the old ID.

## Content and aggregate publication

Publish admission freezes the acknowledged public snapshot, source version,
operation and runtime. Working drafts stay private. Home/settings/Page/Post
owners keep distinct route and completion proofs. A successful aggregate queue
does not by itself complete Page, Post detail or Home publication.
Unpublish preserves content/snapshot and active review state, cancels a pending
schedule, and requests exact absence. Built-in Pages return to site composition;
Posts disappear. Dispatch failure can coexist with a saved withdrawal: retry
removal without undoing it. A successful queue waiting for public confirmation
does not offer another publication/removal retry.

The cloud context owner controls six aggregate outputs: listings, authors,
feed, Content API, sitemap and paired search. Source must match active CODE and
the global coordinator must be idle before preparation. Context acceptance
atomically binds exact runtime, revision/digest and operation, deferring writes
until all reads finish. Same ID with different immutable input refuses.
Reuse requires all six verified outputs. Partial cohorts keep last-good serving
and preserve preparation/task identities, reservations, attempts and backoff.

Once preparation freezes, ordinary revisions leave it running; one waiting
`followUp` tracks the latest accepted context. Same-context aliases share bounded
work and exact success/failure. When the active list fills, a new request can
take the place of an already-failed alias. That alias keeps its original queue
and failure. An explicit retry can rejoin the matching runtime, context and
output set for exact proof. Completed aliases retire without rewriting queue
receipts. Newer context supersedes only waiting work. Waiting queues have no
family tasks. A withdrawal can preempt a pure aggregate cohort, but unfinished
settings/library/record consumer proof retains its original frozen operation.
Late writers are fenced by selected preparation/task, revision and renderer.
An old cutoff never grants fresh withdrawal grace.

`finalNamespaceOwner` and `namespaceOperationId` bind all six selected tasks.
They may differ from the explicitly retained original preparation. First
handoff preserves old Post tasks and last-good provenance; later Post acceptance
cannot reclaim those namespaces. Missing/foreign preparation or partial task
cohort refuses adoption, and a damaged marker cannot acquire fresh automatic
budget. Before first handoff an Assets baseline is allowed only under its
captured withdrawal watermark; after handoff missing receipts cannot fall back
to Assets. Home root/source catalogs retain their own authority.

## External inputs, output recovery and health

The single external-refresh owner seals schedule, Spotlight and media inputs as
three immutable JSON objects, verifies size/digest readback, then advances
context and enqueues aggregates transactionally. Observation timestamps alone
do not advance context. The owner compares the effective content digest before
uploading, so unchanged checks reuse the original input objects and provenance.
Before the first upload, it records the staged prefix and lease. Acceptance
removes the staging entry in the same transaction that publishes the input
receipts. A later refresh claim fences the previous attempt and sweeps up to
four expired staging entries, each with three exact JSON object keys. Cleanup
has a 30-second budget. Failures keep entries for a later pass while provider
refresh continues.
Accepted input objects remain available for historical replay and recovery.
The publisher storage identity needs `storage.objects.delete` on the
`post-background-v1/external-inputs/` namespace for that cleanup.
Consumers restore accepted bytes; they never refetch under an accepted revision.
Four bounded attempts per scheduled period preserve last accepted context.
Concurrent wake hints cannot start duplicate refreshes; shutdown drains it.
Accepted input is not completion of outputs or public schedule PDF.

Preparation and family checkpoints restore onto empty disk with full digest
checks. Local disk is a cache. Original claim, reservation/cutoff and attempt
budget survive retries. Restore/entry into a stage is not new durable progress.
`progressAt` advances only at the first committed input checkpoint or verified
preparation. Oldest unpublished change survives coalescing/retry as the overdue
clock. Keep the five-minute health threshold and separate 15-minute listing
notification threshold; expired leases/exhaustion cannot suppress health.

Exact output receipts bind frozen source/context, selected family/task and
immutable manifest. Page/Home completion verifies ordinary routes independently;
settings must also verify all of its consumers. Withdrawal cutoff blocks stale
last-good output; no cold/static fallback can republish removed content. Retained
public copies, assets, aliases and generation/context readback stay available
for guarded recovery without creating a second public writer.

The runtime starts due editorial preview retention before running background
maintenance. Retention needs the selected preparation or preview projection,
the active CODE receipt and verified private bytes. Those inputs can qualify
while the aggregate is pending or failed. If work discovery fails, retention
checks its own inputs directly. Background discovery or maintenance failure is logged
and leaves a staged release eligible for its own checks on that wake. The
release still needs its exact artifact, activation lease and required content
proofs. Background health still reports failed work, and readers identify an
eligible last-good response as stale until the replacement verifies.

For current failed context recovery, the direct Node loader preserves fd 3;
the `npx tsx` wrapper does not. The operator is
[retry-public-context-publication.ts](../../site/scripts/retry-public-context-publication.ts).
In the private credential session it takes `--operation-id <current-failed-id>`,
`--source-sha <active-source-sha>` and `--context-revision <current-revision>`;
Firebase credential arrives on fd 3. Default is dry-run. It refuses emulator
routing, changed source/context or a held family/preparation. A deployment
lease does not stop it while `--source-sha` is still the active commit.

Authorized `--apply` creates a successor with `retryOfQueueId`, never resets
the original exhausted budget/checkpoints. It fences only its own expired
preparation; another family's claim refuses even after expiry. If the response
is lost, read `aggregateContexts/current`, then its queue, and compare retry-of,
source and context before another apply. Recover that matching successor
instead of creating another. Acceptance still requires six-output and ordinary
route proof. Preview projection recovery remains independently sealed under
the [preview contract](cloud-preview-renderer.md#public-and-editorial-context).

## Retained serializer and host retirement

Serializer admission control has exactly schema 1 and `enabled: false` when
disabled. Missing retains paired legacy behavior; malformed control refuses.
It changes no accepted queue's identity. Scheduled work keeps requested time
and defers. Only server operators may write it.

Before disabling/stopping an old owner, verify cloud withdrawal and all six
dependent outputs, drain accepted work, then disable admission and stop it.
Development precedes production. Existing accepted reservations keep original
recovery; a stopped owner never receives a new replacement queue. The
[control writer](../../scripts/serializer-publishing-control.mjs) defaults to
read, with `--project` and separately authorized `--apply`, approved account on
stdin. Runtime pin names alone cannot prove a host is still a serving owner.

The private operator step for host retirement inventories services/timers,
locks, owner-only journals, queues, retained owners/outputs/preparations/batches
and the idle pointer. Every original claim must finish or receive an exact
terminal receipt before masking services or deleting local credential/state
files. Unknown reads, retained work or a missing journal without terminal proof
stop retirement. Public source cannot establish that private host cleanup ran.
Never restart a retired owner as a recovery shortcut.

| Retained recovery | Exact eligibility and order |
| --- | --- |
| Unclaimed no-change baseline | Exact pending queue with no claim/artifact/candidate/media/deploy evidence, matching owner journal and lock; idle media-disabled predecessor. Cancel queue and audit, then clear only its exact journal token and verify receipt. |
| Claimed baseline | Exact publishing claim, generation, reservation, nanosecond cutoff and optional exact inclusion; no candidate/media/verification/lease/deploy. Cancel queue and batch without changing counters/predecessor, then exact journal cleanup. |
| Claimed content | Exact reviewed descendant operator source, queue/batch/source/owner/journal and idle reserved-against predecessor; no candidate/media/activation. Cancel queue/batch and release only matching revision pointers; preserve snapshots and pending removal/publication. |
| Never-public withdrawal | Fresh exact record/source, canceled original-publication queue and receipt, unchanged idle predecessor and last reservation; no pending work or successful/unconfirmed original publication in retained history. Clear only three pending/public-version fields, retain snapshot and write one typed receipt/audit. |

These operations require the private reviewed transient-service session, exact
CLI arguments and shared lock; both primary/fallback owners must be disabled
and inactive before running them. Credential fd 3 and lock fd 5 remain scoped
to the consumer. Tokens stay only in the owner journal, never arguments or
receipts. Database commit precedes exact token cleanup. Exact retries finish
cleanup/return the retained receipt; conflicting identities refuse.

An absent public-version marker alone cannot prove content never appeared.
Possible unconfirmed exposure requires verified withdrawal, not never-public
settlement. Later reservation/deployment invalidates first settlement
eligibility; investigate history instead of modifying expectations. Retained
receipt validators and cloud recovery do not authorize a legacy owner restart.

## Retained command arguments

These existing wrappers run only inside their private reviewed credential/lock
session, after the eligibility checks above. Placeholders denote freshly verified
identities, not defaults. Preserve exact argument order:

| Boundary | Command after the private session is established |
| --- | --- |
| Unclaimed baseline | `scripts/cancel-unclaimed-cms-publication-baseline.sh --apply <operator-commit> <queue-id> <queue-commit> <serializer-id>` |
| Claimed baseline | `scripts/cancel-claimed-cms-publication-baseline.sh --apply <operator-commit> <queue-id> <generation> <queue-commit> <serializer-id>` |
| Claimed content | `scripts/cancel-claimed-cms-publication-content.sh --apply <operator-commit> <queue-id> <batch-id> <serializer-id> <queue-commit> <absolute-journal-path>` |
| Never-public withdrawal | `scripts/settle-unpublished-cms-content-withdrawal.sh --apply <operator-commit> <collection> <record-id> <published-source-version> <cancelled-queue-id> <active-generation> <active-batch-id>` |
| Retained content baseline | `bash scripts/seed-public-content-baseline.sh --target production --dist <absolute-retained-dist> --prepared <absolute-retained-prepared-worker.json>` |
| Exhausted release, never uploaded | `scripts/stage-cms-publication-cloud-release.sh --supersede-upload-exhausted <operation-id> <commit-sha> [--apply]` |
| Exhausted release, uploaded, never leased | `scripts/stage-cms-publication-cloud-release.sh --end-exhausted <operation-id> <commit-sha> [--apply]` |
| Context dry-run | `node --import "file://$PWD/site/node_modules/tsx/dist/loader.mjs" site/scripts/retry-public-context-publication.ts --operation-id <current-failed-id> --source-sha <active-source-sha> --context-revision <current-revision>` with credential fd 3 |

Baseline seeding verifies exact complete retained bytes/source and immutable
readback; it grants no deployment/route switch or withdrawal exception.
Provider wake preparation remains `node scripts/prepare-cloud-publication-wake.mjs production true`
before explicit deployment of `onNoBuildCloudState`, `onNoBuildCloudCandidate`
and `onNoBuildCloudRelease`. Disabling uses the same command with `false` before
explicit retirement of exactly those three exports in their approved region.
These are separate reviewed provider actions, not ordinary content-edit steps.
Keep minute recovery and actual trigger inventory/readback; a source flag cannot
establish provider wake installation or retirement.

## Final proof

After CMS, collect two native settlement samples and strict search separately
from workflow success. FIRST requires the current-context aggregate's success;
last-good/older success cannot substitute. Start SECOND 60 seconds after FIRST,
keep receipts 60–180 seconds apart and retain both full collectors. Use a quiet
provider window; a refused source/context guard needs a named fresh-pair
continuation, not an automatic loop or expired sample. Then strict search and
remaining smoke follow in order.

Record ordinary-route content/removal, aliases, media, fallback, private Preview
and supported old Admin tabs with their actual limits. Local fixtures, emitted
builds, provider deployment completion and staff interaction receipts prove
different boundaries. Report missing evidence explicitly.

## Release versions

Each production release has a version `vMAJOR.MINOR.PATCH`. PATCH is for a
release with fixes only. MINOR is for a release with any new staff or reader
feature. MAJOR changes only on Joe's word, with a tag made by hand. v2.0.0 is
the first release without a pause, on Dec. 3, 2026.

A production run needs `--bump patch` or `--bump minor`; there is no default.
The runner adds the bump to the highest `vX.Y.Z` tag. A source that already
has a `vX.Y.Z` tag keeps that version, so a rerun makes no second version. The
runner sends the version to the CMS deploy as the `version` input
(`NJPBS_RELEASE_VERSION`), and Boardwalk shows it with the short revision, for
example `v2.0.3 (28ec7aa)`. Admin writes it as `build.version` in the staff
`/guide-content/admin-status.json`. The public `/admin-status.json` leaves it out
until the release after the first versioned one, because older open tabs refuse
an unknown build field. A development run has no version. After a complete run the
runner tags the source and makes a GitHub Release. The jawn-ops
[release document](https://github.com/jamditis/jawn-ops/blob/master/docs/release.md)
lists each step.
