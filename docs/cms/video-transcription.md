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
policy or a ready local result is returned without new work. A new attempt of a
doubtful local result that nobody has reviewed, edited or approved is the exception.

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

## Automatic drafts

The server makes a draft transcript for each library video that has no transcript
request. `functions/lib/video-transcript-drafts.js` explains the queue. In short:

- A video waits in `mediaTranscriptDraftQueue` when its viewing copy becomes ready.
  The newest video goes first.
- `atOnce` in `system/transcriptDrafts` is the number of drafts that are open
  together, running or in line. The default is 1. When a draft ends or staff take it
  over, the next one starts. A change of the record applies at once and needs no release.
- Staff go first. A worker takes a waiting staff request before a draft, and the
  server prepares the audio of staff requests first. When a staff request with its audio
  finds no free worker, one draft gives its worker back and waits again.
- The computer with rank 0 makes the drafts and takes the staff requests. The other
  computers belong to the work of their users. They take a staff request only when no
  rank 0 worker has been here for 5 minutes, when each one that is here has other work on
  its GPU, or when the request failed on each one. A word alignment follows the same rule. They never make a draft: when the rank 0 computer is away, the drafts wait for it.
- When staff replace the viewing copy, an unfinished draft of the old copy ends and
  the new copy gets a draft of its own.
- A draft uses the local worker only. A failed draft never goes to a paid provider.
- The worker detects English or Spanish. A video in another language gets no draft.
- Boardwalk shows a draft when it is ready. Before that, or after a failure, the
  video looks like one without a transcript, and staff can request one. A staff
  request for the local worker takes over the unfinished draft. A paid request ends it.
- Drafts give no email, no notice and no activity log line.

A finished local transcript keeps `lowConfidenceShare`, `missedSpeechSeconds` and
`loopedWords`.
Boardwalk marks it as doubtful when more than 15% of its words have a confidence
below 0.5, when 10 seconds of speech or more between two words have no words, or when
a phrase still comes again and again after a second try. The editor names that passage.
Check both limits after the first 100 drafts. A review by staff ends the mark.
Staff can make a doubtful transcript again for free while nobody has reviewed, edited
or approved it: New transcript in the transcript settings sends its ID as `newAttemptOf`.
The old one stays the default until the new one is ready, and stays in the history.

A result that mostly repeats one word is not stored. The attempt fails with
`repeated_words` and a worker tries again. The worker README gives the rule.

### Start and stop

Use a service account of the project on standard input:

```bash
node scripts/queue-transcript-drafts.mjs --project <project>               # counts only
node scripts/queue-transcript-drafts.mjs --project <project> --apply       # marks the older videos
node scripts/queue-transcript-drafts.mjs --project <project> --switch on   # or off
node scripts/queue-transcript-drafts.mjs --project <project> --at-once 2   # 1 to 5
```

The switch and a lower number stop new drafts. The open drafts finish. Set the number
to 2: one computer runs one GPU job at a time, and the extra draft waits with its audio
ready, so the worker is not idle between two drafts. The server prepares the audio of 5
open requests at a time, so a higher number than 5 has no use.

First release: deploy the Firestore index of `mediaSourceTranscriptJobs`
(`requestedBy`, `createdAt`) and wait until it is ready, then deploy Functions and
Boardwalk, then update each worker, and turn the switch on last. A worker with the
new version cannot finish a job with the older Functions. The new Functions refuse
an automatic draft from a worker with the older version.
