# 0006. Progressive enhancement and stable layout

## Decision

Public pages work without optional scripts. Decorative motion and heavy media
load only when the reader's connection and preferences allow it: Save-Data, a
2g connection, `prefers-reduced-data` and `prefers-reduced-motion` all turn
them off. Every image the build emits declares its width and height so the
browser can reserve its box.

## Why

Readers on slow or metered connections still get the full content. The
data-saver signal only ever removes enhancements, so readers without it see the
full page. An unsized image is the ordinary way layout shift regresses on a
content-driven site. The build check proves that a box is declared, not that its
size is right.

## Options considered

- A measured Core Web Vitals budget (Lighthouse or real-user monitoring) as a CI
  gate. Not in place: the image-size check guards the common regression without
  a measurement service.
