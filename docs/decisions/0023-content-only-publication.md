# 0023. Content-only publication

## Decision

Saving a draft never changes the public site; only an explicit publish freezes
a snapshot. Content admitted to build-free publication publishes without
rebuilding application code: the public Worker renders the frozen snapshot with
a compiled renderer. Content outside that admission publishes through the
serializer path, which can build the site.
Each publication is bound to its content, code commit and renderer identity.
Artifacts are immutable, replay is bounded, and recovery state is explicit.
Promotion is refused when verification is incomplete. Code releases still build
the site and the renderer.

A withdrawn output stops serving 60 seconds after its last verification. A
stale output, one whose source, context or renderer has changed, stops serving
24 hours after its last verification; a current output has no age limit. Recovery observations go to logs and health. After expiry,
alert only when the replacement fails, exhausts automatic recovery, or reaches
the 15-minute rebuild window without progress; minute checks continue while
replacement work runs.

## Why

Separating save from publish lets editors work on drafts safely. A full site
build for each publish tied every content change to an application build;
rendering the snapshot against a pinned renderer publishes without one and
keeps the code that readers run unchanged. Binding identities makes each
published page reproducible and verifiable.

## Options considered

- Rebuild and deploy the whole site for each publish. Replaced by this decision
  for admitted content; unadmitted content and some home-section changes still
  build.
