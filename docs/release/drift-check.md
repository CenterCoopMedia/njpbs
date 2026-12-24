# Release drift check

`scripts/check-release-drift.mjs` reads one CMS target and compares it with a
source commit on main. The checker and the live-part list come
from the checkout it runs in (main in the workflow); the source commit is read
through git only, so an older source needs no checker of its own. The source
must carry `config/release-surfaces.json` (main since Nov. 14, 2026); the
workflow refuses an older one, because no release goes back before it. `.github/workflows/release-drift.yml` runs
it with the target environment's own secrets. The pre-release dispatch can
restore the preview fixture before it reads the fixture's state. Nightly,
diagnostic, and post-release checks read the state without running the seed.

```sh
node scripts/check-release-drift.mjs <production|development> [--source <sha>] [--after] [--seed-preview-fixture] [--compare <facts.json>] [--facts <out.json>]
```

The output is one line per check. Exit 1 when a stopping check fails.
The pre-release workflow supplies `--seed-preview-fixture` and uses the selected
target's deploy account. The fixture read determines the check result even
if the seed reports an error.

## Stopping checks

Each check names the failure it stops.

1. Leftover Functions: a live Function that neither the source nor the live
   Functions commit exports. Firebase asks before it deletes one, and the
   non-interactive deploy stops (production run 1, Nov. 25, 2026). Names each
   Function. A Function with its own registry row (`live`, provider `function`)
   is not a leftover.
2. Smoke fixture: the pre-release dispatch runs the same fixture seed as CMS
   deploy. The seed restores an archived fixture to draft and records the
   restore in history and audit. Drift reads the fixture afterward. A missing
   or deleted record, a retired type, and any remaining non-draft state stop
   the release. The output gives the state and omits the record ID.
3. Publication idle: the runtime must be `ready`. The public pointer must be
   idle with matching active, eligible and reserved generations. Before a
   release, a reconciling pointer may pass if its held write is proven unsent.
   An idle pointer may also pass if its latest reservation and eligibility
   refer to the same batch and its terminal receipt proves a provider rejection
   with the predecessor still active. A sent or unknown write stops the release
   (njpbs #676).
4. Unlisted live parts (production only): a live NJ PBS Worker, Pages project,
   container or Snippet with no row in `config/release-surfaces.json` `live`. No
   release deploys such a part and no check reads it; the edge snippet ran seven
   weeks old this way. Add the row, or remove the part. The Cloudflare account is
   shared, so only a Snippet of the `njpbs.org` zone or a name that contains
   `njpbs` stops the run. Run the check locally with
   `RELEASE_DRIFT_SHOW_UNLISTED=1` to see the names; the workflow log is public
   and gives only the count.
5. Release credentials: the deploy account, the Cloudflare deploy token and the
   Admin Access token can each make the read their step needs. The release tool's
   publisher token (`NJPBS_PUBLISHER_CLOUDFLARE_TOKEN`) and publication bucket key
   (`NJPBS_PUBLICATION_R2_CREDENTIAL`) are checked only where they are set; they
   are not GitHub secrets.
6. Private settings: the live Functions have a private setting (`private` in
   `config/functions-configuration.json`) and the environment has no secret for
   it, so the deploy would end it; or a repository variable holds one, which the
   public workflow log shows. A value that differs from the secret is a report
   line. The output gives names only.

## Report lines

- Each `live` row with a `read`: `equal` or `differs` against the source. A
  missing exported Function differs, except the cloud wake Functions, which the
  deploy leaves out when `cloudWakeEnabled` is off. The edge snippet's rule must
  match the public host. With
  `--after`, every `differs` or `not read` line fails: the release must leave
  every listed part equal to its source.
- Rows without a `read` print which step deploys them and why they are not read.
- `Live part list`: a list that check 4 could not read. It does not stop a
  release. With `--after` it fails, as every `not read` line does.
- `Parts of other projects`: how many unlisted parts have a name without `njpbs`.
  The known names are in the production environment's secret
  `RELEASE_DRIFT_OTHER_PARTS`, separated by commas.
- How many commits production is behind main.
- With `--compare`: Function names, pointer schemaVersion and fixture state that
  differ between production and development.

The drift check does not stop a release for parts that are behind the source;
the release exists to change those.

## Nightly run

A red nightly run, or one that fails before the check, opens or updates one
issue titled "Release drift check failed"; the next green run closes it.

A dispatch runs only from main and only for the deploy owner, as
`cms-deploy.yml` does. The Cloudflare account and zone come from
`CLOUDFLARE_ACCOUNT_ID` and `CMS_ANALYTICS_CF_ZONE_ID`.

## Expected values

- Functions carry `CMS_ADMIN_BUILD_REVISION`, the last commit that changed the
  paths in `scripts/lib/cms-release-paths.mjs`; the preview renderer carries the
  same for its paths.
- The CMS API Worker carries `CMS_API_SOURCE_SHA` from this check's first
  commit on (no release goes back before it); the public Worker, the
  publisher Worker, the runtime pin and `_publication.json` carry the source.
- Firestore and Storage rules equal the source files byte for byte.
- The edge snippet equals the bundle that the snippet README builds from the
  source.
