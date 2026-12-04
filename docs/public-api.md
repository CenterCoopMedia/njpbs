# NJ PBS public read API

The public read API lists the stories (Posts) and Programs that are public on
njpbs.org. Partners, plugins and feed readers use it. It needs no key. Every
address is on `https://njpbs.org`. The RSS feeds come from the same data, so
the API and the feeds list the same items.

This page is the one place where the API is documented. Code:
`site/src/lib/external-content-feed.ts` (content pages),
`site/src/lib/external-rss-catalog.ts` (feed membership),
`packages/content-core/src/rss-feed-packet.ts` (JSON feeds) and
`workers/src/public-rss-routes.ts` (JSON feed delivery).

## Addresses

| Address | What it returns |
| --- | --- |
| `/api/v1/content.json` | The index: title, description, page size, total item count and one link per page. |
| `/api/v1/content/<n>.json` | Page `n` (from 1): 20 items, newest first, with `previousUrl` and `nextUrl`. |
| `/api/v1/feeds.json` | Every section, topic and program feed, with its JSON and RSS address and item count. |
| `/api/v1/feeds/<slug>.json` | The newest items in one section. |
| `/api/v1/feeds/topics/<slug>.json` | The newest items with one topic. |
| `/api/v1/feeds/programs/<slug>.json` | The newest items about one program, including its PBS video episodes. |
| `/feeds/news.xml` | RSS: the first 50 items of `/api/v1/content.json`, in the same order. |
| `/feeds/<slug>.xml`, `/feeds/topics/<slug>.xml`, `/feeds/programs/<slug>.xml` | RSS twin of the matching JSON feed. |

## Listing and paging

Read the index, then follow `pages[].url`, or start at page 1 and follow
`nextUrl` until it is `null`. Items are ordered by `publishedAt`, newest first;
items with the same time are ordered by `id`. A new Post moves every later
item down by one, so a reader that pages while NJ PBS publishes can see an item
twice. Remove duplicates by `id`.

Page item fields:

| Field | Meaning |
| --- | --- |
| `id` | Stable id, such as `urn:njpbs:content:post:<sourceId>`. It never changes for the same Post or Program, even when its title or address changes. |
| `type` | `post` or `program`. |
| `sourceId`, `sourceVersion` | The Boardwalk record and its published version. `sourceVersion` goes up with each published edit. |
| `url` | The public page. |
| `title`, `summary` | Plain text. |
| `contentHtml` | The public body as HTML with absolute links. |
| `publishedAt`, `modifiedAt` | ISO 8601 times in UTC. |
| `authors` | `{ name, url? }` for each credited author. |
| `categories` | Sections. |
| `tags` | Topics. |
| `image` | Lead image: `url`, `mimeType`, `width`, `height`, `alt`, `decorative`. Optional. |
| `locale` | `en`. |

## Filtering by section, topic or program

Read `/api/v1/feeds.json` to find the feed for a section, topic or program,
then read its `jsonUrl`. A JSON feed lists the same items, in the same order,
as its RSS twin at `rssUrl`. A feed holds at most `itemLimit` (50) items, the
newest first. For older items, page through `/api/v1/content.json` and filter
on `categories` or `tags`.

JSON feed item fields: `id`, `type` (`post`, `program` or `video`), `url`,
`title`, `summary`, `publishedAt` (`null` for a video episode without a
premiere date), `modifiedAt`, `categories` and `tags`. Posts and Programs use
the same `id` as the content pages, so a reader can join the two. A `video`
item is a PBS episode page on njpbs.org; it appears only in program feeds.

A section, topic or program feed exists while at least one public item uses
it. An address for a feed that has no items answers 404.

## What the list includes

The list holds every public Boardwalk Post and every public Program. It leaves
out Posts marked "Hide from search engines", historical stories published
through the archive workflow (`spotlightArchive`), drafts that were never
published, scheduled Posts that are not yet public, and archived Posts.

On Dec. 4, 2026, the index listed 136 items: 128 Posts and 8 Programs. The
oldest Post was published on Sept. 1, 2026, when Boardwalk began publishing
njpbs.org stories. A read-only count of Boardwalk that day found 177 Posts with
a published version: 129 public (121 published and 8 public while an edit is
in progress), 47 archived by staff and 1 draft that is no longer public. The
count found no Posts hidden from search engines and no archive-workflow
stories. Stories from before Sept. 1, 2026 are still WordPress stories and are
not in Boardwalk. When the archive workflow publishes them, they stay out of
this list and out of the RSS feeds, because they keep their original WordPress
addresses and are not new stories.

## Caching and limits

- The content index and pages answer `Cache-Control: no-store`, so no cache
  between NJ PBS and the reader keeps an old copy. The list itself changes
  when the publisher refreshes it after a publish or a withdrawal. Until that
  refresh finishes, the site keeps serving the last complete list, so a
  withdrawn Post can stay listed for a short time. Read the API again before
  you republish a story, and remove any item that is no longer listed.
- JSON feeds and section RSS feeds answer `Cache-Control: no-cache`.
- Read no more than once a minute.
- Browsers on other sites cannot read the API directly: it sends no CORS header
  for them. Read it from a server, or use the RSS feeds.

## Errors

| Status | Meaning |
| --- | --- |
| 404 | No such page or feed. |
| 503 with `Retry-After` | A JSON or section RSS feed could not read the feed list. Retry after the given number of seconds. |

## Versions

Every reply has `apiVersion: 1`. Version 1 only gains new optional fields. A
change that removes or renames a field, or changes its meaning, gets a new
address under `/api/v2/`.
