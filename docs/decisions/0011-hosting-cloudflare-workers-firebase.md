# 0011. Website and backend hosting

## Decision

Serve the public website from a Cloudflare Worker with static assets, and run
backend services on Firebase. Branch builds upload an immutable Worker version;
only the CMS activation operator changes production traffic. Cloudflare account
identifiers come from configuration.

## Why

The Worker runs before static assets, so encoded paths cannot bypass retained
post and withdrawal ownership. Separating version upload from traffic changes
means a build cannot change what readers see.

## Options considered

- Cloudflare Pages. Replaced by Workers with static assets, which lets code run
  ahead of every asset request.
- `wrangler deploy` from CI. Not used: it changes traffic on upload.
