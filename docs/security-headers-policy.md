# Security headers and content security policy

The public policy is defined in `site/public/_headers` and
`packages/content-core/src/public-security-headers.ts`. The public Worker applies
the same headers to its Contact response branches. Static hosts must support
response headers for the `_headers` file to take effect.

The baseline uses `nosniff`, `strict-origin-when-cross-origin`, one year of HTTPS
transport security, `SAMEORIGIN`, and a restrictive Permissions Policy. Subdomain
transport enforcement requires separate verification that each subdomain uses
HTTPS. The content security policy starts in report-only mode.

## Permitted frames

The `frame-src` directive includes the site itself, for plugin embeds at
`/plugin-embeds/`, the published player origins, the two election-map origins, Google Forms, and chart, audio and document players:

- `datawrapper.dwcdn.net`: Datawrapper maps in Custom HTML.
- `interactives.apelections.org`: Direct AP election layout frames from Embed.
- `docs.google.com/forms/`: Google Forms frames from Embed. No other Google
  Docs address is allowed.
- `e.infogram.com`, `www.podbean.com`, `w.soundcloud.com` and
  `embed.documentcloud.org`: Charts, audio and documents from Embed
  (`packages/content-core/src/media-frame.ts`). Each frame is sandboxed. It keeps
  its own origin, because these players need their own storage. In Custom HTML
  they get no origin and stay blank, so the publish check refuses them there.
- `flo.uri.sh`: Flourish chart and story frames.
- `player.pbs.org`: PBS and livestream players.
- `www.youtube-nocookie.com` and `www.youtube.com`: YouTube players.
- `player.vimeo.com`: Vimeo players.
- `www.tiktok.com`, `www.instagram.com`, and `www.facebook.com`: Supported embeds.
- `challenges.cloudflare.com`: Turnstile.
- `notifications.wisepops.com` and `wisepops.net`: Newsletter frames.

Pages with native video, a supported player, or sandboxed HTML that can load an
external frame or script omit site analytics. Pages with an election,
Google Forms, chart, audio or document frame omit it too.

## Other directives

Flourish scripts and noscript thumbnails use `public.flourish.studio` through
`script-src` and `img-src`. Generated chart and story frames use `flo.uri.sh`
through `frame-src`. Custom HTML stays sandboxed; no wildcard Flourish domain
is allowed.

Keep script and connection hosts limited to the public page's required services.
Site scripts are files, which `'self'` allows. A script stays inline only when it
must run before the first paint, or when the publication check compares its exact
text (the consent loaders). Its hash is in the policy and must match the emitted
bytes. `site/tests/inline-script-policy.test.ts` checks the sources, and
`site/scripts/refused-inline-scripts.ts` reads the built pages, the Posts and the compiled
pages. The Data Hub page and the coverage map still have inline scripts without a hash.

Upload connections use the configured `PUBLIC_SHARE_UPLOAD_ORIGIN`; no private account
identifier belongs in the source policy.

Cloudflare refuses the upload when a line of `site/public/_headers` is longer than
2,000 characters. All hosts except the upload origin are therefore written without
`https://`. On an HTTPS page, such a host matches HTTPS addresses only, so the
meaning is the same. The line is almost full: a new hash or host needs space from
another entry. The policy has no `worker-src`: browsers then use `script-src`, and
a worker's script must come from the site itself in any case. `site/scripts/headers-limits-dist.test.ts` checks the built
file against Cloudflare's limits.

Images can use the approved media origins and data URIs. The current site needs
inline styles; remove that allowance only after the affected rendering paths
use another supported method. Build-only API hosts need no browser connection
allowance. Navigation links need no frame allowance.

Geolocation is permitted only for the PBS livestream frame through its explicit
iframe permission. On-demand frames retain encrypted-media permission without
geolocation. The document permission must permit delegation to that frame.

## Violation reports and the switch to enforcement

Pages that are not child-directed send violations to `https://report.njpbs.org/csp`
from an inline listener for the `securitypolicyviolation` event
([csp-violation-script.ts](../packages/content-core/src/csp-violation-script.ts)).
`Base.astro` emits it in `<head>`, only on pages that are not child-directed: the
same gate as the text size and the theme. The security headers therefore name no
`report-uri`, `report-to` or `Reporting-Endpoints`: a header would make browsers
report from child-directed pages too. Both policies allow the listener by hash,
so it keeps running after enforcement. It sends only from `njpbs.org` and
`www.njpbs.org`, never from previews or development, and at most 20 violations
per page view in a `sendBeacon` batch.
The report Worker
([csp-report.ts](../site/worker/csp-report.ts)) writes one Workers Logs line per
distinct violation in a request with the event `csp-violation`, the effective
directive, the blocked origin (or a keyword such as `inline`), the page host and
path, the disposition and a `count`. One request logs at most 20 such lines; the
rest are counted in one `csp-violation-overflow` line. It stores nothing and logs
no query, full URL or script sample.

Steps to enforce:

1. Deploy the report Worker and then the site, and confirm a test violation
   appears in Workers Logs for `njpbs-report`.
2. Let real traffic report. Exercise the player, schedule,
   forms and supported embeds in that window.
3. Group the `csp-violation` lines by directive and blocked origin. Add each host
   that a working feature needs to the policy. Remove the feature or its host
   instead when the feature is not needed.
4. Repeat until a week of traffic gives no new violation from site features
   (browser extensions report too; ignore their origins).
5. Rename `Content-Security-Policy-Report-Only` to `Content-Security-Policy` in
   both definitions in one change: `site/public/_headers` (static responses) and
   `SECURITY_HEADER_BASELINE` in `packages/content-core/src/public-security-headers.ts`
   (Worker-generated Pages and Posts). Update the parity expectations in
   `tests/public-worker.test.ts`. The listener keeps reporting after enforcement
   starts. Confirm the enforced header on a static
   page and on a generated Page and Post response.
