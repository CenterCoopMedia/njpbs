# WordPress archive interchange

Use the extractor with a WordPress eXtended RSS (WXR) 1.2 export. Give each
source site its own stable key and use the same key for subsequent exports.
Keep the export and interchange files in a private working directory.

```sh
python3 scripts/extract_wordpress_archive.py export.xml --source example-news
python3 scripts/extract_wordpress_archive.py export.xml --source example-news --output archive.ndjson
```

The first command prints counts by record kind and reason. The second prints
the same counts and creates a private file at the requested path. The tool
reads the input in 64 KiB chunks and keeps at most one channel record for
mapping. It reports records above 2 MiB or 4,096 XML elements as unmappable.
Malformed XML, a document type declaration, nesting beyond 64 levels, and XML
tokens above the size limit stop extraction. A failed run leaves the requested
path untouched. Use a new output path for each export.

WordPress writes control characters that editors pasted into posts as raw
bytes, and XML 1.0 forbids them. The extractor reads each such byte (other
than tab, line feed and carriage return) as a space. A repaired attachment URL
contains a space and is reported as `invalid-attachment-url`.

## Format version 2

The interchange is UTF-8 newline-delimited JSON. It has one header, one row for each
recognized WordPress author or item, and one summary row after the parser
reaches the end of the export.

| `kind` | Fields |
| --- | --- |
| `header` | `format` is `wordpress-archive`. `version` is `2`. `source` is the stable source key. |
| `story` | `postId`, `revision`, `postType`, `title`, `slug`, `permalink`, `sourceStatus`, `lifecycle`, `postDate`, `postDateUtc`, `authorLogin`, `taxonomy`, `parentPostId`, `featuredAttachmentId`, `html`, `excerpt`, `guid`, and `meta`. `postType` is `post`, `njt_video`, `special-report`, `podcast`, `special` or `in-the-seat`. `meta` holds the custom fields that the page shows, such as player IDs, the line under the headline, sidebars and author notes. |
| `attachment` | Same fields as a story without `postType`, with `attachmentUrl` in place of `featuredAttachmentId`. |
| `author` | `authorId`, `login`, `displayName`, and `revision`. A story's `authorLogin` can refer to an author row from the same source. |
| `guestAuthor` | `postId`, `login`, `displayName`, `linkedLogin`, `meta`, and `revision`, from a published Co-Authors Plus `guest-author` item. A story's `author` taxonomy term with slug `cap-<login>` names this byline. `linkedLogin` is the WordPress user login the profile is linked to, or `null`. `meta` holds the profile's position, biography, photo id and biography setting. |
| `unmappable` | `entity` is `item` or `author`. `ordinal` is the one-based position among all item and author rows. `reason` is a fixed code. |
| `summary` | `counts` by row kind for stories, attachments, authors, guest authors, and unmappable records. `reasons` counts unmappable records by reason code. |

- Use `(source, postId)` as the identity of an item or guest author and
  `(source, authorId)` as the identity of an author. WordPress IDs are decimal strings. Parent and
  featured attachment IDs refer to items from the same source and can be
  `null`. Related records can be absent from a partial export.
- `revision.modifiedAt` is WordPress's modification time in UTC, or `null`
  when absent. `revision.sha256` is the digest of the mapped record before
  adding `revision`. The extractor hashes compact UTF-8 JSON with keys sorted
  and no trailing newline. A changed
  field changes the digest even when modification times match. Compare source
  identities and revisions during staging. The file preserves repeated IDs for
  reconciliation.
- `postDate` preserves the WordPress local date and time without a guessed
  time zone. `postDateUtc` preserves the corresponding UTC value when present.
  Missing dates and WordPress zero dates use `null`.
- The WordPress source lifecycle stays in `sourceStatus`. Story statuses
  `publish`, `private`, `future`, `draft`, and `pending` all map to
  archive lifecycle `staged`. Attachment statuses `inherit`, `private`,
  and `publish` also map to `staged`. A source date or status carries no
  publication or scheduling instruction.
- `permalink` comes from the item's RSS `link`. `taxonomy` lists the
  export's per-item terms in order. Each entry contains `taxonomy`, `slug`,
  and `label`.
- The file retains the source body and excerpt for block conversion. Treat both
  as untrusted text and keep them out of rendered pages. Attachment URLs are
  references. The extractor performs zero network requests and zero CMS writes.
- The extractor reports unsupported post types and statuses, password-protected
  items, malformed field values, and oversized records. A guest author with more
  than one login, display name or linked account is `ambiguous-guest-author`.
  It omits account email fields, comments, and WordPress custom fields outside
  the `STORY_META` and `ATTACHMENT_META` lists.
- WordPress lists only the post authors of exported items as authors. A byline
  term can name a user who wrote no exported item; resolve such terms against
  the site's user list. Review unmappable rows
  against the source export before staging.

The extractor prepares input for the Boardwalk staging importer tracked in
[#357](https://github.com/CenterCoopMedia/njpbs/issues/357).
The [WordPress export reference](https://developer.wordpress.org/reference/functions/export_wp/)
documents the source fields.

## Category and tag map

`scripts/map-wordpress-archive-taxonomy.mjs` reads an interchange file and
writes a review file that maps each category and tag used by a story to its
Boardwalk label. `--njpbs-terms` takes a JSON file with `categories` and `tags`
objects that count each label on current NJ PBS posts.

```sh
node scripts/map-wordpress-archive-taxonomy.mjs archive.ndjson --njpbs-terms njpbs-terms.json --output taxonomy-map.json
```

- A Boardwalk label is the source label with entities decoded, control
  characters removed and spaces collapsed.
- Terms whose labels match without case, or differ only in curly or straight
  apostrophes, become one term. The most used spelling wins; the other rows
  have `action` `merge` and `mergeTarget`.
- The `uncategorized` category is dropped. Bylines (`author`) are mapped by
  the post importer, and WordPress post formats are layout flags, not topics.
  Other taxonomies are counted in `summary.unknownTaxonomies`.
- Public post filters compare categories and tags without case. A row whose
  label matches an NJ PBS term records that term in `njpbs` and keeps its own
  spelling. Whether those posts list with NJ PBS posts is a listing rule.
- `storyTermMapper` in `scripts/lib/wordpress-archive-taxonomy.mjs` gives
  the importer each story's Boardwalk categories and tags from the same map.
