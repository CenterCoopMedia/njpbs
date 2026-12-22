# Transcription worker

The worker polls the configured broker for bounded transcription work. Source input must match BOARDWALK_INPUT_HOST or the explicitly configured private object-storage origin. Tokens arrive on standard input. The relay reads its command and credential_command arrays from operator-owned JSON, fetches a credential in memory, and forwards it only to the owned child stdin. No host or credential-store entry is selected by this source. Use a process supervisor for restart and shutdown. The supplied user service is an installation example; configure its executable paths and relay file before use.

Run the adjacent focused tests before changing a template or worker. Deployment needs separate authorization and configured credentials.

## Relay link

The relay's `argv` connects straight to the GPU host over the tailnet, with no intermediate SSH hop. A hop makes transcription depend on a third host: if that host restarts, its connection dies without closing the worker's stdin, and the orphaned worker keeps the work-directory lock (#1463). Use this shape, with the operator's host alias and worker path:

```json
["ssh", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
 "<gpu-host>", "<python> <worker.py> --token-stdin --stop-on-stdin-close <model and work-dir arguments>"]
```

`ServerAliveInterval` ends only the SSH connection when the link stops answering; the relay then exits and its supervisor starts a new relay. A worker started with `--stop-on-stdin-close` that finds the lock held writes its request id to `worker.takeover` in the work directory and waits for the lock. The holder sees another worker's id, stops through its normal shutdown path and releases the lock. The newest request wins: a waiting worker whose id was replaced exits with `worker_takeover_superseded`. A worker without `--stop-on-stdin-close` refuses a held lock with `worker_lock_held`.

Set `BOARDWALK_INPUT_HOST` in the worker's environment, for example in the relay's `argv`. It is the host name of the storage that holds the input files, without `https://`. The worker refuses to start without it (`worker_input_host_unconfigured`), because it would then refuse every job whose file is in S3. `BOARDWALK_PRIVATE_R2_INPUT_HOST` alone is not enough.

Startup failures print `Worker startup failed: <code>`, for example `worker_lock_held`, `alignment_model_unavailable` or `worker_broker_unconfigured`. Unexpected errors print `worker_startup_error <exception type>`. The worker never prints the exception message, because it can hold credential data.

## Job log

The worker prints one line for each job. The relay's service journal adds the time.

- `Worker job completed: <job id> <transcription or alignment> after <n> s`
- `Worker job failed: <job id> <kind> <error code> at <stage> (<exception type>) after <n> s`. The stage `checking` means that the worker refused the job before the download.
- `Worker job completion unconfirmed: ...`: the broker did not answer the result, so the transcript may be saved.
- `Worker job lease ended: ...`: the broker took the job back, or the worker is stopping.

The lines never hold a URL, a file name, transcript text or an exception message. The job id is cut to its first 12 characters. After each deployment, wait for the first `Worker job completed` line before you call the deployment good.

## GPU runtime qualification

Use an isolated Python environment and trusted, already downloaded model directories.
The worker loads Whisper and Qwen offline. The runtime check exercises actual
transcription, diarization and word alignment on both committed speech fixtures;
it also checks that startup rejects a changed cache before reading credentials.
It supplies no broker credential and never claims a job.

Torch 2.13 uses CUDA 13. CTranslate2 4.8.2 requires the separate CUDA 12 cuBLAS
package; the worker loads those libraries from its own Python environment.
TorchAudio 2.11 uses the [stable Torch ABI](https://docs.pytorch.org/audio/stable/installation.html)
and supports Torch 2.13. PyAV 18 retains the decoder API used by faster-whisper 1.2.1.

In a Bash session in this directory, set `RUNTIME_PYTHON` to the isolated Python
executable and supply the three trusted model paths, approved alignment revision
and the source cache's SHA-256 through the variables below. Keep the live worker
environment unchanged.

```bash
"$RUNTIME_PYTHON" -m pip install -r requirements.txt
"$RUNTIME_PYTHON" -m pip check
"$RUNTIME_PYTHON" -m unittest discover -s . -p 'test_*.py'
"$RUNTIME_PYTHON" check_runtime.py \
  --asr-model "$ASR_MODEL" \
  --diarization-model "$DIARIZATION_MODEL" \
  --alignment-model "$ALIGNMENT_MODEL" \
  --alignment-model-revision "$ALIGNMENT_MODEL_REVISION" \
  --alignment-cache-sha256 "$ALIGNMENT_CACHE_SHA256"
```

Before installing the worker, supply `CMS_PRODUCTION_API_ORIGIN`, `CMS_LOCAL_PUBLICATION_OWNER` and `CMS_GPU_WORKER_ID`, then run `node scripts/render-development-config.mjs --production --root <disposable-checkout>` with the source tools. Keep the GPU ID equal to the recorded worker authentication and Windows vault user; this preserves the existing credential lookup and shared lease slot. Install only from that verified rendered checkout. The worker validates the resolved HTTPS broker at startup, before reading a token or making a request; an unrendered placeholder refuses. Focused tests use a synthetic broker.
