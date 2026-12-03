# 0014. Media storage

## Decision

Media binaries live in Cloudflare R2 and their metadata in Firestore. Final
objects are content-addressed, written only if absent and cached as immutable.
Alternative text belongs to each placement; the asset's text is only a
suggestion. Writes need a capability. Each content record keeps one bounded
usage document per state (working, published, deployed). Destructive media
operations refuse to run when usage or publication state is uncertain, and
purge stays off without a valid deployment file.

## Why

Immutable objects make a published page's media stable and cacheable. Usage
lists stay on the content record instead of growing an asset document with
every reuse, so lifecycle checks need one query and each save has a constant
write count. The same image needs different alternative text in different
contexts.

## Options considered

- Mutable object keys. Not chosen: overwriting an object would change pages
  already published with it.
