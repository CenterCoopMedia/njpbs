# Approved dataset downloads

NJ PBS serves JSON and CSV for approved releases unless their export rights are `denied`. With `allowed` and a license, the files are public at approval, and that approval needs the publisher right. With `unknown` or without a license, a revision has files after a published figure shows it, while a published page uses the dataset. Approved revisions that no figure showed stay private. A release without `reuse.license` still has downloads: its JSON has `license: null`, its CSV has an empty `license` cell, and both name the source and its address. Data figures and the Data Hub electricity record link to the exact revision they display, including in staff previews.

| Path on njpbs.org | Release served |
| --- | --- |
| `/api/v1/datasets/<datasetId>/<releaseId>.json` or `.csv` | The release’s current approved revision |
| The same path with `?revision=<n>` | That approved revision |
| `/api/v1/datasets/<datasetId>/latest.json` or `.csv` | The latest approved release |
| `/api/v1/datasets.json` | The list of the datasets that a published page uses and that have a public file. It names no dataset that is approved but on no page. Cached for 5 minutes |

The JSON contains the public projection with its source, dates and license. The CSV begins with the headline value and its coverage dates, followed by one row per observation and reviewed comparison. Each row includes the release, source, dates and license. An apostrophe prefixes text cells that start like a formula.

A table (a release with `kind: "table"`) has its own files. The JSON holds the fields of `PublicTableRelease` in `packages/content-core/src/datasets.ts`, with `schemaVersion` and `license` first. The CSV has one line for each row, then one for each group and one for the total. `row_type` is `row`, `group` or `total`, and each line repeats the period, source, dates and license. The method note and the credit stand on the first line only. Neither file holds the titles of the source columns, the change note or the permission evidence.

A data figure block with a table is a lookup (`packages/content-core/src/table-lookup-render.ts`). It has a search, one card with the first 5 columns of the chosen row beside its group and the total, and the full list, closed. The block freezes the table with the page or Post, as it does a measure, so approval, corrections and withdrawal work the same way. `?town=<row slug>` in the address opens one row, for example `?town=absecon-city-atlantic`. The browser reads it, so the page is the same for every reader and can come from the cache. Without JavaScript the page has the full list. A step of a scroll story cannot hold a table, and a feed leaves it out.

The public Worker states in `DATA_FIGURE_VERSION` what it can show: 1 is a measure, 2 is also a table. Boardwalk refuses to publish a table while the installed Worker has version 1. It also refuses to go back to a Worker with version 1 while a published page has a table. The CMS must accept a version before a Worker states it, so a new version takes two releases.

An earlier approved revision stays available after a correction so a published figure’s link still matches its data. The API returns 410 if the dataset is archived, if the current or requested revision has `denied` export rights, or if that revision has `unknown` export rights or no license and no published figure showed it. It returns 404 if the dataset, release or revision is unknown. The API reserves the release ID `latest`.

The public Worker serves dataset downloads through the Cloudflare edge reader in `workers/src/public-dataset-download.ts`. The edge and browser cache every file, also a file named by revision, and 404 and 410 responses for up to 60 seconds. Approvals leave existing cache entries in place. These lifetimes bound how long a cached file can remain available after withdrawal.

On a cache miss, the Worker first checks the per-IP and aggregate rate limits. If a limit is exceeded (`429` with `Retry-After`) or rate admission is unavailable (`503`), the Worker skips the CMS read, sets `Cache-Control: no-store` and never caches the response. For requests that pass both checks, the Worker calls the CMS API Worker, which calls the `cmsGetPublicPage` Function in `dataset-download-v1` mode. The Function reads the dataset, the release head and the current approved revision. An earlier requested revision adds one read. See `functions/lib/dataset-download-reader.js`.
