# Boardwalk plugin host contract

Status: Dec. 22, 2026. Boardwalk has the plugin contract, the host data path, the
Plugins page, host intake with version review, approval and rollback, and sealed
staff screens (since v2.16.0). A screen needs an approved host build, and
production does not take build requests yet. Embeds remain in development. The
build order is at the end of this file, and the options not taken are before the
open decisions.
Plugin authors read the [author guide](../plugins/author-guide.md); this file is
the host side. Code references are `file:line` on main. Statements marked "inferred" were not read
in code.

## What the system does

A plugin is a feature that lives in its own repository and connects to
Boardwalk through the rules below. A builder (a CCM or NJ PBS developer, or an
approved vendor) writes the plugin. An admin installs it one time. After that,
the plugin can do three things:

- Supply public data that Boardwalk draws on njpbs.org with its own sections.
- Show staff screens inside Boardwalk, sealed in a frame so the plugin cannot
  read a staff sign-in.
- Offer interactive embeds, shown in a sealed frame on njpbs.org and on other
  sites.

Staff get new tools without a wait for a site release. Builders work in their
own repository and do not need write access to the njpbs repository. Admins keep
one page that lists each plugin, its version, its data connections and an off
switch. Readers always see the last approved data.

## Outside tool fit

Every proposal for a new outside tool links to this section. Name the public
data it supplies, the staff screens it needs, and any embeds it offers. Use a
plugin when those surfaces cover the job. If the tool also needs a native host,
private media or a privileged operation, name that dependency and explain what
the separate integration would own.

| Existing outside tool | Decision | Reason |
| --- | --- | --- |
| Local transcription worker | Keep the worker and its job credential. | The GPU process leases jobs, reads private media and returns transcription or alignment results. A plugin feed supplies public data, and a staff screen has no access to the worker queue or private media. [Transcription worker guide](../../infrastructure/boardwalk-transcription-worker/README.md) |
| Live production vMix connector | Keep the installed connector and device pairing. | The connector is tied to a studio device and sends commands to vMix on the studio machine. The plugin message API covers approved data and Boardwalk dialogs and has no studio device controls. [Studio connector configuration](../../agents/vmix/CONFIGURATION.md) |

## Manifest

The manifest is a JSON file, `boardwalk-plugin.json`, at the root of the plugin
repository. Fields:

- `manifestVersion`: integer, `1`.
- `id`: lowercase letters, digits and hyphens. Permanent.
- `name`, `description` (up to 1000 characters), `maintainers` (GitHub logins).
- Optional branding for the plugin library: `summary` (one line, up to 120
  characters), `publisher`, `features` (up to 6 short lines) and `icon` (a
  square PNG in the build). Boardwalk decodes the icon at install and intake,
  stores its own PNG encoding with the pinned version and serves it to staff
  through `cmsPlugins` (`functions/lib/plugin-icon.js`).
- `version`: semantic version of this build.
- `hostApi`: the host API version the plugin was built for.
- `permissions`: list of permission names.
- `datasets`: each with `key`, `title`, `kind`, `visibility`, `schema` (path to
  a JSON Schema file) and `feed` (path of the data file on the data branch). In
  version 1, `visibility` must be `public`. Boardwalk rejects `staff`.
- `screens`: each with `id`, `title`, `entry` (HTML path in the build) and
  `icon`.
- `embeds`: each with `id`, `title`, `entry`, `datasets` and `scripted` (true or
  false).
- `secrets`: names only, never values.

The author guide has the field limits and the Data Hub manifest as an example.

## Host API version and support promise

The host API is the set of manifest fields, message calls and data rules that
Boardwalk accepts. Versions are dated (`2026-12`). Boardwalk supports each
version for 12 months after the next version ships, adds only optional fields
inside a version, and gives 90 days of notice on the plugin page before it
removes one. A manifest that names an unknown version fails intake.

## Permissions and existing access rules

Boardwalk's access rules are capabilities: named rights that a role holds
(`packages/content-core/src/rbac.ts:30-57`, levels at `rbac.ts:152-160`). A
plugin permission never adds rights. Each action needs the plugin permission
and the staff member's own capability, both.

| Plugin permission | What it allows | Staff capability checked |
| --- | --- | --- |
| `datasets:read` | Screens read approved revisions of the plugin's own datasets, never drafts | Editorial read (`functions/datasets.js:40`) |
| `datasets:draft` | Save a draft, request review | `content.create`, owner or `content.edit.any` (`datasets.js:88-89`) |
| `datasets:connect` | Automatic data updates after approve-once | Approval needs `datasets.approve` (`datasets.js:91`) |
| `content:read` | Screens read published public Posts and Programs through `content.list`, from the public content API only, never drafts, member-only or staff data | None: the data is already public |
| `screens` | Staff screens in Boardwalk | The role level the admin picked at install |
| `embeds` | Sealed public embeds | None at view time |
| `embeds:scripted` | Embeds that run scripts in their frame | None at view time |

Install, version control and the off switch need `settings.manage`, which the
admin and owner levels hold (`rbac.ts:157-159`). No new capability.

A read permission is access. A new read permission in a later version waits for
an admin, the same as any other increase.

## Build, fetch and pin

The builder does not control the build or the review that Boardwalk trusts.

- The builder tags a commit in the plugin repository. In Boardwalk, an admin
  reviews the new release, selects **Start trusted build**, then selects
  **Check build status** to see progress and the result of code review. The
  fleet watch or an admin can also start the host intake workflow,
  [`.github/workflows/plugin-intake.yml`](../../.github/workflows/plugin-intake.yml),
  with the plugin id, repository and full commit SHA. Production uses the
  `PLUGIN_INTAKE_URL` repository variable. Choose development to send the build
  to `CMS_DEV_PLUGIN_INTAKE_URL`. No scheduled tag scan exists.
- The Boardwalk request submits the installed repository and exact commit it
  resolved for the release. The host uses the existing publisher GitHub App
  with Contents write access to the host repository. The workflow accepts
  Boardwalk events only from the actor in `CMS_DEV_DISPATCH_ACTOR`. A
  repository dispatch can record an archive only in the Firebase project
  that holds the matching build request for that plugin and commit. Each
  Firebase environment that starts builds needs the existing publisher App
  identity and credentials in its own Functions configuration. Set
  `CMS_PUBLISH_GITHUB_REPOSITORY` to the same repository as
  `PLUGIN_INTAKE_REPOSITORY`, and configure the publisher App and installation
  IDs and the two existing publisher App secrets. The release owner turns on
  `CMS_DEV_PLUGIN_INTAKE_DISPATCH_ENABLED` for development or
  `PLUGIN_INTAKE_DISPATCH_ENABLED` for production after it can bind the key.
  This avoids a deploy failure when a Firebase project lacks the key.
  Boardwalk also checks the App configuration before dispatch. Remove the
  switch once both environments provision the App as part of setup.
  Use **Check build status**
  after a request whose response could not be confirmed. The run name
  identifies the exact request in GitHub. When GitHub shows no matching
  run, the admin can start the build again. Boardwalk only accepts the
  latest request.
- **Stop build** marks the request stopped, and Boardwalk refuses a build that
  still arrives for it. Boardwalk then sends a `plugin-intake-stop` event to the
  same workflow. That run joins the concurrency group of the same request, cancels
  its build and runs no job, so the App needs no Actions permission. A late stop
  cannot cancel a build that started after it, and an event from another actor
  gets its own group and cancels nothing. Builds that somebody starts by hand
  share one group for each plugin and environment. Boardwalk refuses a stop after the
  build arrived.
- The workflow's `build` job checks out that exact commit and runs
  `npm ci --ignore-scripts` and `npm run build:plugin` in a Node container
  pinned by digest, so plugin code cannot reach the runner's cache token. It then packs
  `dist/plugin/` into a ustar `plugin.tgz`. It is the only job that runs plugin
  code, and it has no secrets, no OIDC token and no stored credential.
- The `record` job runs no plugin code. It sends the archive and the plugin id,
  repository, commit and SHA-256 digest (a fingerprint of the exact bytes) to
  Boardwalk with a GitHub OIDC token (a short-lived token GitHub gives a running
  workflow, which names the repository and workflow).
- The record job posts to `cmsPluginIntake` (gateway auth `github-oidc`, JSON
  body with the archive in base64, at most 7 MiB). Boardwalk accepts the
  archive only when the token's audience matches the receiving Firebase
  project. Production uses `boardwalk-plugin-intake` and development uses
  `boardwalk-plugin-intake-development`. The token's
  `repository` and `repository_id` are the configured host repository
  (Functions parameters `PLUGIN_INTAKE_REPOSITORY` and
  `PLUGIN_INTAKE_REPOSITORY_ID`; `CenterCoopMedia/njpbs` in production), its
  `ref` is `refs/heads/main`, its `event_name` is `workflow_dispatch`
  or `repository_dispatch`, and its `workflow_ref` is
  `CenterCoopMedia/njpbs/.github/workflows/plugin-intake.yml@refs/heads/main`.
  When the token also has `job_workflow_ref`, it must name the same file. A
  token from a plugin repository's own workflow is refused. Boardwalk computes the digest itself and runs checks 2, 3, 4 and 6 on
  the bytes it received, so a change to the workflow cannot skip a check. No
  separate attestation job exists, because the token already proves which
  workflow built the archive.
- Boardwalk stores the archive in the Functions default storage bucket at
  `plugins/<id>/<sha256>.tgz`, records the digest in the build record, and
  checks the digest on every read. Boardwalk never loads plugin code from the
  builder's address.
- The code review runs on the NJ PBS agent fleet, not in GitHub Actions. A fleet
  watch starts it on the new-version event with the fleet's existing
  cross-provider review script. The njpbs repository holds no model credential,
  and a version adds no spend beyond the existing plans.
- Boardwalk creates a review job when the build record arrives. The job names
  the plugin, base commit (the active version's), commit, digest and the
  GitHub Actions run ID of the intake build (`runId`, from the token's
  `run_id` claim, which intake requires) and the install's `authorProvider`
  when the build arrived, and has a random id and an end time. A later
  reinstall does not change an open job's provider. The fleet uses these to
  match a finished intake run to its job and to pick a reviewer from another
  provider (#1270). A newer build of the same commit replaces the
  job. When the workflow sends one build again because it got no answer, the
  first record and its review stay.
  One dedicated review identity, a Boardwalk agent account created for
  this purpose only, may read jobs and post results. Its uid is the Functions
  parameter `PLUGIN_REVIEW_UID`, and it must also carry the automation account
  marker. It uses three `cmsPlugins` actions: `reviewJobs` lists open jobs with
  the plugin repository, `reviewArchive` returns a job's archive after the
  digest check, and `reviewResult` answers a job. The
  server marker on an automation account only says "this is a script"
  (`functions/lib/automation-accounts.js:3-5`), so no other account can answer
  a job. Boardwalk accepts a result only for an open job whose four values
  match, closes the job in the same transaction, and refuses a second result
  for it.
- Activation needs both the build record and a passing review result that name
  the same commit and digest, and the active version must still be the base
  that the build was checked against. When nothing waits for an admin,
  `reviewResult` moves the pointer in the same transaction.
- One version per plugin is active. Activation moves a pointer. One click moves
  it back. The `cmsPlugins` actions `activate` (a version that waits for an
  admin) and `rollback` (to the version that was active before) need
  `settings.manage`.

The plugin repository's own build and review are advisory. They help the
builder and do not count as checks.

## Approval and checks

The author publishes a GitHub release. An admin opens **Plugins**, selects
**Install a plugin**, pastes the GitHub link, and selects **Review install**.
Boardwalk accepts a repository, release or tag link, or `owner/name`. A
repository link selects the newest published release. If there is no release,
Boardwalk explains that it uses the newest copy from the default branch.

The review shows the release, the plugin name, publisher, icon, permissions,
datasets, plugin id and file digests. The commit appears as a short link to
GitHub. The admin chooses who can see the plugin's screens and selects
**Install**. Boardwalk opens the plugin page with the plugin off. The admin
selects **Turn on** and confirms. A data plugin also needs a dataset connection and approval of
its first feed.

The server resolves the release tag or default branch to one exact commit.
It reads and checks the manifest, schemas and icon at that commit to prepare
the review. Install reads the same commit and checks the repository id.
It records the commit, manifest, schemas and icon without resolving the
release again.

Install binds the plugin id to that GitHub repository id. Later versions go
through host intake. On the installed plugin's page, **Review update** appears
with the **Update available** status. Boardwalk prefers the newest stable
release and checks for a more recent prerelease if the stable release offers
no update. The release must build on the installed commit. A build and a
passing code review must name the same commit and archive before an admin
can approve a version that waits for approval.

Screens never read drafts. A draft can hold text a staff member typed that
nobody has approved for release, and a screen can send out what it reads. So
`datasets.get` returns approved revisions only. A screen can still save a
draft; staff read and review drafts in Boardwalk's own dataset dialog, which
`ui.openDraft` opens.

Later versions activate without an admin when all six checks pass. Boardwalk
runs checks 1 to 4 and 6 on the archive that the host workflow sends. The
fleet runs check 5.

1. **Source and build.** The archive was built by the host workflow from the
   tagged commit of the approved repository. Proves the reviewed source and the
   served bytes are the same thing.
2. **Manifest.** The manifest validates for its `hostApi`, and no dataset has
   `visibility: staff`. Proves Boardwalk understands every field.
3. **Access difference.** Permissions (read permissions included), dataset
   keys, scripted embeds and secret names are compared with the active version.
   Any increase sends the version to an admin. A changed schema holds that
   dataset for one staff approval instead.
4. **Static checks.** Archive size under the limit; each `entry` file exists;
   no HTML or CSS file loads a script, style, image or frame from another host
   (HTML is parsed, so encoded addresses count); no inline script, event
   handler or `javascript:` address; no `eval` or `new Function`; no credential
   patterns. JavaScript is not scanned for imports: the frame content policy
   refuses a remote script, worker or connection at run time. Proves the frames
   load only reviewed code and no secret shipped.
5. **Code review.** The fleet reviews two diffs from the base version with a
   model from a different provider than the author: the source diff, and the
   diff of the unpacked archive, which holds every file that will be served,
   dependency code included. Its result answers the review job for that commit
   and archive digest. No blocking finding. Proves an independent reader,
   outside the builder's control, saw exactly the change that will be served,
   including code that a lockfile change pulls in.
6. **Data check.** Each sample feed validates against its schema and, for
   `dataset-release`, against Boardwalk's dataset rules. Proves the plugin's
   data and schema agree before live data flows.

A failed check leaves the old version active and shows the reason on the plugin
page. A per-version approval switch exists on each install record from day one,
default off.

## Sealed staff screens

Boardwalk forbids other sites from framing it (`admin/public/_headers:4-5`).
That rule stays. Boardwalk frames the plugin, never the reverse. Boardwalk's own
header sets no `frame-src` (`_headers:4`), so a plugin frame needs no header
change. The design adds a `frame-src` that names only the plugin origin, as a
tightening.

- The CMS API Worker serves the files of a plugin's active build from Boardwalk's
  storage, by digest, under `/plugin-files/<id>/<digest>/<file>` (decision D1).
  Staff sign in to that host with bearer tokens, so it has no cookie to take. One
  exit in the Worker seals every response on the path, refusals included, and
  removes any cookie. A file from an older version, or from a plugin that is off,
  is not served.
- The content policy also carries `sandbox allow-scripts`, so a plugin file that
  someone opens outside the frame has no named origin either.
- The frame uses `sandbox="allow-scripts"` and nothing else: no forms, no
  popups, no top navigation, no `allow-same-origin`. The browser gives the
  screen no cookies, no storage and no named origin. A frame with both
  `allow-scripts` and `allow-same-origin` can remove its own sandbox.
- The plugin Worker sends the headers that
  `packages/content-core/src/plugin-headers.ts` defines, and nothing else
  defines them. For a screen the content policy is
  `default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; script-src 'self'; worker-src 'self'; sandbox allow-scripts; frame-ancestors https://admin.njpbs.org`.
  A test pins that every kind of plugin frame runs only its own scripts and
  workers, reaches no network, submits no form and allows no `unsafe-eval`.
- The screen and Boardwalk talk over a `MessageChannel` (a private two-way pipe
  between two windows). Boardwalk never trusts window identity alone, because a
  frame can navigate itself and another page then sits in the same window. For
  each frame load Boardwalk makes a random one-time nonce and puts it in the
  frame address. The CMS API Worker writes the nonce into the plugin document it
  serves (`<meta name="boardwalk-nonce">`, ahead of the plugin's own markup) and
  sends `Referrer-Policy: no-referrer`. The `ready` message must come from the
  frame's window and carry that nonce. A nonce works one time.
- The plugin document makes the channel and sends one port with `ready`. The
  other port exists only in that document and ends with it. Boardwalk sends no
  port and no data to a window, only to that channel. So a `ready` that is
  queued just before the frame navigates gives the next page nothing: Boardwalk
  answers a channel whose other end is gone.
  `packages/content-core/src/plugin-frame.ts` is the host side, and
  `admin/tests/visual/plugin-screen.spec.ts` proves the race in a real browser.
  A `ready` that Boardwalk refuses writes one line for the author to the browser
  console. Plugin repositories run `scripts/check-plugin-screen.mjs` from this
  repository's `main` in their own CI. It uses this same host file, so a plugin's
  check fails when the connection rules change.
- Boardwalk counts the frame's `load` events. A second one means the frame
  navigated or reloaded: Boardwalk closes the port, removes the frame and shows
  "This screen closed" with an "Open it again" button. A page that replaces the
  screen before its first `load` event, or that never finishes loading, can stay
  on view, still sealed and with no port. A `frame-src` policy on Boardwalk would
  stop that navigation. It must first name every embed provider the editor
  previews, so it comes with embeds (build-order item 8).
- Before a write, Boardwalk reads the plugin again. A screen that was open when
  the plugin changed or was turned off cannot save.

What the seal does and does not do: the screen cannot read a sign-in, token,
cookie or any Boardwalk page, and it cannot act without Boardwalk's check. A
screen can still send out data that the message API gave it, because a browser
cannot stop a frame from navigating itself to another address. Three rules
follow:

- The message API returns only data inside the plugin's granted read
  permissions. In version 1 that is the approved revisions of the plugin's own
  datasets and, with `content:read`, published public content. It never
  returns drafts or staff identity.
- The admin approval screen states that fact.
- A read permission increase waits for an admin.

### Message calls in host API 2026-12

- `context.get`: plugin id, version, host API, theme, and the list of calls
  this staff member may use. No name, email or token.
- `datasets.list`, `datasets.get`: the plugin's own datasets, their state and
  their approved revisions. No draft content.
- `datasets.saveDraft`, `datasets.requestReview`: Boardwalk sends the existing
  `cmsDatasets` actions `save` and `review` (`functions/datasets.js:49-50`).
- `connection.get`: connection state, last good time, hold reason.
- `content.list`: published public Posts and Programs, newest first, with
  `content:read`. The reply builder is `pluginContentList` in
  `packages/content-core/src/plugin-content.ts`. It reads only the public
  content API (`/api/v1/content.json` and the pages it lists), copies a fixed list of public fields, drops member-only and
  future-dated items, reads at most 5 pages per call and allows 30 calls a
  minute per plugin. It never reads Firestore. Boardwalk's page reads these
  files from the public site, which lets Boardwalk's origin read them. The
  screen itself still has no network.
- `ui.openDraft`, `ui.openApproval`, `ui.openConnection`: open Boardwalk's own
  dialog.
- `ui.resize`, `ui.notify`, `ui.navigate`.

The author guide gives the request and reply shapes, parameters and error
codes.

How Boardwalk acts with the staff member's rights: the plugin never holds a
Firebase token. Boardwalk's shell receives the message, checks the plugin's
permission, then calls the gateway with the signed-in staff member's token, as
its own screens do. The Function then checks that person's capability
(`datasets.js:85-91`). Approve, pause, resume and the off switch are not
message calls. They happen only in Boardwalk's own dialogs.

### Install model

One install covers all of Boardwalk. The install record holds
`screenAudience`, the lowest access level that sees the screens (`rbac.ts:20`).
A plugin page lists each installed plugin. The menu has one entry for each
plugin whose screens the person can open, after Admin settings until they move
it (`admin/src/lib/plugin-navigation.ts`). The list comes from the `screens`
action, which applies the off switch and `screenAudience`; the screen asks again
when it opens. A browser remembers the last list so the menu does not move on
the next load. Each staff member hides or orders the entries with the existing
menu preferences, under the id `plugin:<id>`, and a plugin that is off keeps its
place. A hidden screen stays reachable by address. `install` requires `screenAudience`;
the install dialog offers each access level and defaults to Admin, and the
plugin's detail view shows it as "Screens seen by". `install` also requires
`authorProvider`, who wrote the plugin's code: `claude`, `openai` or
`unknown` (`plugin-review.ts`). The dialog asks "Who wrote its code" and
defaults to not known. The fleet review uses a reviewer from another
provider, and runs one Codex and one Claude review for `unknown`. Installs from
before this field have none, and their review jobs record `unknown`.

"Ask an admin" writes one request row that admins see on the plugin page. A
staff member who can open the page (`datasets.approve`) sends the `request`
action with a plugin id, or `null` for a plugin that is not installed, and a
note of at most 500 characters. The row lives in `cmsPluginRequests` under
`<plugin id or +new>:<uid>`, so a second request from the same person about
the same plugin replaces the first. Admins read them newest first in one read of up to
200 rows (the page says when more exist, and at the cap each clear reads the list again) with `requests` at the end of the library and clear a handled one with
`dismissRequest`, which deletes the row only if its `requestedAt` still matches what the admin saw; the audit log keeps both actions.

## Data path

Version 1 carries public data only. Feeds travel through a GitHub branch that
the public can read when the repository is public, so a staff-only dataset
would leak there. Boardwalk rejects `visibility: staff` in the manifest and in
a feed until a private signed-in channel exists.

1. The plugin's data workflow commits a JSON feed file for each dataset to the
   repository's `boardwalk-data` branch.
2. The workflow sends Boardwalk a "nudge" with its GitHub OIDC token and the
   feed commit. Boardwalk checks the token's issuer, audience, repository,
   repository id, branch and workflow path against the install record. No
   shared secret exists. The route is a new gateway auth kind beside the
   existing ones (`cms-api/src/config.ts:32`).
3. Boardwalk pulls the feed at that exact commit from a pinned GitHub host, the
   way the election "repo" source reads its files
   (`functions/lib/election-source-http.js:6`, `:33`: fixed host, 8-second
   timeout, redirects refused).
4. Boardwalk validates the feed twice: against the schema pinned in the active
   version (in the first slice, the copy pinned at install), then against the
   host's own dataset rules (`validateDatasetRelease`,
   `packages/content-core/src/datasets.ts:88`; 200 KiB limit,
   `datasets.ts:3`).
5. Approve once. A staff member binds the plugin source to one Boardwalk dataset.
   Boardwalk checks the latest approved release against the plugin's pinned
   schema before saving the connection. If a new dataset still has its first
   release in draft, Boardwalk checks the draft. A blank dataset can receive
   its first release through the approval flow. If the schema names a field
   that is missing or incompatible, choose **Change dataset**. The first valid
   feed, or the first after a schema change, waits as pending. A staff member with
   `datasets.approve` approves it in Boardwalk. The approval dialog lists every
   public field that differs from the published release, such as a category, a
   comparison or a margin of error, and shows the history of both. Before the first
   release it lists every public field of the feed. `approvalFigures`
   (`functions/plugins.js`) sends both releases through the shared public
   projection, and `datasetChanges` (`admin/src/lib/dataset-changes.ts`) compares
   them. Only the plugin's own `status` read has them; the list
   read leaves them out. The approval names the
   waiting feed's digest that the staff member saw, and a newer feed is
   refused with 409 until they look again. This is the election
   `approve-once` mode (`functions/lib/election-source-connections.js:136`,
   `:164-166`; hold at `functions/lib/election-source-poller.js:161-163`).
6. After that, each valid feed publishes through the system publication
   operation below. **Approve each feed before it publishes** changes this for
   one connection (`reviewFeeds`): every valid feed waits as pending. The
   approved revision stays, so public embeds of the approved data keep working.
   Boardwalk refuses to turn the setting off while a feed waits.
   A staff member with `datasets.approve` can decline a waiting feed with a
   reason of at most 500 characters. The public release stays, and the connection
   keeps the reason, the time and the person's name. Only a feed that the plugin
   generated after the declined one can wait or publish.
7. Pause and resume work per dataset, like election connections
   (`election-source-connections.js:151-160`).

Plugins lists each install's state, connections and last publication. Open a
plugin to go to its dataset, change the connection, or check recent install,
on or off, approval and publication events. The Software card holds update
actions and a closed Technical details section.

Speed target: 60 seconds or less from the nudge to the new value on the public
page, measured in production. A scheduled sweep at 8 a.m. and 8 p.m. Eastern
time (`onPluginFeedSweep` in `functions/plugin-feeds.js`) reads each branch
head and recovers a missed nudge. The sweep is for recovery only.

### System publication operation

`mutateDataset` cannot publish for a plugin: it loads a signed-in staff member
and checks edit and approval rights on every change, and approval needs a
review state and a use count from the caller (`functions/datasets.js:85-91`,
`:74`, `:134`). The host adds one narrow server function,
`publishConnectedRelease`, with no public route. In one transaction it:

- compares the binding recorded when the feed was validated (active version
  id, schema digest, connection revision) with the install record and
  connection read inside the transaction; on any difference it publishes
  nothing and sends the feed back to validation, where a new schema meets the
  approve-once hold;
- reads the connection and refuses unless the plugin is on, the connection is
  not paused, the approved revision equals the current revision
  (`election-source-poller.js:161`), and the dataset id equals the one bound at
  connect;
- refuses, with a hold reason, when staff have a draft or review open on that
  dataset, or the last refresh has not finished (`datasets.js:97-99`);
- validates the release as complete (`datasets.ts:88`), accepts only
  `changeKind: "new_release"`, and holds a `correction` for staff;
- counts affected uses itself, then writes the revision, the release head and
  the refresh job through the same code that staff approval uses
  (`datasets.js:140-152`, moved into a shared function), so the Data Hub
  checks in `functions/lib/dataset-refresh.js:28-33` still run;
- writes the audit entry with actor `plugin:<id>` and the staff member whose
  approval authorized the connection.

An invalid or refused feed changes nothing public, and the last good release
stays (`election-source-poller.js:72`). The connection keeps two reasons apart.
`lastHoldReason` says why the connection cannot take a feed now, and
`holdKind` says what clears it: `source` (a read failure or a missing dataset
key) clears when a feed is read, even one that then fails validation;
`binding` (a changed schema or a missing permission) and `dataset` (an open
draft, an unfinished refresh) clear when a feed passes those checks. `feedFailure` says why a feed failed validation or a dataset rule;
it stays until that feed or a newer feed passes. A failure with no usable feed
time counts as newer than every feed already stored. Staff approval runs the
same publication inside the approval transaction, so a pending feed that now
fails a host check refuses the approval and nothing is authorized.

A valid feed that arrives while a refresh runs does not wait for the sweep. The
connection stores it as the pending commit. A newer nudge replaces an older
pending commit, so one publication follows. When the refresh job finishes
(`functions/dataset-refresh.js:13`), the handler runs the pending commit
through validation and publication again. After a failed refresh the pending
commit stays, with the reason on the plugin page, and publishes when a staff
retry of the refresh succeeds (`functions/datasets.js:215-216`, `:247`).

To connect a dataset, open the enabled plugin and choose the Boardwalk dataset
that will show those values. If you need a dataset, select **Create from
example**. The dataset window opens over the plugin. Boardwalk reads the active version's `samples/<dataset key>.json` at
its pinned commit, checks it against the pinned schema and fills in a new
dataset. Nothing is saved until staff check the values and save the draft. Then
approve its first release. To type a dataset by
hand, select **Open datasets**. Select **Choose this dataset** to return to the
plugin with the dataset filled in, then select **Connect**. Ask the plugin owner to send the first feed. When the connection
shows that it reached Boardwalk, select **Approve**, then **Approve and publish**.
Later valid feeds publish while the connection remains on.

### Dataset kinds

- `dataset-release`: Boardwalk's existing dataset shape. The core `data_figure`
  section (`packages/content-core/src/content-model.ts:870`) draws it with
  `renderDataFigure` (`packages/content-core/src/data-figure-render.ts:364`).
- `record`: plugin-defined JSON, checked against the plugin's schema, with a
  required `summary` block (title, value text, source, date) that Boardwalk can
  draw without plugin code. A plugin embed draws the rest. The specialized Data
  Hub figures in #872 need it.

## Public output

- **Data drawn by core sections.** No plugin code runs. A `data_figure` block
  set to the latest approved release updates on each approval (#668). No header
  change.
  When the connected dataset has an approved release, from staff or from a feed,
  a publisher opens the plugin's connection and selects **Place on a page**.
  Choose a page, then use **Add**
  and **Data figure** in its editor. Boardwalk selects the connected dataset
  for the first figure you add and uses its latest approved release. Save and
  publish the page through its usual controls. A plugin's own chart is placed
  the same way ("Placing an embed" below).
- **Framed embeds.** `/plugin-embeds/<plugin id>/<embed id>/<dataset id>/` on
  the public site serves the active version's embed file with approved data
  inserted (the delivery rules are in the author guide, section 8).
  `workers/src/public-plugin-embed.ts` answers from the edge cache for up to 60
  seconds. A miss takes the same path as a [dataset
  download](dataset-downloads.md): rate limits, the CMS API Worker, then
  `cmsPluginFile`. `functions/lib/plugin-embed-reader.js` serves the plugin's
  page only when all of these are true: the plugin is on; its active version has
  a host build and lists the embed; the embed has no scripts and names one
  dataset; that dataset's connection is approved for the dataset in the address;
  and every token in the page has a value. In any other case Boardwalk draws the
  approved data itself. Data that readers may not see yet, an archived dataset
  and an unknown address get a short notice.
- **Embed seal.** Every response under the address, a refusal included, has the
  embed policy (`packages/content-core/src/plugin-headers.ts`): no scripts, no
  network, no forms, and `sandbox` with no permissions. The document has an
  empty origin, so it cannot read the cookies or storage of njpbs.org, also when
  someone opens the address outside a frame. Only styles, images and fonts next
  to the embed's page are served with it.
- **Scripted embeds** are not served. They need a separate registered domain
  first (D1).
- **On a page.** The `embed` field of a `data_figure` block names the plugin,
  the embed and a size (`packages/content-core/src/data-figure.ts`). The frame
  takes the place of the chart. Boardwalk still draws the heading, value, chart
  text, table, source and dates, so they stay when the frame does not load. The
  block must follow the latest approved release, because the embed does. Each
  size has a set height for phones and for wider screens
  (`packages/content-core/src/data-figure.css`), so the page does not move.
- **Placing an embed.** The `embeds` action of `cmsPlugins` gives staff the
  embeds of every enabled plugin, each with its dataset or the reason it cannot
  be placed. A plugin's page lists them under **Charts for pages** with a
  preview and **Place on a page**. The page address carries the choice as
  `figure=<dataset id>.<plugin id>.<embed id>`
  (`parseFigureChoice` in `admin/src/lib/routes.ts`). Every data figure whose
  dataset has an embed, in a page or a story, has a **Chart** choice.
- **Staff preview.** The admin reads the embed's page from the plugin file
  route, fills it with `fillPluginEmbed` as the public address does, and shows
  it in a frame with no scripts, forms or windows
  (`admin/src/lib/plugin-embed-page.ts`). It works before the data is public.
  Its policy allows only files in the page's own folder. The frame keeps the
  admin origin so Boardwalk can measure the content: when the chart is higher
  than its box on a phone or a computer, the preview says so and offers the
  next size. The private preview site shows a short note in place of the chart.
- **Content security policy.** `frame-src` lists the site itself in both
  definitions, `packages/content-core/src/public-security-headers.ts` and
  `site/public/_headers`. The public policy is report-only today ([security
  headers policy](../security-headers-policy.md)).
- [Download API for approved dataset releases](dataset-downloads.md).
- No plugin script on njpbs.org, ever.

## Secrets

A plugin repository holds no secret in its files. A key the plugin's data
workflow needs lives in that repository's GitHub Actions secrets and is used
only there. Boardwalk needs no plugin secret: nudges and intake use OIDC. The
host build job runs plugin code with no secrets. A secret that must live on the
host goes in Google Secret Manager under the name the manifest declares, as the
AP key does (`election-source-http.js:116`). Adding a secret name is an access
increase.

## Off switch and last good data

One field, `enabled`, on the install record. An install starts with it off, so
installing changes nothing live until an admin turns the plugin on. Any admin
sets it from the plugin page. An agent sets it through the same endpoint with an agent account that
holds the admin level (inferred: the repository does not record which agent
account holds it, and the automation account test uses the editor level). When off, plugin code stops at
once:

- Screens do not load. Nudges and sweeps are refused. Intake records new
  versions but activates none.
- Public data stays: dataset releases are not touched, and core sections keep
  drawing them.
- Every embed address serves a view that Boardwalk draws with no script and no
  plugin file: the last approved data and its date. A `dataset-release` uses
  the chart of the core figure renderer (`renderDatasetChart` in
  `packages/content-core/src/data-figure-render.ts`). A `record` will use its
  `summary` block.
- Switching on does not replay missed feeds. The next valid feed publishes.

### Return to the previous version

An admin (`settings.manage`) selects **Return to the previous version** in the Software card of a plugin's page. The
message names the version, any access that the return adds (the access difference of an intake check), and whether
charts on pages change to Boardwalk's own chart. The page then sends `rollback`, which moves the active pointer in one transaction. The version
that was active becomes the previous one, so the same button brings it back. Data connections and published data stay.
Readers see the change within a minute, as with the off switch. The plugin's own `status` names the previous version
(`previousVersion` in `functions/plugins.js`); the list does not.

### Remove a plugin

An admin (`settings.manage`) removes a plugin from its detail view with **Remove plugin**, after a
confirmation dialog. The server action `remove` takes `pluginId` and `baseVersion` and runs in one
transaction (`functions/plugins.js`, `remove`):

- The install record leaves `cmsPlugins`, so the plugin is off at once. Screens, nudges, the sweep and intake all
  find no install, and the id is free for a new install from any repository.
- Each of its connections, with every `configurations` row, moves under one removal record in
  `cmsPluginRemovals/<id>`. That record keeps the whole install record, the time and the admin. A new install of
  the same id reuses the connection paths, so the rows cannot stay at the live path.
- A new install of the id goes on from the removed install's `version`, so a page that was open before the removal
  gets a 409 and cannot change the new install.
- The install's build requests (`cmsPlugins/<id>/intakeRequests`) move to the same removal record, so a new install
  can start its own build at a commit the old repository also built.
- An archived connection keeps the pending feed's `pendingCommit` and `pendingDigest`, not its `pendingData`,
  because a pending feed can hold a whole dataset release. In the host test an archived connection is 1,207 bytes
  and a `configurations` row is 405 bytes. Paused connections from earlier versions stay, so the count has no
  fixed cap, but 1,000 connections with five rows each come to about 3.2 MB, below Firestore's 10 MiB limit for
  one commit.
- Version records (`cmsPluginVersions`), published dataset releases and audit entries stay where they are.
  Public data keeps drawing the last approved release, as it does when the plugin is off.
- The audit log records `plugin.remove` with the repository, the repository id and the removal record path.

A move to another repository is a removal followed by a new install from that repository. Staff then connect
its datasets again and approve the first feed of each.

## Audit log

Every action writes one entry with the existing helpers
(`functions/lib/audit.js:15`, `:41`, collection `admin_logs`, `audit.js:7`):
`plugin.install`, `plugin.version.build.request`, `plugin.version.build.stop`, `plugin.version.build` (actor `plugin-intake`, with the
workflow run id), `plugin.version.review`, `plugin.version.activate`,
`plugin.version.rollback`,
`plugin.enable`, `plugin.disable`, `plugin.remove`, `plugin.connection.approve`, `.decline`,
`.reviewFeeds`, `.pause`, `.resume`, `plugin.data.publish`, `plugin.request`, `plugin.request.dismiss`. An automatic action records
the actor `plugin:<id>` and the authorizing staff member, as election
connections record `authorizedBy` (`election-source-connections.js:137`).

**Recent activity** on a plugin's page reads the six newest of these entries that staff can use, in plain
words (`readPluginActivity` in `functions/plugins.js`): installs, on and off, approved and
declined feeds, changes to the feed review setting, published feeds, version updates and returns, and code review results. Reviews are logged on the version
they read, so the list also follows each version from the plugin's current repository. Version and review
rows start at the current install, because the same id can come back from another repository. Builds,
connects and pauses stay in the audit log only.

## Limits

Each limit names the failure it stops. All are fields on the install record.

- Feed size 200 KiB per dataset: the existing dataset bound (`datasets.ts:3`).
- 20 active connections per plugin: the election bound
  (`election-source-connections.js:130`); stops one plugin from filling the
  refresh queue.
- 12 nudges per hour per dataset: stops a looping workflow from causing a
  publication on each run.
- Archive 5 MB: keeps intake inside one workflow job and one upload.

## Where each piece attaches

Needs one site release (code):

- Manifest and feed validators: new `packages/content-core/src/plugins.ts`,
  compiled for Functions through `scripts/functions-contract-sources.json:16-17`,
  as datasets and election sources are.
- Function exports `cmsPlugins` (staff actions), `cmsPluginNudge` and a
  scheduled sweep, beside `functions/index.js:43-46`; gateway rows in
  `cms-api/src/config.ts:38` beside `cmsDatasets` (`config.ts:85`). Each new
  export, workflow and Worker config goes in `config/release-surfaces.json`
  ([surface registry](../release/surface-registry.md)).
- Firestore collections `cmsPlugins`, `cmsPluginVersions`,
  `cmsPluginConnections`, `cmsPluginRequests`. Server-only, like content collections
  (`firestore.rules:730-732`). Unlisted collections are denied by default
  (`firestore.rules:1118-1120`).
- Connection state: extract the shared parts of
  `election-source-connections.js:105-186` (version check, approve, pause,
  resume, audit) into one module that elections and plugins both use. No
  second copy.
- Dataset writes: staff actions from screens go through `mutateDataset`
  (`functions/datasets.js:79`). Automatic releases go through
  `publishConnectedRelease`, which shares the approval write with it.
- Boardwalk: route `/plugins` and a splat `/plugins/*` in
  `admin/src/lib/routes.ts:22-52`, `admin/src/routes/buildRoutes.tsx`,
  `admin/public/_redirects` and `_headers`. Plugin screens become menu
  destinations resolved at run time next to `NAV_DESTINATIONS`
  (`admin/src/lib/nav-destinations.ts:109`).
- The host intake workflow, the review result action, a new Worker and storage
  bucket for plugin files, and DNS for the plugin origins.
- Public Worker: the embed route extends `workers/src/public-worker.ts:481`,
  plus the `frame-src` change.

Works without a release after that:

- Installing a plugin, activating or rolling back a version, the off switch.
- A new dataset in an approved plugin (one admin approval for the key, one
  staff approval for the data), and every later data update.
- New or changed staff screens and embeds in a new plugin version.
- Per-role screen audience and per-user menu choices.

## Build order

The work lands as stacked PRs. Each finish line is read from GitHub, CI or the
live site.

1. **Design.** This file and the author guide. No code.
2. **Contract.** `packages/content-core/src/plugins.ts` (manifest, feed
   envelope, access difference, nudge claims) and its Functions copy. Tests use
   the Data Hub manifest, the electricity feed from the author guide, and
   rejected cases (`visibility: staff`, extra fields, a `correction`).
3. **Shared connection core.** Extract from `election-source-connections.js`;
   elections use it. The existing election tests pass with no changed test
   file.
4. **Host data path.** `cmsPlugins` (`install`, `connect`, `approve`, `pause`,
   `resume`, `enable`, `disable`, `status`); `cmsPluginNudge` with OIDC checks;
   pull by commit; `publishConnectedRelease`; pending-commit storage with retry
   on refresh completion; the validation binding; recovery sweep; gateway rows;
   surface registry. `install` takes a full commit SHA: the server fetches
   `boardwalk-plugin.json` and each dataset's schema file at that commit from
   the pinned GitHub host, validates the manifest, refuses a schema with a
   remote `$ref`, and stores both files with their SHA-256 digests as the
   plugin's first version record. Feed validation uses the schema from the
   active version. Later builds also keep their exact commit. Proof: an emulator run in
   which a first feed is held, approved once, and a second feed publishes with
   no staff call and writes the revision, refresh job and audit entry
   together; a feed is refused for each of: wrong repository token, paused,
   plugin off, open staff draft, Data Hub rule failure, `correction`; two
   nudges that overlap a running refresh end in one publication of the newer
   feed, without the sweep; a pending feed survives a failed refresh and
   publishes after the retry; a schema pin changed between validation and
   commit publishes nothing. The nudge address and audience value go into the
   author guide in the same PR.
5. **Plugin page.** `/plugins`: list, review and install from a GitHub link,
   review available updates, turn on or off, connect a dataset, approve or
   pause feeds, and ask an admin. This is the first production slice. It is done when, after one
   release:
   - the approved electricity dataset from #668 exists in production;
   - the Data Hub page has a published data figure block bound to it with the
     latest approved policy, shown as a `latestApproved` use
     (`functions/lib/dataset-refresh.js:18`);
   - the plugin's sample feed passes the Data Hub electricity rules;
   - an admin installs the Data Hub plugin and a publisher approves the
     connection once;
   - the Data Hub repository then publishes a new electricity feed and no
     njpbs release runs;
   - the refresh receipt reads `success` (`datasets.js:219-222`), the new price
     is read back from `https://njpbs.org/data-hub/`, and nudge-to-public time
     is recorded against the 60-second target, twice.

   This closes the first "done when" line of #879.
6. **Host intake.** Intake workflow (build job without secrets, record job
   with the OIDC token), build record, digest storage, checks 1 to 4 and 6; server-issued review jobs
   and a `reviewResult` action that accepts a result only from the dedicated
   review identity, for an open job, with matching plugin, base, commit and
   digest, one time; a fleet watch that takes open jobs and runs the review;
   activation and rollback. This PR creates the review identity. Proof: an
   archive that differs from the host build is refused; a version with one more
   permission waits; a version does not activate with a build record alone,
   with a failing verdict, with a result for another digest or base, with a
   result sent twice, with a result for an expired job, or with a result from a
   staff account or another automation account. Finish: Data Hub 1.0.1
   activates with no admin action, and the audit log shows the build record and
   the review result. The fleet watch is a separate fleet task, not part of the
   njpbs repository. It builds the base version itself with `npm ci
   --ignore-scripts` and `npm run build:plugin` at `baseCommit` for the
   unpacked-archive diff: `reviewArchive` returns only the candidate archive,
   and the first base, the install commit, never had a host build.
7. **Sealed screens.** Plugin Worker, frame host component, message bridge,
   runtime menu destinations, menu preferences, and a staff read of held and
   failed versions (build problems, access increase and `waitReason` from
   `cmsPluginVersions`) on the plugin page, so an admin can find a version that
   waits before `activate`. Proof: bridge tests with a fake
   frame; handshake tests in a real browser (no port without the nonce; no port
   to a frame that navigated before `ready`; the port closes and calls fail
   after a navigation or reload that follows `ready`; a used nonce is refused);
   a race test in which a valid `ready` is sent just before the frame
   navigates, and the page that replaces it must receive no port and no data;
   and an exfiltration test in a real browser: a test screen tries a form post,
   `fetch`, an image request to another host, a popup, top navigation and
   self-navigation. All but self-navigation must fail. The test then confirms
   that the bridge returned no data outside the granted permissions. Finish: a
   staff member saves a Data Hub draft from the plugin screen in production.
8. **Embeds.** Embed route with the visibility check, data insertion, `record`
   datasets, `frame-src`, and the off-state view. Proof: embed output matches
   the current electricity embed for the same data; with the plugin off, the
   address returns the host view with no script and no plugin file. Finish: an
   embed on a live page serves from the plugin origin, and the #546 build time
   drops in CI.
9. **Remaining 17 figures.** One issue each under #879.

PRs 1 to 5 are the smallest slice that moves one figure through the plugin path
in production. Intake, screens and embeds are not needed for it. In that slice
the plugin supplies data only, so no plugin code runs anywhere.

## Options not taken

- Plugin code bundled into Boardwalk or loaded into its page (WordPress,
  Payload and Sanity bundles, module federation). Every plugin change would
  need a Boardwalk release, and plugin code could read the staff session.
  Grafana deprecated its in-page plugin sandbox in 2026.
- The plugin repository builds and reviews its own versions. The builder
  controls those checks, so they do not count for the host.
- Admin approval for every version. The builders are known people, so it adds
  a hurdle with little gain. Only an access increase waits for an admin, as in
  [Chrome's rule for extension updates](https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings).
  Most plugin damage elsewhere came from a taken-over publisher account that
  shipped an automatic update
  ([Wiz on VS Code extensions](https://www.wiz.io/blog/supply-chain-risk-in-vscode-extension-marketplaces),
  [the Cyberhaven Chrome extension](https://www.bleepingcomputer.com/news/security/cybersecurity-firms-chrome-extension-hijacked-to-steal-users-data/)),
  which the host-built archive and the host-issued review job address.
  Per-version approval remains a switch on each install record, off by default.
- Plugin scripts on njpbs.org. Readers and the public content security policy
  would trust every plugin.
- Per-staff installs. Public-site data cannot differ per person, and
  per-person Boardwalks make help and training harder.
- Staff-only datasets through the data branch. A public repository makes that
  branch readable.
- Remote rendering of plugin interface trees (Shopify UI extensions, Figma).
  Boardwalk would have to build and maintain the bridge and a full component
  set.

## Open decisions, with a recommended answer

- **D1. Plugin origin.** Decided for screens, Dec. 21, 2026: the CMS API host,
  under `/plugin-files/`, with the sandbox above. A name under `njpbs.org` would
  still share that domain's cookies, so it adds no protection. A separate
  registered domain does, and it must hold the plugin files before outside
  partners build plugins. Decided for embeds without scripts, Dec. 24, 2026:
  `/plugin-embeds/` on the public site, sealed as above. Scripted embeds wait
  for the separate domain.
- **D3. Old embeds: frozen bytes or frozen data.** #213 says dated embeds keep
  their original bytes. #879 asks how a reader fix reaches old embeds.
  Recommended: freeze the data revision and draw it with the active plugin
  version, so accessibility and security fixes reach every embed. Keep the
  digest of the first render in the log.
- **D4. Who approves a first data feed.** Recommended: any staff member with
  `datasets.approve` (publisher level and up, `rbac.ts:149-151`), the same as
  datasets today.

## Risks

- **A builder's GitHub account is taken over.** Most plugin damage in other
  systems came this way. Limits: host build and fleet review, sealed frames, no
  host secrets, access increases wait for an admin, one-click rollback, an off
  switch that stops plugin code.
- **Another page lands in a plugin frame.** Limits: the one-time nonce in the
  served plugin document, and the port closes on any navigation. A plugin that
  hands its own nonce away gains nothing beyond what its own code already
  holds. A `ready` queued just before a navigation gives the next page nothing,
  because the channel ended with the document that made it.
- **A screen sends out data it was given.** The seal cannot stop
  self-navigation. Limits: the bridge returns only the plugin's own approved
  data; the admin sees that statement at approval; a read increase waits.
- **Bad data that passes the schema.** A wrong but well-formed number goes live
  in seconds. Limits: per-dataset pause, the dataset correction path, an audit
  entry for each publication.
- **The shared connection extraction breaks elections.** Limit: that PR changes
  no test file and lands outside an election period.
- **The fleet review is late or down.** A new version waits; the old version
  stays active and data updates continue. The plugin page shows "waiting for
  review" with the time.
- **The host build runs builder code.** Limit: that job has no secrets and
  read-only repository rights.
- **Report-only policy is enforced before the embed origin is listed.** Limit:
  the embeds PR changes both definitions together.

## Guardrails that switch on later without a redesign

Each is an existing field or one more check:

- Per-version admin approval: `requireVersionApproval` on the install record.
- Per-update data approval for one dataset: set its connection mode from
  `approve-once` to manual.
- A threshold check on data (for example, hold a change over 30%): one more
  hold reason in the connection.
- A second approver for access increases.
- A builder allowlist stricter than "repository approved at install": check the
  tag author in the review job.
- A separate registered domain for plugin origins (D1).
- Spend and call limits per plugin: more fields beside the limits above.
- A private signed-in data channel for staff-only datasets: one more
  `visibility` value and one channel.
