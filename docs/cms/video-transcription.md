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

## Names with a wrong spelling

The free worker writes a name the way it sounds. When a worker claims a job, Boardwalk collects up to 200 names that
people already typed, and keeps them in `knownNames` of the job. `functions/lib/video-transcript-names.js` takes them in
this order:

1. The names in the title and the description of the video, and its tags with a capital letter.
2. The authors of the 10 newest published stories that share a tag with the video, and the names in their titles and
   summaries.
3. The names that staff typed in the transcript editor for this video, then for videos that share a tag with it, then
   the names that two or more videos have.

When the transcript is finished, Boardwalk also compares its words with the names of the whole site (see "Names from the
whole site"). Those names are not in `knownNames`.

When the transcript opens, a passage with a name that is close to a known one shows a button, for example "Change “Ada
Exampel” to “Ada Example”". The button puts the spelling in the text, and staff save it. The buttons go away when staff
mark the transcript as reviewed. In an automatic draft, Boardwalk puts in the names that it is sure of (see "Names that
go into the draft").

Some words are no wrong spelling, here and in the second run, however close their letters are: the people of a place
("New Yorkers", "cubanos"), another form of an ordinary word ("funding" and "Fund"), and a word without the capitals of
an acronym when the known name is one. One word of 4 letters or less gets a button only when it is an acronym or the
second run heard the name.

`correctsName` in the same file decides about each button. There is no button when:

- the new words are only a title or a date, or come from two different names. "Governor Marche" to "Gov. Marsh" stays.
- the old words cross the end of a sentence.
- the old words have no capital letter, or are fewer than the new ones, and sound different. "asia" to "Aja" stays.
- the old word is an ordinary word, and the transcript also has the new one without a capital letter, or both are forms of
  one word ("new" and "News"). "William" to "Williams" stays when a person has that last name.
- both are forms of the same first name, such as "Mike" and "Michael". Irregular forms such as "Bill" still get a button.

The rule works when a transcript opens, so a change of the rule also counts for the names that a second run stored
before. It needs no new run and no extra read or write of the database.

Only text that a person typed gives a name. `mediaTranscriptNames/list` holds the third group: one row for each video,
with the speaker names, the names that staff wrote into a passage, and the spellings that they replaced. Each save in
the editor replaces the row of its video. A spelling that staff replaced leaves the list for all videos, until a later
save writes it again. Browsers cannot read the list.

When the stories or the list cannot be read, the job keeps the names of the other sources, and Functions log `Known
names of one source were not read` with the `source`. When the video cannot be read, the job runs without names, and the
log line is `Known names were not read`.

### Names from the whole site

Many videos have no tags and no description, so the list above is short. `mediaTranscriptNames/site` holds, compressed,
the text of every published story and the title, description and tags of every video.
`functions/lib/video-transcript-site-names.js` keeps it and chooses from it:

- `onTranscriptNamesStoryWrite` and `onTranscriptDraftVideoWrite` replace the text of the one story or video that changed.
  A withdrawn story and a deleted video leave the list. A write that changes no text reads nothing, and any other write
  costs 3 reads and 1 write. When the list is missing, the next change makes it from a full read of the stories and
  videos. Delete the document to make it again.
- A finished transcript reads the list once and keeps its close names in `closeNames` of the job. The
  editor shows the same button for them, and the second run listens for them.
- A full name counts when each different word is close, starts with the same letter, and nobody wrote it on the site.
  "Jets" is no wrong "Mets" when a story has "Jets". A word that a story has without a capital letter is no name.
- A last name alone counts only when the full name, or a close form of it, is in the transcript or in the text of the
  video, and the word has more than 4 letters.

The list has room for about 1,400 stories and videos. Then the texts that nobody changed for the longest time leave it.
Until the first story or video changes after the first release, there is no list and there are no such buttons. When the
list cannot be read, the transcript is saved without them, and Functions log `Names of the site were not read`.

First release: deploy the Firestore index exemption of `mediaTranscriptNames` (`texts`), then deploy Functions.

### A second run for the names

The model hears a name better when it gets a list of names, but then it can lose whole sentences. So the transcript is
made without a list, and staff get it at once. When the transcript is saved, Boardwalk picks the passages with words
close to a known name, or with a name that the model was not sure of. When there are some,
`mediaTranscriptNameChecks/<transcript id>` asks for a second run (`functions/lib/video-transcript-name-check.js`):

1. A main worker that is free gets the job only when no transcription and no word alignment is open. When one opens, the
   worker loses the job at its next contact, 30 seconds later at most, and the job waits again.
2. The worker uses the sound that it kept from the transcript. The server prepares the audio again only when the worker
   does not have that file: another computer made the transcript, the file is gone, or the transcript is older.
3. The worker hears only these passages, each with 15 names at most, and sends the text back.
4. Boardwalk compares both texts. Where the second one has a known name in place of at most 4 words, and the rule above allows it, it keeps the pair in
   `heardNames` of the transcript, and the editor shows the same button as for a close spelling. The rest of the second
   text is not kept.

A wrong name can stay without a button: the model can be sure of a wrong name that is not close to a known one.
`mediaTranscriptNames/month-<year>-<month>` counts the finished second runs (`checked`) and the names that they found
(`heard`).

The first release needs the Firestore index of `mediaTranscriptNameChecks` (`active`, `createdAt`), then Functions, then
the workers. An older worker works with the new Functions and never gets this job. The new worker says `names` when it
asks for a job, and older Functions refuse that word, so never update a worker first, and put the older worker back before
older Functions. The same order holds for the kept sounds: the worker README says how a worker keeps and deletes them.

In the choice of the passages, a last name of 3 or 4 letters ("Pou") may differ in half of its letters. In exchange, the
word in the text must have the capital letter of a name inside a sentence, so "put" never becomes a name. The same holds
when the second run hears such a last name alone.

### Names that go into the draft

When the job for the second run of an automatic draft ends, also without a result, `onTranscriptNameCheckWrite` puts a
name from `closeNames` or `heardNames` into the text when one of these is true
(`functions/lib/video-transcript-sure-names.js`):

1. A person wrote the last name for this video: in its name, file name, description, credit or tags.
2. The other method gives the same last name for this video.

For a place or an organization ("Sample County") the whole name must be the same, because its last word proves nothing.
When two suggestions share a word of the text and give it different last names, neither goes in. All others stay buttons.

- A draft that a person edited, reviewed, approved, aligned or commented on never changes. The transaction that saves the
  text checks this again.
- Only the words of the name change. Times and speakers stay, and a passage in capitals gets the name in capitals.
- The corrected text is a new revision in `editedOutputs`. `correctedRevision` tells it from the edit of a person, so a new
  run can still replace the draft. `correctedNames` keeps the old words, and `outputs` keeps the text of the machine.
- The editor underlines the name and shows a button such as "Undo “Example”, was “Exampel”" for each old spelling in a
  passage. It changes no other passage. Staff save the old words like any other change, and the same suggestion does not
  come back.
- A corrected name is text of the machine. A person who saves the transcript does not teach it to
  `mediaTranscriptNames/list`.

A suggestion belongs to one passage, so other passages can keep the same wrong spelling. `repeatedNames` in the same file
puts the name there too, in the same step. It looks for the same letters as whole words, whatever their capitals:

- One corrected passage is enough for a mention with a capital letter inside a sentence.
- Two corrected passages are needed for the first word of a sentence and for a passage in capitals.
- A mention in lower case needs two, and one of them in lower case, because some wrong spellings are ordinary words.
- The spelling stays when any correction or suggestion of the draft gives it another last name, or when corrections
  give it, or a longer spelling with it, the names of two people, such as "Ada Example" and "Ben Example".
- The spelling stays when people wrote it as a name for the video or as a word of its file name, or when it is a last
  name in `knownNames`.
- A mention stays when the text of the video or `knownNames` has it together with the word beside it, because then it is a
  part of the name of somebody else. It also stays beside another name when the new name has more words than the old one.
- Two spellings of one name are two rules. A name that this rule put in is no sign for another one.

For the drafts from before this step, and for drafts that are corrected in part, `scripts/correct-transcript-names.mjs
--project <id>` prints counts, and `--apply` marks the drafts for the function. `draftsToRepeat` counts the corrected
drafts where the function has not yet looked for the same spelling in the other passages. The function writes the number
of these mentions as `mentions` into `mediaTranscriptNameChecks/<transcript id>`, and the command prints their sum. It
needs the new Functions first. No video is heard again.

### Does it get better

Each finished transcript of the free worker keeps `nameSpelling`: how many names of the title and the description it
has with the right spelling (`right`), with a close spelling (`close`), and not at all (`absent`).
`mediaTranscriptNames/month-<year>-<month>` adds them up. Compare `close / (right + close)` between months. Do not use
`absent`: nobody may have said the name. The numbers need no person, so they are a sign and not an error rate, and they
say nothing about names that the description does not have.

Staff correct the words of few transcripts, so a saved transcript is not a measure of errors. That needs clips that a
person checked.

First release: deploy the Firestore index of `cmsPosts` (`published.metadata.tags`, `publiclyVisible`,
`published.metadata.date`) and wait until it is ready, then deploy Functions.

## Search by meaning

The server encodes each passage of a video once, after the text of the video is in search
(`onVideoSearchShardWrite`). The numbers are in the private transcript storage beside the
text, and staff get them in the same answer, after the same checks. The browser encodes only
a passage without stored numbers, so a failure here never hides a video.

The server runs the same WebAssembly engine and the same model as the browser. After an
update of `@huggingface/transformers` or a change of `packages/browser-search/math.ts`, run
`node scripts/build-video-encoder-engine.mjs`. After a change of the model, also update the
three file hashes in `functions/lib/video-encoder.js`.

For the videos from before the first release, and after a change of the model, use a service
account of the project on standard input:

```bash
node scripts/queue-video-vectors.mjs --project <project>           # counts only
node scripts/queue-video-vectors.mjs --project <project> --apply   # marks the videos
```

A second run marks only the videos that still have no numbers. The first run takes the
Function some minutes. A transcript that staff change in that time waits in the same queue,
so run it at night.
