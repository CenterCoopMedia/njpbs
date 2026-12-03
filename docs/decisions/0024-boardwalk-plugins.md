# 0024. Boardwalk plugins

## Decision

A Boardwalk plugin is a feature that lives in its own GitHub repository and
connects to Boardwalk through one fixed host contract,
[docs/cms/plugins.md](../cms/plugins.md). Plugin authors follow the
[author guide](../plugins/author-guide.md). A plugin can supply three things:

- public datasets that Boardwalk checks and draws on njpbs.org with its own
  page sections;
- staff screens that Boardwalk shows in a sealed frame on a separate origin;
- embeds that Boardwalk serves in a sealed frame on a separate origin.

A plugin never runs a script on njpbs.org outside a sealed frame, never holds a
staff token, and never publishes, approves or switches itself on.

- **Builders** are known people: CCM and NJ PBS developers and approved plugin
  vendors. Plugins run sealed anyway, so partners can build later without a
  redesign.
- **Install.** An admin installs a plugin one time for all of Boardwalk and
  picks the lowest role level that sees its screens. Boardwalk has one plugin
  page. Each staff member can hide or reorder plugin screens in their own menu
  and can ask an admin for a plugin. No per-person install exists.
- **Versions.** An admin approves a plugin one time. A later version becomes
  active without an admin when all automatic checks pass: Boardwalk builds the
  archive itself from the plugin's tagged commit, an independent code review
  by a model from a different provider passes for a review job that Boardwalk
  issued, and the sample data passes Boardwalk's data checks. A version that
  asks for more access waits for an admin. Every version is recorded, and one
  click moves back to the previous one.
- **Data.** Staff approve each new dataset one time. After that, each feed that
  passes the checks publishes within seconds, with no person and no site
  release. Staff can pause any one dataset. This is the approve-once mode of
  election result connections.
- **Version 1 carries public data only.** Staff-only data waits for a private,
  signed-in channel.
- **Off switch.** Any admin, or an agent that acts on an alert, switches a
  plugin off in one step. Plugin code stops at once. Readers keep the last
  approved data with its date, drawn by Boardwalk without plugin code.
- **Audit.** Every install, version change, switch, approval and automatic
  publication writes one audit entry.

## Why

The goal is that a developer can add a Boardwalk feature from their own
repository, without write access to the njpbs repository and without a site
release, while NJ PBS keeps control of staff sign-ins, the public site and what
goes live. Friction stays low now, and later guardrails must fit without a
redesign.

- **Sealed frames, not shared code.** Code that runs in Boardwalk's own page can
  read the staff session. A frame with `sandbox="allow-scripts"` and nothing
  else has an opaque origin, no cookies and no storage, and acts only through
  Boardwalk's message calls, which Boardwalk performs with the staff member's
  own rights. A frame that also has `allow-same-origin` can remove its own
  sandbox
  ([MDN, iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)).
- **Boardwalk builds and the fleet reviews.** A check that the builder controls
  can report success without the work, and a build attestation proves which
  workflow ran, not that the bytes came from the reviewed source. Boardwalk
  builds from the exact commit, stores the archive under its digest, and
  accepts one review result for a job it issued that names the same commit and
  digest. Most plugin damage in other systems came from a taken-over publisher
  account that shipped an automatic update
  ([Wiz on VS Code extensions](https://www.wiz.io/blog/supply-chain-risk-in-vscode-extension-marketplaces),
  [the Cyberhaven Chrome extension](https://www.bleepingcomputer.com/news/security/cybersecurity-firms-chrome-extension-hijacked-to-steal-users-data/)).
- **Only an access increase waits for an admin.** The builders are known
  people, so an admin approval for every version adds a hurdle with little
  gain. More access is the change that needs a person, which is also
  [Chrome's rule for extension updates](https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings).
- **Approve-once data.** Staff already use this mode for election results. A
  wrong but well-formed number can go live, so each dataset has a pause, the
  dataset correction path and an audit entry for each publication.
- **Public data only in version 1.** Feeds travel on a Git branch that anyone
  can read when the repository is public. A browser also cannot stop a frame
  from navigating itself to another address, so a screen can send out any data
  that it receives. Screens therefore get only the approved revisions of the
  plugin's own datasets, never drafts or staff identity.
- **No plugin script on njpbs.org.** Readers trust the public site, and its
  content security policy stays narrow. Core sections draw plugin data, and
  interactive embeds run only in a sealed frame.
- **Last approved data stays when a plugin is off.** A reader never sees a blank
  figure, and a plugin that misbehaves stops without a release.
- **Later guardrails are fields, not redesigns.** Per-version admin approval,
  manual approval for each data update, a change threshold on data, a second
  approver, a stricter builder list and a separate registered domain each add
  one field or one check to records that exist from version 1.

## The six questions in #879

The Data Hub is the first plugin. Its epic asked six questions.

1. **Data boundary.** The plugin validates its feed in its own workflow.
   Boardwalk validates it again against the schema pinned in the active
   version, its own dataset rules and the Data Hub electricity rules. Approval
   happens in a Boardwalk dialog. A refused feed changes nothing public, and the
   last good release stays.
2. **Publication and rollback.** An approved feed becomes a dataset release, and
   the existing dataset refresh republishes the pages that use it, with no site
   release. To roll back data, staff pause the connection and approve a
   correction to the earlier release. To roll back code, an admin moves the
   version pointer back.
3. **Dated snapshots.** Each approved dataset revision is written one time and
   never changed. Those revisions are the snapshots, stored in Boardwalk. The
   checked-in snapshot files in the site build stop growing.
4. **Embeds.** Embeds render on the plugin origin, so they leave the site build.
   A dated embed address keeps its data revision. The recommended answer to how
   a reader fix reaches old embeds is to freeze the data and draw it with the
   active plugin version, so accessibility and security fixes reach every
   embed (open decision D3 in the host contract).
5. **Secrets.** A plugin repository holds no secret in its files. A key the
   plugin's data workflow needs lives in that repository's GitHub Actions
   secrets. Boardwalk holds none for the Data Hub: intake and data updates
   prove themselves with GitHub OIDC tokens.
6. **Politics guide.** It is staff-only reference data, and version 1 carries
   public data only. It needs the private, signed-in data channel first. The
   manifest already has the `visibility` field, so that channel adds one value
   and one path.

## Options considered

- **Plugin code bundled into Boardwalk or loaded into its page** (WordPress,
  Payload and Sanity bundles; module federation). Rejected: every plugin change
  needs a Boardwalk release, and plugin code can read the staff session. Grafana
  deprecated its in-page plugin sandbox in 2026.
- **The plugin repository builds and reviews its own versions.** Rejected: the
  builder controls those checks. They remain useful to the builder and do not
  count.
- **Admin approval for every version.** Rejected for now as a hurdle for known
  builders. It is a switch on each install record, off by default.
- **Plugin scripts on njpbs.org.** Rejected: readers and the public content
  security policy would trust every plugin.
- **Per-staff plugin installs.** Rejected: public-site data cannot differ per
  person, and per-person Boardwalks make help and training harder.
- **Staff-only datasets through the data branch.** Rejected: a public
  repository makes that branch readable.
- **Remote rendering of plugin interface trees** (Shopify UI extensions,
  Figma). Rejected for now: Boardwalk would have to build and maintain the
  bridge and a full component set.
