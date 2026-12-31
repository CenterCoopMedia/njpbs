# CMS deploy

`node scripts/deploy-cms.mjs <development|production>` deploys the CMS of the checked-out commit. Run it in a
fresh clone, because it renders the target's names into tracked files. Name steps after the target to run only those.

On development every step runs, also after a failed one, with two exceptions. `admin-shell` does not run after a failed `admin-build` or `admin-deploy`. `functions-retirement` runs only after
successful `functions-build`, `firebase`, `cms-api`, `admin-build` and `admin-deploy` steps in the same run. On production a step that depends on a failed one is not run; the smoke always runs. Each prints its name and seconds. The run ends with the list of
failed steps and the provider's error, and exits 1 when the list is not empty.

Five consecutive failures in a bounded transport retry stop the step. The script prints the full
deploy command so the rerun includes setup and any steps the failure blocked. Firebase's deploy retry
and the preview recovery waits follow the provider state.

| Step | What it does |
| --- | --- |
| install | `npm ci` at the root and in `site` |
| render | Writes the target's origins and resource names into the source |
| functions-build | Builds the Functions contracts and writes the runtime parameters |
| seed | Adds missing page images, media categories and desks |
| firebase | Each rules part (Firestore rules, Firestore indexes, Storage rules on production) whose file differs from the live release, then one query on each Firestore index until Firestore answers all of them, then the Functions whose code or runtime inputs differ from their live deploy, each by name ([functions-deploy-selection.mjs](../../scripts/lib/functions-deploy-selection.mjs)). Each Function carries the commit that deployed it in `CMS_ADMIN_BUILD_REVISION`; a Function deploys when its module closure differs between that commit and this one, when it is not live, or when a secret it binds has a newer version. Each Function also carries `CMS_FUNCTIONS_RENDER_INPUTS`, the hash of the deployment input values that the render writes into Functions files, so a changed deployment input is a changed runtime variable. Every Function deploys when shared inputs (startup modules, the startup code of `functions/index.js`, the Functions lockfile, the contract compiler, build and contract configuration) or a script that writes Functions files changed. A missing graph, incomplete inventory, or unreadable secret-version metadata stops the Firebase step before it changes rules, cleanup policy, or Functions. A changed runtime variable deploys the Functions whose code names it; a private one, and one that no Function names, deploys all. A `lazyExport` line of `functions/index.js` counts only for its own Function, so a new Function deploys without the rest. The log and the run summary list the Functions and the reason for each. The plan names every target before the first Firebase write. Functions with new failure policies deploy in a separate `--force` batch after a live inventory check rules out deletions and trigger changes. A provider failure can narrow a retry to the failed names in the same batch. Then every deployed Function without on-deploy base image updates is set to them and rebuilt, and the step fails if any is left without them ([functions-base-image.mjs](../../scripts/lib/functions-base-image.mjs)). It sends at most 50 changes a minute, under the provider's 60 writes a minute, and waits until no Function is rebuilding. Automatic base image updates stopped every cold start on 2026-10-22; Firebase creates new Functions with them and does not change the policy of existing ones. The staging component runner does the same |
| event-grants | Lets a new event trigger's identity call its Function |
| media-discovery | Builds the media discovery checkpoint when it is not ready and probes its indexes; Admin deploy waits for it |
| cms-api | Deploys the CMS API Worker, then reads `/health` at its address until it answers with this commit |
| functions-smoke | Sends a request to each Function boundary. The production Admin deploys only after every one answers |
| renderer | Deploys the preview renderer when its source changed, and waits until it reports ready. The image is built and pushed while the `firebase` step runs and previews are open; the deploy itself starts at this step, and only when no step before it that it needs failed. After a failure the previous Worker version and previews return, or the new container finishes. On development it also writes the renderer component receipt |
| studio | Builds and stores the Studio connector of this commit |
| admin-build, admin-deploy | Builds the Admin and uploads it to Pages. On production the build starts with the renderer step |
| admin-shell | Production: opens the Admin sign-in page through Access. Then reads `admin-status.json` at the live Admin until it names this commit; development sends the Access token of the signed-in smoke |
| functions-retirement | Deletes each Function that this deploy made at a commit that exported it (its `CMS_ADMIN_BUILD_REVISION` and that commit's `config/release-surfaces.json`) and that this commit no longer exports, with its Scheduler job, through [functions-retirement.mjs](../../scripts/lib/functions-retirement.mjs), then reads back that each is gone. A Function of another tool, codebase or region stays. Prints `Removed Functions: <names>` or `Removed Functions: none` in the log and the run summary. Runs only after successful `functions-build`, `firebase`, `cms-api`, `admin-build` and `admin-deploy` steps in the same run, so no previous caller loses a handler |
| smoke | One signed-in private preview in Chrome |
| notes | Prints missing event receivers and secret accessors, and an App Check key that differs. Never fails the run |

The `firebase` and `admin-deploy` steps refuse a commit with a block or record type that the live site does not know,
because the site answers 503 for a page that uses it. A new type takes two releases: first the site half alone, then the CMS.

Inputs are environment variables: `CMS_DEPLOYMENT_VARIABLES_JSON` (the GitHub variables as one object),
`FIREBASE_SERVICE_ACCOUNT`, `CLOUDFLARE_API_TOKEN`, `CMS_EDGE_ORIGIN_SECRET`, `CMS_PREVIEW_R2_CREDENTIAL`,
`CMS_PREVIEW_SMOKE_CREDENTIAL`, `CMS_ADMIN_ACCESS_API_TOKEN` (production) and, for development, the
`CLOUDFLARE_DEV_*`, `CMS_DEV_PREVIEW_*` and `CMS_DEV_ACCESS_*` names. The renderer step needs Docker. `NJPBS_RELEASE_VERSION` (`vX.Y.Z`, from the
workflow's `version` input) is optional; when set, `admin-build` writes it as `build.version` in the staff `/guide-content/admin-status.json`.

A development run first checks its settings and stops before the install step when one can be production's. The
refusal lists every such setting: a resource or origin without a dev name, a `VITE_FIREBASE_*` value that differs from
the dev project's recorded web app (`FIREBASE_DEV_WEB_API_KEY`, `CMS_DEV_FIREBASE_WEB_APP_ID`,
`FIREBASE_DEV_APPCHECK_SITE_KEY`), a smoke target that is more than an editor path, and a feature switch that is not in
`CMS_DEPLOYMENT_VARIABLES_JSON`. On development that object holds the development environment's variables and, from
the repository, the names that only development uses.

## Releases

A routine release is one command, `jawn-ops njpbs release run --target
production --repo CenterCoopMedia/njpbs --source <sha>`. It deploys the
CMS through `cms-deploy.yml`, and staff keep publishing while it runs.

Before the production GO, test each storage read that is new for an account. With a token of that component's own
production account, call `GET https://storage.googleapis.com/storage/v1/b/<bucket>/iam/testPermissions?permissions=storage.objects.get`.
The answer must list `storage.objects.get`. A development pass does not prove it, because each target has its own
accounts and grants. On December 23, 2026, the production preview renderer account could not read the public
artifact bucket, and no release check found it; every Schedule and Live preview would have failed after the release.
Delete this paragraph when a release preflight tests these grants on production.

### When a change updates all Functions

The `release-plan` job of a pull request shows how many Functions its release updates and the files that cause it
([functions-deploy-count.mjs](../../scripts/functions-deploy-count.mjs)). It blocks nothing. A release of all Functions
starts more new versions than Cloud Run's CPU limit of the region allows at once, so Google refuses some and the release
repeats them. When the line says "all", look at the file that it names:

| File or reason | What to do |
| --- | --- |
| A startup module of `functions/index.js` | Move code that only some Functions need out of the startup path. |
| `functions/package.json` or its lockfile | Put the package updates of one week in one release. |
| A script that writes Functions files | Release it with another change that updates all, when it can wait. |
| A private parameter, or one that no Function names | Add a parameter in the change that first reads it. A private one always updates all. |
| Another file that no Function needs | Correct the selection in [cms-component-receipt.mjs](../../scripts/lib/cms-component-receipt.mjs). |

## Component and authority map

| Component | Source/contract | State that proves completion |
| --- | --- | --- |
| Public Worker and Assets | [Public Worker](public-worker-deploy.md) | Active provider deployment/version, exact ordinary-route publication receipt and idle generation pointer |
| Public publisher | [Cloud publisher](cloud-publisher.md) | Exact Worker/container/runtime pins, original release batch and public capability/receipt |
| Firebase Functions, rules/indexes | [Functions](functions-deploy.md) | Complete inventory/identities, rules/index readiness, scheduler targets and component receipt |
| CMS API and published readers | [CMS API](cms-api-deploy.md) | Exact Worker version/bindings, secret agreement and endpoint/old-reader proofs |
| Private preview | [Renderer](cloud-preview-renderer.md) | Exact compiled package/image/source, runtime ready and admitted artifact proof |
| Admin | [Admin](admin-deploy.md) | Exact retained build artifact/manifest, Pages security/bindings and staff checks |
| Development and small gateways | [Gateways](small-worker-gateways.md) | Per-component route/binding/version and exact refusal/non-delivery proof |
| Schedule/PDF | [Schedule](../runbooks/schedule-pdf.md) | Accepted input and exact JSON/PDF packet, ordinary public output proof |
| Staff admission | [Access](staff-access-runbook.md) | Protected rules and separate reader activation/account acceptance |

Git source does not restore Firestore or media. Public committed assets, private
R2 objects and provider-hosted images/video have separate owners. A component
rollout changes only its own surface.

## Development for review

Development is the review copy for NJ PBS staff: dev Boardwalk at
<https://dev-admin.njpbs.org> and the dev site at <https://dev.njpbs.org>. Both are
behind Cloudflare Access. Development media is served from <https://dev-media.njpbs.org>,
the custom domain of the dev media bucket. That host is a destination of the dev
Boardwalk Access application, whose eager redirect cookie sets its cookie at a dev
Boardwalk sign-in. Images on the dev site therefore load only after the reviewer
signs in to dev Boardwalk. One command on landofjawn deploys a commit to
development, with the CMS, publisher and public site:

```bash
jawn-ops njpbs release run --target development \
  --repo CenterCoopMedia/njpbs --source <full commit sha> --json
```

Every production release runs this command first for its own source
(jawn-ops `docs/release.md`), so development is never older than the last
production release. `cms-dev-deploy.yml` deploys only the dev preview
gateways, so its run list does not show when development was last deployed.
To see the deployed commit, read the newest `njpbs-dev-admin` Pages deployment
or the loaded build in dev Boardwalk.

To put an open pull request on development for review, push its branch to
`CenterCoopMedia/njpbs` and give its full head SHA as `--source`. The publisher
image checks CI for that SHA. It warns if CI has yet to report a result and
stops if there is a completed result with no successful `CI / ci` proof.
The hosted workflows run from `main`. The release deploys the development CMS
from landofjawn with `scripts/deploy-cms.mjs development`.

Development holds one commit at a time. A second command refuses with
`NJPBS_RELEASE_RUN_ACTIVE` while one runs, and the last command that finishes
is the one staff see. Review branches therefore take turns: the coordinator
names the branch that is on development, and when its review ends, the same
command with current main puts main back. To show two changes together, stack
the branches and deploy the top one. The next production release also puts its
main commit back on development.

## Development published seed

The [seed operator](../../scripts/seed-dev-published.mjs) keeps `export`,
`validate`, `copy-media`, `import` and `verify` separate, with a fixed
production-read/development-write project pair, the explicit Node type-stripping
flag and service-account JSON on stdin. Export accepts only the production
service account that `SEED_EXPORT_IDENTITY` names; give that account Firestore
viewer access and nothing else. Before any read, export confirms at project
level that the account can get and list Firestore entities and holds none of
the probed Firestore write, import, export or Cloud Storage permissions. That
check cannot see a grant on an individual bucket. The script makes no Cloud
Storage call. Import and verify accept only the dedicated dev seed writer. A
private operator step verifies the dedicated read-only source identity
(including that it has no production bucket-level storage grant) and the
dev-only writer identity before their first use and after any IAM change. The
procedure uses no ADC and no Auth or database export. Never substitute an
administrator credential.

### Refresh dev before a rehearsal

Run from a fresh clone at the source SHA, after the root and `site` installs and
`npm run functions:build`. `SEED_READER_COMMAND` and `SEED_WRITER_COMMAND` are
operator-supplied commands that stream the production reader and dev writer
service-account JSON to stdout at use time; `SEED_EXPORT_IDENTITY` is the
reader's service-account email.

Plan (read-only on both projects):

```bash
set -euo pipefail
STATE=$(mktemp -d)   # owner-only; keep it for the rehearsal record
SHA=$(git rev-parse HEAD)
SEED="node --experimental-strip-types --no-warnings scripts/seed-dev-published.mjs"
PAIR="--source njpbs-site --destination njpbs-site-dev"
# The code-context receipt names the generation the production pointer serves.
curl -fsS 'https://njpbs.org/_publication.json?cms-context=code' > "$STATE/publication.json"
sh -c "$SEED_READER_COMMAND" |
  $SEED export $PAIR --source-sha "$SHA" --publication "$STATE/publication.json" --output "$STATE/manifests" | tee "$STATE/export.json"
MANIFEST=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).path)' "$STATE/export.json")
$SEED validate $PAIR --manifest "$MANIFEST"
sh -c "$SEED_WRITER_COMMAND" | $SEED import $PAIR --manifest "$MANIFEST" | tee "$STATE/plan.json"
```

The dry run is the plan. `restored` lists seeded records that dev changed or
deleted; `removed` lists seeded Pages, Posts, settings and public author
profiles the source no longer publishes. Each
entry records the document and receipt hashes the dry run saw. Apply takes the
plan from the same run and restores or removes a listed row only while both
hashes still match.

The plan is checked before apply in one of two ways:

- By hand: read `plan.json`. Every `restored` path must be a seeded record a dev
  rehearsal or proof changed, and every `removed` path must be a record
  production no longer publishes. Stop and investigate a path you cannot explain.
- Through `jawn-ops njpbs release run --target development`: the command applies
  the plan from the same run with no person wait. Apply itself enforces the
  [dev rehearsal refresh policy](../../AGENTS.md): it acts only on seed-written
  rows whose path, document and receipt hashes the plan binds, and refuses
  anything else. The plan and apply records go into the run record.

Then apply:

```bash
sh -c "$SEED_WRITER_COMMAND" | $SEED import $PAIR --manifest "$MANIFEST" --plan "$STATE/plan.json" --apply | tee -a "$STATE/apply.json"
```

After a first import, run the dev CMS deploy (its `seed` step runs the page
seed media backfill) and confirm its log reports 12 page seed media records
created or verified. Then run the dry run and apply again: import skips page
seed records the backfill has not made, so only this second pass carries a
production page seed image credit onto them (`credited` in its output lists
each one with the credit it replaced). Then verify:

```bash
sh -c "$SEED_WRITER_COMMAND" | $SEED verify $PAIR --manifest "$MANIFEST" | tee "$STATE/verify.json"
```

If the snapshot references a Sponsor or Newsletter card, export also needs
`--context` with the retained public context of that publication and refuses
without it. Production's Nov. 23, 2026 snapshot references none.

Keep `plan.json`, `apply.json` and `verify.json` with the rehearsal run record.
Apply prints one JSON line per committed group, then a summary, so a partial
apply still records what it wrote; `tee -a` keeps every attempt when you resume. The summary's `plan` field compares the apply
with its plan: `matched` is false when a planned path was not applied or a
withdrawn row was `retained` because the plan did not list it.

`verify` prints the manifest hash, the source publication receipt, the export
time and per-collection counts; record that line with the rehearsal. It fails
when any seeded dev document differs from the manifest or dev still tracks a
record the snapshot no longer has. It also fails while a referenced page seed
image is missing in dev. Rerun the apply with the same manifest and
plan to resume an interrupted refresh; finished groups report `unchanged`.

### What the refresh copies and reconciles

Public immutable snapshots and allowlisted registries only: routed published
Pages, Posts, Programs and Events whose `publishAt` has passed, the three public
settings, every published public author profile (referenced or not), and the
public media records they reference.
No draft, hidden, deleted, scheduled, staff-type, private profile, Auth, queue,
lease, system, secret or rights-attestation data. Published snapshots are
rebuilt through the publish contract and scrubbed of email, private, internal,
credential, token and storage fields. Settings keep their public schema;
provenance lives in `devSeedRecords`. Registered credits missing a public
profile become frozen custom credits. Public media stays a read-only production
dependency: dev records keep the `media.njpbs.org` URLs, so the refresh adds no
dev storage. Strict HTTPS host/path/type/size/redirect gates and real HEAD/GET
byte counts apply. Optional local hashed copy receipts never upload or rewrite
URLs. The refresh skips the page seed images (`PAGE_SEED_MEDIA` in
`scripts/backfill-page-seed-media.mjs`); the CMS deploy's page seed backfill
writes them in its `seed` step on every run. Dev keeps the backfill's alt text suggestion for them;
pages render their blocks' own alt text.

The first full import requires absent deployment and preview pointers and
empty queues; it then creates generation zero and a paused, unconfigured
preview. Later imports never reset controls. Apply writes in transactional
groups of at most 100; a group Firestore refuses as too big is halved until it
commits. Without a plan it refuses a seeded record that dev edited
or deleted and retains a seeded record the source withdrew. With a plan it
restores or removes only the listed seed-written rows whose document and receipt
still match the dry run; a seeded record changed after the dry run is refused.
The refresh removes only withdrawn public records (Pages, Posts, settings and
public author profiles). Seeded media, categories, sections, private author rows
and Sponsor or Newsletter cards stay, because dev-authored records may use them.
A seeded Post whose row no longer matches its seed receipt has no known kind and
is never removed; if the source withdrew it, the plan lists it as `unresolved`
and verify fails until it is resolved. Like
the publication owners, apply advances the public context (and its withdrawal
fence for a removal) when it changes public records, and advances the media
discovery revision, clearing the cached active count, when it changes seeded
media. An untracked dev record at a source path is always refused, so
dev-authored fixtures are never overwritten. Configuration-only manifests
reconcile only the section and media-category registries, remove nothing, and
leave content, runtime controls and the `dev-seed` category alone.

## Timing evidence

For latency, retain acceptance, queue wait, cold import/startup, preparation,
upload/activation, serving observation and CMS settlement separately. Correlate
exact request/content/source/context and use persisted timing fields. Overlapping
probes cannot be summed as wall time. A warm sample, old audit or import-only
benchmark is not a current percentile or proof of click-to-live. Keep expiry,
freshness and withdrawal gates while measuring. See [schedule/PDF](../runbooks/schedule-pdf.md).

## Incident recovery

First read actual affected component source/provider/receipt and trusted tooling.
Preserve observations privately; fix forward through reviewed source and one
pinned paired release. A reset of the `production` branch does not recover an
active Worker or CMS. For wrong content, distinguish CMS correction/publication
from source change and investigate unauthorized write access when indicated.

Credential compromise requires separate incident authority: rotate at issuer
first, update every active/recovery consumer, quiesce/redeploy/readback, revoke
prior credentials and audit the exposure window. Do not restart retired owners
to test rotation. Report intake and publisher alerts share downstream secrets:
coordinate downstream-first and both Worker copies. Detaching the intake custom
domain contains direct posts; hiding the site widget alone does not. Secret
rotation alone does not contain public spam. Retain exact private incident note,
timeline, causes, recovery proof and remaining gaps.

Verify apex/www redirects and proxy headers, Home/Post/support/live/watch,
styled 404, public search and privacy on ordinary URLs; inspect console errors.
DNS reversals can propagate slowly; preserve prior records/proxy state before
any separately authorized edit. PBS-hosted embed/portal failures require
provider diagnosis; schedule freshness is a separate baked-input problem.

Database delete protection, PITR, scheduled exports, media backups and restore
drills are different controls. Read fresh provider/evidence receipts for each.
Enabled protection is not proof of a tested restore. Missing export retention,
pre-migration snapshot or restore/isolated media drill remains a recovery gap;
source checkout and playable viewing-copy backup cannot restore original CMS
media identities. Never turn a historical claim into current recovery proof.
