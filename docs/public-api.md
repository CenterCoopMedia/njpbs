# Get NJ PBS data and stories

Here you can download the numbers behind many NJ PBS figures, and read the list of our stories and programs. It is free, and you do not need an account or a key. For the numbers, follow the license in the file. If it has none, follow the terms of the source. Before you republish a story, read [Copyright and permissions](https://njpbs.org/copyright/).

This page starts with common tasks. The [reference](#reference) below has every address, field and error.

## Open the numbers in a spreadsheet

1. Find a figure on njpbs.org, for example on the [NJ Data Hub](https://njpbs.org/data-hub/).
2. Look for **Download the data** under the figure. Some figures do not have a download.
3. Select **CSV** and open the file in your spreadsheet program.

The first row under the column names is the main number in the figure. The rows after it are the points in the chart and the numbers that the figure compares. Each row names the source and the dates.

## Keep a sheet up to date

The link under a figure gives the numbers that the figure showed. For new numbers as we publish them, use the address that ends in `latest.csv`. This one has the average price of electricity for New Jersey homes:

`https://njpbs.org/api/v1/datasets/270363ddc38e2e9cca1eb7025639d0bc/latest.csv`

Google Sheets can read a CSV address with its <a href="https://support.google.com/docs/answer/3093335" target="_blank" rel="noopener">IMPORTDATA function<span class="sr-only"> (opens in new tab)</span></a>:

`=IMPORTDATA("https://njpbs.org/api/v1/datasets/270363ddc38e2e9cca1eb7025639d0bc/latest.csv")`

## Find a dataset

`https://njpbs.org/api/v1/datasets.json` lists each dataset that a page on njpbs.org uses and that you can download, with its title, place, dates, source, and CSV and JSON addresses.

## Follow our stories

- **In a feed reader:** choose a section, topic or program in the [list of RSS feeds](https://njpbs.org/feeds/).
- **All stories and programs:** start at `https://njpbs.org/api/v1/content/1.json`. It has the 20 newest items, and its `nextUrl` is the address of the next 20.

## Use the data in a program

This Python example prints the newest electricity price. JavaScript on any website can read the same address.

```python
import json
from urllib.request import urlopen

url = "https://njpbs.org/api/v1/datasets/270363ddc38e2e9cca1eb7025639d0bc/latest.json"
release = json.load(urlopen(url))["release"]
print(release["label"], release["period"]["label"], release["value"], release["unit"])
```

## Say where the numbers come from

Name the original source first, then NJ PBS. The file has every part except the date of your download:

> U.S. Energy Information Administration, "Electric Power Monthly, table 5.6.A," October 2026. Data file from NJ PBS, revision 1, downloaded on Dec. 23, 2026.

If the `license` column is empty, look at the source's own page. Its address is in `source_url`. To show other people the exact numbers that you used, share the link from under the figure.

Something is wrong or missing? [Contact NJ PBS](https://njpbs.org/contact/).

## Reference

The public read API lists the stories (Posts) and Programs that are public on
njpbs.org. It needs no key. Every address is on `https://njpbs.org`. The RSS feeds
come from the same data, so the API and the feeds list the same items.
The [dataset files](#download-a-dataset) have their own section.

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
| `sourceId`, `sourceVersion` | The NJ PBS publishing record and its version. |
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

The list holds every public Post and Program. It leaves
out Posts marked "Hide from search engines", historical stories published
through the archive workflow (`spotlightArchive`), drafts that were never
published, scheduled Posts that are not yet public, and archived Posts.

The list starts with stories published on Sept. 1, 2026. Older stories on njpbs.org are not listed.

## Caching and limits

- The content index and pages answer `Cache-Control: no-store`, so no cache
  between NJ PBS and the reader keeps an old copy. The list itself changes
  when the publisher refreshes it after a publish or a withdrawal. After a
  withdrawal the site checks retained lists against the withdrawal record.
  A retained content page with a withdrawn Post can return 503 until the
  publisher refreshes it. Read the API again before you republish a story, and
  remove any item that is no longer listed.
- JSON feeds and section RSS feeds answer `Cache-Control: no-cache`.
- Read no more than once a minute.
- Browsers on other sites cannot read the API directly: it sends no CORS header
  for them. Read it from a server, or use the RSS feeds.

## Errors

| Status | Meaning |
| --- | --- |
| 404 | No such page or feed. |
| 503 with `Retry-After` | The site could not verify the requested content or feed. Retry after the given number of seconds. |

## Download a dataset

NJ PBS offers some of the numbers behind its figures as downloads. CSV opens in a
spreadsheet. JSON is for software. Both files hold the same release and need no key.
The rules in this section apply only to dataset downloads.

The addresses below work for each dataset when NJ PBS allows downloads of it.

### Find the address

A figure that offers a download has a **Download the data** line under it, with a CSV
link and a JSON link. Those links keep the numbers that the figure showed, unless NJ PBS
withdraws the file.

The link holds the dataset's id and the release's id:
`/api/v1/datasets/<dataset id>/<release id>.csv?revision=<n>`

| Address | What it returns |
| --- | --- |
| `/api/v1/datasets/<dataset id>/latest.csv` | The latest approved release. Use this address to stay current. |
| `/api/v1/datasets/<dataset id>/<release id>.csv` | One release, with any later corrections. |
| `/api/v1/datasets/<dataset id>/<release id>.csv?revision=<n>` | One release as it was at that revision. Use this address to cite or check a number. |

Change `.csv` to `.json` for the JSON file.

`/api/v1/datasets.json` lists the datasets that a page on njpbs.org uses, by title. Each one has
its id, its period and place, its source and license, and the addresses of its latest files as
`csvUrl` and `jsonUrl`. The [NJ Data Hub](https://njpbs.org/data-hub/) shows most of them as
figures. The list can be up to 5 minutes old.

To try the addresses, use New Jersey's average residential electricity price:
[CSV](https://njpbs.org/api/v1/datasets/270363ddc38e2e9cca1eb7025639d0bc/latest.csv) or
[JSON](https://njpbs.org/api/v1/datasets/270363ddc38e2e9cca1eb7025639d0bc/latest.json).

### Read the CSV

The first column, `series`, says what each row is:

- `headline` is the main number in the figure. It is always the first row.
- `release` is one point in the chart.
- `comparison` is a number that the figure compares with the headline.

Every row repeats the unit, place, source, dates, credit and license, so a row
still has them when you copy it to another file. If a value is empty, `missing_reason`
says why. If `license` is empty, NJ PBS has no license on record for the numbers: check the
terms at `source_url`. A text cell that starts with a sign such as `=` has an apostrophe in front, so a
spreadsheet does not run it as a formula.

### Read a table

Some datasets are tables, such as one row for each town. Their CSV has other columns. The first,
`row_type`, says what each row is:

- `row` is one town, district or other place. `code` is its code in the source.
- `group` has the source's own figures for a group of rows, such as a county.
- `total` has the source's own total.

The number columns come next, each with its unit in the title. Every row has the period, source,
dates and license after them. The last two columns, `method_note` and `credit`, are filled on the
first row only. In the JSON, `kind` is `table`, and `columns`, `rows`, `groups` and
`total` hold the same data.

### How often the data changes

There is no fixed schedule. A dataset changes when NJ PBS approves a new release or
a correction. The `latest` address and the plain release address can show the older
file for a minute or two after that. Read an address no more than once a minute.

`released_on` is the date the source released the numbers. `verified_on` is the date
NJ PBS checked them. A correction raises the `revision` number. An address with
`?revision=` keeps the same numbers.

Some files also say when the source plans to publish next: `next_release_on`, the last
column of the CSV, and `nextReleaseOn` in the JSON. The source can change that date. A
file without a planned date does not have the column or the field.

Some measures are also split into categories, such as jobs by industry. A measure can have
up to 4 such lists. The CSV has one row for each category, with `breakdown` in the `series`
column and the category in `label`. A `breakdown` column after `license` has the title of
the list. The JSON has the title and the rows of each list in `release.breakdowns`. A list can also have `rowLabel`
(what one row is, such as `County`), and `order` and `markValue`, which only change the chart on njpbs.org. The categories do not always add up to the headline value.
A file without categories does not have these rows, the column or the field.

Survey estimates can have a margin of error. The CSV then has a `margin_of_error_90` column
after `license`, or after `breakdown` in a file with categories. Read the columns by name.
The JSON has `marginOfError` beside the `value` of each estimate. The margin is at the 90% confidence level and in the unit of the value. For a percent, it counts
percentage points. An empty cell means that the source gives no margin for that row. A file
without margins of error does not have the column or the field.

### Cite the data

Name the original source first, then NJ PBS. The file has every part except the download date:

> Source publisher, "source title," period covered. Data file from NJ PBS, revision
> number, downloaded on date. License, if the file has one.

For example:

> U.S. Energy Information Administration, "Electric Power Monthly, table 5.6.A,"
> September 2026. [Data file from NJ PBS](https://njpbs.org/api/v1/datasets/270363ddc38e2e9cca1eb7025639d0bc/ec8c7b80-dacb-48b6-8337-106047b41dc0.csv?revision=1),
> revision 1, downloaded on Dec. 21, 2026. Public domain (U.S. EIA).

Follow the license in the file. If the file has none, follow the terms of the original
source. Include the credit if the file has one. Link to
the address with `?revision=`, so other people can check the same numbers.

### What is not public

The files hold only approved numbers. NJ PBS does not publish drafts, releases that
wait for review, staff names or permission records. Some figures have no download
because the source does not allow it.

### If a download does not work

| Status | Meaning |
| --- | --- |
| 404 | The address is wrong, or the dataset has no approved release. |
| 410 | NJ PBS does not offer this dataset as a download, or has withdrawn it. |
| 429 | Too many requests. Wait for the time in `Retry-After`. |
| 503 | The file is not available now. Try again later. |

Web pages on other sites can read these files directly.

## Versions

Each JSON reply has `apiVersion: 1`, and so does the list of datasets. A dataset's JSON file has `schemaVersion: 1`
instead. Its `license` is `null` when NJ PBS has no license on record. Version 1 only gains new optional fields. A change that removes or renames
a field, or changes its meaning, gets a new address under `/api/v2/`.
