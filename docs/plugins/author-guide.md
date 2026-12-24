# Boardwalk plugin author guide

**Status: Dec. 22, 2026.** Boardwalk has a Plugins page, a data connection path, host intake with version review and approval, and sealed staff screens (since v2.16.0). A screen needs an approved host build, and production does not take build requests yet. Embeds remain in development. The host contract and its reasons are in [docs/cms/plugins.md](../cms/plugins.md). Names, message calls and addresses can change until Boardwalk ships host API `2026-12`. The host assigns two values, `NUDGE_URL` and `NUDGE_AUDIENCE` (section 9). Everything else you need to build and test a plugin is in this guide.

This guide is for people and coding agents who build a plugin for Boardwalk, the NJ PBS staff CMS (content management system) at admin.njpbs.org. You can follow it without access to the Boardwalk source code.

To publish one dataset, start with the [Boardwalk data plugin template](https://github.com/CenterCoopMedia/boardwalk-plugin-template). It includes a manifest, schema, sample feed, Boardwalk's validators and a workflow that publishes the feed and sends the nudge.

## 1. What a plugin is

A plugin is a feature in its own GitHub repository. It connects to Boardwalk through the rules in this guide. Boardwalk is the "host". A plugin can supply three things:

- **Datasets.** Public JSON data that Boardwalk checks, then draws on njpbs.org with its own page sections.
- **Staff screens.** HTML pages shown inside Boardwalk in a sealed frame.
- **Embeds.** HTML figures shown in a sealed frame on njpbs.org and on other sites.

A plugin cannot do these things:

- Run a script on njpbs.org outside a sealed frame.
- Read a staff member's name, email, sign-in, token or cookies, or any Boardwalk content other than its own datasets.
- Carry staff-only data. Version 1 is for public data only (section 7).
- Publish, approve, pause or switch itself on. Those actions belong to staff, in Boardwalk's own dialogs.

For a new outside tool proposal, explain how it fits these surfaces and link to
the host contract's [outside tool fit](../cms/plugins.md#outside-tool-fit) section.

## 2. What an installed plugin looks like to staff

- An admin installs the plugin one time for all of Boardwalk. No per-person install exists.
- At install, Boardwalk shows the admin in plain words what the plugin can read and do. The admin picks the lowest role level that sees the plugin's screens. Design each screen for the lowest level that can open it.
- Boardwalk has a plugin page. It lists each installed plugin with its name, description, version, data connections and state. Your manifest `name` and `description` appear there, so write them for staff.
- Each screen appears as an item in the Boardwalk menu, with the `title` and `icon` from your manifest. A staff member can hide the item or move it up in their own menu. A hidden screen still opens by its address.
- A staff member who does not see a plugin can ask an admin for it from the plugin page.
- When an admin switches the plugin off, all plugin code stops. Screens do not open. Readers keep the last approved data: each embed address shows a plain view of that data with its date, drawn by Boardwalk without your code.

## 3. Repository layout

```text
boardwalk-plugin.json        manifest (section 4)
package.json                 has the script "build:plugin"
package-lock.json            committed
schemas/                     one JSON Schema file per dataset
assets/icon.png              optional icon, committed (section 4)
samples/                     one valid sample feed per dataset, named <dataset key>.json
screens/                     staff screen source
embeds/                      embed source
test/fixtures/               fake-host and embed fixtures
.github/workflows/data.yml   produce and publish feeds, send the nudge
```

A data-only plugin, with datasets and no screens or embeds, needs only the manifest, the package files, `schemas/`, `samples/` and `data.yml`. Its build still writes empty `screens/` and `embeds/` folders.

The `boardwalk-data` branch holds only the published feed files. Your data workflow writes it. Do not edit it by hand.

## 4. Manifest reference

The manifest is `boardwalk-plugin.json` at the repository root.

- `manifestVersion` (integer, required): `1`.
- `id` (string, required): lowercase letters, digits and hyphens, 3 to 40 characters. Permanent. Boardwalk binds it to your repository at install. If an installed plugin already has the id, the install review says **Already installed**; choose a different id.
- `name` (string, required): up to 60 characters. Shown to staff.
- `description` (string, required): up to 1000 characters. Shown on the plugin's detail view.
- `summary` (string, optional): one line of up to 120 characters for the plugin's card in the library.
- `publisher` (string, optional): up to 60 characters. Who makes the plugin, for example your newsroom's name.
- `features` (list of strings, optional): up to 6 short lines of up to 80 characters each, listed on the detail view.
- `icon` (string, optional): path to a square PNG, 128 to 1024 pixels on each side and at most 256 KB. Commit the file at this path, as you commit the schemas, and keep it at the same path in the build: install reads it from the commit, and intake reads it from the build. Boardwalk decodes it and stores its own copy of the pixels, so the file's other data never reaches staff. A plugin without an icon gets a lettered tile. SVG icons are not accepted yet.
- `maintainers` (list of GitHub logins, required).
- `version` (string, required): semantic version, for example `1.2.0`. Each release needs a new value.
- `hostApi` (string, required): the host API version you built for. Now: `2026-12`.
- `permissions` (list, required): see section 5.
- `datasets` (list, required, can be empty): each item has
  - `key`: lowercase letters, digits and hyphens. Permanent for that data.
  - `title`: up to 120 characters. Shown to staff in approval dialogs.
  - `kind`: `dataset-release` or `record` (section 7).
  - `visibility`: must be `public`. Boardwalk rejects any other value in version 1.
  - `schema`: path to a JSON Schema file in the build.
  - `feed`: path of the feed file on the `boardwalk-data` branch.
- `screens` (list, required, can be empty): each item has `id`, `title` (up to 60 characters), `entry` (HTML path in the build) and `icon` (one of `link`, `file`, `folder`, `home`, `calendar`, `media`, `users`, `settings`).
- `embeds` (list, required, can be empty): each item has `id`, `title`, `entry`, `datasets` (keys the embed reads) and `scripted` (true if the embed runs JavaScript).
- `secrets` (list of names, required, can be empty): secrets the host must hold for you. Normally empty. Each name uses capital letters, digits and underscores. Never put a value here.

Branding is part of the manifest, so it is pinned and reviewed with the code: a new icon or description reaches staff only in a new version.

The Data Hub manifest:

```json
{
  "manifestVersion": 1,
  "id": "data-hub",
  "name": "Data Hub",
  "description": "New Jersey figures with sources and embeds.",
  "maintainers": ["sanchezbrent", "jamditis"],
  "version": "1.0.0",
  "hostApi": "2026-12",
  "permissions": ["datasets:read", "datasets:draft", "datasets:connect", "screens", "embeds"],
  "datasets": [{
    "key": "electricity-price",
    "title": "Residential electricity price",
    "kind": "dataset-release",
    "visibility": "public",
    "schema": "schemas/electricity-price.schema.json",
    "feed": "data/electricity-price.json"
  }],
  "screens": [{ "id": "editor", "title": "Data Hub", "entry": "screens/editor.html", "icon": "file" }],
  "embeds": [{ "id": "electricity-price", "title": "Electricity price", "entry": "embeds/number.html",
    "datasets": ["electricity-price"], "scripted": false }],
  "secrets": []
}
```

## 5. Permissions

Ask only for what the plugin uses. A permission never gives a staff member more rights. Boardwalk checks the plugin's permission and the staff member's own rights for each action.

- `datasets:read`: screens can read the approved data in the plugin's own datasets. Screens never read drafts.
- `datasets:draft`: screens can save a draft and request review. The staff member must be allowed to create or edit that dataset.
- `datasets:connect`: Boardwalk pulls your feeds and publishes valid updates after staff approve the dataset one time.
- `content:read`: screens can read NJ PBS stories and programs that are already public on njpbs.org. Never drafts, member-only programs or staff data. The plugin needs no dataset for it.
- `screens`: the plugin has staff screens.
- `embeds`: the plugin has embeds.
- `embeds:scripted`: one or more embeds run JavaScript in their frame.

Every permission is access, read permissions too. Adding one makes the version wait for an admin.

## 6. Message API for sealed staff screens

A staff screen runs in a frame with `sandbox="allow-scripts"` and a strict content policy. In that frame:

- `fetch`, `XMLHttpRequest`, WebSocket, cookies, `localStorage` and `sessionStorage` do not work.
- A `<form>` cannot submit. Use buttons and script handlers.
- Popups, new windows and links that open another page do not work.
- Scripts, styles, fonts and images load only from your own build.

Your screen talks to Boardwalk through a message channel: a private two-way pipe between your screen and Boardwalk. Do not try to send data anywhere else. The code review treats any attempt to move data out of the frame as a blocking finding.

### Start

1. Boardwalk puts a one-time code, the nonce, into each page it serves to the frame: `<meta name="boardwalk-nonce" content="...">`. You do not write this tag. Boardwalk adds it to your `entry` file's `<head>`.
2. When your screen loads, read the nonce, make a `MessageChannel`, and send one of its ports to the parent window:

   ```js
   const nonce = document.querySelector('meta[name="boardwalk-nonce"]').content;
   const { port1, port2 } = new MessageChannel();
   port1.onmessage = ({ data }) => { /* replies and events */ };
   window.parent.postMessage({ type: "boardwalk:ready", hostApi: "2026-12", nonce }, "*", [port2]);
   ```

3. Use `port1` for every later message. You can send calls at once; the browser keeps them until Boardwalk takes the other port. Keep at most eight calls open; Boardwalk answers more with `rate-limited`. Ignore any window message.

A nonce works one time. Do not send it anywhere else. If Boardwalk refuses your `ready` message, it writes the reason in the browser console. If the frame reloads or goes to another address, Boardwalk closes the port and the screen, and the staff member must open it again. So build each screen as one page: change views with script, never with `location`, links or a reload. Use `ui.navigate` to open another screen of your plugin.

### Request and reply

Send `{ id, method, params }` on the port. `id` is a string you choose, unique for each request. Boardwalk replies with `{ id, ok: true, result }` or `{ id, ok: false, error: { code, message } }`.

Error codes: `forbidden` (the staff member or the plugin lacks the right), `not-found`, `conflict` (the data changed; read it again), `invalid` (your data failed a check; `message` says which), `rate-limited`, `unavailable`.

### Calls in host API 2026-12

- `context.get`: returns `{ pluginId, version, hostApi, theme, allowed }`. `allowed` lists the calls this staff member can use. Hide controls for calls that are not listed. You do not get a name, email or token.
- `datasets.list`: returns your datasets with `key`, `title`, `state` (`none`, `draft`, `review`, `approved`), `version` and `updatedAt`.
- `datasets.get` with `{ key }`: returns the approved data, `state` and `version`. It never returns draft content. Keep unsaved input in memory in your screen.
- `datasets.saveDraft` with `{ key, baseVersion, data }`: saves a draft with the staff member's own rights. `baseVersion` is the `version` you last read. A `conflict` error means another person saved first.
- `datasets.requestReview` with `{ key, baseVersion }`: sends the draft for review.
- `connection.get` with `{ key }`: returns `{ paused, lastGoodAt, pendingApproval, holdReason }`.
- `content.list` with `{ type?, category?, limit? }`: needs `content:read`. Returns `{ items }`, the newest published public items first. `type` is `post` or `program`; `category` matches one category name exactly; `limit` is 1 to 20 (default 10). Each item has `id`, `type`, `url`, `title`, `summary`, `publishedAt`, `modifiedAt`, `categories` and `tags`. The call searches the 100 newest public items, so a rare category can return fewer than `limit`. A plugin can make 30 calls a minute; more get `rate-limited`.
- `ui.openDraft` with `{ key }`: opens Boardwalk's own view of the saved draft, where staff read and review it. While a dataset is open, a second `ui.openDraft` or `ui.openApproval` gets `conflict`.
- `ui.openApproval` with `{ key }`: opens Boardwalk's own approval dialog. Your screen cannot approve.
- `ui.openConnection` with `{ key }`: opens Boardwalk's own pause and resume dialog.
- `ui.resize` with `{ height }`: sets the frame height in pixels.
- `ui.notify` with `{ kind, text }`: shows a short Boardwalk notice. `kind` is `info`, `success` or `error`.
- `ui.navigate` with `{ screen }`: opens another screen of your plugin.

Boardwalk can also send events on the port: `{ event: "theme", theme }` and `{ event: "dataset-changed", key }`.

### Screen rules

- No inline `<script>` blocks and no `eval`. Put scripts in files.
- Meet WCAG 2.2 AA: keyboard use, visible focus, labels on inputs, enough contrast.
- When a call fails, tell the staff member what happened and what to do next. Do not show codes or stack traces.

## 7. Data rules

Version 1 carries public data only. Your feed files sit on a GitHub branch that anyone can read when the repository is public. Do not put staff-only or personal data in a feed, a sample or a schema.

### Feed file

Your data workflow writes one feed file per dataset to the `boardwalk-data` branch, at the manifest `feed` path. A feed is one JSON object with exactly these fields: `feedVersion` (`1`), `plugin`, `dataset`, `generatedAt` (UTC time such as `2026-11-25T15:00:00Z`; `Z` or `+00:00`, with up to nine fraction digits) and `data`.

This is a complete feed for the electricity price. The numbers are sample values, not real figures.

```json
{
  "feedVersion": 1,
  "plugin": "data-hub",
  "dataset": "electricity-price",
  "generatedAt": "2026-11-25T15:00:00Z",
  "data": {
    "label": "Average residential electricity price in New Jersey",
    "unit": "cents_kwh",
    "value": 22.47,
    "period": { "start": "2026-09-01", "end": "2026-09-30", "label": "September 2026" },
    "geography": { "level": "state", "code": "NJ", "label": "New Jersey" },
    "adjustment": "not_applicable",
    "points": [
      { "period": "2025-09-01", "value": 20.61 },
      { "period": "2026-09-01", "value": 22.47 }
    ],
    "chartText": "New Jersey households paid 22.47 cents per kilowatt-hour in September 2026.",
    "methodNote": "Average price of electricity to residential customers, from EIA Electric Power Monthly table 5.6.A. Recent months are preliminary.",
    "comparators": [
      {
        "label": "United States, September 2026", "unit": "cents_kwh", "value": 18.07,
        "period": { "start": "2026-09-01", "end": "2026-09-30", "label": "September 2026" },
        "geography": { "level": "nation", "code": "US", "label": "United States" },
        "adjustment": "not_applicable",
        "source": { "publisher": "U.S. Energy Information Administration", "title": "Electric Power Monthly, table 5.6.A",
          "url": "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a", "seriesId": "EIA-EPM-5.6.A-US-RES" },
        "comparisonNote": "National average for the same month and customer class."
      },
      {
        "label": "United States, September 2025", "unit": "cents_kwh", "value": 17.62,
        "period": { "start": "2025-09-01", "end": "2025-09-30", "label": "September 2025" },
        "geography": { "level": "nation", "code": "US", "label": "United States" },
        "adjustment": "not_applicable",
        "source": { "publisher": "U.S. Energy Information Administration", "title": "Electric Power Monthly, table 5.6.A",
          "url": "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a", "seriesId": "EIA-EPM-5.6.A-US-RES" },
        "comparisonNote": "National average for the same month one year earlier."
      }
    ],
    "source": { "publisher": "U.S. Energy Information Administration", "title": "Electric Power Monthly, table 5.6.A",
      "url": "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a", "seriesId": "EIA-EPM-5.6.A-NJ-RES" },
    "releasedOn": "2026-11-24",
    "verifiedOn": "2026-11-25",
    "changeKind": "new_release",
    "changeNote": "",
    "reuse": { "display": "allowed", "exports": "allowed",
      "evidence": "EIA publications are in the public domain: https://www.eia.gov/about/copyrights_reuse.php",
      "note": "Source: U.S. Energy Information Administration",
      "license": "Public domain (U.S. government work)" }
  }
}
```

This example passed Boardwalk's dataset validator and its Data Hub electricity check on Dec. 3, 2026. The host contract PR adds it as a test fixture.

### Rules for `kind: "dataset-release"`

`data` has exactly the fields in the example, plus optional `nextReviewOn`, `nextReleaseOn`, `breakdowns` and `marginOfError`. `nextReviewOn` stays private. `nextReleaseOn` is the date the source publishes next, and readers see it. To send it, add it to your schema. Boardwalk's rules:

- `unit`: one of `percent`, `percent_change`, `percentage_points`, `number`, `jobs`, `people`, `usd`, `usd_month`, `usd_hour`, `usd_billion`, `cents_kwh`, `inches`, `fahrenheit`.
- `adjustment`: `seasonally_adjusted`, `not_seasonally_adjusted` or `not_applicable`.
- `geography.level`: `nation` or `state` (two capital letters), `county` (5 digits), `municipality` (10 digits) or `metro`.
- Dates are real `YYYY-MM-DD` dates. `period.start` is on or before `period.end`. `verifiedOn` is on or after `releasedOn`. `nextReleaseOn` is after `releasedOn`.
- `points`: 1 to 240, in date order, no repeated date. A point has a number, or `null` with a `missingReason`. Three points or more make a line. One or two show as numbers, with the change in words.
- `comparators`: 3 at most, same `unit` as the release. `comparisonNote` is required when the comparator's geography, period or adjustment differs from the release.
- `breakdowns` is optional: the value split into categories, such as jobs by industry. It is a list, because a measure can be split in more than one way. See the example below.
- `marginOfError` is optional: the published margin of error of an estimate. It can stand beside `value` in the release, in a comparator, in a point that has a number, and in a row of `breakdowns`. See the rules below.
- `source.url`: HTTPS with no user name or password. Text limits: `label` 300, `chartText` 2,000, `methodNote` 4,000 characters.
- `reuse.display` is `allowed` or `unknown`. A release with `denied` is refused. `evidence` must be present and may be an empty string. Boardwalk shows staff a reminder while either one is open.
- `reuse.license` is optional, up to 300 characters: the terms on which the public may reuse the data. The Data Hub electricity CSV and JSON downloads state it.
- `changeKind` must be `new_release`. A `correction` does not publish by itself; Boardwalk holds it for staff.
- No extra fields at any level.

A release with categories has this field beside `points`:

```json
"breakdowns": [
  {
    "title": "Jobs gained or lost by industry",
    "rows": [
      { "label": "Construction", "value": -400 },
      { "label": "Manufacturing", "value": 600 }
    ]
  }
]
```

- `breakdowns` has 1 to 4 lists of categories. Use one list for each way to split the measure.
- `title` has 1 to 300 characters. Two lists cannot have the same title. `rows` has 1 to 24 categories. Each `label` has 1 to 160 characters and appears once in its list.
- Each `value` is a number in the release's `unit`, for its `period`, from its `source`. A category cannot be missing. The Data Hub precipitation and temperature figures are the exceptions: their categories are the normals for 12 months.
- Boardwalk does not check that the categories add up to `value`, except for the Data Hub FamilyCare, jobs, state budget and voter registration figures. The student groups of the graduation figure overlap and never add up, and the age rates of the uninsured figure and the grade rates of the chronic absence figure do not add up. Say in `methodNote` when they do not, and say there what the normals of a climate figure are.
- Readers see each list as bars and in its own table on the figure, and in the CSV and JSON files. A `fahrenheit` release has no bars, because a temperature has no true zero. `chartText` describes the chart of `points`, so name the main categories there too.
- A list can have three more fields, each optional:
  - `rowLabel` names one row, such as `County`, in 60 characters or fewer. It is the title of the column in the table. Without it, the title is `Category`.
  - `order` can be `highest`. The bars then start with the highest value. Without it, they keep the order of `rows`, which months and school grades need. The table always keeps the order of `rows`.
  - `markValue` can be `true`. The bars then have a line at the `value` of the release, with the name of its `geography`. Use it when `value` is the same measure for the whole place, such as the state average among the counties. Leave it out when `value` is the total of the rows.
- The Data Hub chronic absence, FamilyCare, graduation, jobs, precipitation, temperature and uninsured figures need `breakdowns` with exactly one list. The state budget figure needs two lists, and the voter registration figure needs three. The electricity price, household income, housing permits, metro inflation rate, median rent, minimum wage, property tax bill, SNAP figure and unemployment rate do not show categories, so Boardwalk refuses a release for one of them that has it.
- Leave `breakdowns` out when the measure has no categories. A release without it looks and downloads as before.

To send `breakdowns`, add it to your schema with the same limits. If your plugin has its own copy of Boardwalk's `datasets.ts`, update that copy first. A copy from before December 23, 2026 accepts releases without `breakdowns` as before. It refuses a release that has it, with the message `release: Unknown field.` It does not remove the categories. A copy without `rowLabel`, `order` and `markValue` refuses a list that has one of them in the same way.

A release from a survey can have margins of error:

```json
"value": 7.7,
"marginOfError": 0.3
```

- A margin of error is always at the 90% confidence level. The Census Bureau publishes this level. If your source uses another level, leave the field out and give the margin and its level in `methodNote`.
- It is a number of 0 or more, without a plus or minus sign, in the unit of its value. When `unit` is `percent` or `percent_change`, it counts percentage points. For `percent` it is 100 at most, because no proportion can be further from its estimate.
- Leave it out when the source gives none. A `0` tells readers that the margin is zero.
- Readers see it in words below the main value, in a column of the tables, and in the CSV and JSON files.
- The Data Hub household income, median rent and uninsured rate need a margin of error for every estimate. The other Data Hub figures do not show margins, so Boardwalk refuses a release for one of them that has one.

To send `marginOfError`, add it to your schema with the same limits. If your plugin has its own copy of Boardwalk's `datasets.ts`, update that copy first.

Extra rules for the Data Hub electricity price. Boardwalk applies them when `source.seriesId` is `EIA-EPM-5.6.A-NJ-RES`, `unit` is `cents_kwh` and the geography is the state of New Jersey. For other data, skip this list:

- `source.seriesId` is `EIA-EPM-5.6.A-NJ-RES`, and `source.url` is exactly the address in the example.
- `period` is one full calendar month.
- `points` has one New Jersey value for that month and one for the same month a year earlier. `value` equals the newer one.
- `comparators` has one U.S. value for each of those two months, with series `EIA-EPM-5.6.A-US-RES` and the same publisher, address and adjustment as the release.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

Extra rules for the Data Hub minimum wage. Boardwalk applies them when `source.seriesId` is `NJDOL-MINIMUM-WAGE-MOST-WORKERS`, `unit` is `usd_hour` and the geography is the state of New Jersey:

- `source.url` starts with `https://www.nj.gov/labor/`.
- `points` has the rate for most workers on January 1 of each year, in dollars. It has three years or more and no gaps, and each rate is below $100. The newest point can be an announced rate, for no later than the January 1 after `releasedOn`.
- `period` is one full calendar year: the year of the newest point or the year before it. `value` equals the point for that year.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the newest rate as announced until January 1 of its year in New Jersey. On that day it becomes the current rate without a new feed. The chart shows the last eight rates.

Extra rules for the Data Hub unemployment rate. Boardwalk applies them when `source.seriesId` is `LASST340000000000003`, `unit` is `percent` and the geography is the state of New Jersey:

- `source.url` starts with `https://www.nj.gov/labor/`, and `adjustment` is `seasonally_adjusted`.
- `period` is one full calendar month.
- `points` has 61 months or more in a row, each dated the first of its month, and ends with the month in `period`. A month that the source did not publish has a `null` value and a `missingReason`. The newest 61 months have two rates or more. Each rate is above 0, below 25 and has one decimal place at most.
- `value` equals the newest point.
- `comparators` has one U.S. rate for the same month, with series `LNS14000000`, the same adjustment and an address that starts with `https://www.bls.gov/`. Boardwalk needs a `comparisonNote`, because the U.S. rate comes from a different survey.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the newest 61 months.

Extra rules for the Data Hub jobs figure. Boardwalk applies them when `source.seriesId` is `NJDOL-NONFARM-JOBS-MONTHLY-CHANGE`, `unit` is `jobs` and the geography is the state of New Jersey:

- `source.url` starts with `https://www.nj.gov/labor/`, and `adjustment` is `seasonally_adjusted`.
- `period` is one full calendar month.
- `points` has the change in nonfarm jobs from the month before, for 12 months or more in a row, each dated the first of its month. It ends with the month in `period`. A month that the source did not publish has a `null` value and a `missingReason`.
- Send every change from the source's newest release, with its revisions. Boardwalk adds the last 12 changes to show the change over the year.
- `value` equals the newest point.
- `comparators` has the number of New Jersey nonfarm jobs in the same month, with series `SMS34000000000000001`, the same adjustment and an address that starts with `https://www.nj.gov/labor/`. BLS files count in thousands, so multiply by 1,000.
- `breakdowns` has one list, with the change in each major industry. The changes add up to `value`, or differ only by rounding: 50 jobs for each industry and 50 more.
- Every number is a whole number of hundreds. A loss is negative.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub sorts the industries from the largest gain to the largest loss. It writes the featured finding from the same release.

Extra rules for the Data Hub metro inflation rate. Boardwalk applies them when `source.seriesId` is `CUURS12ASA0`, `unit` is `percent_change` and the geography is the metro area with code `35620` (New York–Newark–Jersey City):

- `source.url` starts with `https://www.bls.gov/`, and `adjustment` is `not_seasonally_adjusted`.
- `period` is one full calendar month: the last of the 12 months that the rate covers.
- `points` has the 12-month rate, not the index, for 12 months or more in a row, each dated the first of its month. It ends with the month in `period`. A month that the source did not publish has a `null` value and a `missingReason`. The newest 12 months have two rates or more.
- `value` equals the newest point.
- `comparators` has one U.S. 12-month rate for the same month, with series `CUUR0000SA0`, the same adjustment and an address that starts with `https://www.bls.gov/`. Boardwalk needs a `comparisonNote`, because the U.S. rate covers a different area.
- Each rate is 0 or more, below 25 and has one decimal place at most. The bars start at zero, so the figure cannot show a negative rate.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the newest 12 months.

Extra rules for the Data Hub SNAP figure. Boardwalk applies them when `source.seriesId` is `NJDFD-SNAP-PERSONS`, `unit` is `people` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub uses this name:

- `source.url` starts with `https://www.nj.gov/humanservices/`, and `adjustment` is `not_seasonally_adjusted`.
- `period` is one full calendar month: the month of the count.
- `points` has the number of people who received SNAP benefits in each month, not households and not thousands. It starts in January of the year before `period` or earlier, has every month in a row, each dated the first of its month, and ends with the month in `period`. A month that the source did not publish has a `null` value and a `missingReason`.
- The newest month and the same month a year before both have a count.
- A count differs from the same month a year before by 50% at most.
- `value` equals the newest point.
- `comparators` is empty. The Data Hub compares each month with the same month a year before, from `points`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the months from January to the newest month, beside the same months a year before.

Extra rules for the Data Hub housing permits figure. Boardwalk applies them when `source.seriesId` is `NJBPPRIV`, `unit` is `number` and the geography is the state of New Jersey:

- `source.url` starts with `https://fred.stlouisfed.org/`, and `adjustment` is `not_seasonally_adjusted`.
- `period` starts on January 1 and ends on the last day of the newest month of that year.
- `points` has the housing units authorized in each month. It starts in January of the year before `period` or earlier, has every month in a row, each dated the first of its month, and ends with the last month of `period`.
- Every month in those two years has a whole number from 1 to 20,000. A month cannot be missing, because the figure adds the months.
- Send every month from the source's newest release, with its revisions.
- `value` is the total of the months in `period`, not the newest point.
- `comparators` is empty. The Data Hub compares the months with the same months a year before, from `points`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows both years side by side. The title of the figure names the year of `period`.

Extra rules for the Data Hub precipitation figure. Boardwalk applies them when `source.seriesId` is `RUTGERS-NCLIMDIV-PCPN-NJ00`, `unit` is `inches` and the geography is the state of New Jersey. The source publishes no series identifier, so the Data Hub defines this one:

- `source.url` starts with `https://climate.rutgers.edu/`, and `adjustment` is `not_applicable`.
- `period` starts on January 1 and ends on the last day of the newest month of that year.
- `points` has the inches of precipitation in each month. It starts in January of the year before `period` or earlier, has every month in a row, each dated the first of its month, and ends with the last month of `period`.
- Every month in those two years has a number from 0 to 30 with two decimal places at most. A month cannot be missing, because the figure adds the months.
- Send every month from the source's newest table, with its revisions.
- `value` is the total of the months in `period`, not the newest point.
- `breakdowns` has one list, with the normal for each month. Its `title` is `1991–2020 normal`, with an en dash. Its `rows` are the 12 months in order, with the labels `January` to `December`. Send all 12, also when `period` is shorter. Each normal is more than 0 and 30 at most, with two decimal places at most.
- `comparators` is empty. The Data Hub compares the months with the year before, from `points`, and with the normals, from `breakdowns`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows how far each month is from its normal. The title of the figure names the year of `period`.

Extra rules for the Data Hub temperature figure. Boardwalk applies them when `source.seriesId` is `RUTGERS-NCLIMDIV-AVGT-NJ00`, `unit` is `fahrenheit` and the geography is the state of New Jersey. The source publishes no series identifier, so the Data Hub defines this one:

- `source.url` starts with `https://climate.rutgers.edu/`, and `adjustment` is `not_applicable`.
- `period` is one full calendar month, the newest month.
- `points` has the mean temperature of each month in a row, for 13 months or more, each dated the first of its month. It ends with the month of `period`.
- Each of the last 13 months has a number above 0 and up to 100, with one decimal place at most. None of them can be missing.
- Send every month from the source's newest table, with its revisions.
- `value` equals the newest point.
- `breakdowns` has one list, with the normal for each month and the same `title`, order and labels as the precipitation figure. Each normal is above 0 and up to 100, with one decimal place at most.
- `comparators` is empty. The Data Hub compares the newest month with the year before, from `points`, and with its normal, from `breakdowns`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the months from January to the newest month, each beside its normal.

Extra rules for the Data Hub FamilyCare figure. Boardwalk applies them when `source.seriesId` is `NJDMAHS-FAMILYCARE-ENROLLMENT`, `unit` is `people` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub defines this one:

- `source.url` starts with `https://www.nj.gov/humanservices/`, and `adjustment` is `not_seasonally_adjusted`.
- `period` is one full calendar month, the newest month.
- `points` has the number of people enrolled in each month in a row, each dated the first of its month. It starts in January of that year or earlier, and ends with the month of `period`. When `period` is January or February, it starts in January of the year before or earlier.
- Every month from that January has a whole number from 1 to 3,000,000, and differs from that January by 25% at most. A month cannot be missing.
- `value` equals the newest point.
- `breakdowns` has one list, with the people in each eligibility category of the newest month. Its `rows` have the labels `Aged`, `Blind`, `Disabled`, `Non-ABD Children` and `Non-ABD Adults`, in any order. They add up to `value` exactly.
- `comparators` is empty. The Data Hub compares the newest month with January and with the month before, from `points`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub adds `Aged`, `Blind` and `Disabled` together in its chart, and shows all five in its table.

Extra rules for the Data Hub property tax bill. Boardwalk applies them when `source.seriesId` is `NJDCA-AVERAGE-RESIDENTIAL-TAX-BILL`, `unit` is `usd` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub defines this one:

- `source.url` starts with `https://www.nj.gov/dca/`.
- `period` is one full calendar year, the newest tax year.
- `points` has the statewide average residential bill for the year of `period` and for the year before it. It can also have earlier years. Date each bill January 1 of its year, oldest first. Leave out a year without a bill; do not send it with an empty value.
- Each bill is in whole dollars, from 1,000 to 100,000. The newest bill differs from the bill of the year before by 25% at most.
- `value` equals the newest point.
- `comparators` is empty, and there is no `breakdowns` field. The Data Hub compares the newest year with the year before, from `points`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the newest bill and the change from the year before, without a chart. The earlier years are in the JSON download of the figure.

Extra rules for the Data Hub graduation rate. Boardwalk applies them when `source.seriesId` is `NJDOE-GRADUATION-4YEAR-STATE`, `unit` is `percent` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub defines this one:

- Every rate is the state-calculated four-year adjusted cohort rate. Do not send federal, five-year or six-year rates.
- `source.url` starts with `https://www.nj.gov/education/`.
- `period` is the last school year of the newest class, from July 1 to June 30. For the class of 2026 it is `2025-07-01` to `2026-06-30`.
- `points` has the rate of each class in a row, for 3 classes or more. Date each rate June 30 of its class year. A class cannot be missing.
- Each rate is a percent from 10 to 100 with one decimal at most, such as `91.8`. Among the last six classes, each differs from the first by 9.9 percentage points at most.
- `value` equals the newest point.
- `breakdowns` has one list, with the rate of each student group in the newest class. Its `rows` have the labels `Economically disadvantaged` and `Students with disabilities`, in any order.
- `comparators` is empty. The Data Hub compares the newest class with the class before it and with the first class in the chart, from `points`.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the last six classes at most.

Extra rules for the Data Hub median rent. Boardwalk applies them when `source.seriesId` is `ACS1-B25064_001E-NJ`, `unit` is `usd_month` and the geography is the state of New Jersey. The Census Bureau names the variable `B25064_001E`. The Data Hub adds the survey and the state:

- Every estimate is the median gross rent from Table B25064 of the American Community Survey one-year estimates. Do not send five-year estimates.
- `source.url` is on `https://data.census.gov/`, `https://www.census.gov/` or `https://www2.census.gov/`, and contains `B25064`.
- `period` is one full calendar year, the survey year.
- `points` has one point, dated January 1 of the survey year, with the `value` and the `marginOfError` of the release.
- `comparators` has the United States (`nation`, `US`), New York (`state`, `NY`) and Pennsylvania (`state`, `PA`), in any order. Each has the same `period` and the same `source.url` as the release.
- Each estimate is in whole dollars, from 1,000 to 4,000.
- `marginOfError` is required on the release, the point and each comparator. It is in whole dollars above 0, and 10% of its estimate at most.
- There is no `breakdowns` field.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows New Jersey beside the United States, and all four places in a second view. It calculates the difference between New Jersey and the United States. When the two margins are large enough to explain that difference, it says so.

Extra rules for the Data Hub household income. Boardwalk applies them when `source.seriesId` is `ACS1-B19013_001E-NJ`, `unit` is `usd` and the geography is the state of New Jersey. The Census Bureau names the variable `B19013_001E`. The Data Hub adds the survey and the state:

- Every estimate is the median household income from the American Community Survey one-year estimates. Do not send five-year estimates or estimates from the Current Population Survey.
- Every estimate and every margin is in dollars of the survey year. Table B19013 gives the year before in that year's own dollars. Send the restated estimate and margin from the Census report for the survey year instead, such as Appendix Table 1 of "Household Income in States and Metropolitan Areas".
- `source.url` is on `https://data.census.gov/`, `https://www.census.gov/` or `https://www2.census.gov/`. All estimates come from this source.
- `period` is one full calendar year, the survey year.
- `points` has two points: the year before, then the survey year, each dated January 1 of its year. The second point has the `value` and the `marginOfError` of the release. The two estimates differ by 25% at most.
- `comparators` has the United States (`nation`, `US`), New York (`state`, `NY`) and Pennsylvania (`state`, `PA`), in any order. Each has the same `period` and the same `source.url` as the release.
- Each estimate is in whole dollars, from 40,000 to 300,000.
- `marginOfError` is required on the release, both points and each comparator. It is in whole dollars above 0, and 10% of its estimate at most.
- There is no `breakdowns` field.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows New Jersey beside the United States, and all four places in a second view. It calculates the change from the year before and the difference from the United States. It uses the margins to say if the change from the year before is statistically significant. When the margins are large enough to explain the difference from the United States, it says so.

Extra rules for the Data Hub uninsured rate. Boardwalk applies them when `source.seriesId` is `ACS1-S2701_C05_001E-NJ`, `unit` is `percent` and the geography is the state of New Jersey. The Census Bureau names the variable `S2701_C05_001E`. The Data Hub adds the survey and the state:

- Every rate is the share of the civilian noninstitutionalized population without health insurance, from the American Community Survey one-year estimates. The source can be Table S2701 or the Census report on health insurance coverage by state.
- `source.url` is on `https://data.census.gov/`, `https://www.census.gov/` or `https://www2.census.gov/`. All rates come from this source.
- `period` is one full calendar year, the survey year. It is 2025 or later, because the Census Bureau changed its questions in 2025.
- `points` has one point, dated January 1 of the survey year, with the `value` and the `marginOfError` of the release.
- `comparators` has one row, the United States (`nation`, `US`). It has the same `period` and the same `source.url` as the release.
- `breakdowns` has one list, with the New Jersey rate of each age group. Its `rows` have the labels `Adults ages 19–64` and `Children under 19`, in any order. The first label has an en dash.
- Each rate is a percent from 0.5 to 40 with one decimal at most, such as `7.7`.
- `marginOfError` is required on the release, the point, the comparator and both categories. It is in percentage points with one decimal at most, above 0, 3 at most, and not larger than its rate.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows New Jersey beside the United States, and the two age groups in a second view. It calculates the difference between New Jersey and the United States. When the two margins are large enough to explain that difference, it says so.

Extra rules for the Data Hub chronic absence rate. Boardwalk applies them when `source.seriesId` is `NJDOE-CHRONIC-ABSENCE-K12-STATE`, `unit` is `percent` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub defines this one:

- Every rate is the share of public school students in New Jersey who were absent for at least 10% of their counted days. The source is the state detail file of the School Performance Reports, or another page of the state education department that has all the rates.
- `source.url` starts with `https://www.nj.gov/education/`.
- `period` is one school year, from July 1 to June 30. The first one is 2024–25, because the state changed which students count in that year. Say in `methodNote` that a student needs at least 90 days in the count, and what counts as chronically absent. The number-only embed shows no other text about this. If the state changes this rule again, the figure needs a site change before the next release.
- `value` is the statewide rate for kindergarten through grade 12.
- `points` has the statewide rate of the school year and of the year before, each dated June 30 of its school year. It can start earlier, with no year missing, but not before 2024–25. A release for 2024–25 has one point.
- `breakdowns` has one list, with the statewide rate of each grade in the school year of `period`. Its 13 `rows` have the labels `Kindergarten` and `Grade 1` to `Grade 12`, in any order. The statewide rate is between the lowest and the highest of them.
- Each rate is a percent from 1 to 60 with one decimal at most, such as `14.4`.
- `comparators` is an empty list.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the 13 grades beside the statewide rate. It calculates the change from the year before and finds the grades with the highest and the lowest rate.

Extra rules for the Data Hub state budget. Boardwalk applies them when `source.seriesId` is `NJOLS-APPROPRIATIONS-ACT-STATE-FUNDS`, `unit` is `usd` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub defines this one:

- The release holds the state-funded appropriations of an enacted budget, such as column 3 of the Appropriations Act Scoresheet from the Office of Legislative Services. Do not send a proposal, actual spending or federal funds. Boardwalk cannot see the difference.
- `source.url` starts with `https://pub.njleg.state.nj.us/`, `https://www.njleg.state.nj.us/` or `https://www.nj.gov/treasury/`.
- `period` is one fiscal year, from July 1 to June 30, fiscal year 2027 or later.
- `value` is the total in dollars, from 20 billion to 200 billion. The scoresheet has thousands of dollars, so multiply its amounts by 1,000. Every amount is in whole thousands of dollars.
- `points` has one point, dated June 30 at the end of the fiscal year, with the `value` of the release.
- `breakdowns` has two lists, in any order. Boardwalk finds each list by its title.
- The list `Spending types` has the rows `State aid`, `Grants-in-aid`, `Direct state services`, `Capital construction` and `Debt service`, in any order.
- The list `Departments and accounts` has 8 to 24 rows, one for each department and account in the source. Each label has 2 to 60 letters, spaces or common punctuation. Do not send a group for the small departments, because the Data Hub makes the group `Other departments and accounts`.
- Every amount is above 0. Each list adds up to `value` exactly.
- `comparators` is an empty list.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub shows the five spending types in one view. The second view has the six largest departments and accounts, one group for all the others, and a table with every one of them.

Extra rules for the Data Hub voter registration. Boardwalk applies them when `source.seriesId` is `NJDOS-REGISTERED-VOTERS`, `unit` is `people` and the geography is the state of New Jersey. The state gives this series no identifier, so the Data Hub defines this one. A release holds three county reports of the Division of Elections: this report, the report before it, and the report of the same month a year before:

- `period` starts and ends on the date of this report, such as `2026-12-01`. `value` is its statewide total.
- `points` has three points in date order, one for each report, with the report date and the statewide total. The report before this one is 1 to 3 months earlier.
- `comparators` has the two earlier reports for New Jersey. Each one has the report date as the start and the end of its `period`, the statewide total as `value`, and the address of its own report as `source.url`. Boardwalk asks for a `comparisonNote`, because the date is not the date of the release.
- `source.url` and the two addresses in `comparators` are different, and each starts with `https://www.nj.gov/state/elections/`.
- `breakdowns` has three lists, in any order. The title of each list is the date of its report, such as `December 1, 2026`.
- Each list has 21 `rows`, one for each county, in any order. The label is the name only, such as `Cape May`. The counties add up to the statewide total of that report exactly. If a report does not add up, use another report.
- Each count is a whole number above 0. The statewide totals are from 3 million to 12 million. The state and each county change by 25% at most between the reports.
- Party counts have no place in the release, because the Data Hub does not show them.
- `reuse.exports` is `allowed` or `unknown`, and `reuse.note` uses Latin letters, digits and common punctuation.

The Data Hub calculates the two statewide changes and the change of each county from the year before. It links to all three reports.

### Schema file

Your schema must be as strict as Boardwalk's rules or stricter. Use JSON Schema draft 2020-12, `additionalProperties: false` on each object, a `maxLength` on each string, a `maxItems` on each list, and no remote `$ref`. Boardwalk compiles the schema in strict mode at install, so an unknown keyword or format fails the install. Boardwalk checks `format: "date"`, so an impossible date such as `2026-02-30` fails. Rules that a schema cannot state, such as "one full calendar month", are checked by Boardwalk after the schema. This plugin sends exactly two points, so its schema allows exactly two; Boardwalk's own limit is 240. This is the schema for the example, `schemas/electricity-price.schema.json`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["label", "unit", "value", "period", "geography", "adjustment", "points", "chartText",
    "methodNote", "comparators", "source", "releasedOn", "verifiedOn", "changeKind", "changeNote", "reuse"],
  "properties": {
    "label": { "type": "string", "minLength": 1, "maxLength": 300 },
    "unit": { "const": "cents_kwh" },
    "value": { "type": "number", "exclusiveMinimum": 0, "maximum": 200 },
    "period": { "$ref": "#/$defs/period" },
    "geography": { "type": "object", "additionalProperties": false, "required": ["level", "code", "label"],
      "properties": { "level": { "const": "state" }, "code": { "const": "NJ" }, "label": { "const": "New Jersey" } } },
    "adjustment": { "const": "not_applicable" },
    "points": { "type": "array", "minItems": 2, "maxItems": 2, "items": {
      "type": "object", "additionalProperties": false, "required": ["period", "value"],
      "properties": { "period": { "$ref": "#/$defs/date" }, "value": { "type": "number", "exclusiveMinimum": 0, "maximum": 200 } } } },
    "chartText": { "type": "string", "minLength": 1, "maxLength": 2000 },
    "methodNote": { "type": "string", "minLength": 1, "maxLength": 4000 },
    "comparators": { "type": "array", "minItems": 2, "maxItems": 2, "items": {
      "type": "object", "additionalProperties": false,
      "required": ["label", "unit", "value", "period", "geography", "adjustment", "source", "comparisonNote"],
      "properties": {
        "label": { "type": "string", "minLength": 1, "maxLength": 300 },
        "unit": { "const": "cents_kwh" },
        "value": { "type": "number", "exclusiveMinimum": 0, "maximum": 200 },
        "period": { "$ref": "#/$defs/period" },
        "geography": { "type": "object", "additionalProperties": false, "required": ["level", "code", "label"],
          "properties": { "level": { "const": "nation" }, "code": { "const": "US" }, "label": { "const": "United States" } } },
        "adjustment": { "const": "not_applicable" },
        "source": { "$ref": "#/$defs/usSource" },
        "comparisonNote": { "type": "string", "minLength": 1, "maxLength": 2000 } } } },
    "source": { "$ref": "#/$defs/njSource" },
    "releasedOn": { "$ref": "#/$defs/date" },
    "verifiedOn": { "$ref": "#/$defs/date" },
    "nextReviewOn": { "$ref": "#/$defs/date" },
    "changeKind": { "const": "new_release" },
    "changeNote": { "type": "string", "maxLength": 2000 },
    "reuse": { "type": "object", "additionalProperties": false, "required": ["display", "exports", "evidence", "note"],
      "properties": { "display": { "const": "allowed" }, "exports": { "const": "allowed" },
        "evidence": { "type": "string", "minLength": 1, "maxLength": 2000 },
        "note": { "type": "string", "maxLength": 2000,
          "pattern": "^[\\t\\n\\r\\u0020-\\u007e\\u00a0-\\u017e\\u2013\\u2014\\u2018-\\u201d\\u2022\\u2026\\u20ac\\u2122]*$" },
        "license": { "type": "string", "minLength": 1, "maxLength": 300 } } }
  },
  "$defs": {
    "date": { "type": "string", "format": "date", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "maxLength": 10 },
    "period": { "type": "object", "additionalProperties": false, "required": ["start", "end", "label"],
      "properties": { "start": { "$ref": "#/$defs/date" }, "end": { "$ref": "#/$defs/date" },
        "label": { "type": "string", "minLength": 1, "maxLength": 120 } } },
    "njSource": { "type": "object", "additionalProperties": false, "required": ["publisher", "title", "url", "seriesId"],
      "properties": { "publisher": { "const": "U.S. Energy Information Administration" },
        "title": { "type": "string", "minLength": 1, "maxLength": 300 },
        "url": { "const": "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a" },
        "seriesId": { "const": "EIA-EPM-5.6.A-NJ-RES" } } },
    "usSource": { "type": "object", "additionalProperties": false, "required": ["publisher", "title", "url", "seriesId"],
      "properties": { "publisher": { "const": "U.S. Energy Information Administration" },
        "title": { "type": "string", "minLength": 1, "maxLength": 300 },
        "url": { "const": "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a" },
        "seriesId": { "const": "EIA-EPM-5.6.A-US-RES" } } }
  }
}
```

### Rules for `kind: "record"`

`data` is your own shape, checked against your schema, with one required block, `summary`: `{ "title", "valueText", "sourceName", "sourceUrl", "asOf" }`, all strings, `asOf` a date. Boardwalk draws `summary` without your code when the plugin is off.

### Rules for every feed

- UTF-8 JSON, 200 KiB or less.
- `plugin` and `dataset` match the manifest.
- `generatedAt` is later than the last accepted feed for that dataset.
- No HTML or scripts in data. Boardwalk treats every string as text.
- Boardwalk checks `data` with the schema from the active version of your plugin, not from the data branch.

### What happens to a feed

- Boardwalk reads no feed for a dataset until staff connect it. A staff member with dataset approval rights connects your dataset `key` to a Boardwalk dataset that already exists and is not archived. Before that, a nudge gets `409 { "reason": "not-connected" }`. Only `dataset-release` datasets can connect in host API `2026-12`, so a `record` dataset cannot publish yet.
- The first valid feed after the connection waits. The same staff member approves it one time in Boardwalk.
- After a new version changes a dataset's schema, Boardwalk holds every feed for that dataset until staff connect the dataset again. The first valid feed after the new connection waits for approval the same way.
- Approval needs a valid waiting feed that Boardwalk checked after the connection, within the last 30 days. If no feed is waiting, or its last check is older, run `data.yml` again to send a new feed.
- After that, each valid feed goes live without a person. Target: 60 seconds or less from your nudge to the public page.
- A feed that fails a check changes nothing. Readers keep the last approved data. Boardwalk shows the reason on the plugin page and in `connection.get`.
- A feed is held while staff have an open draft or review on the same dataset.
- Staff can pause one dataset at any time.

## 8. How an embed gets its data

Boardwalk serves your embed file from its own copy of your build and inserts the approved data before it sends the page. An embed makes no network request. Boardwalk serves only public datasets that the embed lists in the manifest.

The address `/plugin-embeds/<plugin id>/<embed id>/<dataset id>/` on the public site shows the latest approved data. Boardwalk serves an embed that has no scripts and names one dataset. It draws other embeds' data itself until it supports them.

Keep the styles, images and fonts of an embed in the folder of its HTML file, or in a folder inside it, and link them with relative addresses. The HTML file and each file it loads can be 1 MB or less. Use letters, digits, hyphens, underscores and dots in their names. Do not add links: the frame cannot open them, and Boardwalk shows the source link next to the embed. If a release has no value for one of your tokens, readers get Boardwalk's own chart, so use only fields that every release has.

Staff place an embed in a box with a set height: 256, 416 or 640 pixels on a phone, and 224, 352 or 544 pixels on a computer. The box is 416 and 352 pixels high unless staff change it, and about 358 pixels wide on a phone. Make your page fit without scrolling. Boardwalk tells staff when it does not.

**Unscripted embed (`scripted: false`).** Write tokens in the HTML: `{{<dataset key>:<path>}}`. The path uses dots into `data`, with numbers for list positions. Boardwalk replaces each token with the value as escaped text. The value must be a string or a number. Two built-in paths exist: `$approvedOn` and `$revision`. This example is `embeds/number.html`:

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Electricity price - NJ PBS</title>
<link rel="stylesheet" href="number.css">
<main>
  <h1>{{electricity-price:label}}</h1>
  <p class="value">{{electricity-price:value}} cents per kilowatt-hour</p>
  <p>{{electricity-price:period.label}}. {{electricity-price:reuse.note}}.</p>
  <p>Data approved {{electricity-price:$approvedOn}}.</p>
</main>
</html>
```

**Scripted embed (`scripted: true`).** Put this empty element in the HTML: `<script id="boardwalk-data" type="application/json"></script>`. Boardwalk fills it. Your script reads it:

```js
const { datasets } = JSON.parse(document.getElementById("boardwalk-data").textContent);
const price = datasets["electricity-price"]; // { data, approvedOn, revision }
```

**Local fixture.** Keep `test/fixtures/embed-data.json` in the shape `{ "hostApi": "2026-12", "datasets": { "<key>": { "data": {}, "approvedOn": "2026-11-25", "revision": 1 } } }`, with `data` copied from your sample feed. Write `scripts/render-embed.mjs`: it reads an embed file and the fixture, replaces each token (escape `&`, `<`, `>`, `"` and `'`), fills the `boardwalk-data` element with `JSON.stringify(fixture).replaceAll("<", "\\u003c")`, and writes the result to `dist/preview/`. A token with no matching path must fail the script; the host check fails on it too. Boardwalk fills the element by the same rule: JSON serialization with every `<` written as `\u003c`. Without it, a string that contains `</script>` would end the element. Add a fixture string with `</script>` in it and test that the page still parses.

## 9. Build and publish

The steps name three jobs: the author (GitHub), the admin (installs and updates plugins) and the publisher (approves datasets and feeds). One person can do all three when their Boardwalk account has admin rights.

Your first release installs without a build. The build and the code review start with your second release, in "A version" below.

### Publish your first GitHub release

You need write access to the plugin's public repository. Merge the plugin
files into its default branch and run the plugin checks before you release.

1. On your repository's GitHub page, open **Releases** and select **Draft a
   new release**. You can also add `/releases/new` to the repository address.
2. Open **Choose a tag**. Enter `v` and the version in `boardwalk-plugin.json`,
   such as `v0.1.0` for the starter's version `0.1.0`. Select **Create new tag**.
   The tag marks the exact copy of the plugin you release.
3. In **Target**, choose the default branch, usually `main`. Enter a release
   title and a short description of what the plugin supplies. Add a line that
   says who wrote the code, such as `Code written by: Claude`, `Code written by:
   OpenAI` or `Code written by: a person`. The admin selects this answer at
   install. Leave **This is a pre-release** clear when the release is ready for
   staff.
4. Select **Publish release**. Copy the published release's address from the
   browser. For the starter example it ends in `/releases/tag/v0.1.0`. Give
   that link to the Boardwalk admin who installs the plugin.

[GitHub release form instructions](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository#creating-a-release)

### The first install

1. [Publish a GitHub release](#publish-your-first-github-release) and copy its link.
2. In Boardwalk, open **Plugins**, select **Install a plugin**, paste the link, and select **Review install**. You can also paste `owner/name` or a tag link. If you paste the repository link, Boardwalk selects the newest published release. If there is no release, Boardwalk says that it uses the newest copy on the default branch.
3. Review the selected release, the plugin's permissions and its datasets. Choose who can see its staff screens. In **Who wrote its code**, select the answer from the release notes. Then select **Install**.
4. Boardwalk opens the installed plugin. Select **Turn on** and confirm. For a data plugin, connect its datasets and ask a publisher to approve the first feed. To show the data on a public page, publish a figure that uses that Boardwalk dataset.

In Boardwalk, open **Plugins**, choose **Install a plugin**, paste the GitHub link and select **Review install**. Boardwalk needs a public repository it can read without signing in to GitHub. The review lists the path and a repair for each problem it finds. Repair the files in GitHub, then check the updated link. If Boardwalk checked a published release, publish a new release for the repairs and send its link to the admin.

The repository check also looks for the build script, lockfile and sample feeds. Build warnings do not stop a first install when the manifest, schemas and optional icon pass. The trusted build checks the files it produces, including any samples the build generates.

Boardwalk records the exact commit from the review. For the first install it reads the root `boardwalk-plugin.json`, the schema files and any icon at that commit. Keep those files at the same paths in the repository and in `dist/plugin/`. Install checks the files without running a build. For later versions, follow the intake steps below.

### A version

Boardwalk builds your plugin itself. A workflow in the njpbs repository checks out your tagged commit and builds it, and Boardwalk runs the mechanical checks in section 11 on the built files. NJ PBS agents then review the change on their own machines and send Boardwalk the result. Your own builds and reviews help you but do not count.

Your repository must meet this build contract:

- Node 22, with `package-lock.json` committed.
- `npm ci --ignore-scripts` then `npm run build:plugin` makes the folder `dist/plugin/` with `boardwalk-plugin.json`, `schemas/`, `samples/`, `screens/` and `embeds/` (built files only).
- The build needs no dependency install script, no secret and no network after `npm ci`. The host build job allows none of them.
- The same commit always gives the same files.

To publish:

1. Raise `version` in the manifest and merge into the default branch. Add your commits after the commit of the installed release, and do not rewrite that history.
2. Publish a GitHub release with a tag such as `v<version>`.
3. An admin opens the installed plugin in Boardwalk, chooses **Review update**, and selects **Start trusted build**. Boardwalk sends the exact commit shown in the review. The admin selects **Check build status** to see each step, the files to fix after a failed check, and the code review result. **Stop build** ends a build that is not needed. If Boardwalk needs help starting the build, ask the NJ PBS release owner.
4. The host builds the version and checks its files.
5. The code review starts after the build. The update review shows whether staff can install the update.
6. When the build and code review pass, Boardwalk activates the version if the plugin is on and the version needs no admin approval. Otherwise Boardwalk keeps the current version. To apply the update, turn on the plugin if needed, then open **Review update** and confirm. **Recent activity** on the plugin's page shows the code review result and the update.

Boardwalk checks the newest stable release first for updates. If it offers no update, Boardwalk can show a more recent prerelease. An update's Git history must include the installed version and at least one new commit.

### Send your first feed from the starter

1. Ask a Boardwalk publisher to create and approve the dataset the plugin
   will update, or identify an approved dataset for it. Its approved release
   must pass your plugin's schema. Ask the admin to install and turn on the
   plugin in the same Boardwalk environment first. The publisher can then open
   the plugin and select **Create from example** under **Data connections**.
   Boardwalk fills in a new dataset from `samples/<dataset key>.json` at the
   installed commit, so keep real, sourced values in that file. The publisher
   checks the values, saves the draft and approves it.
2. In the dataset window, select **Choose this dataset**, then select
   **Connect** on the plugin. You can also choose any approved Boardwalk
   dataset for the plugin dataset under **Data connections**.
   If the dataset does not match, Boardwalk lists the fields to check. Correct
   the dataset, approve it, and connect again.
3. On GitHub, open your plugin repository. Go to **Settings**, then
   **Secrets and variables**, **Actions**, and **Variables**. Add a
   repository variable named `NUDGE_URL` with the address for the environment
   where the plugin is on. A publisher can copy it from the plugin's page in
   Boardwalk, under **Send the first feed**. Production uses
   `https://cms-api.njpbs.org/cmsPluginNudge`. Development uses
   `https://dev-cms-api.njpbs.org/cmsPluginNudge`. The starter workflow
   supplies the audience `boardwalk-plugin-nudge`.
4. With GitHub write access, open **Actions**, select **data**, then select
   **Run workflow**. Choose the default branch, usually `main`, and run it.
   The workflow checks the feed and creates `boardwalk-data` on its first run.
5. In the GitHub run, check that **Send the nudge** returned HTTP 202. In
   Boardwalk, open the same plugin and check that the correct dataset has a
   waiting feed. Select **Check for updates**, under **Software**, to refresh
   the page.
   Select **Approve**, then **Approve and publish**. Confirm that **Last
   published** and the dataset's approved release show the new feed.

If the run did not send a nudge, check `NUDGE_URL` and use the default branch
when you run it. Until a feed arrives, the plugin's page says **Waiting for
first feed** and gives the result of the last check. If GitHub reports a refused
notice, open **Send the nudge**
and read the response. If GitHub reports HTTP 202 and no feed appears for approval,
read the connection's message in Boardwalk. HTTP 202 confirms that Boardwalk
received the notice. The connection shows the result of the feed check.

[GitHub instructions for running a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

### A data update

`.github/workflows/data.yml` runs on your default branch, on a schedule or by hand. It needs `permissions: { contents: write, id-token: write }`. Steps:

1. Fetch and compute the data. Keep any API key in the repository's GitHub Actions secrets and read it only here.
2. Validate each feed against its schema. Stop on failure.
3. Commit the feed files to the `boardwalk-data` branch. Keep the full commit SHA.
4. Send the nudge.

The nudge uses the workflow's GitHub OIDC token: a short-lived token that GitHub gives a running workflow to prove which repository and workflow it is. No Boardwalk secret exists for you to store.

```sh
set -euo pipefail
TOKEN=$(curl -sS --fail-with-body -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$NUDGE_AUDIENCE" | jq -er .value)
CODE=$(curl -sS --retry 3 -o nudge-reply.json -w '%{http_code}' -X POST "$NUDGE_URL" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"plugin\":\"data-hub\",\"dataset\":\"electricity-price\",\"commit\":\"$FEED_COMMIT\"}")
cat nudge-reply.json
test "$CODE" = 202
```

- `NUDGE_URL` is `https://cms-api.njpbs.org/cmsPluginNudge` in production and `https://dev-cms-api.njpbs.org/cmsPluginNudge` in development, and `NUDGE_AUDIENCE` is `boardwalk-plugin-nudge`. Neither is secret. The starter's workflow already contains `NUDGE_AUDIENCE`, so there you set only `NUDGE_URL` as a repository variable. In your own workflow, set both.
- The body has exactly these fields: `plugin` (manifest `id`), `dataset` (dataset `key`), `commit` (40-character SHA of the `boardwalk-data` commit that holds the feed).
- Token claims Boardwalk checks: `iss` is `https://token.actions.githubusercontent.com`; `aud` is `NUDGE_AUDIENCE`; `repository` and `repository_id` match the installed plugin; `ref` is your default branch (`refs/heads/main`); `workflow_ref` starts with `<owner>/<repo>/.github/workflows/data.yml@`; the token has not expired.
- Replies: `202 { "accepted": true }` (Boardwalk will pull and check the feed; the result appears on the plugin page); `400` (bad body); `401` (bad token); `403` (claims do not match an installed plugin); `409 { "reason": "paused" }`, `{ "reason": "plugin-off" }` or `{ "reason": "not-connected" }` (staff have not connected the dataset yet); `429` (more than 12 nudges in an hour for that dataset).

The step passes only on `202`. Any other reply, a redirect included, fails the workflow run and prints the reason. `--retry 3` repeats a timeout, a `429` or a server error. A missed nudge is not lost: Boardwalk also reads the head of each `boardwalk-data` branch at 8 a.m. and 8 p.m. Eastern time, but the public value can then be hours late.

## 10. Test locally against a fake host

### Check that your screens connect

Boardwalk has a check that opens each screen of your build in Chrome. It uses Boardwalk's own connection code, file headers and nonce, from the `main` branch of the njpbs repository. When the connection rules change, the check fails and names the repair. Your own fake host cannot tell you that, because it keeps the rules you copied.

Run it in your CI for each pull request, and one time a week, because Boardwalk can change when your plugin does not. Add this job to a workflow that has `pull_request` and `schedule` triggers and only `contents: read` permission:

```yaml
screens:
  runs-on: ubuntu-24.04
  timeout-minutes: 10
  steps:
    - uses: actions/checkout@v4
      with:
        persist-credentials: false
    - uses: actions/checkout@v4
      with:
        repository: CenterCoopMedia/njpbs
        path: .boardwalk
        persist-credentials: false
        sparse-checkout: |
          scripts
          packages/content-core/src
          cms-api/src
    - uses: actions/setup-node@v4
      with:
        node-version: 22
    - run: npm ci --ignore-scripts
    - run: npm run build:plugin
    - run: node .boardwalk/scripts/check-plugin-screen.mjs dist/plugin
```

Your repository needs `playwright-core` as a development dependency; `@playwright/test` already includes it. The check uses the Chrome that is installed on the machine. Add `.boardwalk/` to `.gitignore` if you run the same commands on your own computer.

The check proves that a screen connects, stays open and has no script error. It answers `context.get`, `ui.resize` and `ui.notify`, and answers every other call with `unavailable`. Test your screen's own work with the fake host below.

### Write a fake host

A fake host kit will ship with the host as `@njpbs/boardwalk-plugin-kit`. Until it exists, write a small fake host in `test/fake-host/` with these parts:

- A page on `http://localhost:4000` that frames your screen from a different port (`http://localhost:4001`) with `sandbox="allow-scripts"` and no other sandbox word.
- A static server for your build on port 4001 that sends this header:
  `Content-Security-Policy: default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; script-src 'self'; worker-src 'self'`.
- The static server adds `<meta name="boardwalk-nonce" content="<random>">` to each served screen, a new value for each load.
- A port handler that waits for `boardwalk:ready` with one port, checks the nonce, uses that port one time for that nonce, closes the port on the frame's second `load` event, and answers each call in section 6 from fixture files.
- Fixtures for these cases: a staff member with all calls allowed; a staff member with read-only calls; a `conflict` on save; an `invalid` on save.

Tests to write:

- The screen sends `boardwalk:ready` one time with the nonce from the page, makes no network request and never navigates or reloads its frame.
- With a wrong nonce the fake host never answers, and the screen keeps a plain "Connecting to Boardwalk" message.
- Each control is hidden when its call is absent from `allowed`.
- A `conflict` reply reads the new `version`, keeps the staff member's unsaved input and tells them.
- Each sample feed in `samples/` has exactly the five feed fields, and its `data` passes the dataset's schema. A feed with an extra field fails, in the feed or in `data`.
- `scripts/render-embed.mjs` renders each embed from the fixture. An unscripted embed's output contains no `<script>` that runs.

Drive browser tests by element roles and labels, not by screen coordinates.

## 11. What the automatic checks look for

Six checks run on each new version. Boardwalk runs checks 1 to 4 and 6 on the archive that the host workflow in the njpbs repository builds. NJ PBS agents run check 5, as a review job that Boardwalk issues for your exact commit and built files. A version becomes active only when all six pass for the same commit and the same built files. A failure keeps the old version active.

1. **Source and build.** The host builds the archive from your tagged commit under the build contract in section 9.
2. **Manifest.** The manifest is valid for its `hostApi` version, `id` matches the installed plugin, and every dataset is `public`.
3. **Access difference.** The version asks for no more access than the active version (section 12).
4. **Static checks.** The archive is 5 MB or less. Each `entry` file exists. No HTML or CSS file loads a script, style, font, image or frame from another host. No inline scripts, inline event handlers, `javascript:` addresses, `eval` or `new Function`. Boardwalk does not scan JavaScript for imports; the frame's content policy refuses a script, worker or connection from another host, so such code fails in the frame. Each embed token matches a path in the sample feed. No text that looks like a credential.
5. **Code review.** NJ PBS agents review the change since the active version, with an AI model from a different provider than the one that wrote the code. Say in the release notes who wrote the code (section 9), so the admin can select it at install and the right reviewer is picked. The review reads your source at the tagged commit and every built file in the archive, dependency code included, not your pull request history. Keep the build output readable: a large minified bundle is hard to review and can hold the version back. A blocking finding stops the version. Code that tries to send data out of a frame is a blocking finding. You cannot run or replace this check from your repository.
6. **Data check.** Each dataset has a sample at `samples/<dataset key>.json`. A sample is a complete feed: Boardwalk checks the feed fields, checks `data` against the dataset's schema, and checks a `dataset-release` sample's `data` against Boardwalk's dataset rules.

## 12. What makes a version wait for an admin

- A new entry in `permissions`, a read permission included.
- A new dataset `key`.
- A new name in `secrets`.
- `scripted` changed from false to true on an embed.
- A `hostApi` version that Boardwalk no longer supports.
- An admin has switched on per-version approval for the plugin.

A changed schema file for an existing dataset does not wait for an admin. Staff connect that dataset again, then approve its next feed (section 7).

A move to another repository is a new install. An admin first selects **Remove plugin** on the plugin's page in Boardwalk, which frees its id and keeps a record of the old install and its connections. The admin then installs the same id from the new repository's release, and staff connect its datasets and approve its first feed again (`docs/cms/plugins.md`, "Remove a plugin"). Removing a permission, a dataset, a screen or an embed does not wait.

## 13. Checklist

- [ ] `boardwalk-plugin.json` is at the root and validates.
- [ ] `id` and each dataset `key` are final.
- [ ] `permissions` lists only what the code uses.
- [ ] Every dataset is `public`. No staff-only or personal data anywhere in the repository or the data branch.
- [ ] Each dataset has a strict schema and a sample feed whose `data` passes it.
- [ ] The manifest and each schema are in the source tree for the release. The data workflow is on the default branch.
- [ ] `npm ci --ignore-scripts && npm run build:plugin` makes `dist/plugin/` with no secret and no network.
- [ ] Screens use only the message API. No forms, network, storage, cookies or navigation.
- [ ] Screens hide controls that `allowed` does not list.
- [ ] All assets come from the build. No CDN (a third-party file host), no inline scripts.
- [ ] Embeds render from the local fixture. Unscripted embeds contain no script.
- [ ] No secret in the repository, the manifest, a feed or a log.
- [ ] `data.yml` validates before it commits, then sends the nudge with the feed commit.
- [ ] The screen connection check passes in CI (section 10). Fake-host tests pass.
- [ ] `name`, `description` and each `title` read clearly to a staff member who has never seen the plugin.
