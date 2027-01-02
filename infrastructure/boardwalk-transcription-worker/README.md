# Transcription worker

The worker polls the configured broker for bounded transcription work. Source input must match BOARDWALK_INPUT_HOST or the explicitly configured private object-storage origin. Tokens arrive on standard input. The relay reads its command and credential_command arrays from operator-owned JSON, fetches a credential in memory, and forwards it only to the owned child stdin. No host or credential-store entry is selected by this source. Use a process supervisor for restart and shutdown. The supplied user service is an installation example; configure its executable paths and relay file before use.

Run the adjacent focused tests before changing a template or worker. Never run a test or the runtime check on a computer that has a live worker connected. Stop its relay first, or use another computer. Deployment needs separate authorization and configured credentials.

## Several workers

Each GPU host runs one worker. `boardwalk-transcription-relay@.service` is a template: `boardwalk-transcription-relay@<name>` reads `<name>.json`, so one relay host can serve them all. Each worker needs its own token. Boardwalk finds the worker by its token in `system/videoTranscriptionWorkerAuth`, and gives each one its own lease slot and rank. A failed or lost job goes to the next worker that may take it, and a paid provider starts only when none can. A worker counts as away after 5 minutes without contact.

Rank 0 is for the worker of the transcription computer. It takes every job: staff requests, word alignment and automatic drafts. A staff request stops a running draft, and more staff requests wait in line. Give a higher rank to the workers of computers that people use for their own work. Such a worker takes a job only when no rank 0 worker has been here for 5 minutes, or when the job failed on each one that is here, or when each one that is here reports that it is busy. Among them, the lowest rank goes first. It never makes a draft.

## One GPU job on each computer

Two GPU jobs at the same time can ruin each other's words without an error. On December 26, 2026, two test transcriptions ran on the AMD host beside a live draft. The draft was saved with one word repeated hundreds of times. A single job beside a draft gave no words, where the same clip alone gave 13. Two copies of one clip gave the same text on that day, so a good test does not prove that two jobs are safe.

Every GPU job on the computer holds the lock file `/run/lock/gpu.lock` while it uses the GPU. The worker holds it for each transcription, each word alignment and each name check. `check_runtime.py` holds it too. While another job has the lock, an idle worker reports that it is busy and takes no job. When the GPU is taken between the claim and the start, the worker gives the job back with the code `worker_busy` and logs `Worker job handed back`. That is not a failed attempt. Another computer can take a staff request, and an automatic draft waits. The process on the GPU keeps the lock until it ends, also when the worker dies first.

Start any other GPU job on the computer with the lock:

```bash
( flock 9 && <command> ) 9</run/lock/gpu.lock
```

This form works for every user. `flock <file> <command>` fails for the file of another user in this directory. The first worker start after a boot makes the file. Do not delete it: a job that holds the deleted file does not stop the next one. A container needs the file as a mount. A program in Windows cannot see the lock of its Linux guest, and a program that does not ask for the lock is not stopped.

Run one worker on each host. A second one needs its own worker ID, token, relay configuration and `--work-dir`, and only waits for the first.

What the sources say, read on December 26, 2026:

- The driver shares one GPU between processes. It can save a running compute wave and continue it later ([module parameters](https://docs.kernel.org/gpu/amdgpu/module-parameters.html): `sched_policy`, `cwsr_enable`). Both are on for the AMD host.
- Its GPU uses the memory of the computer. When the kernel moves or changes memory of a GPU process, the driver stops all GPU queues of that process and starts them again (`svm_range_evict` in [kfd_svm.c](https://github.com/torvalds/linux/blob/v7.0/drivers/gpu/drm/amd/amdkfd/kfd_svm.c), `amdgpu_hmm_invalidate_hsa` in [amdgpu_hmm.c](https://github.com/torvalds/linux/blob/v7.0/drivers/gpu/drm/amd/amdgpu/amdgpu_hmm.c)). The host's kernel log shows this restore work on that day, and no GPU fault or reset.
- AMD names one known fault of this GPU, a wrong size of the save area, and kernel 6.18.4 or later as the fix ([Strix Halo](https://rocm.docs.amd.com/en/latest/how-to/system-optimization/strixhalo.html)). The host has kernel 7.0 with that fix, so this is not the cause.
- No source says that two jobs can change each other's results, and none says that they cannot. The faulty step is not known. The lock removes the condition, not the fault.

## Repeated words

A transcript is a failed attempt when more than half of its words only repeat the word before them, and at least 30 words do. The worker fails the job with `repeated_words` before it looks for speakers. Boardwalk checks the same rule when a result arrives, so an older worker cannot store such a transcript either. It then ends the attempt, and the worker logs `Worker job lease ended`. The next free worker tries the job. When there is none, the same worker tries again. After 3 failed attempts, or when no worker can try, the job ends without a transcript, or goes to a paid service if the request allows one.

The numbers and their reasons are beside `REPEATED_WORD_SHARE` in `worker.py`. A recording where one word fills more than half of the speech, for example a long chant, gets no free transcript.

## Looped phrases

The model can say one phrase again and again and lose the speech at that place. The cause that faster-whisper names is `condition_on_previous_text`: each window of sound starts with the text of the window before it, and an error repeats. The worker sets it to false.

Measured on the AMD host on December 26, 2026, one job at a time, with public recordings: two newscasts of 27 minutes, a 5-minute and a 3-minute arts report, and 15 minutes each of two parades.

| Recording | Seconds, before and after | Words | Gaps over 2 s, in seconds | Words with no length |
| --- | --- | --- | --- | --- |
| Newscast 1 | 432, 199 | 4222, 4128 | 15.8, 12.5 | 111, 10 |
| Newscast 2 | 459, 233 | 4577, 4737 | 14.8, 6.3 | 119, 18 |
| Arts report 1 | 100, 31 | 671, 621 | 86.6, 75.4 | 75, 2 |
| Arts report 2 | 65, 23 | 465, 459 | 9.2, 9.3 | 16, 1 |
| Parade 1 | 65, 52 | 334, 352 | 734.1, 727.4 | 25, 16 |
| Parade 2 | 169, 83 | 1641, 1590 | 32.1, 34.5 | 60, 13 |

Words with no length are words that the model adds without sound for them, so fewer words is not lost speech. A third run added `repetition_penalty=1.1`. It had more gaps than the second run in five of the six recordings, and the same in the other, so the worker does not use it. None of these recordings had an invented loop with either setting. The one passage that the check found was a real "thank you, thank you" at a parade.

The worker then looks for a phrase of 1 to 12 words that comes at least 4 times in a row, with 12 words or more in all. It decodes that passage again alone, from the end of the word before it to the start of the word after it. When the passage still loops, or the second try hears no words, the text stays, because people do repeat themselves. Its words get the confidence 0, the result has their number in `loopedWords`, and Boardwalk marks the transcript as doubtful and the passage in the editor.

## Words and their pieces

The model splits a word at most signs inside it: "full-time" comes as " full" and "-time", and "$4,000" as " $4" and ",000". Only a piece with a space in front starts a new word. `join_pieces` makes whole words of them, after the search for loops and before the speakers. A joined word runs from the start of its first piece to the end of its last one, and has the lowest confidence of its pieces. The first piece of a segment always starts a new word, because a line of dialogue can open with a dash and no space.

`loopedWords` counts pieces, so it can be higher than the number of words with the confidence 0.

## Sound without speech

The model writes "Thank you." or "Thanks for watching!" for music and noise. It gives each segment a `no_speech_prob`: 0.75 to 0.91 in 11 of 11 invented segments of 34 clips, and at most 0.44 in the real ones of a first run. In a second try of a short part, 6.4 seconds of clear speech had 0.73. So `decode_words` leaves out a segment only when it has 0.7 or more, at most 5 words, and less than 1.5 seconds. The invented ones had 1 to 4 words in 0.2 to 0.7 seconds. The `avg_logprob` of the model does not tell them apart. A recording that has only such segments gets an empty transcript.

The model judges at most 30 seconds of sound at once. So the speech that the silence filter found up to 30 seconds before and after such a segment does not count in `missedSpeechSeconds`.

## Doubled words and words without time

The model can write the last word again, or only its ending: "facilities. facilities." or "tonight. night.". That was about 100 of 32,572 words. `without_echoes` drops such a word when it follows within 0.05 seconds, and its confidence is below 0.6 or it lasts 0.05 seconds or less. "husband. And" is real, so an ending counts only with a confidence of 0.1 or less. It must also come after the end of a sentence, or start a segment and last 0.05 seconds or less: "they knew new". A real repeat, such as "they, they", has its own time and a high confidence.

A word of 0.03 seconds or less has no real time. Three or more of them in a row are text that the model wrote over a short sound, and the words beside them can be wrong too. So `repair_timeless` decodes the segment around them again alone. It takes that text up to the place where 3 words in a row agree with the first run again, and the first run's own words from there, because the second try can lose words where its sound ends. A second try without words, with a loop or with such a group is not used. Without a place that agrees, it is used only when the segment has no words after the group. If it is not used, `without_timeless` drops only the words without time. One or two go only when they repeat the word beside them: "has cut [to cut] veteran services". In "Oh, [did] you?" the word is real and stays.

Both steps come after `join_pieces`, so they never drop a piece of a word. They keep the words of a loop that stays.

## Signs and capitals

The model can stop writing signs and capitals, and it stays in that style for 5 to 100 seconds. In 43 drafts, 12,184 words were in such stretches. `restore_signs` looks for stretches of 12 words or more. It decodes each one again, with an example sentence as `hotwords`. It takes a try when at least 80% of the words match and there is at least 1 sentence sign for each 40 words. If not, it tries the next sentence, and after the third one the stretch stays as it is. In this order, the three English sentences fixed 98% of 1,666 words in 31 stretches. The Spanish ones were not measured.

The model can also write a whole stretch in capitals. That was 555 words in 6 of 156 drafts. `restore_signs` treats 5 or more words in capitals in a row in the same way, and it takes no try that is in capitals itself.

Only signs and capitals come from the second try, for the words that match. An amount keeps its own signs, so "100 dollars" never becomes "$100 dollars". The words, their times and their confidence always come from the first run, because an example sentence can make the model lose words. This step comes after the search for loops and before the speakers, because `settle_borders` reads signs and capitals.

## Where the speaker changes

The model for speakers misses the border between two words by some 100 ms. The first or last words of a sentence then get the other speaker, or no speaker: "It is done. She" and "can do things". `settle_borders` moves such a change to the nearest end of a sentence or pause of 0.3 seconds, when at most 4 words lie between. The words go to the speaker of the rest of the sentence.

It moves a change only when the sentence clearly goes on there: no sign before the change, and no capital letter after it. So "Yes." and "Right." stay with their speaker, and so do names. These rules also apply:

- All words of a speaker move only to the end of a sentence, and only when the part of the sentence beside them is longer. "Thank" and "you." from two speakers stay as they are.
- After a pause, the first words of a speaker never move back over it, because they can be an answer.
- Words before a pause move over it only when the part of the sentence after it is longer.
- A change that moved to a pause stays there.

Then `join_sentences` looks at each whole sentence. The sentence goes to the speaker of more than half of its words, when at most 8 other words move and the sentence has at most 30 words. So a few words of another speaker in the middle of a sentence get the right speaker too. These rules apply:

- A change of speaker also ends the sentence, when a sign or a capital letter is there, or a pause of 0.3 seconds. A short answer such as "Yes." or "yeah" before "And then" keeps its speaker.
- Words without a speaker do not count for the half, and silence does not keep them apart from their sentence. When only one speaker is in the sentence, it can have any length. No word loses its speaker.

A short answer that the model writes in small letters inside the sentence of another person, with no pause, can still move ("so we went | right. I agree").

The function reads only the words with their times and their speakers, so it also runs on a saved transcript.

## The name of the station

The model writes "NJPBS" as one word. `assign_speakers` makes "NJ PBS" of it, as two words with half of the time each. An address such as njpbs.org stays. This comes after the speakers, so a change of speaker never comes inside the name.

## Overlapping speech

A passage has the mark `overlappingSpeech` when at least half of its words are where two voices speak together. Boardwalk aligns no words in such a passage, so a few words in a clean passage do not set the mark. The mark does not cut a passage. A cut at each change made 776 passages out of 616 in 9 drafts.

## Older drafts after an update of the worker

A better worker can make the automatic drafts again that nobody touched. First deploy Functions and update each worker, and note the time of the last update. Then run `scripts/queue-transcript-drafts.mjs --project <id> --again-before <time>` for the counts, and once more with `--apply`. `functions/lib/video-transcript-rerun.js` explains what happens to each draft. To stop, turn the draft queue off with `--switch off`. The drafts that wait stay in the queue.

The files of the old drafts stay in the private bucket, because Boardwalk may not delete them.

## Language and missing words

A job with `detectLanguage` is an automatic draft. The worker listens to at most the first two minutes of speech, writes the draft in English or Spanish, and returns the language as `spokenLanguage`. It fails the job with `language_unsupported` when it hears another language. Other jobs use the language that staff chose.

Each result has `missedSpeechSeconds`: the most seconds of speech between two words that follow each other. The speech comes from the silence filter. A recording without speech gives an empty transcript.

Deploy Functions before you update a worker, because older Functions refuse these fields, `loopedWords` and the error codes `repeated_words` and `worker_busy`.

## Relay link

The relay's `argv` connects straight to the GPU host over the tailnet, with no intermediate SSH hop. A hop makes transcription depend on a third host: if that host restarts, its connection dies without closing the worker's stdin, and the orphaned worker keeps the work-directory lock (#1463). Use this shape, with the operator's host alias and worker path:

```json
["ssh", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
 "<gpu-host>", "exec systemd-run --user --scope --quiet -p MemoryMax=12G -p MemorySwapMax=0 env BOARDWALK_INPUT_HOST=<storage-host> BOARDWALK_PRIVATE_R2_INPUT_HOST=<private-r2-host> BOARDWALK_PRIVATE_R2_INPUT_BUCKET=<private-r2-bucket> <python> <worker.py> --stop-on-stdin-close <model and work-dir arguments>"]
```

The relay is a user service that starts at boot and starts again 15 seconds after a lost connection, so the worker returns by itself after the GPU host restarts. The GPU host needs `loginctl enable-linger` for its user and opens no network port. `MemoryMax` limits system memory only; it does not count GPU memory, which the worker limits itself.

`ServerAliveInterval` ends only the SSH connection when the link stops answering; the relay then exits and its supervisor starts a new relay. A worker started with `--stop-on-stdin-close` that finds the lock held writes its request id to `worker.takeover` in the work directory and waits for the lock. The holder sees another worker's id, stops through its normal shutdown path and releases the lock. The newest request wins: a waiting worker whose id was replaced exits with `worker_takeover_superseded`. A worker without `--stop-on-stdin-close` refuses a held lock with `worker_lock_held`.

Set `BOARDWALK_INPUT_HOST` in the worker's environment, for example in the relay's `argv`. It is the host name of the storage that holds the input files, without `https://`. The worker refuses to start without it (`worker_input_host_unconfigured`), because it would then refuse every job whose file is in S3. Set `BOARDWALK_PRIVATE_R2_INPUT_HOST` and `BOARDWALK_PRIVATE_R2_INPUT_BUCKET` too. They name the private R2 storage of the environment that the worker serves, and neither has a default. Without a valid value for both, the worker refuses to start (`worker_private_r2_unconfigured`), because it would then refuse every job whose file is in private R2.

Startup failures print `Worker startup failed: <code>`, for example `worker_lock_held`, `alignment_model_unavailable` or `worker_broker_unconfigured`. Unexpected errors print `worker_startup_error <exception type>`. The worker never prints the exception message, because it can hold credential data.

## Job log

The worker prints one line for each job. The relay's service journal adds the time.

- `Worker job completed: <job id> <transcription, alignment or names> after <n> s`
- `Worker job failed: <job id> <kind> <error code> at <stage> (<exception type>) after <n> s`. The stage `checking` means that the worker refused the job before the download.
- `Worker job completion unconfirmed: ...`: the broker did not answer the result, so the transcript may be saved.
- `Worker job lease ended: ...`: the broker took the job back, the connection was broken until the lease was over, or the worker is stopping.

The lines never hold a URL, a file name, transcript text or an exception message. The job id is cut to its first 12 characters. After each deployment, wait for the first `Worker job completed` line before you call the deployment good.

Boardwalk counts the recordings that each worker failed since its last finished transcript, in `mediaTranscriptWorkerFailures/<worker id>`. A lease that ends without a result counts as a failure with the code `worker_stopped`. After 3 different recordings in a row, production opens one issue in the private staff reports repository, within the hour. A finished transcript ends the count, and a later run opens a new issue. Word alignment and name checks do not count.

The job's Firestore record says in `localInputStorage` which copy Boardwalk gave the worker at its last claim: `private-r2`, or `s3` when no usable private R2 copy existed.

## Name checks

A worker of rank 0 with nothing else to do can get a finished transcript again, with the kind `names`. It hears only the passages that Boardwalk chose, with up to 15 known names as `hotwords`, and sends their text. Boardwalk takes only names from it and shows them as suggestions. The transcript itself is always made without a list of names: with one, the model lost up to 70 words in a row in public test recordings. When a transcription or word alignment opens, Boardwalk ends the lease, and the worker logs `Worker job lease ended`. That is not a failure.

The worker says that it can do this with `names` in its question for a job. Boardwalk Functions from before that version refuse the question, so update Functions first, and put an older worker back before older Functions.

### The kept sound

The worker of rank 0 keeps the sound file of a finished transcript for the name check, so Boardwalk does not have to prepare the sound a second time. The file is `sounds/<transcript id>.m4a` in the work directory, and only the worker's user can read it.

- The worker moves the file there after the transcript is saved, and only when the answer of Boardwalk says `keepSound`. Boardwalk says that when it opened a name check for this transcript.
- Each question for a job names the kept files in `sounds`. For a name check with a kept file, Boardwalk prepares no sound and sends the checksum with the storage name `worker`. The worker compares the checksum before it uses the file. When it is not the same, the worker deletes the file and reports `names_input_failed`, and Boardwalk prepares the sound at the next question.
- The worker deletes the file when the check is complete. Each answer to a question also says for the first 3 files whether an open check still needs them. The worker deletes the others: the check ended, staff deleted or replaced the video, or staff reviewed the transcript. The files that are still needed go to the end of the list. The worker asks about files only between two jobs, so a file can stay until the job that runs is over.
- The folder holds 100 files and 1 GB at most. Then the oldest file goes, because the newest transcript gets its check first. A check without a file still works.
- When the worker starts, it deletes the `job-` folders that a killed worker left.

Update Functions first. New Functions work with an older worker, which keeps nothing. Before you put an older worker back, or stop using a computer, stop the worker and delete its `sounds` folder. Functions from before this version refuse a question with `sounds`, so put the older worker back before older Functions.

## Broken connections

A broken connection does not end a job. No answer, half an answer, and the answers 408, 429 and 5xx count as broken. The worker tries the same call again every 5 seconds until the lease is over, 2 minutes after the last heartbeat that arrived. The model keeps running. This holds for each call with a lease and for the download of the audio. When the lease is over, the worker stops the job without a report of a failure, and Boardwalk gives the job out again. Any other refusal, such as 409, ends the job at once. An idle worker that cannot ask for a job asks again after 30 seconds.

## GPU memory

The worker needs one AMD GPU that shares memory with the CPU, or one NVIDIA GPU with 16 GB. A job needs 20 GiB of free shared memory, or 10 GiB of free NVIDIA memory and 10 GiB of free system memory. When other work leaves less, an idle worker reports that it is busy and takes no job. A worker that already holds a job gives it back, as it does for the lock. If another job takes the memory during a run, the worker logs `Worker ran out of GPU memory; starting the job again` and repeats the job when it still fits, or gives it back. The repeated runs use the job's time budget, so a job that never fits fails in the end.

## A shared desktop

A person can use the same computer. Set `BOARDWALK_DESK_FILE` in the worker's environment to a JSON file that a program on that computer writes every 2 seconds:

```json
{ "sampled_at": 1798879778, "start": true, "step_aside": false }
```

`sampled_at` is the time in seconds since 1970. When `start` is not true, or the file is missing or more than 10 seconds old, the worker reports that it is busy and takes no job. When `step_aside` becomes true during a job, the worker ends its GPU process and gives the job back with `worker_busy`, so another worker can take it. Without the variable, the worker asks nobody.

## Install

`install.sh` builds a separate Python 3.12 environment from a list where every package has a version and a checksum. For AMD it uses `requirements.txt` and adds the AMD build of CTranslate2 from its GitHub release. For NVIDIA it uses `requirements-nvidia.txt`. PyTorch brings the ROCm or CUDA libraries. An AMD host needs only the kernel driver and a user in the `render` and `video` groups. An NVIDIA host needs only the driver, and can be the Linux guest of a Windows machine.

```bash
./install.sh <new directory> <amd|nvidia>
```

To change a package, edit `requirements.in` and compile the list again:

```bash
uv pip compile requirements.in --override overrides.txt --generate-hashes \
  --python-version 3.12 --python-platform x86_64-manylinux_2_28 \
  --index https://download.pytorch.org/whl/rocm7.2 --index-strategy unsafe-best-match \
  --emit-index-url -o requirements.txt
```

For NVIDIA, use `requirements-nvidia.in`, `overrides-nvidia.txt`, the index `https://download.pytorch.org/whl/cu126` and the output `requirements-nvidia.txt`. Keep the versions of both lists equal.

`pip check` names gradio as missing. That is expected: `overrides.txt` gives the reason.

The models come from Hugging Face at these revisions. The pyannote model needs an account that accepted its terms. Delete the `.cache` folder that the download adds to each model folder, because the worker's hash covers every file.

| Model | Revision |
| --- | --- |
| `Systran/faster-whisper-large-v3` | `edaa852ec7e145841d8ffdb056a99866b5f0a478` |
| `pyannote/speaker-diarization-community-1` | `3533c8cf8e369892e6b79ff1bf80f7b0286a54ee` |
| `Qwen/Qwen3-ForcedAligner-0.6B` | `c7cbfc2048c462b0d63a45797104fc9db3ad62b7` |

## Runtime check

The check runs transcription, speaker detection and word alignment on both speech fixtures. It also checks that startup refuses a changed model before it reads a credential. It never claims a job. Run it only while no live worker is connected to the computer. It also waits for the GPU lock. The first run on a host is slower because the GPU code is compiled and cached.

Set `RUNTIME_PYTHON` to `<directory>/venv/bin/python` and the other variables to the model folders, the Qwen revision and the SHA-256 that Boardwalk expects:

```bash
"$RUNTIME_PYTHON" -m unittest discover -s . -p 'test_*.py'
"$RUNTIME_PYTHON" check_runtime.py \
  --asr-model "$ASR_MODEL" \
  --diarization-model "$DIARIZATION_MODEL" \
  --alignment-model "$ALIGNMENT_MODEL" \
  --alignment-model-revision "$ALIGNMENT_MODEL_REVISION" \
  --alignment-cache-sha256 "$ALIGNMENT_CACHE_SHA256"
```

Before installing the worker, supply `CMS_PRODUCTION_API_ORIGIN`, `CMS_LOCAL_PUBLICATION_OWNER` and `CMS_GPU_WORKER_ID`, then run `node scripts/render-development-config.mjs --production --root <disposable-checkout>` with the source tools. `CMS_GPU_WORKER_ID` names the lease slot and the stored worker credential, not a computer. Keep its value when the worker moves to another host. Install only from that verified rendered checkout. The worker validates the resolved HTTPS broker at startup, before reading a token or making a request; an unrendered placeholder refuses. Focused tests use a synthetic broker.
