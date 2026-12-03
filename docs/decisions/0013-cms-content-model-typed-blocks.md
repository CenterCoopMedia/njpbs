# 0013. Typed content blocks

## Decision

A page or post is one document holding an ordered array of typed blocks, each a
`{ id, type, section?, order, visible, data }` envelope. The server assigns
block ids, and they never change. One block catalog serves the editor, server
validation and the renderer. Rich text is stored as structured data. Every save
writes a version row with the full before and after state.

## Why

Version history and media-usage tracking key on block ids, never on array
position or a mutable field. Keeping all of a composite block's fields in
`data` gives one save, one reorder unit and one visibility toggle per block.
The Functions runtime keeps a copy of the validator because it cannot import
the shared package; a parity test pins the copy to the original.

## Options considered

- Free-form HTML or Markdown bodies. Not chosen: they cannot be validated per
  block or tracked by stable ids.
