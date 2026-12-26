# Functions, rules and migration contract

Use the [coordinated release](deploy.md#releases) at its exact reviewed
application SHA. Function code, Firestore rules/indexes and Storage rules have
independent inputs in the component table. Policy edits and data script edits
do not select Functions or Preview uploads. Code releases still run ordered
prerequisites. This contract describes the source; prove actual serving state
from receipts and provider readback before calling a release live.

## Planning and source

The source-owned planner is [cms-release-plan.mjs](../../scripts/cms-release-plan.mjs).
It compares complete prior receipts, actual live identities, effective runtime
parameters, provisioned secret versions and the versions bound by each export.
Secret values never enter diagnostics. Missing/unreadable metadata, partial
receipts, configuration/secret drift or unknown graph edges cannot become no-op.

The planner selects changed committed closures, readers with a different
effective parameter, exports bound to an older enabled secret version, and
the required preview readers. It emits the sorted decision for each export
without parameter values or secret payloads. Variable-list edits can skip a
rollout when the deployed settings, source closures and shared inputs agree.
The comparison of two commits counts the `functions` directory, the import
closure of each Function and the declared build and package inputs
(`FUNCTION_BUILD_INPUTS`). A tool that configures or deploys Functions is
compared by its output, so an edit that changes no output selects no Function.
A Markdown file, a type declaration or a `tsconfig` file in `functions` selects
no Function, unless a module that a Function loads names it. Any other file that
no import closure reaches, such as an image, selects every Function.
A renderer rollout selects the exports whose closure names the renderer pin
(`CMS_PREVIEW_RENDERER_SHA`), unless the Functions already pin that renderer. A
renderer receipt that a stopped run left in progress repeats that rollout and
no other Function, while the Functions receipt and the live Functions agree.
The CMS API Worker deploys when its bundle inputs, configuration, upload step,
render step or live version differ. A gate or workflow edit selects nothing.
Shared startup, package, provider configuration, or export inventory changes
take the full path. So do unreadable live inputs and ownership that the module
graph cannot prove. Rules/indexes and Storage rules retain
their own readiness checks. Repairs retain consumer order, scans and postconditions
while their selection stays independent of a Functions upload.

The public video caption writer starts from a committed approval, publication,
or replacement for one video. The same publication owners that refresh pages
after a video replacement refresh pages after its captions change. A settled
publication wakes any pending caption refresh for its videos. Publishing the
video again re-arms an unfinished caption event after a storage incident. Check the
public player's caption menu and the withdrawal of the old caption file during
the development rehearsal.

Run preflight before mutation: canonical source/ref/Environment, exact-main CI,
App Check registration, required declared parameters, scoped IAM and provider
dependencies. Noninteractive deployment needs all declared nonsecret parameters
in generated dotenv. Unknown keys, absent required values or secret-agreement
failure stop. Provisioning and release remain distinct authorizations.

## Development rehearsal

Run the normal development deploy at a green exact main SHA with publishing
held and no active dev producer.

The dev and production jobs use the same per-export target selector. Dev
compares the rendered parameters and a complete live inventory to the prior
receipt. Changed or unproven source inputs select every dev Function.
The plan leaves out the three cloud wake exports while wake is off. A dev
export that reads the Admin revision redeploys when the deployed revision
changes, because dev report intake compares it with the Admin bundle.
The dev job logs each export's reasons and the Functions deploy duration.
It reads the exact active Wrangler version before completing the CMS API
receipt.

The same post-deploy runner overlaps Eventarc IAM and Functions configuration
readback. Dev verifies its rendered settings on every export. Production
also verifies its pinned R2 credential versions, native TTL and Auth policies,
and integration configuration. Those checks need production resources.

Registry input changes select the shared repair path. With stable inputs,
each registry runs the shared live readiness check and seeds only when that
check finds a gap. A second run at the same source can prove a skip after a
repair. The dev job records each decision and still runs its full smoke suite.

For a failed dev deploy that reached a provider mutation, preserve its
receipt identities. Verify the original run and attempt are terminal, read
back the live Functions and Worker revisions, and confirm the idle publisher,
held publishing flag and ready renderer. Run the corrected green main source
as a new routine dev deployment. Its new run identity takes the component
reservations and retains the preceding complete receipts and original
candidate records.

## Configuration and provisioning

For the GitHub report token and webhook secret, follow the
[bug-report credential rotation runbook](bug-report-secret-rotation.md). It keeps
the private issue tracker separate from the fix-source repository and requires
runtime adoption before old credentials are retired.

[functions-configuration.json](../../config/functions-configuration.json) owns
each input's native binding, default/type/required checks, runtime parameter and
secret role. An input with `requiredWhen` lists the boolean feature flags that
cannot work without it; the deploy refuses any of those flags set to `true`
while the input is empty. Each input with a repository `variable` also names its
`development` source, because a development deploy (`CMS_TARGET=development`)
never reads the production variable unless the row says `production`. A
`CMS_DEV_*` name reads that dev-only repository variable, and an unset one leaves
the default. `off` keeps the default, and `target` takes the value that
`developmentInputs()` computes from the dev target. The table refuses a
variable-backed input without a source.

Repository variables are public: the workflow logs show every one. A private value is an environment secret.
The table marks its input `private`, and a deploy refuses it among the variables. A deploy also stops when the
live Functions have a private setting and the environment has no secret for it. To end the setting on purpose,
set the secret to an empty JSON list with spaces (`[      ]`; GitHub masks each secret value in the logs, so a
shorter value would hide other text).

On development, every email route sends only to the addresses in the environment's secret
`CMS_STAFF_EMAIL_ONLY_TO_SHA256`. Without the secret, no email goes out, and the log has one line for each message
that was not sent. The secret holds the SHA-256 value of each address in lower case, with commas and no spaces
between them. The Functions skip the list only when the environment and the project are both production. The
workflows read the secret only for development, and the table marks the input `"private": "development"`, so a
production deploy refuses a list: a list that production ignores would look like a limit that works. A deploy also
refuses a plain address in the list, and an empty `CMS_STAFF_EMAIL_FROM` or `CMS_STAFF_EMAIL_REPLY_TO`, because all
staff get email from Boardwalk. The refusal shows names only.

SDK declarations and actual export bindings supply the export and
runtime-account inventory; do not maintain a second export list. The common
runner exposes these operations from the repository root in Bash:

| Operation | Behavior |
| --- | --- |
| `node scripts/component-runner.mjs functions configure` | Validate declared inputs and metadata discovery; atomically write the private, mode-0600 Functions dotenv file. No provider writes. |
| `node scripts/component-runner.mjs functions verify-config` | Read native auth/TTL, secret versions, scoped IAM, bucket lifecycle and pinned-credential bucket access. Missing or differing state refuses before release mutation. |
| `node scripts/component-runner.mjs functions verify-deployed-config` | Repeat verification and compare serving exports' actual media secret bindings to the canary-proven native version references before completing the Functions receipt. |
| `node scripts/component-runner.mjs functions provision-config` | Explicit, separately authorized setup/rotation. Create only missing resources, add changed secret versions, grant missing scoped IAM, enable email/password auth and queue required TTL policies. Run the actual media Put/Head/Delete canary and prove cleanup before writing native version references. |

A rotated GitHub secret does not reach the Functions by itself: a release deploys from the fleet and does not
provision. The `Functions secret sync` workflow ([functions-secret-sync.yml](../../.github/workflows/functions-secret-sync.yml))
compares each Functions secret that GitHub holds, including the dev-only `CMS_DEV_ACCESS_CLIENT_ID` and
`CMS_DEV_ACCESS_CLIENT_SECRET`, with the latest Secret Manager version. `report` lists the secrets that differ.
`repair` adds a version for each; production repairs only inside a release (`release_dispatch_id`). After a
repair, deploy the Functions so that they bind the new versions (#1097).

Provider operations require a clean source checkout (including verified,
deterministically rendered deployment inputs) whose HEAD equals the full
`DEPLOY_SHA`, the configured deploy identity and scoped project-number readback.
The existing process environment supplies credentials and private inputs at use;
never put values in command arguments, logs or receipts. `CMS_DEPLOYMENT_VARIABLES_JSON`
supplies the GitHub variable map; only the table's declared keys enter runtime
configuration. Private preset/admin-map JSON is validated in memory and safely
serialized. The nine release-comparison secrets retain their value-agreement
checks, including optional publish-token agreement when supplied.

The production planner, dev preflight and dev verifier use the same serving
parameter encoding. Firebase stores SDK list parameters as JSON. JSON text
parameters and other settings retain the supplied runtime value.

Routine release calls verification only. Missing resources name the exact
required secret, binding or TTL policy rather than creating it. Explicit
provisioning reuses matching enabled versions and reads back changes.
Requested cost-pull and media-purge secrets are provisioned before repeating
metadata discovery, so first-time setup can enable their actual SDK bindings.
Missing enabled versions refuse explicit setup rather than disabling the request.
TTL setup uses native asynchronous operations: `CREATING` is pending, not ready. Wait for
native completion and rerun the same operation; no queued policy can satisfy
the required `ACTIVE` state. A failed or uncertain media write/delete must settle
through actual object readback before credential references can advance.

[functions-deployment.json](../../config/functions-deployment.json) records only
the approved scope and native media secret version references. Null references
deliberately refuse verification. The references were recorded on Nov. 18, 2026
from the production census: each media secret has one enabled version (1, created
Aug. 14, 2026), and all 12 serving Functions that bind the media credentials,
including `cmsUploadMedia`, bind version 1. CMS deploy run 44269086649 passed the
native resource, scoped IAM and secret-value checks before it refused the null
references. The repository's `mediaCanary` then passed with version 1 against the
production media bucket at 2026-11-18T08:55:51Z: Put, Head, Delete and proven absence of
`cms-media-staging/deploy-preflight-9af235f4-298f-401e-9bee-e724ae253d46`. Rotation requires explicit `provision-config` and a new committed
reference; no value digest or second ledger exists.

The trusted source gate requires selected IAM and retention validators to match
the trusted workflow's committed bytes. A stale validator refuses before selected
code or credentials run; release fixes forward. SDK and gcloud use the same
verified credential file when supplied, without enrolling a gcloud account.

## Development project setup

Seven dev CMS deploy runs on Nov. 23, 2026 (45285400512 through 45310500950)
found these setup requirements one run at a time. A new or rebuilt dev project
needs every row before its first deploy. Each check runs before any release
mutation and names the fix below.

| Requirement | Check that refuses | Fix |
| --- | --- | --- |
| Every development input in [development-inputs.json](../../config/development-inputs.json) exists in the GitHub `development` environment (njpbs#562) | `assertDevelopmentSettings` in `deploy-cms.mjs development`, before the install step | `gh secret set <NAME> --env development --repo CenterCoopMedia/njpbs` (or `gh variable set`) |
| Dev secret values are at least 6 characters. GitHub masks each secret value in every log and drops any job output that contains it, so the placeholder `1` emptied the Functions configuration fingerprint (run 45306098095). A real Telegram chat ID of 6 or more digits passes | None | The deploy itself uses `FIREBASE_SERVICE_ACCOUNT`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CMS_DEV_ACCESS_CLIENT_ID`, `CMS_DEV_ACCESS_CLIENT_SECRET`, `CMS_PREVIEW_R2_CREDENTIAL` and `CMS_PREVIEW_SMOKE_CREDENTIAL`, so these must be real dev credentials. Any other secret can hold a placeholder that matches its `pattern` and `minLength` in [functions-configuration.json](../../config/functions-configuration.json). `openssl rand -hex 24 \| gh secret set <NAME> --env development --repo CenterCoopMedia/njpbs` meets every pattern except three. `CMS_BUG_REPORT_TELEGRAM_BOT_TOKEN` takes `<digits>:<30 or more of A-Z a-z 0-9 _ ->`: `node -p 'const c = require("crypto"); "1" + c.randomInt(1e8, 2e8) + ":" + c.randomBytes(24).toString("base64url")' \| gh secret set CMS_BUG_REPORT_TELEGRAM_BOT_TOKEN --env development --repo CenterCoopMedia/njpbs`. `CMS_BUG_REPORT_TELEGRAM_CHAT_ID` takes digits: `node -p '"1" + require("crypto").randomInt(1e14, 2e14)' \| gh secret set CMS_BUG_REPORT_TELEGRAM_CHAT_ID --env development --repo CenterCoopMedia/njpbs`. `CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP` takes a JSON object of numeric IDs to user IDs: `node -p 'const c = require("crypto"); JSON.stringify({ ["1" + c.randomInt(1e14, 2e14)]: "dev-placeholder-" + c.randomBytes(8).toString("hex") })' \| gh secret set CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP --env development --repo CenterCoopMedia/njpbs`. A changed value that is also a Functions secret then needs explicit `provision-config` |
| Each Functions secret exists in `njpbs-site-dev`. The deploy account holds `roles/secretmanager.admin` on every `deployAdmin` secret in [functions-configuration.json](../../config/functions-configuration.json), and each runtime account holds `roles/secretmanager.secretAccessor` (run 45287010195) | `functions verify-config` and `check-cms-secret-iam.mjs --pre-deploy` list every missing binding at once | `CMS_TARGET=development node scripts/component-runner.mjs functions provision-config`, with the requirements above. One binding: `gcloud secrets add-iam-policy-binding <secret> --project=njpbs-site-dev --member=serviceAccount:<FIREBASE_DEPLOY_SERVICE_ACCOUNT> --role=roles/secretmanager.admin --condition=None` |
| The dev Cloudflare deploy token (`CLOUDFLARE_API_TOKEN` in the `development` environment) has the account permission Workers R2 Storage Read, which the media lifecycle read uses | `functions verify-config`: "CLOUDFLARE_API_TOKEN cannot read the njpbs-dev-media lifecycle" | The token owner adds the permission to the existing token |
| `njpbs-dev-media` deletes `cms-media-staging/` after seven days, and no delete rule reaches `cms-media/` | `functions verify-config`, through [assert-r2-lifecycle.mjs](../../scripts/assert-r2-lifecycle.mjs) | `npx wrangler r2 bucket lifecycle add njpbs-dev-media cms-media-staging-expiry cms-media-staging/ --expire-days 7`, with a token that can edit R2 |
| `system/noBuildPostAdmission` exists in `njpbs-site-dev` with production's shape and the dev artifact bucket | `jawn-ops njpbs release admission --target development` (without `--install`, it only reads) | `jawn-ops njpbs release admission --target development --install` (creates only an absent record, then reads it back) |
| The dev preview gateway hostname (the host of `CMS_DEV_PREVIEW_ORIGIN`) is a Workers custom domain of the dev staff gateway Worker (`CMS_DEV_PREVIEW_STAFF_WORKER`). This is one-time setup: no workflow creates the hostname; `cms-dev-deploy.yml` only refreshes the gateway behind an existing one | "Deploy and verify isolated dev exact-preview gateways" in `cms-dev-deploy.yml` ([deploy-dev-preview-gateways.mjs](../../scripts/deploy-dev-preview-gateways.mjs)) refuses before any write when the hostname is not attached to that Worker | Confirm the hostname has no DNS records, then attach it once with a token that can edit Workers routes: `PUT /accounts/<account>/workers/domains` with `{"hostname": "<host>", "service": "<CMS_DEV_PREVIEW_STAFF_WORKER>", "zone_id": "<zone>", "environment": "production"}`. Cloudflare creates the managed DNS record |
| At least one instant-published Post: a document in `system/publicDeployment/noBuildPostOwners` in `njpbs-site-dev`. With none, the previous CMS answers `pass` on `/_publication.json` instead of `receipts` (development dry run 4) | `jawn-ops njpbs release owner-post --target development` reads back the owner it creates. The release does not read it | After dev instant publication is on: `jawn-ops njpbs release owner-post --target development --checkout <njpbs checkout>`. It publishes one Post hidden from search engines through Boardwalk and reads back the owner. Keep that Post published |
| The private background bucket `gs://njpbs-dev-public-artifacts` exists in `njpbs-site-dev` (the development `backgroundBucket` in [publication-target.js](../../functions/lib/publication-target.js) and in `system/noBuildPostAdmission`): `US-CENTRAL1`, `STANDARD`, uniform access, public access prevention enforced. The development publisher's account (the service account in its `FIREBASE_SERVICE_ACCOUNT` Worker secret; `<dev publisher account>` below) holds `roles/storage.objectUser` on it, because the provider refresh, Post background builds and preview retention write, read and delete objects there ([post-background-storage.js](../../functions/lib/post-background-storage.js)). The dev Functions run as the default compute account, which reads the bucket through its project `roles/editor`; no bucket grant is needed for it. Without the bucket, the provider refresh fails with diagnostic `seal` after its provider fetches pass (Nov. 24, 2026) | None before a release. The jawn-ops release (jamditis/jawn-ops#1319) does not read it. Without the bucket, `system/publicDeployment/externalRefresh/current` stays `failed` with `diagnostic: "seal"` | `gcloud storage buckets create gs://njpbs-dev-public-artifacts --project=njpbs-site-dev --location=US-CENTRAL1 --uniform-bucket-level-access --public-access-prevention`, then `gcloud storage buckets add-iam-policy-binding gs://njpbs-dev-public-artifacts --member=serviceAccount:<dev publisher account> --role=roles/storage.objectUser` |
| The development publisher (`njpbs-dev-cms-publisher`) holds a working PBS Media Manager API key and secret in `MEDIA_MANAGER_CREDENTIAL` (two lines: key, then secret). Its provider refresh runs with `REQUIRE_FRESH_CONTENT=1` ([cloud-external-refresh.ts](../../site/scripts/cloud-external-refresh.ts)), and with a placeholder credential [sync-launch-content.mjs](../../site/scripts/sync-launch-content.mjs) fails, so the refresh record is written `failed` and no context publication follows. The credential is sent only on Media Manager GET reads: the `shows/` list, the newscast asset lookups ([sync-home-newscast.mjs](../../site/scripts/sync-home-newscast.mjs)) and the paginated video catalog ([fetch-public-video-catalog.ts](../../site/scripts/fetch-public-video-catalog.ts)) | None before a release. The jawn-ops release (jamditis/jawn-ops#1319) does not read it | Store the key and secret, one per line, in the development publisher's `MEDIA_MANAGER_CREDENTIAL` secret when the publisher is installed |
| The development publisher has completed one verified provider refresh: `system/publicDeployment/externalRefresh/current` in `njpbs-site-dev` has status `verified`, and the same cycle created `system/publicDeployment/aggregateContexts/current` and `cmsBackgroundOutputs/{search,home}`. That cycle runs only when the publisher's `PUBLICATION_COMMIT_SHA`, `system/cmsPublicationRuntime` (`commitSha` and `cloud.commitSha`) and the idle pointer's `activeCommitSha` are the same commit and the publisher container has a rollout. | None before a release. The jawn-ops release (jamditis/jawn-ops#1319) does not read it | Run the [development release](deploy.md#releases) for that commit: it moves the pointer, the capabilities, the runtime control and the publisher together. After the deploy, the publisher's next cron tick finds the refresh due and runs the first cycle |
| The development publisher's account, which is also the jawn-ops development release reader, holds `roles/cloudfunctions.viewer` and `roles/cloudscheduler.viewer` on `njpbs-site-dev`. Without the grants a read of each scheduled Function and its `firebase-schedule-<name>-us-central1` job with that account returns 403 (Nov. 24, 2026) | [check-dev-setup.mjs](../../scripts/check-dev-setup.mjs). The jawn-ops release reads the Functions with the deploy account, not this one | `gcloud projects add-iam-policy-binding njpbs-site-dev --member=serviceAccount:<dev publisher account> --role=roles/cloudfunctions.viewer --condition=None`, then the same with `--role=roles/cloudscheduler.viewer` |

Before the first release run, check the development grants that nothing else checks ahead of time: `node scripts/check-dev-setup.mjs 3< <dev publisher account key>`. [check-dev-setup.mjs](../../scripts/check-dev-setup.mjs) only reads. It checks the account's project permissions (including the two grants above) and its object access to the development background bucket. It prints one line per check with its fix and exits 1 when any check fails. Other rows have their own read-only checks. `jawn-ops njpbs release admission --target development` (without `--install`) reads the admission record and compares it with production's shape. No read-only check covers the owner Post, the Media Manager credential or the verified-refresh rows. The release runner's input check covers the GitHub `development` environment.

## Event trigger IAM

[check-cms-secret-iam.mjs](../../scripts/check-cms-secret-iam.mjs) checks each
Gen 2 event trigger's declared runtime account, or the Compute default account
when none is declared. It requires an unconditional `roles/eventarc.eventReceiver`
grant on the project and `roles/run.invoker` on the project or target Cloud Run
service. A new service can have pending invocation proof before deployment,
because its Cloud Run service exists only after the Functions deploy. The
post-deploy step confirms each trigger's actual account matches the release
source, adds the missing `roles/run.invoker` binding on that one service
(additive, unconditional), and then checks the grant. The check stays because a
trigger that cannot be invoked drops its events silently. The deploy never adds
receiver grants or project-wide grants.

The grant needs `run.services.getIamPolicy` and `run.services.setIamPolicy`.
Both deploy identities (`njpbs-site` and `njpbs-site-dev`) hold the project-level
`roles/run.admin` grant, which includes both, so no extra role is needed. When
the release adds a trigger service, the pre-deploy check tests these permissions
before any mutation. If that grant is ever removed, the release stops at
preflight instead of after the Functions deploy.

## Video replacement cleanup

`CMS_VIDEO_REPLACEMENT_ENABLED` shows **File versions** to staff, with file
replacement, restore and new viewing copies. It does not turn on deletion.

When a video has a public copy, its new file or viewing copy waits in the state
`review`. Readers keep the current copy until a staff member plays the new one in
**Watch and choose** and uses it. That person needs permission to publish every use
of the video. A video without a public copy changes at once, and so does a restore.

A replacement never deletes a private file. The original, its replica, its viewing
copies and its transcripts stay in private storage, also after the 14 days in which
staff can restore the previous version.

Only the old public copy is deleted. Each swap records the public addresses it
replaced in `mediaRetiredVideoCopies`. They keep working for 14 days. The replacement
tick then hands those exact addresses to the public-copy withdrawal owner, which runs
every 15 minutes. In the transaction that claims the deletion, that owner proves that
no published or scheduled record and no shared setting has one of the addresses, also
as a plain link. When one is still linked, the copy stays for another day. Otherwise
the owner deletes it from R2, purges the cache and requires a public 404 or 410.
When staff take a video off every page, its replaced copies are deleted at once
with the current one, after the same check. A linked copy then stays until its 14
days end, and the daily check follows.

A failed deletion gives the video's public-copy slot back at once, and the next
pass tries again. Two problems send one alert each to the private administrator
chat, never to staff and never from development:

- A copy is still linked when its 14 days end. The alert names the records that use it.
- A withdrawal has failed for one hour. The alert names the video and the failed step.

`CMS_VIDEO_REPLACEMENT_CLEANUP_DRY_RUN` defaults to `true`. In a dry run the tick
logs each due copy once and deletes nothing, so replaced public copies stay
reachable. The cleanup is also a dry run when `CMS_VIDEO_REPLACEMENT_ENABLED` is
off, so that switch stops replacement and the 14-day deletion. Unpublishing still
deletes copies in both modes. Deletion requires separate authorization and the value `false`. It uses
the R2 credentials and cache purge token of ordinary unpublishing. It needs no AWS
role.

## Data scripts and readiness

[deploy-cms.mjs](../../scripts/deploy-cms.mjs) is the only list of data scripts
that a release runs. Each one repeats safely and runs on every CMS release:

| Release step | Script | Required result before the next consumer |
| --- | --- | --- |
| `seed` | `backfill-page-seed-media.mjs` | Referenced launch/seed media resolve through the public projection. |
| `seed` | `seed-media-categories.mjs --if-needed` | Required managed category registry exists and validates. |
| `seed` | `seed-content-sections.mjs --if-needed` | Required section registry exists for editor/save validation. |
| `media-discovery` | `backfill-media-discovery.mjs --apply` | Eligible current media have bounded discovery projections with source provenance. |

No release runs the scripts below. An operator runs one by hand when its data
needs repair. A production run needs its own authorization. The thumbnail,
thumbnail job, category, author profile and byline scripts use the project of
`CMS_TARGET`, and production when it is not set. The media credit script takes
`--project`. The section, private copy and preview scripts always use production.

| Script | Repairs | Without a flag |
| --- | --- | --- |
| `backfill-media-thumbnails.mjs` | Eligible media without valid thumbnails. It does not change originals. | Reports only; `--apply` writes |
| `backfill-media-thumbnail-jobs.mjs` | Missing queue jobs for thumbnails that can be tried again. | Writes |
| `backfill-media-category-assignments.mjs` | Media without a list of category assignments. | Writes |
| `backfill-media-public-credit.mjs` | Public media credits: see [its repair identity](../config/media-credit-repair.md). | Reports only; `--apply` writes |
| `backfill-author-profiles.mjs` | Active accounts without a private author profile. It reports an account without a display name and never guesses. | Writes |
| `backfill-byline-projections.mjs` | Byline projections that do not match their author profile. | Writes |
| `backfill-record-sections.mjs` | Records without a section, from an explicit mapping file. | Writes |
| `backfill-private-video-copies.mjs` | Missing private copies of videos. | Reports only; `--apply` writes |
| `backfill-video-previews.mjs` | Missing or failed video previews. | Reports only; `--apply` writes |

To make a release run a data script, add it to a step in `deploy-cms.mjs`.

A one-time done bit cannot protect records created later. Keep ongoing writer
invariants or a script that repeats safely. Partial failures resume against
current records, with transactional conflicts and omissions retained; no blanket
overwrite to get a deployment green.

Deploy rules/indexes before queries that require them and verify index READY,
including public reader ownership queries. The three Firestore release commands
omit `--force` to preserve undeclared field overrides and TTL. The compare
before a release deploy and the readback after it both ignore those retained
live entries, so an index removed from the file does not make every later
release deploy the indexes again. Retiring a policy
requires its own reviewed explicit scope. Preserve Storage rules and schema
compatibility during forward recovery; do not replace application code with incompatible
lease, tier or lifecycle authority.

## Function deployment and retirement

[deploy-cms-function-batches.mjs](../../scripts/deploy-cms-function-batches.mjs)
deploys all selected exports in one Firebase invocation. The CLI updates up to
40 functions at a time and retries quota (429) refusals itself. The script keeps
no-deletion manifests before every attempt, complete intended export inventory
and final scheduler/readiness smoke; the inventory and scheduler checks catch a
run that reports success without updating every export. When the provider answers an update
without its service ("please re-deploy your functions"), Cloud Scheduler's 400
for the empty URL of a failed export is retried once for that export. Every other
400 is final. Known Cloud Build
`EXPIRED` failures and exact refused Cloud Run invoker-policy reads permit
bounded retry of only the named failed exports after ten seconds, up to two
retries. Require one allowed diagnostic per failed name with no other error
class. Incomplete/unknown failure lists, other faults or missing Deploy complete
confirmation fail the step after the CLI finishes the whole set. Exports that
updated remain live, failed exports keep old revisions and the release stays
mixed. A rerun recomputes the targets and deploys the full selection again.

Function deletion is never simply live-minus-target. The retirement table admits
only reviewed predecessor exports from the completed receipt that the current
source omits, within the approved project, region, codebase and native managed
ownership. A pending entry retains its original source/run/attempt and native
Function/Scheduler identities when a stopped run moves forward. Current source
intent controls targets. A live function in neither the current source nor the
completed receipt stays in place, and so does a function that another tool
deployed. The plan refuses when another tool or codebase owns a deploy target,
when a planned deletion has lost Firebase CLI ownership, or when
`firebase functions:delete <name>` would also reach another live function in
the `<name>-` group. Before each delete,
recheck the current receipt owner and original native identity; afterward prove
Function absence and Scheduler cleanup. Partial/404/lost-response/provider-error
paths retain the journal and lastComplete until actual readback settles them.
The current complete manifest and boundary smoke remain required.

## Receipts and recovery

A development deploy records the preview renderer's component receipt:
`deploy-cms.mjs` runs `component-runner.mjs renderer read`, `start` and
`complete`. Start the receipt before mutation; complete it only after actual
live identity and required proofs agree. An interrupted mutation retains
`in_progress` and `lastComplete`; recompute actual identity on retry.
Renderer receipts are never abandoned. Any preview pause requires a matched
ready renderer before admission resumes. Rule/index changes may already exist
even when no Function changed; preserve that evidence separately.
