# Transcription worker

The worker polls the configured broker for bounded transcription work. Source input must match BOARDWALK_INPUT_HOST or the explicitly configured private object-storage origin. Tokens arrive on standard input. The relay reads its command and credential_command arrays from operator-owned JSON, fetches a credential in memory, and forwards it only to the owned child stdin. No host or credential-store entry is selected by this source. Use a process supervisor for restart and shutdown. The supplied user service is an installation example; configure its executable paths and relay file before use.

Run the adjacent focused tests before changing a template or worker. Deployment needs separate authorization and configured credentials.

## Several workers

Each GPU host runs one worker unless it passed the check below. `boardwalk-transcription-relay@.service` is a template: `boardwalk-transcription-relay@<name>` reads `<name>.json`, so one relay host can serve them all. Each worker needs its own token. Boardwalk finds the worker by its token in `system/videoTranscriptionWorkerAuth`, and gives each one its own lease slot and rank. The free worker with the lowest rank takes a job first. A failed or lost job goes to the next free worker, and a paid provider starts only when no free worker can take it. A worker counts as away after 5 minutes without contact.

Automatic drafts go only to workers with rank 0. Give that rank to the workers of one computer, and a higher rank to the workers of every other computer, so those stay free for staff.

### More than one worker on one host

Workers on one host share the program, the runtime and the models. Each one needs its own worker ID and token, its own relay configuration and its own `--work-dir`. The lock and the job folder are in the work directory, so two workers with one directory stop each other. Each job needs the free memory that "GPU memory" names.

Check the host first. Transcribe one public recording alone, then two and three copies at the same time, and compare the text and the time. Use one worker when the text differs or when the copies together take longer than one after the other. Other GPU work on the host counts as a copy too.

Measured on the AMD host on December 26, 2026, with a 60-second clip: one job took 13 seconds, and two at once took 19 seconds with the same text. Of three at once, none finished in 55 seconds. A single job beside a production draft gave no words, where the same clip alone gave 13. So that host runs at most two.

## Language and missing words

A job with `detectLanguage` is an automatic draft. The worker listens to at most the first two minutes of speech, writes the draft in English or Spanish, and returns the language as `spokenLanguage`. It fails the job with `language_unsupported` when it hears another language. Other jobs use the language that staff chose.

Each result has `missedSpeechSeconds`: the most seconds of speech between two words that follow each other. The speech comes from the silence filter. A recording without speech gives an empty transcript.

Deploy Functions before you update a worker, because older Functions refuse these fields.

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

- `Worker job completed: <job id> <transcription or alignment> after <n> s`
- `Worker job failed: <job id> <kind> <error code> at <stage> (<exception type>) after <n> s`. The stage `checking` means that the worker refused the job before the download.
- `Worker job completion unconfirmed: ...`: the broker did not answer the result, so the transcript may be saved.
- `Worker job lease ended: ...`: the broker took the job back, or the worker is stopping.

The lines never hold a URL, a file name, transcript text or an exception message. The job id is cut to its first 12 characters. After each deployment, wait for the first `Worker job completed` line before you call the deployment good.

Boardwalk counts the recordings that each worker failed since its last finished transcript, in `mediaTranscriptWorkerFailures/<worker id>`. A lease that ends without a result counts as a failure with the code `worker_stopped`. After 3 different recordings in a row, production opens one issue in the private staff reports repository, within the hour. A finished transcript ends the count, and a later run opens a new issue. Word alignment does not count.

The job's Firestore record says in `localInputStorage` which copy Boardwalk gave the worker at its last claim: `private-r2`, or `s3` when no usable private R2 copy existed.

## GPU memory

The worker needs one AMD GPU that shares memory with the CPU, or one NVIDIA GPU with 16 GB. A job needs 20 GiB of free shared memory, or 10 GiB of free NVIDIA memory and 10 GiB of free system memory. When other work leaves less, an idle worker reports that it is busy and Boardwalk gives the job to another worker. A worker that already holds a job keeps it, renews its lease, and waits. It logs `Worker waits for GPU memory` once. If another job takes the memory during a run, the worker logs `Worker ran out of GPU memory; starting the job again` and repeats the job. The wait does not use the job's time budget. The repeated runs do, so a job that never fits fails in the end.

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

The check runs transcription, speaker detection and word alignment on both speech fixtures. It also checks that startup refuses a changed model before it reads a credential. It never claims a job. The first run on a host is slower because the GPU code is compiled and cached.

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
