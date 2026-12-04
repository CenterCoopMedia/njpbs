# Contributor rules

- Read the package README and the code you will change.
- Keep changes within the requested scope. Preserve unrelated work.
- Use a branch and a pull request. Describe the resulting behavior and checks.
- Put the reason for a design in a note at the top of the module it governs, or
  in this file when it spans modules. History is in git and pull requests.
- Keep credentials, unpublished private data, and private cloud account or
  namespace identifiers out of source, fixtures, commits, and pull request text.
  Use environment settings and deterministic `example.org` identities.
- Repository identity comes from explicit configuration. Name and numeric ID
  literals belong only in test fixtures; never add a default authorization target.
- Keep validation, authorization, and data-retention controls in place.
- Keep staff identity separate from any public member identity. Staff and
  readers have different audiences and authorization rules, so a reader
  credential must never reach an editorial operation and private membership data
  must never enter published content. Staff identity code does not import member
  identity modules; `.github/scripts/identity-boundary-guard.mjs` checks the
  staff identity files.
- Dev rehearsal refresh (coordinator decision, Nov. 23, 2026, for Joe's goal
  that the release command passes twice on the dev CMS and dev site with real
  data): on njpbs-site-dev only, the rehearsal refresh may restore seed-written
  records that dev changed and remove seed-written records that production
  withdrew, limited to the paths, documents and receipt hashes bound in the
  dry-run plan stored in the same run record. It may also set the image
  credit on a page seed record the CMS deploy backfill made (source
  `site_seed`), limited to the ids and document hashes in the same plan.
  Other records the seed did not write stay refused. Production retention controls are unchanged.
- Remove test Posts and Pages through Boardwalk or the CMS API (unpublish, then
  Delete to Recycle bin), never by direct Firestore deletes. A direct delete
  skips the publication owners that every release checks.
- Run focused checks before you submit a change. List changed or removed tests
  and explain why they changed. Do not weaken assertions to make a check pass.
- Check keyboard access, visible focus, labels, contrast, and reduced motion for
  interface changes. Follow the accessibility requirements in `docs/requirements/`.
- Test new or changed Boardwalk elements with the layout-shift check. For new or changed public elements, measure CLS by hand at 1280 and 390 px on load and after the main click, with the same throttling and cache off, until the public check exists.
- Use sentence case and clear, factual text. Omit generated-by and AI attribution
  lines from commits and pull request bodies.
- Deployment requires separate authorization. A source change does not authorize
  a production write, a deployment, or a change to repository secrets.
