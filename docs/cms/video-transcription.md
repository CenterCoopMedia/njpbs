# Video transcription requests

`cmsRequestVideoTranscript` accepts `provider: "local"` without `newAttemptOf`
for an initial local-only request. The deployed transcription and local-processing
switches must both permit it. This request never falls back to a paid provider
and has no retry limit to consume. When the local worker is away, the
request stays queued and starts when the worker returns. If the worker stops
during the job, the request returns to the queue. The third stop marks it
**Needs attention**.

The provider policy forms part of the job's cache identity. Matching active work
under the same policy is reused; active work under a different policy is refused
before admission. A default request can reuse active local-only work when local
processing is enabled. It cannot create duplicate paid work when local processing
is disabled.

For another attempt, supply `provider: "local"` or `"amazon-transcribe"` with
the terminal previous request's ID as `newAttemptOf`. An optional `attemptKey`
must be a UUID v4. An explicit Amazon request requires a predecessor. Paid requests
have no daily request count: the daily audio minutes per person and per station
are the limit. Each paid job reserves its minutes in the transaction that starts
it, so one person can have several paid requests in progress. The scheduler
takes one step for one request each minute. The station can have 100 unfinished direct Amazon requests. While an
earlier Amazon request for the same video is unconfirmed, another one is refused,
because Amazon may still charge for the first.

Local retries have no daily or per-person limit. Only one local retry of the same
earlier transcript runs at a time. When a retry stops with the same error as the
attempt before it, its reply has `repeatedFailure: true`, and Boardwalk suggests
a paid service or a problem report. Matching active work under the same provider
policy or a ready local result is returned without new work.

`cmsRequestByokVideoTranscript` accepts `newAttemptOf` and `attemptKey` with its
ElevenLabs credential fields. A retry preserves the earlier request and its
history. A first request is also refused while other work on the video with the
same language and speaker settings is active.

A page that was open before a paid attempt finished can still name the older
request as `newAttemptOf`. If the latest attempt followed that same request, used
the same provider and key, and is ready, the server returns it and starts no new
paid work. A failed attempt can be repeated.

The ElevenLabs runner first recovers the existing normalized result. If it has
the validated provider ID from the original completed response, it can retrieve
that transcript with the original credential revision and verify it before
creating the normalized result. Recovery reuses the original request and usage
record. Access, media version and billing checks still apply.
