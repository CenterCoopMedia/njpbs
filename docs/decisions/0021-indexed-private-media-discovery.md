# 0021. Indexed private media discovery

## Decision

Search private media through bounded, server-owned Firestore indexes. Each
record derives at most 512 search terms; terms past that budget fall back to an
overflow term that every search reads and filters on full text. Search uses the
same source authorization and lifecycle filter as browsing, and binary access
stays capability-gated.

## Why

Every term writes an entry in each composite index, and Firestore rejects a
write whose index entries are too large. The budget sits just under the largest
write proven to succeed. Sharing the browse checks means search cannot return
an asset that a direct read would refuse.

## Options considered

- An external search service. Not chosen: it would hold a second copy of
  private metadata outside the Firestore authorization path.
