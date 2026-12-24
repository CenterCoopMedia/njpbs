# Private preview renderer contract

Saved Preview renders one exact acknowledged content version without publishing
it. Code identity, editorial context identity and public CODE generation are
distinct. Use the [CMS release](deploy.md#releases) for fresh deployment proof.

## Build and startup

The reviewed image compiles templates/assets once into the sealed renderer
package, including `runtime/cloud.mjs`. Local runtime installations require
`npm --prefix site run build:renderer` from the exact clean checkout after
dependency installation. Startup verifies committed source, package hashes and
Bubblewrap before clients/readiness. Missing or mismatched packages refuse;
there is no fallback to another release.

The cloud entry clears credential variables before importing verified runtime
code. SDKs stay external; module resolution remains relative to the installed
checkout and uses the Functions Firestore SDK. Importing the runtime must not
start a Firebase app. Import-only timing does not establish preview latency.
The render child uses rootless Bubblewrap, private namespaces, read-only source
and package assets, writable job output only, no network and no credentials.

The [deployment operator](../../site/scripts/deploy-cms-preview-cloud.ts) supports
`preflight`, `pause`, `deploy`, `confirm` and `seed-context` with a reviewed
commit. Its exact argument validation remains in that source. The standard
workflow builds an image from source; it has no retained-image-digest input.

## Release order

A routine release deploys the renderer in the cms step of `jawn-ops njpbs release run --target production --repo CenterCoopMedia/njpbs --source <sha>`.
`scripts/deploy-cms.mjs` runs `scripts/deploy-cms-renderer.mjs`, which deploys
the renderer Worker and container and waits until the container reports ready.
It skips a renderer that is already ready at the commit that last changed it.
When the renderer changes, `scripts/lib/preview-renderer-deploy.mjs` sets the
preview runtime phase to `paused`, drains admitted work and reopens admission
when the new container reports ready. Staff previews are refused in that time;
publishing is not affected. When a deploy step fails and no new container is
rolling out, the script tries to put the old Worker version and container image
back and reopen previews; when a new container is rolling out, it waits for
that container instead. Other failures, and a failed restore, can leave
previews closed. After any failed cms step, read the preview runtime phase and
the renderer's served Worker version and image before the next run, and tell
the coordinator when previews are still closed.

The renderer uses `CMS_PREVIEW_CLOUD_ENABLED`, scoped R2 credentials, a matched
Firebase account and the scoped deployment token. Missing provider/binding or
startup proof retains the pause. A candidate receipt cannot replace the last
complete active receipt.

## Queue ownership, wake and recovery

Functions commits acceptance durably before the API sends a private wake.
Only pending/building serializer work carries the accepted renderer identity;
ready, failed and GitHub work sends no wake. The API removes the internal header
and uses `waitUntil` without consuming the accepted response body. Its bounded
post-response lifetime does not own rendering.

The private renderer has no HTTP route. Wake checks exact accepted source,
enabled control, runtime, journal and pending work before selecting the existing
singleton. Concurrent hints cannot create another processing owner. Mismatched
or disabled releases cannot start. Paused admission still lets accepted work
drain. Missing bindings, rejected RPC or canceled wake preserve acceptance and
the durable queue; the minute recovery trigger remains necessary. The container
stops after three idle minutes.

Boardwalk also asks for a wake when staff open a saved story or page and after a
save, at most once a minute for each visible tab (`cmsPreviewStatus` with
`wake: true`).
Functions checks the staff account, spending control and ready runtime, and the
API sends the wake after its reply. This wake queues nothing. It lets a ready
renderer start without pending work; every other check above still applies. A
failed wake changes nothing in the editor, and the Preview click wakes as before.

The journal stores the raw claim token before processing and preserves the
same job/token across restarts. `cmsPreviewPublicContexts` contains only sealed
identity/key/length/hash/receipt digest. Both collections deny browser clients.
A retained claim requires its original source and token: never reset it or use
timeout takeover to force a release.

A renderer that must stop during a job records no result. The queue row keeps
its state and claim, and the journal keeps its token. The next Preview click or
the minute trigger starts a renderer that completes the same job from its frozen
input. `tests/functions/preview-interruption.test.ts` proves this path on the
emulator, from the click to the state that staff see.

The launcher proves the exact clean source, the sealed templates and the sandbox
once at container start, before it accepts work. A container that fails takes no
job. Each job must name that same commit. Each render sees the source read-only
and checks every sealed template again. The operator command on an ordinary
machine still checks the source for each job, because that checkout can change.

For a job that this process has just reserved, the public context loads beside
the claim, and the input freezes beside the render. Packing and upload start
only when the durable input equals the rendered one. A resumed job reads its
frozen input first and runs these steps one after another.

Recover with a full compatible reviewed CMS source, retaining the existing
compatibility floor and every operator file the trusted workflow requires.
Inspect and recover exact journal work when drain/startup fails. Do not swap an
unrelated image through Wrangler or claim a new source build reused old image
bytes. Read back Functions/renderer identity, readiness, Admin manifest and
private serving before releasing containment. Public publication remains
separately owned by the [publisher](cloud-publisher.md).

## Public and editorial context

Code release context is retained and byte-readback verified before activation.
Its reader checks the real `/_publication.json?cms-context=code` before and after
private storage reads. Historical code consumers explicitly request code mode,
not a later editorial context.

Editorial preparation seals a separate preview projection from checkpointed
CMS/provider/media inputs and the public Home catalog. It writes no public HTML,
feed, sitemap or search. Private retention may proceed once that projection is
verified even if a later public search compile/upload fails. Missing/corrupt Home
or media input, changed checkpoint, invalid reservation or source refuses.

The current aggregate pointer must explicitly name `preparationOperationId`.
An accepted alias may retain another operation's original preparation while
keeping its own accepted identity. A family task path cannot identify it by
inference. Missing references refuse; never relabel a speculative background
generation as active CODE. The retention helper needs the exact building claim
and live lease and checks context/source, idle deployment, preparation digest
and original reservation before committing verified private byte readback.

Global pause prevents a new retention claim and verified completion. Current
generation exhaustion stays exhausted; a new CODE generation requires fresh
verification. Retention health/retry failures do not rewrite public status.
Preview input readiness is independent of generated aggregate completion.
Runtime schedule input must be the sealed accepted packet or exact frozen path
and digest; missing, expired, synthetic or foreign input refuses readiness.
See [schedule packets](../runbooks/schedule-pdf.md#immutable-cloud-packet).

A saved Schedule or Live preview freezes the accepted packet from
`externalInputs.schedulePacket` with the exact saved Page version. The frozen
input holds the packet receipt, the lineup JSON and the PDF bytes. The renderer
opens them with the same code as the public Page, and the packed artifact serves
its own copy of the PDF at `schedule/downloads/nj-pbs-schedule.pdf`. A missing,
swapped or mismatched part fails the preview. When a provider refresh replaces
the packet during the read, staff get the `preview_context_refreshing` retry.
The renderer's Firebase account needs `storage.objects.get` on the target's
`backgroundBucket`, because the packet files are stored there. A Data Hub preview
reads its retained Spotlight reporting from the same bucket with the same named
Firebase app; a refused read leaves the Spotlight stories out of that preview.

The preview Worker must serve `.pdf` before a renderer that packs it goes live.

## Addressed saved previews

All approved active staff can request/check/open saved previews across owners
and areas; raw history and editing retain their own permissions. Missing,
archived and deleted records remain unavailable. Acknowledged versions may be
recovered only from complete history after-state or the next full before-state,
never bounded audit receipts. Preview and revision history recognize a truncated
before-state marker on either the history row or the before-state itself.
Different exact versions keep independent attempts.

Page, Post and Staff page editors use the same Preview action. The action uses
the loaded saved version or saves the draft as it was when the editor selected
Preview. The preview request includes that exact version.

The click opens one owned progress tab. Acceptance/save/status can proceed in
parallel, but ready navigation waits for the bounded private session attempt.
The ID token goes only to the fixed private session endpoint, not URLs, popup
state or drafts. A failed/five-second session attempt leaves the normal sign-in
redirect as recovery. Runtime update refusal uses 503 and the allowlisted
`preview-renderer-updating` code, not server message-text classification.

Only opted-in addressed status waits hold at most five seconds. They return on
state change, missing job, expiry, build deadline or request budget, always from
the current server document. Recheck revocation, disabled account and stored
authority before return. Remove listener/timer on disconnect or error. Reads
never overlap; an older server's fast unchanged response is paced to one second.
Popup/editor closure aborts the transport. Request cancellation is not queue
cancellation and does not change accepted ownership.

A context-refreshing preview waits at most four minutes for matching sealed
context. Only the exact building owner can write that progress. Expiry returns
`preview_context_refreshing` with a retry instruction; it cannot turn failed or
ready work back into building. Status cannot disclose URLs for unavailable records.

## Artifact serving, retention and access

Every HTML, asset and HEAD request checks current staff, queue target, ready
artifact kind, record lifecycle and expiry. There is no successful-admission
cache; preview/session/status bypass short revocation caches. A disabled or
revoked staff session cannot reuse an unexpired cookie. Missing/inaccessible
targets share private 404; invalid token is 401, limits 429, infrastructure 503.
The RPC requires `x-njpbs-preview-access: 1`.

Both ordinary `/p/` and retained `/s/` output expire after 24 hours. The serving
cutoff is the earlier of queue expiry and object upload plus 24 hours; retained
heads do not extend it. Everything remains private/no-store. Provider lifecycle
deletion may lag and is cleanup, not admission. Keep one-day `v1/` and `saved/`
deletion and seven-day incomplete multipart abort. Downloaded bytes cannot be
revoked from an existing browser.

Persistent/automatic requests require site-wide `settings.manage` before queue
or head writes, serializer transport only, and no GitHub fallback. Deduplicate
the same item, skip unchanged ready versions, throttle automatic replacement to
five minutes and retain latest/current-ready heads separately. No scheduled
rebuild keeps an idle export alive. Frozen input and `CMS_PREVIEW_PERSISTENT=1`
must agree on asset base.

Write the new ready head before deleting an old export. Lost pointer races
expire/remove only their own output; conditional 409/412 conflicts retry.
Retained journals resume pointer/cleanup work without rebuilding completed
files. Failed exports are removed. Ready artifacts survive failed replacements
within their own lifetime.

## Development isolation and verification

The development preview staff gateway uses development `StaffSiteEntrypoint`
and private artifact service/bucket. Session exchange admits only the configured
development Admin origin; publisher machine identity cannot replace staff.
Wrong project/environment, missing binding or challenge fails closed. No staff
cookies/credentials reach artifact storage. Establish the approved private
Access application/policy/audience before attaching a hostname.

An explicit development renderer release holds publication, drains publishers
and refresh work, then releases exact renderer, matched Functions/API, private
artifact/staff gateways and Admin. Default routine dispatch retains the pinned
renderer only after live Worker/container/runtime/receipt agreement. It cannot
attach a new hostname. Partial/reverted/stale rollouts cannot write completion.
Recheck authoritative route/custom-domain ownership and public DNS; never force
an overwrite. Distinct container and ordinary Worker tokens stay scoped.
Changing component source-pin settings or resuming publication is a separate
private operator step after full success, never implicit on failure.

After Wrangler returns, the dev gateway jobs can start readback retries for up
to five seconds while [Workers deployment propagation](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)
settles. Each provider request keeps its normal timeout. The version Wrangler
reported must reach 100 percent traffic with the expected source and private
configuration before the jobs proceed. The later route and identity checks
still verify live state.

The preview gateway requests page one with one deployment. Cloudflare lists
the deployment actively serving traffic first. Route and domain inventories
still require a complete response. The successful gateway log records elapsed
readback time for each deployed Worker. [Cloudflare deployment list](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/deployments/methods/list/)

Verify saved content/version/output identity with ordinary development staff,
anonymous/wrong-project refusal, cross-owner access, disabled/revoked/deleted
accounts, record lifecycle, ordinary/retained 24-hour expiry and HEAD/assets.
Local package/sandbox tests and source checks do not establish live staff
acceptance, disconnect propagation or performance percentiles.
