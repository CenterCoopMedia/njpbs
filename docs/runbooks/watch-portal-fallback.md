# Watch portal fallback

`watch.njpbs.org` is the NJ PBS station video portal that PBS hosts. Its DNS
record is a DNS-only CNAME to PBS. If PBS stops serving the portal for NJ PBS,
a static copy can take over the hostname.

## What it is

- Cloudflare Worker `njpbs-watch-fallback`, in the account that holds the
  `njpbs.org` zone. It is assets-only: no script, no bindings, no route and no
  custom domain while idle. It answers only on its workers.dev preview URL.
- The copy was captured and deployed on Oct. 1, 2026, and has not changed
  since. It keeps the portal paths (`/video/<slug>/`, `/show/<slug>/`,
  `/livestream/`). Free videos play in the PBS player; Passport-only videos
  link to pbs.org. The idle copy sends `noindex`.
- Source, build and smoke script: the private repository
  `CenterCoopMedia/njpbs-watch-fallback`. Its README has the exact commands,
  account and zone identifiers.

The Worker gets no traffic while idle. That is expected; do not delete it as
unused.

## Switch to the copy

Only on Joe's decision. Follow "Switch-over" in the fallback repository's
README. In short:

1. Confirm that PBS no longer serves the portal for NJ PBS.
2. From a clean checkout of a reviewed commit, build without `noindex`
   (`LIVE=1 python3 build.py`), deploy, and run `scripts/smoke.sh` against the
   workers.dev URL. Stop if a check fails.
3. Read the live `watch` record and write down its target, TTL, proxy state
   and record ID. Rollback restores these values.
4. Delete the CNAME, then add `watch.njpbs.org` as a Custom Domain of
   `njpbs-watch-fallback`. Cloudflare creates the proxied record and the
   certificate.
5. Purge the cache for the hostname and run the README's checks, including
   `scripts/smoke.sh https://watch.njpbs.org`.

`video.njpbs.org` points to the same PBS target and is not part of the switch.

## Roll back

Remove the Custom Domain (this also removes the proxied record Cloudflare
created), create the CNAME again with the recorded values, and rebuild the copy
with `noindex`. The README's "Rollback" section has the calls and checks.
