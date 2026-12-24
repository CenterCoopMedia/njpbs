# Runtime switches

The [repository code owner](../../.github/CODEOWNERS) is accountable for the
switches below. The owner column identifies the responsible operational area.
When a removal condition is met, remove the switch, its obsolete branch, any
tests specific to that branch, and its supplier declarations in the same change.

The default is the behavior for an omitted setting unless a profile requires an
explicit value. **Repo** and **production Environment** identify observed
GitHub Actions settings. **Committed** identifies a checked-in profile or
build step. These are supplier values. Firestore documents, installed provider
bindings, and effective operator settings need their own readback.

The inventory for #151 excludes the separately owned Studio controls
(`LIVE_PRODUCTION_ENABLED`, `VITE_LIVE_PRODUCTION_ENABLED`, and
`LIVE_PRODUCTION_STREAM_ENABLED`), schedule controls, and the public-switch and
release-path controls, including `CMS_PREVIEW_CLOUD_ENABLED`.

## Keep

### Boardwalk and editorial settings

| Switch | Reader | Default and supplier evidence | Owner | Remove when |
| --- | --- | --- | --- | --- |
| `AUTHOR_PAGES_LIVE` / `VITE_AUTHOR_PAGES_LIVE` | [Author release controls](../../admin/src/lib/author-profile-release.ts), [Admin build](../../scripts/deploy-cms.mjs) | Off unless exact `true`. Production Environment: on. | Boardwalk Admin | The public author routes and publication admission have a proven rollback that does not require hiding Admin publication controls. |
| `VITE_CMS_PREVIEW_ENABLED` | [Content tab](../../admin/src/components/ContentTab.tsx) | Off unless exact `true`. Repo and committed development build: on. | Boardwalk Admin | All supported Admin targets have preview and the component can derive availability from the selected preview service. |
| `VITE_USE_EMULATORS` and Firebase emulator host markers | [Admin Firebase configuration](../../admin/src/lib/firebase-config.ts), [Functions edge authorization](../../functions/lib/cms-edge.js) | Local Vite development uses emulators. Deployed development requires exact `false`. Production refuses `true` and permits omission. | Boardwalk Admin and Functions | Local and CI workflows use another isolated Firebase target and deployed builds retain the emulator refusal. |
| `CMS_BYLINE_EDGE_ENABLED` | [CMS API byline route](../../cms-api/src/index.ts) | Off unless exact `true`. Committed production: on. Committed development: off. | CMS API | Both tiers use the same verified byline route and can retire the alternate route. |
| `ALLOW_LOCAL_ORIGINS` | [CMS API origin policy](../../cms-api/src/index.ts) | Local origins require exact `true` on an eligible target. Committed production and development: false. | CMS API | Local development uses separate explicit origin policy and the deployed gateway has no local-origin bypass. |
| `CMS_DEV_REPORT_INTAKE_MODE` | [CMS API report route](../../cms-api/src/index.ts), [development target assertions](../../scripts/assert-dev-cms-targets.mjs) | No mode by default. Committed development: `stored-only`. | Report intake | The development target has independently isolated report delivery and its no-external-delivery proof no longer depends on this mode. |
| `system/cuezIntegration.enabled` | [StoryDesk transfer Functions](../../functions/cuez-transfers.js) | Missing or non-true refuses transfers. Installed value requires Firestore readback. | Boardwalk integrations | StoryDesk is retired or an equivalent integration control governs all transfer entry points. |
| `system/electionResultSources.ap.enabled` | [Election source poller](../../functions/lib/election-source-poller.js) | Off unless true and the provider budget is valid. Installed value requires Firestore readback. | Election integrations | AP polling is retired or equivalent credential and quota admission replaces this setting. |
| Election source connection `paused` | [Connection store](../../functions/lib/election-source-connections.js), [poller](../../functions/lib/election-source-poller.js) | An authorized new connection starts unpaused. Values vary by connection. | Election integrations | Connections are retired or another control stops polling per connection while preserving pending results and audit history. |
| `public-homepage-banner.enabled`, `njDecides` | [Banner controls](../../admin/src/components/PublicHomepageBannerSettings.tsx), [CMS settings contract](../../packages/content-core/src/cms-settings.ts) | Both off by default. Values come from published editorial settings. | Homepage editors | The banner and its optional election styling are retired or the replacement preserves editor control over both. |
| Story CTA rules `enabled` and story opt-out | [CTA settings](../../admin/src/components/StoryCtaSettings.tsx), [public rendering](../../site/src/lib/story-ctas.ts) | New rules start enabled. Story opt-out defaults to false. Values vary by rule and story. | Editorial settings | Automatic CTA insertion is retired or the replacement preserves per-rule and per-story control. |
| Cost ledger line `enabled` | [Cost ledger](../../functions/lib/cost-ledger.js) | A line stays active unless explicitly set false. Values vary by ledger line. | Cost ledger | A replacement can exclude inactive lines from totals while retaining their history. |

### Media and cost controls

| Switch | Reader | Default and supplier evidence | Owner | Remove when |
| --- | --- | --- | --- | --- |
| `CMS_PRIVATE_VIDEO_ENABLED` | [Private video runtime](../../functions/lib/private-video-runtime.js) | Off. Repo: on. Development: `CMS_DEV_PRIVATE_VIDEO_ENABLED`. | Media delivery | All active callers use a proven private delivery path with equivalent shutoff and access checks. |
| `CMS_MEDIA_AWS_VIDEO_ENABLED` | [Media source registry](../../functions/lib/media-source-runtime.js) | Off. Repo: on. Development: `CMS_DEV_MEDIA_AWS_VIDEO_ENABLED`. | Media storage | No retained media depends on this S3 source, or isolated source registration replaces the toggle. |
| `CMS_MEDIA_AWS_ARCHIVE_ENABLED` | [Media source registry](../../functions/lib/media-source-runtime.js) | Off. Repo unset. Committed development: off. | Media storage | The separate archive source has no deployed or supported operator consumer. |
| `CMS_MEDIA_CLIP_PROCESSING_ENABLED` | [Clip API and scheduler](../../functions/video-clips.js) | Off. Repo: on. Development: `CMS_DEV_MEDIA_CLIP_PROCESSING_ENABLED`. | Media processing | Clip processing is retired or queue admission can independently stop new jobs and preserve existing outputs. |
| `CMS_MEDIA_EDITOR_EXPORTS_ENABLED` | [Clip exports](../../functions/video-clips.js) | Off. Repo: on. Development: `CMS_DEV_MEDIA_EDITOR_EXPORTS_ENABLED`. | Media processing | Editor exports are retired or equivalent independent export admission replaces the switch. |
| `CMS_MEDIA_ORIGINAL_COPIES_ENABLED` | [Clip and original-copy processing](../../functions/video-clips.js) | Off. Repo: on. Committed development: off. | Media storage | Original-copy jobs are retired or equivalent reference, cost and write controls govern their lifecycle. |
| `CMS_MEDIA_PREVIEW_PROCESSING_ENABLED` | [Video preview scheduler](../../functions/video-previews.js) | Off. Repo: on. Development: `CMS_DEV_MEDIA_PREVIEW_PROCESSING_ENABLED`. | Media processing | Preview generation can be stopped independently by the replacement queue without losing accepted jobs. |
| `CMS_MEDIA_TRANSCRIPT_PROCESSING_ENABLED` | [Transcript scheduler and request handler](../../functions/video-transcripts.js) | Off. Repo: on. Development: `CMS_DEV_MEDIA_TRANSCRIPT_PROCESSING_ENABLED`. | Transcription | A replacement can stop accepting transcription work and drain accepted jobs across providers. |
| `CMS_MEDIA_TRANSCRIPT_LOCAL_ENABLED` | [Local transcript configuration](../../functions/video-transcripts.js) | Off. Repo: on. Development: `CMS_DEV_MEDIA_TRANSCRIPT_LOCAL_ENABLED`, off unless a test runs. | Transcription | The local worker is retired or is the sole admitted provider with its own circuit breaker. |
| `CMS_MEDIA_TRANSCRIPT_FALLBACK_ENABLED` | [Transcript scheduler](../../functions/video-transcripts.js), [paid fallback](../../functions/lib/video-transcript-paid-fallback.js) | Off. Repo: on. Committed development: off. | Transcription | The cross-provider fallback is retired or another policy can stop fallback spending independently. |
| `CMS_MEDIA_TRANSCRIPT_AUDIO_ENABLED` | [Transcript configuration](../../functions/video-transcripts.js), [worker audio](../../functions/lib/video-transcript-audio-runtime.js) | Off. Repo: on. | Transcription | Audio staging is retired or its replacement has equivalent independent credential and resource admission. |
| `CMS_MEDIA_TRANSCRIPT_BYOK_ENABLED` | [BYOK settings and admission](../../functions/video-transcript-byok.js), [BYOK runner](../../functions/video-transcript-byok-runner.js) | Off. Repo: on. Committed development: off. | Transcription | Paid credential-backed work is retired or another guard stops new requests without losing the credential-revocation path. |
| `system/videoTranscriptionWorkerAuth.enabled` and transcription credential `enabled` | [Worker authorization](../../functions/video-transcript-worker.js), [credential store](../../functions/lib/video-transcription-credentials.js) | Missing worker enrollment refuses access. A new saved credential starts enabled. Values require Firestore readback. | Transcription | The corresponding worker or credential integration is gone, or the replacement supports equivalent per-worker and per-credential revocation. |
| `CMS_MEDIA_PURGE_SWEEP_ENABLED` | [Media purge deployment policy](../../functions/lib/media-purge-deployment.js), [sweep](../../functions/media-purge-sweep.js) | Off. Repo: on. | Media retention | The sweep is retired or another control can stop scanning separately from permanent deletion. |
| `CMS_MEDIA_PURGE_REAL_DELETES_ENABLED` | [Purge policy](../../functions/lib/media-purge-deployment.js), [executor](../../functions/lib/media-purge-executor.js) | Off. Repo unset. | Media retention | Permanent purge is retired or separate verified admission still prevents unapproved deletes. |
| `system/mediaPurge.enabled` and `dryRun` | [Sweep](../../functions/media-purge-sweep.js), [executor](../../functions/lib/media-purge-executor.js) | Sweep setting defaults to enabled and dry-run. Deployment real-delete admission also applies. Values require Firestore readback. | Media retention | Another runtime mechanism can stop or dry-run deletion without touching unrelated services. |
| `system/mediaPurge.immediateDeleteDelegates` | [Image bin](../../functions/list-binned-media.js), [permanent deletion](../../functions/media-purge-now.js) | Optional array of explicitly delegated administrator UIDs. An absent or empty array grants nobody access. Only a backend operator can change it. The deployment real-delete fence and runtime switches still apply. | Media retention | Permanent image deletion no longer accepts individual delegations. |
| `CMS_VIDEO_REPLACEMENT_ENABLED` | [Media source configuration](../../functions/lib/media-source-runtime.js), [source uploads](../../functions/source-media-uploads.js), [source replacement](../../functions/source-video-replacement.js) | Off. Off also stops the 14-day deletion of replaced public copies. Repo unset. Development: `CMS_DEV_VIDEO_REPLACEMENT_ENABLED`. | Boardwalk media | Staff use replacement and new viewing copies in production, and no owner needs to turn them off. |
| `CMS_VIDEO_REPLACEMENT_CLEANUP_DRY_RUN` | [Media source configuration](../../functions/lib/media-source-runtime.js), [source replacement](../../functions/source-video-replacement.js) | Dry-run. Repo unset. Committed development: dry-run. | Media retention | Cleanup is retired or separately reviewed permanent-deletion authorization replaces this guard. |
| `NJPBS_VIDEO_BACKUP_ENABLED` | [Backup service entrypoint](../../infrastructure/video-backup/run.sh), [copy command](../../scripts/backup-video-viewing-copies.mjs) | Off. Installed host value needs readback. See the backup project setting below. | Media backup | A replacement retains verified backups and an independent stop for scheduled copy work. |
| `COST_LEDGER_GCP_PULL`, `COST_LEDGER_CLOUDFLARE_PULL`, `COST_LEDGER_AWS_PULL`, `COST_LEDGER_GITHUB_PULL` | [Cost ledger refresh](../../functions/cost-ledger-refresh.js), [provider dispatch](../../functions/lib/cost-pullers.js) | Off individually. Repo: all four on. | Cost ledger | Remove a provider's switch with that provider's puller, or when a provider-specific credential circuit breaker replaces it. |
| `system/billing.disabled` | [Spending guard](../../functions/lib/billing-state.js) | Missing control permits metered work. An operator sets it by hand: see [budget alerts](#budget-alerts-and-the-manual-spending-stop). Control needs Firestore readback. | Billing operations | All metered consumers use a replacement spending halt and its on-budget, over-budget and recovery behavior is proven. |
| `BILLING_KILL_SWITCH_MODE`, `BILLING_KILL_SWITCH_THRESHOLD` | [Cloud Billing kill switch](../../infrastructure/billing-kill-switch/index.js) | `simulate` and ratio `1.0`. Keep `simulate`: see [budget alerts](#budget-alerts-and-the-manual-spending-stop). Installed provider value needs readback. | Billing operations | The standalone service is retired. |

Set `GOOGLE_CLOUD_PROJECT` to the backup Firebase project before running
`--inventory` or enabling scheduled copies. The service reads its environment
from `~/.config/njpbs-video-backup.env`. The service account's `project_id` must
match. Scheduled copies track inventory separately for each project. The first
run after this change starts a fresh inventory and keeps existing verified
archive receipts. Keep a single writer per destination bucket.

### Budget alerts and the manual spending stop

A budget alert only notifies. Google Cloud emails the recipients set on the
budget, and `billingKillSwitch` writes one log entry for each budget message:
`ignored` below the threshold and `simulate` at or above it. Nothing pauses
automatically.

Keep `BILLING_KILL_SWITCH_MODE` at `simulate`. In `enforce` mode the function
removes the billing account from the whole project, which stops the CMS and
publishing.

The project owner decides whether to stop spending. An operator with production
Firestore write access then sets the `system/billing` document by hand in the
Firebase console or with the Admin SDK. Security rules refuse every client
write, and no code in this repository writes the document.

- To stop, set `disabled` to the boolean `true`. Set `reason` to a short
  sentence, because staff see it when an image upload or a preview is refused.
- To resume, set `disabled` to `false` or delete the document.
- Read the document back after each change.

While `disabled` is `true`:

- Generated public updates stop: Home, listings, author pages, feeds, the
  content API, the sitemap and search.
- Boardwalk refuses to remove a published Post. It also refuses new publication
  of settings and of records such as events, and requests to the publish queue.
- Boardwalk refuses staff previews and image uploads, replacements and upload
  recovery. Permanent image deletion pauses.
- New video clips, new transcripts, transcript exports and Deep Archive restores
  do not start.

The switch does not stop everything. Public pages stay up and drafts still save.
Boardwalk still accepts a Post or Page through direct publication, but the
generated updates above wait. The switch does not stop other Google Cloud use,
such as Function calls and Firestore reads.

### Build and operator controls

| Switch | Reader | Default and supplier evidence | Owner | Remove when |
| --- | --- | --- | --- | --- |
| `PUBLIC_ONLY` | [Site build target](../../site/src/lib/build-target.ts), [apex route](../../site/src/pages/index.astro) | Off. Committed hosted CI: on for the limited distribution check. | Public site | The landing-page and wiki distribution target is retired with its existing hosted coverage. |
| `INTERNAL_SURFACES` | [Site build target](../../site/src/lib/build-target.ts) | Off. Committed preview and designated CI build: on. | Public site | Internal pages move to an isolated artifact or are deleted, with public artifact exclusion still proved. |
| `DATA_HUB_PUBLIC` | [Site build target](../../site/src/lib/build-target.ts), [compiled renderer](../../site/scripts/compiled-renderer-adapter.mjs) | Off by default. Committed initial and frozen public release builds set `1`. | Public site | All supported Data Hub renderers can use the same admitted content and the restricted build still omits the route. |
| `CMS_CONTENT_MODE` and `CMS_LOADER_STRICT` | [CMS site loader](../../site/src/lib/cms-loader.ts) | Published and non-strict absent additional build constraints. Committed public and frozen builds select published/strict. | Public site | Separate entrypoints select their data source explicitly and public builds still fail closed on missing content. |
| `CMS_OFFLINE_BUILD`, `CMS_DEV_FROZEN_BUILD`, `CMS_RETAINED_IMAGES_READY` | [Astro configuration](../../site/astro.config.mjs), [font preparation](../../site/scripts/prepare-public-fonts.mjs), [release build wrapper](../../site/scripts/build-with-production-sync.mjs) | Off until set to `1` by the corresponding build. | Public site | A single hermetic build input proves retained media/fonts without these process flags. |
| `PUBLIC_ARTIFACT_BATCH_MODE`, `PUBLIC_POST_RENDERER_COMPILE` | [CMS loader](../../site/src/lib/cms-loader.ts), [release build wrapper](../../site/scripts/build-with-production-sync.mjs) | Reserved batch and compile enabled on an admitted build request. Committed background and initial-install commands skip compilation. | Public publication | The remaining build types each have explicit entrypoints with the same reservation and artifact validation. |
| `PUBLIC_GA4_REQUIRED`, `PUBLIC_REPORT_REQUIRED`, `PUBLIC_SHARE_REQUIRED` | [Public layout](../../site/src/layouts/PublicSiteLayout.astro), [report widget](../../site/src/islands/ReportProblemDialog.astro), [share widget](../../site/src/islands/ShareSubmission.astro) | Off absent a build flag or platform requirement. Production render environment sets these according to the required feature configuration. | Public site | Required integrations are fixed by target configuration while previews remain isolated and release-time missing-input checks still fail. |
| `POLITICS_PREVIEW_FIXTURE_MODE` | [Politics preview build](../../site/src/lib/politics-guide-preview-build.ts) | Off. Explicit fixture mode requires CI. | Public site | The separately proved fixture-only preview target is removed or replaced. |
| `CMS_PAGE_FIXTURE_FALLBACK` | [Fixture content config](../../site/tests/fixtures/published-pages/static/content.config.ts), [renderer parity check](../../site/scripts/check-public-page-renderer.ts) | Off. The hosted parity check enables it for its committed-frame build. | Public site | Each fixture mode has a dedicated static entrypoint or the committed-frame proof has an equivalent replacement. |
| `HF_HUB_OFFLINE`, `PYANNOTE_METRICS_ENABLED` | [Local transcription worker](../../infrastructure/boardwalk-transcription-worker/worker.py), model dependencies | The worker sets offline mode and disables metrics for the affected model operations. | Transcription | Model loading is offline and telemetry-free by construction, or the dependent model is retired. |
| `CMS_DEV_PUBLISH_ENABLED` | [Dev publication workflow](../../.github/workflows/cms-dev-publish.yml), [publication code](../../site/scripts/cms-dev-publication.mjs) | Off by default. Repo: false. Workflow itself is active. | Development publication | The old development writer is gone or an equivalent coordinated hold protects deploy and reconcile from concurrent writers. |
| `DEV_STAFF_SITE_MODE` | [Staff site Worker](../../workers/src/staff-site-worker.ts) | `production`. Committed shared Worker: production. | Development staff gateway | Development is served by a separate worker entrypoint with equivalent Access isolation and no production-mode forwarding. |
| `DEV_ROUTING_CHANGE_APPROVED` | [Development routing guard](../../scripts/guard-dev-routing-change.mjs) | Absent approval refuses apply. The coordinator supplies approval per operation. | Development staff gateway | The routing guard is retired or a reviewed tool binds approval directly to the proposed change. |
| `LEAD_PICKER_EMPTY_ONLY`, `LEAD_REVIEW_STANDALONE_BEFORE_ONLY` | [Lead media browser proof](../../admin/scripts/check-post-lead-media-browser.mjs), [lead review browser proof](../../admin/scripts/check-post-lead-review-browser.mjs) | Both off. Each manual proof can select its named case. | Boardwalk Admin | Remove each selector with its proof script once the evidence workflow is retired or replaced. |

### Worker profile controls

| Switch | Reader | Default and supplier evidence | Owner | Remove when |
| --- | --- | --- | --- | --- |
| `workers_dev`, `preview_urls` | [Wrangler routing configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [public Worker profile](../../workers/wrangler.jsonc) | The workers.dev default depends on configured routes. An initial version URL setting follows the workers.dev setting. The public Worker profile explicitly disables both. | Edge operations | Equivalent provider policy prevents alternate entrypoints before profile controls are removed. |
| `assets.run_worker_first` | [Cloudflare asset dispatch](https://developers.cloudflare.com/workers/static-assets/binding/), [public Worker profile](../../workers/wrangler.jsonc) | Asset-first by default. Public and development public profiles use Worker-first. | Edge operations | The affected Worker no longer mediates asset delivery, or the replacement still runs all routing and authorization before a protected asset can be served. |
| `observability.enabled`, log and trace `enabled`, `persist`, and `invocation_logs` | [Public Worker profile](../../workers/wrangler.jsonc), [fan-out profile](../../site/worker-fanout/wrangler.toml) | Supplied per profile. Public logs/traces and invocation logging are on. Fan-out invocation logging is off. | Edge operations | A replacement provides the required diagnostics with equivalent retention and intentional omissions. |
| `keep_vars` and route `custom_domain` | [Wrangler deployment configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [redirect profile](../../site/worker-subdomain-redirects/wrangler.json), [CMS API profile](../../cms-api/wrangler.jsonc) | Omitted `keep_vars` lets deploy replace dashboard variables. `custom_domain` opts a route into Custom Domain handling. Recovered redirect and media fan-out profiles keep dashboard variables. | Edge operations | Configuration migration has proved that the affected route and runtime variables survive a normal deploy without these settings. |

### Workflow inputs

Inputs in the same row share a workflow and retirement condition.

| Switch | Reader | Default and supplier evidence | Owner | Remove when |
| --- | --- | --- | --- | --- |
| `action` | [CMS dev publish workflow](../../.github/workflows/cms-dev-publish.yml) | `reconcile`, with explicit `refresh` alternative. Repo publication switch: false. | Development publication | Recovery of retained runs and code refresh move to distinct commands that share the existing writer fence. |
| `mode` / `GATEWAY_MODE` and `prerequisites_verified` / `GATEWAY_PREREQUISITES_VERIFIED` | [Dev staff gateway deploy workflow](../../.github/workflows/dev-staff-gateway-deploy.yml), [gateway deploy command](../../scripts/deploy-dev-staff-gateway.mjs) | `stage` and false. The workflow is active. | Development staff gateway | Stage/update are distinct reviewed operations with the same prerequisites checked at their boundaries. |
| `service` | [Recovered services deploy template](../../.github/workflows/recovered-services-deploy.yml.disabled) | Required without a default. The template is unregistered and the four existing services have retained ownership. | Recovered services | Active per-service release commands or retirement decisions replace the disabled adoption template. |

## Operational and rollout switches

The readbacks below reflect Nov. 23, 2026. They use installed Worker and
Functions settings, Firestore control documents, the production Admin build
receipt and the [development deployment](https://github.com/CenterCoopMedia/njpbs/actions/runs/44823692265).
Recheck the corresponding consumer and supported rollback path before removing
a switch.

| Switch | Reader | Default and observed state | Owner | Remove when |
| --- | --- | --- | --- | --- |
| `VITE_CMS_HOME_LAYOUTS_ENABLED` | [Home layout gate](../../admin/src/lib/home-layouts.ts) | On unless exact `false`. The sources for the deployed production and development builds supply no override. Standalone builds inherit operator settings. | Boardwalk homepage | The editor has another way to stop edits and preserve saved Home drafts during recovery, and supported standalone builds no longer need the off path. |
| `VITE_VIDEO_REPLACEMENT_ENABLED` | [What's new notes](../../admin/src/data/whats-new.ts), [note ID build plugin](../../admin/build/whats-new-id.ts) | Off. The production build takes the value of `CMS_VIDEO_REPLACEMENT_ENABLED`, so the notes appear with the feature. Development: off. | Boardwalk media | The replacement notes apply to all supported Admin builds, or the notes are withdrawn. Update note selection and the unread badge together. |
| `CMS_MEDIA_TRANSCRIPT_ALIGNMENT_ENABLED` | [Transcript configuration](../../functions/video-transcripts.js), [worker admission](../../functions/video-transcript-worker.js) | Off. The installed production transcript scheduler and alignment request Function have it off. The worker uses the Functions admission result to select alignment work. | Transcription | The transcription owner retires alignment and confirms there are no support obligations or retained alignment jobs. |
| `PUBLIC_SHARE_PAGE` | [Site route gate](../../site/src/lib/build-target.ts), [publisher build settings](../../publisher/worker.ts) | Off. The installed production publisher has the setting off, and the public `/share/` route returned 404. | Public site | The share page has a permanent disposition and the intake retains its existing security checks. |
| `WORKERS_CI` with `WORKERS_CI_BRANCH` | [Site build target](../../site/src/lib/build-target.ts), [release build wrapper](../../site/scripts/build-with-production-sync.mjs) | Off. Cloudflare has one upload-only production Builds trigger and no development public Builds trigger. The wrapper refuses production Workers Builds. | Public release | The upload-only trigger and every supported Builds consumer are retired. Preserve the refusal until production build admission is enforced by the replacement entrypoint. |
| `PUBLICATION_ENABLED` | [Publisher Worker](../../publisher/worker.ts) | Off by default. On in the installed production publisher, which has its publisher object and wake credential bound. | Public publication | A single writer and equivalent hold cover wake, claim, retry and drain for all publication work. |
| `PREVIEW_RENDERER_ENABLED`, `PREVIEW_PAIR_MODE` / `CMS_PREVIEW_PAIR_MODE`, `PREVIEW_PAIR_WAKE_ENABLED` | [Preview renderer](../../preview-renderer/worker.ts), [CMS API wake](../../cms-api/src/preview-pair-wake.ts) | The renderer defaults off and pair mode and wake require opt-in. Both installed renderers are on. Inspected renderer, Functions and gateway settings omit the pair switches and Firestore selects ordinary preview. | Preview release | Remove a mode after its routes, queue jobs and rollback role are retired. Keep renderer admission until a replacement can hold work during handoff. |
| `system/cmsPreviewRuntime` and preview pair selector modes | [Preview entrypoint](../../functions/preview.js), [serializer](../../functions/lib/cms-preview-serializer.js), [pair state](../../functions/lib/cms-preview-pair.js) | Missing or invalid pair state refuses that path. Both tiers have a ready schema-one control and no selected pair receipt. | Preview release | The [preview rollout and rollback procedure](../cms/preview-pairs.md#saved-preview-pairs-and-editorial-context) no longer needs the mode, and retained work has drained. |
| `CLOUD_PUBLICATION_WAKE_ENABLED` / cloud wake deployment `enabled` | [Cloud wake deployment](../../functions/lib/cloud-publication-wake-deployment.js), [wakeup](../../functions/no-build-cloud-wake.js) | Off without valid generated configuration. The CMS deploy enables the deployment decision for production and development. Each tier needs `CMS_PUBLICATION_WAKE_TOKEN` in its own project, with the value that its publisher has as `PUBLICATION_WAKE_TOKEN`. | Public publication | All publication job types use a replacement wake and its recovery covers accepted work. |
| `NO_BUILD_POST_ENABLED`, `system/noBuildPostAdmission.enabled` | [Post admission](../../functions/lib/no-build-post-admission.js), [family admission](../../functions/lib/no-build-family-admission.js), [candidate builder](../../functions/lib/public-worker-candidate.js) | Fail closed without valid admission. The installed ordinary production Worker has the candidate flag off and production Firestore enables family admission under schema two. The development admission document is absent. | Public publication | Retire the schema-one reader and legacy environment inputs together once every retained candidate and rollback supports family admission. Keep the family admission control until an equivalent per-family hold exists. |
| Post, page and record build-free capability `enabled` | [Post capability](../../functions/lib/no-build-post-state.js), [page ownership](../../functions/lib/no-build-page-ownership.js), [record capability](../../functions/lib/no-build-record-capability.js) | Requires a valid explicit boolean and renderer identity. All three capability records have serving enabled at each tier's active generation. | Public publication | No current or retained renderer negotiates the marker, and publication still rejects unsupported entities. |
| `system/cmsPublicationRuntime` | [Public runtime control](../../functions/lib/cms-publication-runtime-control.js), [scheduled publish](../../functions/scheduled-publish.js) | Both runtime controls are ready and name a cloud writer. | Public publication | An equivalent single-writer fence covers scheduling, queue admission, claims and recovery. |
| `system/publicDeployment/releaseWriter/fence` | [Release writer fence](../../functions/lib/public-release-writer-fence.js) | A present fence refuses another release writer. Both tiers had no fence when read. The writer acquires it per release operation. | Public release | Every release writer uses the same replacement transactional ownership mechanism. |
| `PUBLIC_RELEASE_READERS_ENABLED`, `PUBLIC_RELEASE_RATE_CONTROLS_ENABLED` | [Content Functions](../../functions/public-content.js), [CMS API](../../cms-api/src/index.ts), [rate controls](../../cms-api/src/public-release-rate-control.ts) | Off by default. The installed development versioned readers enable the first flag. Tracked API configurations enable rate controls in both tiers; an authorized deployment and readback are still required to establish installed state. | Public release | One admitted reader path preserves authentication and rate limits through cutover and rollback. |
| `system/electionResultSources.rehearsal.enabled` and `apRehearsal.enabled` | [Rehearsal guard](../../functions/lib/election-source-rehearsal.js) | Off and exact-page scoped by default. Production has both enabled. The development control document is absent. | Election integrations | The owner retires the corresponding exact-page rehearsal and its provider checks. |

The [configuration input contract](../../config/configuration-inputs.json)
identifies suppliers. The [release surface registry](../release/surface-registry.md)
indexes workflow, Worker, Functions and state-machine source.
