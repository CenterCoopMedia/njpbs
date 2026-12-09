# Import a WordPress archive as Boardwalk draft Posts

`scripts/import-wordpress-archive-posts.mjs` reads a version 1 interchange file
from the [extractor](wordpress-archive-interchange.md) and creates one draft
Post for each published article (`post`) and special report
(`special-report`). It publishes nothing.

Video entries wait for their own import (#1400). WordPress drafts, private
items and other statuses are counted and left out; staff decide them when the
site moves (#1414).

```sh
node scripts/import-wordpress-archive-posts.mjs archive.ndjson --project "$ARCHIVE_PROJECT" 3<&0
node scripts/import-wordpress-archive-posts.mjs archive.ndjson --project "$ARCHIVE_PROJECT" --apply 3<&0
```

The first command previews and writes nothing. Supply the service account on
descriptor 3 as for [staging](wordpress-archive-staging.md). For an emulator
run, set `FIRESTORE_EMULATOR_HOST` to a loopback address, use a `demo-` project
and omit descriptor 3.

## What each draft holds

- The id is `wp-<source>-<WordPress post id>`, so a rerun finds the same Post.
- The title and summary are the WordPress title and excerpt as plain text. The
  blocks come from the archive converter (`convertWordPressStory`).
- Categories and tags come from the [category and tag map](wordpress-archive-interchange.md#category-and-tag-map).
- Bylines are custom credits named from the story's Co-Authors Plus terms:
  guest author profiles first, then WordPress users. A story with no byline
  term uses its WordPress author.
- `spotlightNews` is on and the draft is unassigned, so staff choose its
  section. `date` is empty: a draft carries no backdate.
- The slug is the WordPress slug when Boardwalk accepts it, otherwise one made
  from the title. When another Post holds it, the draft takes the next free
  `-2`, `-3` slug.

The server-only record `wordpressArchivePosts/{id}` keeps what the draft does
not: the source identity and revision, WordPress status and type, original
permalink and slug, original local and UTC dates, featured attachment id, and
the converter's status with issue counts. The archive publication step reads
it.

## Reconcile a run

Each Post commits in one transaction with its first version history row, an
`admin_logs` row and its import record.

- `create` wrote all four.
- `skip` means the record exists with the same source revision.
- `review` names a reason: `source-revision-conflict` (the source changed after
  import), `post-exists-without-import-record`, or a draft that fails the
  Boardwalk validators (`invalid-draft`, `invalid-blocks`, `invalid-credits`,
  `unsupported-field`) or exceeds the Firestore document size budget
  (`draft-size-limit`).

The last row (`plan-complete` or `apply-complete`) counts stories by type and
status, exclusions by reason, actions, review reasons, converter statuses and
changed slugs. `totals.balanced` is true when imported and excluded stories
add up to every story in the file; the command exits with status 1 when it is
false. If a run stops, repeat it with the same file.
