# 0007. Content backend and staff API

## Decision

Content lives in Firestore behind Firebase Authentication. Browsers never read
or write content documents directly. Staff requests go through a Cloudflare
Worker that verifies the Firebase token, origin, App Check and rate limits, then
forwards with an edge secret. Cloud Functions refuse requests without that
secret and check the caller's capabilities and validate content before any read
or write. The public site reads only published content.

## Why

One server path owns authorization and validation, so no browser role needs a
second, coarser content path. Keeping capability checks in Functions puts them
next to the data they guard; the Worker stops unauthenticated and direct-origin
traffic before it reaches Functions.

## Options considered

- A hosted CMS product. Not chosen: the content model, approval rules and
  publication checks are specific to this site.
- Capability checks in the Worker. Not chosen: Functions already load the
  principal and its grants for each operation.
