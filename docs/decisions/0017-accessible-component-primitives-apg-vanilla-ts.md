# 0017. Accessible component primitives

## Decision

Build interactive public components from native HTML (for example `<dialog>`)
and the WAI-ARIA Authoring Practices patterns, in framework-free TypeScript.
Keyboard behavior, focus, naming and state follow the pattern and are checked
against the component accessibility criteria and an axe scan in CI.

## Why

The site ships server-rendered Astro pages with plain module scripts. Native
elements give keyboard and screen-reader behavior without a runtime, and a
documented pattern gives each component a testable contract.

## Options considered

- A UI framework component library. Not chosen: it adds a client runtime to
  every page for behavior the platform already provides.
