# CMS saved preview pairs

These procedures install and replace the private saved preview pairs. Any
provider or SDK operation below requires its own named authorization.

## Saved preview pairs and editorial context

A private preview application is a distinct standby, not a replacement of OLD.
Choose executor/readiness flags before immutable version upload; provider UUID
comes from actual metadata. Candidate health can report installed runtime but
cannot process selected work or switch preview. Keep public URLs/routes off,
original accepted rows/journals untouched and source/capability/reader seals exact.

First preview bootstrap converts paused schema one to ready schema two at the
current OLD renderer, with NEW retained. It does not select NEW, change public
authority, resume public producers or install Admin. Existing accepted work
must drain under its original source/token first. Private preview provider,
installed consumers, compatible workflow and admission fence must actually
exist and pass, not merely have a source signature.

The private preview CLI is `node --import ./site/node_modules/tsx/dist/loader.mjs scripts/install-private-preview-pair.mjs`
followed by `plan`, `apply`, `qualify` or `receipt` and the reviewed packet path.
Apply installs original resources; qualify creates only a separately named fresh
health proof against those same resources; receipt reads originals. Provider
token is stdin, exact narrow preview SDK account fd 3, preview R2 fd 4 and edge
secret fd 5; development additionally uses Access ID/secret fds 6/7. Production
never reads those dev streams. Receipt needs only fd 3. Broad deploy account,
ADC and real-project emulator routing refuse.

Bind OLD/NEW offline with `node scripts/bind-private-preview-packets.mjs plan "$BINDING"`,
then after separately authorized installation/qualification and original receipt
readback use `node scripts/bind-private-preview-packets.mjs receipt "$BINDING" "$OLD_READBACK" "$NEW_READBACK"`.
The exact input packet bytes/multipart/resource/qualification identities must
agree; swapped roles or shared resources refuse. Binding retains original times
and grants no fresh provider/readiness/session authority. Legacy release
interruption can require a new qualification request/current-runtime digest,
but keeps original resource operation and completed effects without resending.

Recurring preview replacement requires closing recovery issuance, waiting
original expiries and queue/journal drain, then fresh candidate/provider/reader/
replay proof in the selection transaction. Current selected sessions continue
during drain. Closure inventories every installed identity, completed/uncertain
probe and historical session window, captures original maximum expiries and
fences older unscoped implementations; receipt freshness cannot renew a lease.
Use server snapshot time, never operator clock, for expiry.

`replace-cms-preview-pair.cjs` supports `plan`, `close`, `select`, `receipt` and
`fence-reader`, explicit project and JSON input. Plan closure first; close;
wait expiry/drain; install/qualify NEW; plan fresh selection; select; read original
receipt. A closed incarnation cannot return to selection. Explicit uncertain-
probe fencing uses exact original request digest and preserves closure-aware
current readers; it cannot claim a failed probe succeeded. Missing original
packet remains STOP.

The displacement transaction terminally fences the old serializer journal so
even a base-revision image cannot reserve after replacement. Retain that record
on idempotent clear. No saved input/artifact or provider resource is deleted by
selection. Provider retirement remains a separate operation.
