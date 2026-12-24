# Legacy njpbs.org 410/301 map (#260)

WNET ran njpbs.org before the domain transferred to MSU on 2026-06-29. The old
site left thousands of indexed paths that do not exist on the Astro site. This
module gives each known legacy path one of three results:

- `410 Gone` for a retired path with no current equivalent.
- `301 Moved Permanently` for a path with a live page that has the same subject
  and user intent.
- Pass-through for a current route, an asset, or an unknown path that a future
  release can use.

The safe default is pass-through. A missing entry cannot hide a current or
future page.

## Files

- `../../src/lib/legacy-redirects.ts` is the pure classifier and data map.
- `snippet.js` is the Cloudflare Snippet entry point.
- `../../tests/legacy-redirects.test.ts` tests the path decisions and current
  route collisions.
- `../../tests/legacy-redirects-edge.test.ts` tests edge responses and query
  preservation.

The generated single-file Snippet is not stored in Git. The repository stores
source and tests, and the production release builds the artifact from its
source commit.

## Inventory receipt

The inventory was regenerated from the public Wayback CDX API using the request
below.

CDX request:

```text
GET https://web.archive.org/cdx/search/cdx
  ?url=njpbs.org*
  &output=json
  &fl=original,timestamp,statuscode,mimetype,digest,length
  &filter=statuscode:200
  &filter=mimetype:text/html
  &collapse=urlkey
  &to=20260628
  &limit=10000
```

Receipt:

- Requested once over HTTPS with redirects disabled, a 60-second timeout, and
  a 10 MiB response limit.
- Response completed at 2026-08-24 9:23:22 p.m. EDT with HTTP 200 and
  `application/json`.
- Raw result: 3,718 CDX rows and 589,612 bytes.
- Raw SHA-256:
  `82c315a21b78e151f8acabb5dad1d869f4529047d01237dc5151768d78a39447`.
- Normalizing host variants, repeated slashes, case, query strings, and trailing
  slashes produced 3,559 unique paths.
- The raw CDX JSON is derived data and is not stored in Git. The query, hash,
  counts, decisions, source paths, and tests are the durable receipt.

Thirteen selected Wayback replays were fetched with redirects disabled, a
20-second timeout, and a 2 MiB response limit. They confirmed the subjects of
the redirect candidates and representative 410s. The current target pages were
then probed at njpbs.org on 2026-08-24 between 9:25 and 9:28 p.m. EDT. Every 301
target returned 200.

The regenerated inventory divides as follows:

| Result | Paths | Basis |
|---|---:|---|
| Existing family and shape 410s | 3,476 | Retired families, oEmbed paths, pagination, and legacy children of live roots |
| Exact residual 410s | 55 | Archived HTML or endpoint with no current semantic equivalent |
| Hand-picked 301s | 9 | Archived subject matched to a live 200 route with the same intent |
| Deliberate pass-through | 19 | Current routes, podcasts, and asset paths |
| **Total** | **3,559** | All normalized CDX paths adjudicated |

## Permanent redirects

The Meeting notices rules redirect PDF paths below `/public-meetings/` to the
same filenames below `/meeting-notices/`, as required by #2800. Static notice
PDFs live in `site/public/meeting-notices/`. CMS library PDFs retain their
approved media-host URLs.

The production release that carries a rule change uploads the Snippet and
activates these HTTP 301s. Verify both the old page and an existing old PDF URL
after that release.
The response preserves query parameters. Until the Snippet is updated, the old
static page remains a noindex refresh alias.

The Snippet keeps the request query string when the destination has no query of
its own.

An approved NJ Spotlight News archive alias can reclaim an exact path under
`/blog-post/`. The Snippet checks the origin before issuing its retirement
response for an individual story path. An origin 301 to a canonical Post
wins. An origin outage stays retryable. A missing alias retains its 410 with
`Cache-Control: no-store` so a later archive publication can claim the path.
Verify an approved alias and an unrelated 410 after the origin and Snippet
have both been released.

Paired code packs retain the aliases present at code build time. Content-only
paired releases reuse those assets, so a newly approved alias enters the map
at the next code build. The paired origin uses the selected code pack and
checks that the destination still serves a public Post before redirecting.

| Legacy path | Last selected CDX capture | Destination | Evidence |
|---|---|---|---|
| `/all-programs` | 2023-06-27 03:43:03 UTC | `/watch/` | The archive is the all-programs browser; Watch is the current program and on-demand browser. |
| `/anywhere` | 2025-05-31 10:32:11 UTC | `/watch/` | The archive offers NJ PBS programs on supported devices; Watch provides the current PBS portal and device path. |
| `/app-support` | 2024-08-08 00:12:11 UTC | `/contact/` | The archive accepts app questions; Contact now says it routes PBS app and player questions. |
| `/closed-meetings` | 2025-06-28 10:57:58 UTC | `/meeting-notices/` | Both pages direct the reader to public-body meeting notices and records. |
| `/public-meetings` | Page rename (#2800) | `/meeting-notices/` | The same notice page has a new route. |
| `/eguide` | 2025-06-28 10:58:14 UTC | `/schedule/` | The archive says the eGuide ended and directs readers to the schedule. |
| `/help` | 2025-06-28 10:57:48 UTC | `/contact/` | The archive is a general help route; Contact is the current general help route. |
| `/how-to-watch` | 2025-06-18 00:12:23 UTC | `/watch/` | Both pages help viewers find NJ PBS video and viewing options. |
| `/index.htm` | 2004-08-31 08:36:17 UTC | `/` | Legacy home document to current home. |
| `/index.html` | 2004-06-20 03:25:07 UTC | `/` | Legacy home document to current home. |

Do not add a redirect only because a destination is in the same broad section.
For example, a retired sponsor page does not become a donation page, and a
retired program page does not become the general Watch page. Such a redirect is
a soft 404 and changes the reader's subject.

## The 55 exact 410s

These residual paths are exact matches. The live-route check runs before this
set, so an explicit future live route can still take priority.

```text
/about-teaching-channel-presents
/accessibility_statement.html
/api/ajax/ajax-hp-load-on-demand
/broadway-and-beyond
/careers
/classroom-close-up-nj
/coachs_network/index.htm
/connect-with-njtv-for-new-jersey-news
/docs
/documentary/treblinkas-last-witness
/due-process
/email-preferences
/email-preferences/confirmation
/footers/pbsis-footer.html
/funder-spots
/leadershipforum/leadershipforum.html
/links/index.htm
/midtown-men-pledge-special
/neal-shapiro-statement-to-the-community
/newsletters/index.htm
/nj-pbs-is-at-risk
/nj-spotlight-and-njtv-news-join-forces
/nj_success/index.htm
/njtv-benefit
/njvid
/on-the-record
/ournj
/ournj-signup
/private-preview
/rescuing-the-river
/search-results
/search.htm
/serving-new-jersey-into-the-future
/sfmc-proxy/njpbs_preference
/share-your-story
/shore-week
/sitemap.htm
/statement-from-the-wnet-group
/survey-of-media-consumption-habits
/teaching-channel-season-three
/teaching-channel-season-two
/upcoming_events/index.htm
/whats_new/index.htm
/why-sponsor
/x270
/x271
/x272
/x273
/x274
/x275
/x276
/x277
/x279
/x78
/your-election-2024
```

The old `/accessibility_statement.html` page is an NJ PBSIS and Rutgers site
statement. It is not the predecessor of the current NJ PBS accessibility page.
The `/x*` pages and the other underscored paths in this list are remaining NJ
PBSIS microsite pages.

## Family and shape 410s

- `/njtv-pressroom` and `/pbsoauth` at the root and
  below. `/pbsoauth/callback` is reserved for the current PMSSO callback and
  passes through.
- The 21 `LEGACY_TAIL_FAMILIES` at the root and below. These cover retired
  WordPress sections, NJTV/WNET sections, and the NJ PBSIS microsite.
- Any unprotected path ending in `/embed`, except current Data Hub figure embeds.
- `/page/<number>` pagination stubs.
- Children of `/about`, `/kids`, `/live`, `/passport`, `/support`, and
  `/schedule`. Their bare current routes pass through.

The current `/posts/*`, `/authors/*`, `/programs/*`, `/events/*`, and `/wiki/*` namespaces pass
before shape rules. A current nested route under a held-back family must be
added to `LIVE_EXACT`, or supplied through `opts.live`, before it is released.

## Deliberate pass-through decisions

- `/data/figures/<id>/embed` and its saved views pass through before the retired
  WordPress oEmbed rule. The public Worker serves these script-free Data Hub
  documents and returns 404 for unknown figures, views or snapshots. Release this
  classifier exception with the public Worker and figure assets.
- `/podcast` and `/podcasts` pass through at the root and below. The CDX result
  contains seven episode paths and one series path. NJ PBS still makes those
  podcast subjects, so the namespaces can return in a later release.
- `/images` passes through at the root and below. The four captured paths are
  image assets. A content 410 must not answer an asset request.
- `/stylesheets/archive.css` passes through as an asset.
- Current exact routes pass through. Unknown paths also pass through so a later
  release can add them without first changing the edge map.

The 19 CDX paths that take the pass-through result are:

```text
/
/about
/images/glogo.jpg
/images/glogo2.png
/images/go-button-gateway.gif
/images/petabox-header.png
/kids
/live
/passport
/podcast/hazard-nj-first-a-miracle-then-a-curse
/podcast/hazard-nj-nothing-is-forever
/podcast/jazz-in-jersey-with-caelan-cardello
/podcast/off-exit-njs-food-influencers
/podcast/off-exit-noble-mushrooms
/podcast/off-exit-race-day
/podcast/surf-jam
/podcasts/off-exit-nj-pbs
/schedule
/stylesheets/archive.css
```

## Build and local verification

Run from `site/` after `npm ci --ignore-scripts`. The locked install supplies
esbuild 0.28.2. The flags below produce one minified ESM file with no source map
or legal-comment side file.

```bash
BUNDLE=/tmp/legacy_redirects_260.js

npx --no-install esbuild snippets/legacy-redirects/snippet.js \
  --bundle \
  --format=esm \
  --platform=browser \
  --target=es2022 \
  --minify \
  --legal-comments=none \
  --outfile="$BUNDLE"

node --check "$BUNDLE"
test "$(wc -c < "$BUNDLE")" -lt 32768
sha256sum "$BUNDLE"
npm test -- legacy-redirects
```

Do not add the generated file to Git.

## Deployment

The snippet step of the production release (`jawn-ops njpbs release run`) is the
one deployment method. After the site is live it builds this source with the
command above and compares the SHA-256 with the live Snippet. When they are
equal it writes nothing. When they differ it uploads the bundle as
`legacy_redirects_260_<first 12 characters of the source>`, points the rule
`NJ PBS legacy URL map (#260)` at it, keeps every other rule of the zone, reads
both back, and tests the public site: the home page, one 301 with its query, paths
that must not answer 410, and the Data Hub embeds.

A failure after the upload restores the earlier rules and removes the upload. The
site stays live, and the release prints the command that repeats only this step.
The drift check after the release compares the live Snippet with the source
([drift check](../../../docs/release/drift-check.md)).

## Rollback

Revert the rule change on main and release it. To act before that release, open
the zone's Snippet rules in Cloudflare and point `NJ PBS legacy URL map (#260)` at
an earlier `legacy_redirects_260_` Snippet. A deployment keeps the newest three
versions and the one that was live before it. The next release deploys its own
source again.
