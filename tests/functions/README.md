# Functions test groups

`npm run test:functions` runs preflight and both Functions test groups.
`npm run test:functions:unit` runs the files in `unit-files.json` without
the Firebase emulators. The list includes the Admin Functions client test
that this runner exercises in Node. Add a file to the list when its setup
and assertions use only local logic, injected dependencies or self-contained
fixtures.
Keep files that call the Firebase emulators out of the list.

`npm run test:functions:emulator` runs the remaining Functions test files
against the Auth and Firestore emulators. These files call handlers in
process, so the Functions emulator does not start and no background trigger
fires on their writes.

`npm run test:functions:served` starts the Functions emulator for the files in
`functions-emulator-files.json`. Files under `triggers` read a deployed
trigger's result and run first with triggers on. Files under `handlers` call
Functions over HTTP and run with background triggers off. Add a file here only
when it needs the Functions emulator.

Hosted CI runs the in-process files in eight shards, one file at a time per
shard. The unit job also runs the served group. The sealed Docker contract
runs in its own hosted job.
