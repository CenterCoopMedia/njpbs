# Station subdomain redirects

Exact recovered Worker module for nine existing station subdomains. See
[source ownership, recovery proof and disabled deployment](../../docs/config/recovered-services.md).

Seven of the nine subdomains have a route to this Worker. `watch.njpbs.org` is the
PBS video portal and must not go through it. A Cloudflare redirect rule sends
`video.njpbs.org` to the same path on `watch.njpbs.org`.
