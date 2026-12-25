# Public Worker deployment and recovery contract

The public Worker serves one active code generation with independently owned
content families. Source controls, deployment lease and actual predecessor
checks prevent stale or mixed activation. Release it with `jawn-ops njpbs release run --target production --repo CenterCoopMedia/njpbs --source <sha>`; the [publisher](cloud-publisher.md)
contract lists its steps.

## Artifact and candidate

Prepare only reviewed exact committed source with frozen public input. The
artifact includes Assets, complete compiled renderer graph, release/inventory
seals, code/public context and media manifest. Validate Node and workerd
compatibility for that exact source. Keep build credentials and private data
out of files/assets and the offline sandbox.

[upload-public-worker-candidate.ts](../../site/scripts/upload-public-worker-candidate.ts)
binds actual source, sealed bytes, variables/bindings and immutable provider
version. A provider upload is not active traffic or publication. Never infer an
upload succeeded or failed solely from a lost response; read the original
attempt/provider identity before retry.

## Activation

The single deployment writer validates current lease, idle/expected predecessor,
reserved generation, eligible candidate, renderer capability seals, complete
content-family inclusion, public media readiness and withdrawal cutoff before
changing traffic. Recheck predecessor/actual active provider identity at the
late mutation/settlement boundary, not only initial planning.

Before the lease, the activation command reads a selection of Posts from the
full public Worker of the new release
([public-no-build-entry.ts](../../workers/src/public-no-build-entry.ts)), with
its retained renderer, in the local Workers runtime
([release-post-check.ts](../../site/scripts/release-post-check.ts)). The Worker
gets the replies of the real content service. Each answer must pass the checks of
the readback after the switch: status, headers, old addresses, and bytes that
agree with `x-njpbs-html-sha256`. A step after the renderer that changes the bytes
of a Post fails here. The selection is each Post that changed since the active release was reserved, and
the newest Post that shows each block type, photo host and Post kind (Spanish, live
blog, NJ Spotlight News, custom link). The kinds come from the newest 500
Posts. The line `release_posts_rendered` gives the counts, and `notChecked`
names each kind that those 500 Posts do not have. For a Post that fails,
the command reads its address on the live site:

- Readers see it now: the command stops and names the address and the reason.
  Nothing is leased, and the next release supersedes the candidate.
- Readers do not see it now either: the command names it and goes on.

The command keeps the list in `release-posts.json` beside the prepared
artifact.

After the switch the same selection is read on the public site, and no longer
the address of every visible instant Post. Every withdrawn Post is still read,
because a release must not bring one back. The traffic is on the new release by then, so
a Post with an error answer, or with bytes that differ from their digest and no
other fault, does not hold the lease: the record settles, and the
command names the Post and ends well, because the publisher of the new release
must be deployed next. [check-release-posts.sh](../../scripts/check-release-posts.sh)
reads the list again at the end of the release run, with the Posts that staff
changed since then. It fails and names each Post with a wrong answer.
Withdrawn Posts that are public again have their own list at the end. A
Post that readers did not see before the release does not fail it. A newer
publication of that Post is read like any other. The same command loads the
live search file as the search page does, and fails when search by meaning
does not answer. Passages that search leaves out give a warning with their
count. The receipt, provider version, privacy and lease checks still hold the record open, and so do
a withdrawn Post that is still served and an answer that a cache may keep.

Read public receipt and provider active version before and after ordinary-route
proof. Matching source alone cannot establish exact generation/context/body.
Reconciliation uses the original operation and lease; it never clears an
uncertain lease/token or creates another owner to force idle. The retained
[reconciler](../../site/scripts/reconcile-public-worker-deployment.ts) handles
provider/database disagreement under these same checks.

## Serving and retained copies

A Page section can have a hide time (`hideAfter`, #2305). The Page projection
drops the section when the time has passed. Built Assets and retained copies
keep their stored bytes, and the Worker removes the passed section from the
reply. A reply with `x-njpbs-html-sha256` is never changed after its digest.
Owned family readers validate exact current generation/context/source, route
owner, immutable selected output and removal watermark. Keep private/public
read and capability contracts distinct. 404/410/redirect behavior for canonical
paths and retained aliases must survive a release. Private guide/Admin/design
artifacts never enter public Assets. Internal preview fixture modes cannot
authorize production publication.

Last-good Page/Post bytes and their asset/media references are immutable and
sealed for their original accepted operation. Readback must precede making a
copy usable. Code generation, per-record source version and operation generation
are distinct. A copied last-good object cannot authorize a withdrawal that it did not observe.
A Post that was withdrawn once shows its copy only when the copy names the newest
withdrawal of that Post, which means that the CMS confirmed the Post public after it.
After final namespace handoff, absent owned output fails closed rather than
returning to static Assets. Cold recovery still observes withdrawal/alias and
asset rules. Approved auxiliary outputs keep exact-path/source coverage.

## Recovery

Fix forward with a compatible reviewed source and the release command.
Do not choose a known historical source if it drops current lease/rule/reader
or content capabilities. Exact live-blog/election/Page/Data Hub contracts and
retained old Admin/Preview requests must continue to work. Unsupported rollback
requires a reviewed forward revert, not a marker override.

For an uncertain activation: retain original lease/journal/artifact, inspect
actual provider version and database pointer, run original reconciliation,
then prove idle pointer, exact public root receipt, body bytes, family/withdrawal
and media readiness. Failed proof retains the original attempt for diagnosis.
No second uncoordinated public writer is permitted.

No clock ends a Cloudflare read, a publication receipt read or a public route
readback (#1030). A read ends on its answer. A silent socket ends at Node's
fetch timeouts (300 s) and the read is asked again; each attempt is named in
the log, so a stalled run shows what it waits for. The lease keeps its state
(#1072 owns its next step). The runner's bound is checked only between
attempts.

The lease transaction records the activation write as `sent: false`. The
original owner commits `sent: true` before it sends the provider write. An
exact unsent marker for the held lease permits takeover. The release drift
preflight checks that proof, and the lease transaction checks it again.

When a write is sent or its marker is unknown, the reconciliation owner
keeps the lease. It can settle its own attempt when the provider version and
public receipt match. An explicit rejection from the deployment management
API ends the same lease as failed. If Firestore does not record that rejection,
the run writes it again for 38 seconds before it keeps the lease for
reconciliation. An unresolved response keeps the lease.
Recheck the release state with
`node scripts/check-release-drift.mjs <production|development>` from the
authorized release checkout. If the write stays unresolved, give the release
coordinator the batch and the diagnostic. Use the original activation
command to retry the original reconciliation.

With proof of an unsent write, the lease step marks the held batch `superseded`
with reason `reconciling_lease` (its lease receipt kept), drops its publisher
switch intent, ends the publisher's journal job and release request for that
batch (status `superseded`), and leases the new batch against the pointer's
settled active release. A `deploying` lease, or a journal job for any other
batch, still makes the release wait. The new release's own write and readback
decide what is live. A superseded run is fenced by its lease: its deployment
write record cannot be claimed, and its settle is refused with "A newer release
superseded this reconciling lease; nothing was recorded", logged as a
`public_activation_fault`. The preflight diagnostics show `reconcilingAt`. The
activation result names the superseded batch in `supersededReconciling`, and
logs `public_deployment_reconciling_superseded`. The publisher's own release
requests wait for idle.

A lease left `reconciling` does not pause staff more than `deploying` does.
Unpublish keeps its normal withdrawal checks and skips the candidate check
below. Revising and saving a draft do not use the candidate check. Publishing a
Post, including one with uploaded media, keeps its normal publication checks and
also needs a leased candidate that can render the Post. In both states a
candidate that cannot render it (for example a Post kind it does not support, or
one it returns to static) answers 409 "The site update in progress cannot show
this Post yet." Static-pilot Posts wait for idle. Staff media upload, replace,
bin and restore stay open. Purge now and the purge sweep wait only while a
release batch is reserved, because a reserved build can still stage an image. A
batch is ready only after its deployed usage rows are written and verified, so
a ready, deploying or reconciling candidate holds exactly the images those rows
name. Purge now during a reserved build moves the image's purge time to now: the
next daily sweep deletes it with the same checks. If the build then stages the
image, the sweep keeps it while any retained usage row names it. Restore cancels
it until then (#1075). Re-run the same activation
command promptly: until the pointer is idle, later releases cannot start and
public decisions other than Post and Page decisions bypass the decision cache
(#1072).

A release request whose four attempts failed before a lease keeps its publisher
journal job, so no other release can start. The release run creates no request;
one can remain from an earlier release. `stage-cms-publication-cloud-release.sh` ends
it; it only reads without `--apply`. With no candidate,
`--supersede-upload-exhausted` retires the reserved batch and clears the job, for
any failure reason. It needs both publication phases `paused` at this release, or
both `ready` at this release while another source is active; it never changes
them. With a candidate, `--end-exhausted` ends the ready batch as failed, clears
the job and makes the active release the newest eligible one.
The next release stages under a new operation.

During reconciliation, the read-only CMS diagnostics observer
(`scripts/cms-diagnostics.mjs --firebase`) checks the candidate bound to the
deployment pointer. The `candidateProbe` check reports its HTTP status, time to
response headers and refresh outcome. A null status means the request returned
no response. The probe uses the same candidate and version query as
reconciliation. The reconciler still validates the complete receipt and lease
before it can settle the deployment.

## Proof boundary

Build/source tests, immutable upload readback, actual active deployment, public
ordinary-route receipts and signed-in CMS behavior are separate evidence.
Qualification includes cold, withdrawn, alias and asset cases. Do not use cache-busting URLs to establish removal, stale receipt
examples as a predecessor, or a provider success as completed content settlement.
