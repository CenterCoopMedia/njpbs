# CMS deploy

`node scripts/deploy-cms.mjs <development|production>` deploys the CMS of the checked-out commit. Run it in a
fresh clone, because it renders the target's names into tracked files. Name steps after the target to run only those.

On development every step runs, also after a failed one, except `functions-retirement`, which runs only after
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
| firebase | Each rules part (Firestore rules, Firestore indexes, Storage rules on production) whose file differs from the live release, then the Functions whose code or runtime inputs differ from their live deploy, each by name ([functions-deploy-selection.mjs](../../scripts/lib/functions-deploy-selection.mjs)). Each Function carries the commit that deployed it in `CMS_ADMIN_BUILD_REVISION`; a Function deploys when its module closure differs between that commit and this one, when it is not live, or when a secret it binds has a newer version. Each Function also carries `CMS_FUNCTIONS_RENDER_INPUTS`, the hash of what the render changed in tracked Functions files, so a changed deployment input is a changed runtime variable. Every Function deploys when shared inputs (startup modules, lockfiles, build and contract configuration), the configuration table, a runtime variable or the selection itself changed, or when the function graph cannot be built. The log and the run summary list the Functions and the reason for each. A repeat after the provider's per-minute limit or a lost connection deploys only what is left. Then every deployed Function without on-deploy base image updates is set to them and rebuilt, and the step fails if any is left without them ([functions-base-image.mjs](../../scripts/lib/functions-base-image.mjs)). It sends at most 50 changes a minute, under the provider's 60 writes a minute, and waits until no Function is rebuilding. Automatic base image updates stopped every cold start on 2026-10-22; Firebase creates new Functions with them and does not change the policy of existing ones. The staging component runner does the same |
| event-grants | Lets a new event trigger's identity call its Function |
| media-discovery | Builds the media discovery checkpoint when it is not ready and probes its indexes; Admin deploy waits for it |
| cms-api | Deploys the CMS API Worker |
| renderer | Deploys the preview renderer when its source changed, and waits until it reports ready. The image is built and pushed while previews are open. After a failure the previous Worker version and previews return, or the new container finishes. On development it also writes the renderer component receipt |
| studio | Builds and stores the Studio connector of this commit |
| admin-build, admin-deploy | Builds the Admin and uploads it to Pages |
| admin-shell | Production: opens the Admin sign-in page through Access |
| functions-retirement | Deletes each Function that this deploy made at a commit that exported it (its `CMS_ADMIN_BUILD_REVISION` and that commit's `config/release-surfaces.json`) and that this commit no longer exports, with its Scheduler job, through [functions-retirement.mjs](../../scripts/lib/functions-retirement.mjs), then reads back that each is gone. A Function of another tool, codebase or region stays. Prints `Removed Functions: <names>` or `Removed Functions: none` in the log and the run summary. Runs only after successful `functions-build`, `firebase`, `cms-api`, `admin-build` and `admin-deploy` steps in the same run, so no previous caller loses a handler |
| smoke | Function boundaries, then one signed-in private preview in Chrome |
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
