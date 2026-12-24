# CMS content operations contract

Send `POST /cmsContentOps` to the CMS gateway configured for your environment.
Use `Content-Type: application/json` and the Firebase ID token of the assigned
automation account, or of a staff account, as `Authorization: Bearer <id-token>`.
The gateway applies its access and request limits. Send at most 256 KiB of uncompressed JSON. The
CMS checks the account's grants against the
target record and action. A client may edit only existing records and must
hold the editing lease for apply and publish. The gateway obtains the lease
on behalf of the caller using the caller's identity.

## Discover the request version

The current request schema is `1`. An authenticated client can send
`{"schema":0}` to discover the supported schemas. The gateway rejects it
before loading a record, claiming a lease, or saving anything. It returns HTTP
400 with this body.

```json
{
  "error": "Send a schema 1 content operations request.",
  "code": "unsupported_content_ops_schema",
  "supportedSchemas": [1]
}
```

Select a schema your client implements from `supportedSchemas`. If the list has
no common version, stop and update the client. The same response applies when
a request object sends an unsupported or missing `schema`.

## Request schema 1

| Field | JSON type and rules |
| --- | --- |
| `schema` | Integer `1`. |
| `mode` | `"dry-run"`, `"apply"`, `"publish-dry-run"`, or `"publish"`. |
| `collection` | `"cmsPages"` or `"cmsPosts"`. |
| `id` | Saved record ID. One to 128 letters, digits, underscores or hyphens. |
| `baseVersion` | Positive safe integer from the record's current working `version`. |
| `requestReference` | Staff request or ticket reference. One to 200 printable ASCII characters with no surrounding whitespace. |
| `ops` | One to 100 operations for an edit. An empty array for either publish mode. |
| `expectDigest` | Lowercase, 64-character hexadecimal digest from the corresponding dry run. Required for `apply` and `publish`. Omit for both dry runs. |

For an edit, read the record with `cmsGetContent` and use its current working
version. Send `dry-run` with the planned operations and review its changes,
warnings and draft. To save, repeat that request with `mode: "apply"` and set
`expectDigest` to the returned digest. For publication, read the saved version
and send `publish-dry-run` with `ops: []`. Review the target version, then send
`publish` with the returned digest. Publish the exact saved version the staff
request authorizes. A publish dry run checks how the request resolves to that
saved version. The publish attempt performs the required lease, save, video
and publication checks.

| Target | `op` | Fields besides `op` |
| --- | --- | --- |
| Page or Post | `insert` | Required `type`. Optional `ref`, `data` object, and `destination`. |
| Page or Post | `move` | Block `id` and a `destination` object. |
| Page or Post | `remove` | Block `id`. |
| Page or Post | `split` | Row `id` and array of integer `columns` widths. |
| Page or Post | `setData` | Block `id`, `data` object, and optional `unset` array of up to 20 field names. |
| Page or Post | `setVisible` | Block `id` and boolean `visible`. |
| Post | `setCredits` | Ordered `credits` array of `{ "kind": "registered", "authorId": "…" }` or `{ "kind": "custom", "name": "…" }`. The operation replaces the byline. |
| Post with a live blog | `addLiveUpdate` | Optional `headline`, rich text `body` and boolean `keyUpdate`. The update goes first and takes the Post byline. |
| Post with a live blog | `editLiveUpdate` | Live update `id` and at least one of `headline`, `body` and `keyUpdate`. |
| Post with a live blog | `correctLiveUpdate` | Live update `id`, a nonblank `correction` note, and optional `headline`, `body` and `keyUpdate`. |

Block operations follow the same block palette, layout and field rules as
the Boardwalk Page or Post editor. A Post request can combine block
operations with `setCredits`; it saves the Post body and byline together.
Live update operations follow the Boardwalk live blog panel. A new update
takes the byline as set by any earlier `setCredits` in the same request, and
the CMS gives it its saved ID; use that ID to change it later. To change an
update that is already public, use `correctLiveUpdate`: publishing refuses a
changed public update without a new correction note. `correctLiveUpdate`
takes only a public update, and no operation changes a withdrawn update; add
a new update instead. Start a live blog, add
follow-ups, attach media, withdraw an update or publish live updates directly
in Boardwalk.
Use `split` for row widths. A `destination` may name `rowId` and
zero-based `column` together, and may include `beforeId`. The operations run
in array order. A later operation can use an earlier insert's `ref` to refer
to the new block. A `ref` starts with a lowercase letter and contains up to
40 lowercase letters, digits or hyphens. Fresh blocks get their saved IDs
from the CMS. Use Boardwalk for Home, the data hub, Pages with a named
composition, and editing outside the operations listed here. For an action
that your account lacks permission to perform, send the staff request to an
authorized editor.

## Create a saved Preview

The content operations endpoint does not create previews. To let staff review
a saved draft before publication, send the same request the Boardwalk Preview
action sends to the gateway's `POST /cmsPreview`, with the same token:

```json
{ "collection": "cmsPosts", "pageId": "<record id>", "persistent": false, "sourceVersion": 5 }
```

Use the `version` from the `apply` response as `sourceVersion`, so the preview
shows exactly the saved version. The reply (HTTP 202) carries a `queueId` and a
`status` of `pending` or `building`. Repeat requests for the same version reuse
the accepted job. Send `POST /cmsPreviewStatus` with `{ "queueId": "…" }` until
`status` is `ready`, `failed` or `expired`, and wait a few seconds between
checks. `cmsPreview` requests share a budget of 60 per account, and one comes
back each second; status checks use the read budget. A ready reply has a private
`previewUrl` that only signed-in staff can open. Give that link to the person who sent the staff request.

A preview needs no editing lease and changes no record. The CMS accepts it only
from preview staff: the automation account's staff profile email must match its
verified sign-in email. HTTP 409 means that version can no longer be
previewed: read the current record, review its changes again and request a
preview of its current saved version. HTTP 503 with
`preview-renderer-updating` means the renderer is updating; try the same
request again later. See
[Addressed saved previews](cloud-preview-renderer.md#addressed-saved-previews).

## Records that stay in Boardwalk

Schema 1 refuses Home, the data hub and every Page with a named composition
(`homeCompositionVersion`, `serviceCompositionVersion` or
`dataHubCompositionVersion`) in every mode, publish included, with HTTP 409.
Each of these layouts has rules that the shared block reducer does not hold:

- Home's layout version, shelves and their block defaults depend on Boardwalk
  settings that load in the browser, not in the gateway. A gateway save could
  not apply the same defaults or the same version checks.
- The data hub carries figure and reporting drafts that its own editor checks
  together with the page blocks.
- A composed service Page orders its sections by the service composition
  rules (on the giving pages, the donation actions lead), which the block
  reducer does not apply.

A future schema can add one of these only with its own reducer and a
contract test against that editor. Until then, send the staff request to an
editor who can make the change in Boardwalk.

## Editing locks

Apply and publish run only while the gateway holds the record's editing
lease for the calling account. The save refuses a change without that lease or
without the exact `baseVersion`, whether or not the account is marked as an
automation account. The gateway never takes over a lease:

- If a person, or another request from the same account, holds a live lease,
  the request stops with HTTP 423, `lockHeld: true` and the `holder`. Nothing
  is saved and no video is copied. Stop there. Tell the person who sent the
  staff request that the record is open in Boardwalk, and try again only
  after they confirm the editor has closed it or saved.
- During a publish, the gateway confirms the lease before each video copy
  and before the save. If that check fails, it answers HTTP 423 and runs
  nothing further. After the save commits the version as published, the
  gateway requests the public update without another lease check. An apply
  checks the lease when it claims it, before its one save. Read the record
  before any retry; a completed save stays saved.
- A dry run and a publish dry run take no lease and change nothing, so they
  can run while a person edits. Their digest stays tied to the base version;
  a save by the editor makes the later apply fail with `versionConflict`.

Do not wait in a loop for a lease, and do not ask an editor to give up a
lease so that automation can overwrite their work.

## Responses and receipts

Successful responses have status 200 and include `success: true` and `mode`.

| Mode | Other fields |
| --- | --- |
| `dry-run` | `digest` string, `baseVersion` integer, `changes` array, `warnings` array, and the proposed `document` object when supplied by the CMS. |
| `apply` | `digest` string, saved `version` integer when supplied by the CMS, `changes` array, and `warnings` array. |
| `publish-dry-run` | `digest` string, `baseVersion` integer, and the saved `status` string or `null`. |
| `publish` | Saved `version` integer when supplied by the CMS, and `publication` object. `publication.queueId` and `publication.transport` are strings or `null`. The native receipt can also carry a `status` string, `dispatched` boolean, `message` string, and `affectedHomeSections` and `warnings` arrays. |

Each `changes` entry has a `path` string and a `change` value of `added`,
`removed`, `moved`, `widths`, `fields`, `visibility`, or `credits`. It may
include block `type` and an array of changed `fields`. A live update change
has a `/liveBlog/updates/<id>` path and type `live_update`. Treat the digest as
opaque. It binds the schema, target, base version, action and operations.

The audit row for a committed save records the actor and target along with
`automation.requestReference` and `automation.planDigest`. Use both fields to
correlate the reviewed plan with that audit row. Dry runs neither save nor
write a save audit row. A returned `publication.queueId` is a queue receipt.
Use the saved record's publication status to confirm that the version is live.

## Errors and recovery

Errors return an `error` message. Check the HTTP status and the fields below
before deciding whether to repeat any action.

| Status | Meaning and fields |
| --- | --- |
| 400 | Invalid request or unsupported operation. Unsupported schema replies include `code` and `supportedSchemas`. Correct the request or use Boardwalk for an unsupported operation. |
| 401 or 403 | Authentication or permission refusal. Verify the assigned identity and send the task to an authorized editor if the grant is missing. |
| 404 | The record is unavailable. Check its ID and whether you can read it. |
| 405 | The gateway requires a POST. |
| 409 | `versionConflict: true` means the record changed. Read the current version and review a fresh dry run. `digestMismatch: true` means the request differs from the reviewed plan. Review a fresh dry run and use its digest. Other 409 responses describe the applicable content or publication conflict. |
| 413 or 415 | Reduce a request that exceeds the size limit. Send uncompressed JSON with the required content type. |
| 423 | An editor lock prevented or interrupted the request. The response can include `lockHeld: true`, `holder` with `ownerName` and `ageSeconds`, or `lockRequired: true` when the CMS refuses the lock. Read the record and check with the editor before retrying. |
| 429 | A request or publication rate limit was reached. Honor `Retry-After` when supplied. `X-Rate-Limit-Scope` names the limit: `actor` for your account, `ip` for your office address. |
| 502 or 503 | A gateway, upstream or publication check failed. `publicationCommitted: true` means the CMS saved the record as published, but the public update was unconfirmed. It can include the saved `version`. Read back the record and its publication status before making another request. Do the same if the connection ended before a response arrived. |

The [gateway fixtures](../../cms-api/test/content-ops.test.ts) exercise schema
discovery, unavailable operations and the wire responses. The [CMS fixtures](../../tests/functions/content-ops-contract.test.ts)
check stale versions, plan digests, stored revisions and audit rows against
the editor's write path.
