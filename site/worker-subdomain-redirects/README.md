# Station subdomain redirects

Worker for eight station subdomains, recovered from Cloudflare. See
[source ownership, recovery proof and disabled deployment](../../docs/config/recovered-services.md).

`video.njpbs.org` leads to the same path on `watch.njpbs.org`, the PBS video
portal. `watch.njpbs.org` itself has no route here: its DNS record must stay
DNS-only, or the portal and its sign-in can break.

Test: `node --test site/worker-subdomain-redirects/test.mjs`
