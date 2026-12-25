# Import a WordPress archive as Boardwalk draft Posts

`scripts/import-wordpress-archive-posts.mjs` reads a version 2 interchange file
from the [extractor](wordpress-archive-interchange.md) and creates one draft
Post for each published article, special report, video, podcast episode, special and
candidate profile. It
publishes nothing. `--apply` works on a local emulator only, because thousands
of archive stories in `cmsPosts` slow down the site (#2068). Load an archive with
`scripts/import-spotlight-archive.mjs`, which has its own collection.

The run counts and leaves out these stories:

- WordPress drafts, private items and other statuses (`status:<status>`). Staff
  decide them when the site moves (#1414).
- Stories whose WordPress address sends readers to another page (`redirect`).
- Videos with no player and no text (`no-player-or-text`). A video with text but no
  player imports as an article.
- Stories outside a `--post` selection (`not-selected`).

```sh
node scripts/import-wordpress-archive-posts.mjs archive.ndjson --project njpbs-site-dev 3<&0
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/import-wordpress-archive-posts.mjs archive.ndjson --project demo-archive --apply
```

Add `--post <WordPress post id>` once for each story to import only those
stories. Pass `--byline-map bylines.json` when the export has Co-Authors Plus byline
slugs whose accounts are absent from the WXR author list.

The first command previews and writes nothing. Both import and verification
commands accept only the dev project (`njpbs-site-dev`) or a loopback `demo-`
emulator until management approval is recorded on the migration epic. Supply the
service account on descriptor 3 as for [staging](wordpress-archive-staging.md).
For an emulator run, set `FIRESTORE_EMULATOR_HOST` to a loopback address, use a
`demo-` project and omit descriptor 3.

## The archive collection

The whole archive is too large for Posts: Boardwalk and the public build read every
Post. `scripts/import-spotlight-archive.mjs` takes the same file and options, and
writes each story to `spotlightArchiveStories` with the public snapshot that a
published Post has. It leaves out stories that are already Posts.
Use one run for one load, never a loop of `--post` batches, and use `--changed` for later loads.

- An article dated before January 1, 2020 shows no photo or illustration, and its captions go too.
  `--kept-photos kept.json`, a JSON list of WordPress attachment ids, names the maps that stay.
  Old videos keep their stills, also a video in an article.
- `--gone-players gone.json` is a JSON list of video, recording and chart ids that their services no
  longer have. The story shows its other player or its text, and no empty box. A story that has
  nothing else says in one line that the video, recording or chart is no longer available.
  The election charts at `/static/` on the old site are gone too. They need no id in the list.
  The list can also hold the full address of a page that a story links to in place of a player, such as
  `https://public.tableau.com/views/Turnout/Dashboard1` for an old Tableau chart. The link then goes away.
- `--linked-videos linked.json` is a JSON object with the ids and titles of Vimeo videos that play only
  on vimeo.com. The story shows the title and a link "Watch on Vimeo" in place of the player.
- `--old-files old-files.json` is a JSON object for links to files that were lost before WordPress, such as
  `/assets/12/0104/1`. The value is the address of a copy in a web archive, and the link goes there. With the
  value `null` no copy exists: the words stay without the link. A link that the file does not name stays as it is.
- `--tables tables.json` puts small data tables into their stories. The search tables of the old site
  are not in the WordPress export: a story has only the code `[datatable slug="hospice"]`. The file is a
  JSON list of `{ "slug", "title", "csv" }`, with the old name of the table and CSV text with a header
  row. The code becomes a data table block, which readers can search and sort. The limits of that block
  apply: 12 columns, 100 rows and 80,000 characters. The import stops and names a larger table. A
  table that the file does not name stays out of its story.
- The public site serves an archive story at `/njspotlight/<slug>/` when no Post
  answers there.
- In Boardwalk, **Posts > NJ Spotlight archive** searches titles, bylines and dates.
  **Edit** copies the story into Posts as a draft with the same address. Readers see
  the archive copy until that draft is published. From then on only the Post counts.
- `scripts/copy-spotlight-archive-media.mjs archive.ndjson uploads/ --project njpbs-site-dev`
  copies the original photos and PDF files to the media store, with one record for each in
  `spotlightArchiveMedia`. The media library holds at most 5,000 active files, so these files
  stay outside it. Run the copy before the stories. A rerun continues where it stopped, and the
  copy stops at 50 GB. **Edit** adds the files of that story to the library.
  The library refuses some files that a story links to: a write-protected PDF, a PDF over 25 MB and an MP3.
  The archive stores these unchanged, up to 50 MB each. The link works before and after **Edit**, and the
  file stays outside the library.
- `--changed` loads only the stories that a new export of the old site adds or changes. The file must have all
  stories. The import builds each story and compares it with the archive, so a new caption, author name or photo
  also counts. The preview names each story.
  - Use the same files for `--byline-map`, `--kept-photos`, `--gone-players`, `--linked-videos`, `--old-files` and
    `--tables` as in the full load.
  - A story that staff have in Boardwalk is never written. `late.inBoardwalk` names it when it changed on the old
    site after the import of its Post. The name stays in each later report. A new caption or author name alone does
    not count for these stories.
  - `late.notLoaded` names a story that the import cannot build. `review` has the reason, such as an unknown author. A new
    video without a player is only in `review`, so compare `review` with the one of the last load.
  - `late.notOnOldSite` names a story that the old site no longer shows. The import does not remove it here,
    in the archive or in Posts.
  - Copy the files first. A story that loads before its photo is here counts as changed after the photo arrives.
  - The first use after a load by an older version of the script loads every story again.
  - Run the preview again after `--apply`. It names a changed story that staff opened during the load.
  - Repeat `--apply` after a run that stopped, because the search of the archive in Boardwalk comes last. Then run
    the author lists and the story database again.
- Staff published some stories on this site too, with the NJ Spotlight label. The load finds such a Post by the
  title and the day (at most one day apart), and does not store the story again. The Post stays as it is, with its
  text and address. The old addresses of the story lead to it. The report names each pair as `joins-post`.
  - When a story fits two Posts, or a Post fits two stories, the load stores the story and the report names it with
    its Posts as `unclear-post`. A person decides about it.
  - Keep the label on such a Post. Without it, the old addresses of the story lead to no page until the label is back.
- Other stories are on the site twice: from NJ Spotlight and as an NJ PBS Post without the label. The `replace` action of
  `cmsSpotlightArchive` (`id` of the story, `post` and its `baseVersion`) saves the NJ Spotlight copy
  into the NJ PBS Post as a draft. After staff publish it, the Post keeps its address and version
  history, and `/posts/<slug>/` redirects to `/njspotlight/<slug>/`. The archive copy is not shown again.
- `scripts/fill-spotlight-stories.mjs --project njpbs-site-dev --apply` puts each story that readers see in
  one small database for the search, the feed and the sitemap (`cms-api/src/spotlight-stories.ts`). It needs
  `CMS_DEV_API_ORIGIN` and `CMS_EDGE_ORIGIN_SECRET`. Run it after each archive load. Later publishes and
  removals change the database without this script. After a load of a few stories, name each one with
  `--story wp-<source>-<id>`, and the script reads and writes only these.
- `scripts/fill-spotlight-files.mjs archive.ndjson --project njpbs-site-dev --apply` tells the same database where each
  file of the old site is now. It needs the same two variables. A picture counts when a published story shows it.
  Run it after the files and the stories are loaded. Old file addresses then lead to the media store.
- `workers/src/old-spotlight-site.ts` is the Worker for the hosts of the old site. It asks the public Worker where
  an old path leads and sends the reader there in one step. An address without a page leads for the moment to the
  same path here. `workers/wrangler.old-spotlight.jsonc` has no route: nobody deploys or attaches it before the day
  of the move is approved.
- The feed is `/njspotlight/feed/`, and each topic has one at `/njspotlight/topics/<topic>/feed/`. Both hold the ten
  newest stories without videos, with the IDs of the old site. The old feed of a section or tag leads there.
- `packages/content-core/src/spotlight-old-lists.ts` knows the lists of the old site. A list of a year, a month or a
  day leads to the archive search of that year, and an old search leads to the archive search with the same words. An
  old author address of an organization leads to the search for its name.
- The sitemap is `/njspotlight/sitemap.xml`, with one list for each year and one for the authors with more than one
  story and one for the topics with at least ten. `robots.txt` names it on development.
- Each section and tag has a page at `/njspotlight/topics/<topic>/`, and `/njspotlight/topics/` lists the sections.
  A section and a tag with the same name share one page. After a change of the topic addresses
  (`archiveTopicSlug`), run `fill-spotlight-stories.mjs` again.
- `scripts/scan-old-spotlight-links.mjs --project <project-id>` counts the links to the old site in Posts, pages,
  settings, menus, story lists, templates, datasets, authors and the archive. It writes one row for each place,
  with up to five examples, and changes nothing. Links in the source code are not in it. `git grep -c
njspotlightnews.org` finds those.
- The podcasts have pages and feeds of their own: [NJ Spotlight podcasts](spotlight-podcasts.md).
- The collection, its endpoint, the public read and the Boardwalk screen work on
  development only until management approves the move (#1395).

## What each draft holds

- The id is `wp-<source>-<WordPress post id>`, so a rerun finds the same Post.
- The title is the WordPress title as plain text. The summary is the line that
  NJ Spotlight shows under the headline, or the excerpt when a story has none.
- `scripts/lib/wordpress-archive-shortcodes.mjs` expands the NJ Spotlight
  shortcodes and theme fields (related stories, sidebars, charts, audio
  players, covers, author boxes, the older site's photo and link codes), then
  `convertWordPressStory` makes the blocks.
- `functions/wordpress-typography.js` applies the quotes, dashes and ellipses
  that WordPress adds when it shows a page.
- Related stories with a photo and a category become one row of cards.
- An author box is a bio card with no "Checked" date. It takes the photo, position and biography from
  the guest author profile, and appears where the WordPress page shows one.
- A photo or file resolves to its registered `media_assets` record by its upload
  path, so resized copies and addresses from the older site also match.
- The lead of a video is its player: the public YouTube copy, or the PBS
  player, with the featured photo as the poster. The lead of another story is
  its featured photo. A copy of that photo in the body is dropped, unless it has a link.
- A video in the text shows its player, also from an old `[youtube src="..."]` code or an address at
  `video.pbs.org`, the first PBS player host. A copy of the video at the top of the page stays out.
- A `special` is an event or a report with parts. Each page ends with the list of all pages. A part
  shows the title of its special as the summary, and takes its section. It also takes the date of the special
  when that is earlier, because WordPress gave most parts the day of an old import.
- An `in-the-seat` story is the profile of a candidate in the elections of 2019. It opens with the district, the
  party and the election, and its video when PBS has one. Its tags are "In the Seat" and the legislative
  district, and the old district and party lists lead to those topic pages.
- A link to another imported story goes to that story's new address.
- Categories and tags come from the [category and tag map](wordpress-archive-interchange.md#category-and-tag-map).
- Bylines are custom credits named from the story's Co-Authors Plus terms:
  guest author profiles first, then WordPress users (with the name of the
  guest profile linked to the account), then `--byline-map` entries
  (a JSON object mapping WordPress logins or `cap-<login>` slugs to display
  names for accounts omitted from the WXR export). A story with no byline term
  uses its WordPress author. A "Number of the day" item, a special and a
  candidate profile have no byline, as on their WordPress pages.
- `spotlightNews` is on and the draft is unassigned, so staff choose its
  section. `date` is the original station-local day.
- The slug is the WordPress slug when Boardwalk accepts it, otherwise one made
  from the title. When another Post holds it, the draft takes the next free
  `-2`, `-3` slug.

The server-only record `wordpressArchivePosts/{id}` keeps what the draft does
not: the source identity and revision, WordPress status and type, original
permalink and slug, original local and UTC dates, featured attachment id, and
the converter's status with issue counts. The archive publication step reads
it.

## Reconcile and verify a run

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
changed slugs. `leadMediaAttached` counts drafts with a lead. `totals.balanced` is true when imported and excluded stories
add up to every story in the file; the command exits with status 1 when it is
false. If a run stops, repeat it with the same file.

After applying an import, run the read-only verifier to
check corpus counts, stored original permalinks, mapped categories and tags on
every imported Post, and a random sample field comparison (default 100 posts):

```sh
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/verify-wordpress-archive-posts.mjs archive.ndjson --project demo-archive
```

Optional verifier flags: `--byline-map bylines.json` and `--post` (the same
values used for the import), `--sample 100` (sample size, default 100), and `--seed 42`
(deterministic sample seed).

The verifier prints one `sample` row per sampled Post with field match status
and known conversion issue codes (no raw article text), any `mismatch` rows,
and a final `verify-complete` summary row with the random `seed` used. It exits
with status 0 when counts balance and every corpus and sample check passes.
