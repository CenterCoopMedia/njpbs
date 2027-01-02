"""Single-job private transcription worker. Broker credential arrives on stdin."""
import argparse
from contextlib import contextmanager
from difflib import SequenceMatcher
import fcntl
import gc
import hashlib
import http.client
import json
import math
import multiprocessing
from multiprocessing.connection import Connection
from numbers import Real
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ENGINE = 'faster-whisper-large-v3-pyannote-community-1-v1'
ALIGNMENT_ADAPTER = 'qwen3-forced-aligner-adapter-v1'
ALIGNMENT_REPOSITORY = 'Qwen/Qwen3-ForcedAligner-0.6B'
ALIGNMENT_REVISION = 'c7cbfc2048c462b0d63a45797104fc9db3ad62b7'
BROKER = 'https://api.example.org/'
USER_AGENT = 'NJ-PBS-Boardwalk-Transcription-Worker/1.0'
INPUT_HOST = os.environ.get('BOARDWALK_INPUT_HOST', '')
PRIVATE_R2_INPUT_HOST = os.environ.get('BOARDWALK_PRIVATE_R2_INPUT_HOST', '')
PRIVATE_R2_INPUT_BUCKET = os.environ.get('BOARDWALK_PRIVATE_R2_INPUT_BUCKET', '')
MAX_BYTES = 2_000_000_000
MAX_RESULT = 16 * 1024 * 1024
MAX_COMPLETION_ERROR = 4096
MIN_WORD_DURATION_SECONDS = 0.01
MAX_WORD_SECONDS = 2
LANGUAGES = {'en': 'en-US', 'es': 'es-US'}
# Measured peak on a 37 minute recording: 7.8 GiB of GPU memory and 7 GB of system memory.
JOB_MEMORY_BYTES = 20 * 1024 ** 3
TORCH_MEMORY_BYTES = 12 * 1024 ** 3
# A separate GPU has its own memory, so the peak above counts once for each kind, with room to spare.
NVIDIA_MEMORY_BYTES = 10 * 1024 ** 3
SYSTEM_MEMORY_BYTES = 10 * 1024 ** 3
# Every GPU job on the computer holds an exclusive flock on this file while it uses the GPU: see the README. Two jobs at
# once on the AMD host ruined each other's words, without an error.
GPU_LOCK = Path('/run/lock/gpu.lock')
# On a computer that a person also uses, a program there says whether heavy work may run: see "A shared desktop" in the
# README. It writes this file every 2 seconds.
DESK_FILE = os.environ.get('BOARDWALK_DESK_FILE', '')
DESK_FILE_SECONDS = 10
# A transcript that repeats one word this much is a failed attempt. A draft that another GPU job ruined had 71% repeated
# words, and 22 good drafts had 0% to 0.2%. "Row, row, row your boat" and the refrain of Poe's "The Bells" have 28%.
# The count keeps a short chant or "No, no, no". Boardwalk checks the same rule in
# functions/lib/video-transcript-worker.js, and a test there keeps the numbers equal.
REPEATED_WORD_SHARE = 0.5
MIN_REPEATED_WORDS = 30
# The model can also say one phrase again and again, and lose what was said there. Of 18 drafts with more than 60 words, 7
# had a phrase of 3 to 8 words that came 4 to 11 times in a row, 12 to 55 words in all.
MAX_PHRASE_WORDS = 12
MIN_PHRASE_TIMES = 4
MIN_LOOPED_WORDS = 12
# The model writes "Thank you." for music and noise. It judges at most 30 seconds of sound at once. In 11 of 11 invented
# segments of 34 clips it was 75% to 91% sure that nobody speaks, and at most 44% in the real ones of a first run. In a
# second try of a short part it was 73% sure for 6.4 seconds of clear speech. The invented ones had 1 to 4 words in 0.2 to
# 0.7 seconds, so a longer segment stays. The avg_logprob of the model does not tell them apart: -0.32 and -0.30.
NO_SPEECH_PROBABILITY = 0.7
MAX_NO_SPEECH_WORDS = 5
MAX_NO_SPEECH_SECONDS = 1.5
WINDOW_SECONDS = 30
# The model can write the last word, or its ending, again: see without_echoes. A real repeat has its own time and is certain.
MAX_ECHO_GAP_SECONDS = 0.05
MAX_ECHO_SECONDS = 0.05
ECHO_CONFIDENCE = 0.6
ENDING_CONFIDENCE = 0.1
MIN_ECHO_ENDING = 3
# It can also write words that nobody says there, and gives them no time: see repair_timeless.
TIMELESS_SECONDS = 0.03
MIN_TIMELESS_WORDS = 3
AGREEING_WORDS = 3
MAX_AGREEMENT_SECONDS = 0.5
# The model can stop writing signs and capitals for up to 100 seconds: see restore_signs. An example sentence brings them
# back. In this order, the English ones fixed 98% of 1,666 words in 31 stretches.
MIN_PLAIN_SEGMENT_WORDS = 6
MIN_PLAIN_WORDS = 12
# It can also write everything in capitals. Fewer words can be real, as in "NJ PBS" and "FBI".
MIN_CAPITAL_WORDS = 5
MATCHED_WORD_SHARE = 0.8
MAX_WORDS_PER_SENTENCE = 40
SIGN_EXAMPLES = {
    'en': ("Tonight, the governor's office says the plan will move forward. Residents in Newark, however, are not so sure.",
           "Well, I think that's right. We worked on it for years, and, you know, people in New Jersey deserve better.",
           "Good evening. I'm in Trenton."),
    'es': ('Esta noche, la oficina del gobernador dice que el plan seguirá adelante. Los vecinos de Newark, sin embargo, no '
           'están tan seguros.',
           'Bueno, creo que es cierto. Trabajamos en eso durante años y, la verdad, la gente de Nueva Jersey merece algo mejor.',
           'Buenas noches. Estoy en Trenton.'),
}
# The model writes the name of the station as one word. An address such as njpbs.org stays.
STATION = re.compile(r'(?<![\w.@#/])njpbs(?!\w|\S*(?:@|\.\w))', re.IGNORECASE)
# A passage has the mark for overlapping speech when at least this share of its words overlap. Boardwalk aligns no words in
# a passage with the mark, so a few such words in a clean passage do not set it.
OVERLAPPING_WORD_SHARE = 0.5
# The place where one speaker stops and the next one starts: see settle_borders. The words of one sentence follow each other
# with almost no time between them. A second listener heard 87 changes in 9 clips. With a limit of 4 words, 69 are
# at the same word and 10 are missing. With 2 words it is 67 and 12, and with 5 words a real change goes away (69 and 11).
PAUSE_SECONDS = 0.3
MAX_MOVED_WORDS = 4
# A whole sentence goes to the speaker of most of its words: see join_sentences. In 141 drafts, 407 changes of speaker
# before a small letter became 286. The same listener marked the voices at 53 places with a change inside a sentence. Faults
# there went from 101 to 74. With at most 6 words of another speaker it is 74 with 307 changes, and with 10 it is 78. With
# sentences of 20 words it is 82. With 40 it is 73, but one more real change in the 9 clips goes away.
MAX_JOINED_WORDS = 8
MAX_SENTENCE_WORDS = 30
SENTENCE_END = re.compile(r'[.!?…]["\'’”)\]]*$')
# One letter with a point is an initial, but not after an apostrophe: "didn't." ends a sentence.
ABBREVIATION = re.compile(r'(?:^|[^\w\'’])(?:[^\W\d_]|Mr|Mrs|Ms|Dr|Dra|Sr|Sra|Jr|St|Gov|Lt|Sen|Rep|Prof|Rev|Gen|Sgt|Capt|vs)\.$')
COMPLETION_ERROR_CATEGORIES = {
    'Worker request is invalid': 'worker_request_invalid',
    'Transcript result is invalid': 'transcript_result_invalid',
    'Transcript word timing is invalid': 'transcript_word_timing_invalid',
}
NAMES_FAILURES = ('names_processing_failed', 'names_model_unavailable', 'names_input_failed', 'worker_busy')
# Boardwalk gives this time at each contact. It is LEASE_MS in functions/lib/video-transcript-worker.js, and a test there
# keeps the numbers equal.
LEASE_SECONDS = 120
# The sounds that wait for a name check. Their ids fit in the 8 KB of a Claim call: functions/lib/video-transcript-worker.js
# has the same number. 100 sounds of the usual 1.2 MB take 0.12 GB, and 9 of the largest measured one (110 MB) take 1 GB.
MAX_SOUNDS = 100
MAX_SOUND_BYTES = 1_000_000_000
RETRY_SECONDS = 5
STOP = threading.Event()
TAKEOVER_REQUEST = 'worker.takeover'
STARTUP_CODE = re.compile(r'[a-z][a-z0-9_]{0,63}')


class LeaseLost(Exception):
    pass


class ConnectionBroken(RuntimeError):
    """No answer, or an answer that says to come back later. Nobody knows whether the request arrived."""


class CompletionRejected(ValueError):
    pass


class JobTimedOut(ValueError):
    pass


def resume_attempt(job, previous=None):
    identity = (job.get("kind", "transcription"), job["id"], job["leaseToken"])
    if previous is not None and previous[0] == identity:
        return previous
    budget = min(14400, max(300, job.get("durationSeconds", 0) * 8 + 180))
    return identity, time.monotonic() + budget, {}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        raise ValueError('redirect_refused')


@contextmanager
def network():
    """Give one name to each way in which a connection breaks. Put no file access in here: it raises OSError too."""
    try:
        yield
    except urllib.error.HTTPError as error:
        if error.code in (408, 429) or error.code >= 500:
            raise ConnectionBroken('connection_broken') from None
        raise
    except (OSError, http.client.HTTPException):
        raise ConnectionBroken('connection_broken') from None


def validate_job(job):
    if job.get('engineRevision') != ENGINE or job.get('languageCode') not in ('en-US', 'es-US'):
        raise ValueError('local_model_unavailable')
    duration = job.get('durationSeconds')
    if not isinstance(duration, (int, float)) or not math.isfinite(duration) or not 0 < duration <= 7200:
        raise ValueError('local_input_failed')
    if type(job.get('maxSpeakers')) is not int or not 2 <= job['maxSpeakers'] <= 10:
        raise ValueError('local_input_failed')
    item = job.get('input', {})
    if job.get('kind') == 'names' and item.get('storage') == 'worker':
        # This worker still has the sound: see Sounds.
        if not re.fullmatch(r'[a-f0-9]{64}', item.get('sha256', '')) or type(item.get('sizeBytes')) is not int:
            raise ValueError('local_input_failed')
        return job
    url = urllib.parse.urlsplit(item.get('url', ''))
    query = urllib.parse.parse_qs(url.query)
    audio_path = (f"/transcripts/inputs/audio/{item.get('preparationId')}/attempts/"
                  f"{item.get('invocationId')}/input.m4a")
    is_audio = (item.get('mimeType') == 'audio/x-m4a'
                and re.fullmatch(r'[a-f0-9]{64}', item.get('preparationId', ''))
                and re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}',
                                 item.get('invocationId', ''))
                and re.fullmatch(r'[a-f0-9]{64}', item.get('sha256', '')))
    legacy_path = item.get('mimeType') is None and url.path.startswith('/outputs/')
    s3_location = (item.get('storage') is None and url.hostname == INPUT_HOST
                   and ((is_audio and url.path == audio_path) or legacy_path)
                   and query.get('versionId') == [item.get('versionId')])
    r2_key = f"private-audio/{item.get('bindingId')}/{item.get('generation')}/input.m4a"
    r2_location = (item.get('storage') == 'private-r2' and is_audio
                   and re.fullmatch(r'[a-f0-9]{32}\.r2\.cloudflarestorage\.com', PRIVATE_R2_INPUT_HOST)
                   and re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', PRIVATE_R2_INPUT_BUCKET)
                   and url.hostname == PRIVATE_R2_INPUT_HOST
                   and isinstance(item.get('bindingId'), str)
                   and re.fullmatch(r'[a-f0-9]{64}', item['bindingId'])
                   and isinstance(item.get('generation'), str)
                   and re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}',
                                    item['generation'])
                   and item.get('objectKey') == r2_key
                   and url.path == f"/{PRIVATE_R2_INPUT_BUCKET}/{r2_key}"
                   and 'versionId' not in query
                   and query.get('X-Amz-Algorithm') == ['AWS4-HMAC-SHA256']
                   and len(query.get('X-Amz-Signature', [])) == 1
                   and re.fullmatch(r'[a-f0-9]{64}', query['X-Amz-Signature'][0])
                   and len(query.get('X-Amz-Expires', [])) == 1
                   and query['X-Amz-Expires'][0].isdigit()
                   and 0 < int(query['X-Amz-Expires'][0]) <= 300)
    if (url.scheme != 'https' or url.port not in (None, 443)
            or url.username or url.password or url.fragment or not (s3_location or r2_location)
            or not isinstance(item.get('versionId'), str) or not item['versionId']
            or type(item.get('sizeBytes')) is not int or not 0 < item['sizeBytes'] <= MAX_BYTES):
        raise ValueError('local_input_failed')
    return job


def validate_alignment_job(job, args):
    engine = job.get('engine', {})
    if (job.get('kind') != 'alignment' or engine.get('adapterRevision') != ALIGNMENT_ADAPTER or
            engine.get('modelRepository') != ALIGNMENT_REPOSITORY or
            engine.get('modelRevision') != ALIGNMENT_REVISION or
            engine.get('modelRepository') != args.alignment_model_repository or
            engine.get('modelRevision') != args.alignment_model_revision or
            engine.get('cacheSha256') != args.alignment_cache_sha256 or
            args.alignment_model is None or job.get('languageCode') not in ('en-US', 'es-US')):
        raise ValueError('alignment_model_unavailable')
    duration = job.get('durationSeconds')
    passages = job.get('passages')
    if (not isinstance(duration, (int, float)) or not math.isfinite(duration) or not 0 < duration <= 7200 or
            type(passages) is not list or not 1 <= len(passages) <= 100):
        raise ValueError('alignment_input_failed')
    previous = -1
    for passage in passages:
        if (type(passage) is not dict or set(passage) != {'index', 'text', 'startSeconds', 'endSeconds', 'overlappingSpeech'} or
                type(passage['index']) is not int or passage['index'] <= previous or
                type(passage['text']) is not str or not passage['text'].strip() or len(passage['text']) > 16000 or
                passage['overlappingSpeech'] is not False or
                not all(isinstance(passage[key], (int, float)) and math.isfinite(passage[key])
                        for key in ('startSeconds', 'endSeconds')) or
                passage['startSeconds'] < 0 or passage['endSeconds'] <= passage['startSeconds'] or
                passage['endSeconds'] > duration or passage['endSeconds'] - passage['startSeconds'] > 180):
            raise ValueError('alignment_input_failed')
        previous = passage['index']
    validate_job({**job, 'engineRevision': ENGINE, 'maxSpeakers': 2})
    return job


def validate_names_job(job):
    """The passages of a finished transcript where the model can have written a name wrong."""
    passages = job.get('passages')
    if type(passages) is not list or not 1 <= len(passages) <= 100:
        raise ValueError('names_input_failed')
    try:
        validate_job({**job, 'engineRevision': ENGINE, 'maxSpeakers': 2})
        for passage in passages:
            start, end, names = passage['startSeconds'], passage['endSeconds'], passage['names']
            if (type(passage['index']) is not int or not 0 <= start < end <= job['durationSeconds'] + 1 or
                    type(names) is not list or not 1 <= len(names) <= 15 or
                    not all(type(name) is str and 0 < len(name) <= 200 for name in names)):
                raise ValueError
    except (KeyError, TypeError, ValueError):
        raise ValueError('names_input_failed') from None
    return job


def directory_sha256(directory):
    """Hash file names and bytes so a configured offline cache is exact."""
    digest = hashlib.sha256()
    # Boardwalk's expected hash uses this order, without regard to case.
    files = sorted((path for path in Path(directory).rglob('*') if path.is_file()),
                   key=lambda path: path.relative_to(directory).as_posix().lower())
    if not files:
        raise ValueError('alignment_model_unavailable')
    for path in files:
        relative = path.relative_to(directory).as_posix().encode('utf-8')
        digest.update(len(relative).to_bytes(4, 'big'))
        digest.update(relative)
        with path.open('rb') as source:
            while block := source.read(1024 * 1024):
                digest.update(block)
    return digest.hexdigest()


def completion_rejection_diagnostic(error, request_bytes):
    """Retain fixed categories and counts only, never broker response content."""
    category = 'local_processing_failed'

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate_field')
            result[key] = value
        return result

    try:
        # One bounded read, including a sentinel byte to detect truncation.
        data = error.read(MAX_COMPLETION_ERROR + 1)
        if len(data) <= MAX_COMPLETION_ERROR:
            body = json.loads(data.decode('utf-8'), object_pairs_hook=unique_object)
            if type(body) is dict and set(body) == {'error'} and type(body['error']) is str:
                category = COMPLETION_ERROR_CATEGORIES.get(body['error'], category)
    except Exception:
        # Broken, malformed or unavailable diagnostics cannot change a known
        # rejection into an uncertain completion or escape with private data.
        pass
    finally:
        try:
            error.close()
        except Exception:
            pass
    return {'event': 'local_transcript_completion_rejected', 'category': category,
            'httpStatus': error.code, 'requestBytes': request_bytes}


def record_completion_rejection(error, request_bytes):
    diagnostic = completion_rejection_diagnostic(error, request_bytes)
    try:
        # The relay inherits stderr; the service journal supplies the timestamp.
        print(json.dumps(diagnostic, separators=(',', ':')), file=sys.stderr, flush=True)
    except Exception:
        # Logging failure must not interfere with the existing Fail/retry path.
        pass


def configured_broker_origin(value):
    parsed = urllib.parse.urlsplit(value)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or
            parsed.port is not None or parsed.path != '/' or parsed.query or parsed.fragment or
            parsed.hostname.endswith('.example.org') or value != 'https://' + parsed.hostname + '/'):
        raise ValueError('worker_broker_unconfigured')
    return value


def configured_input_host(value):
    # Without this host, every job whose file is in S3 would be refused. The private R2 host alone is not
    # enough: a worker with only that host stayed connected for 11 days and failed every job it took (#1747).
    if not re.fullmatch(r'[a-z0-9][a-z0-9.-]*\.[a-z]+', value):
        raise ValueError('worker_input_host_unconfigured')
    return value


def configured_private_r2(host, bucket):
    # Without both values, every job whose file is in private R2 would be refused.
    if (not re.fullmatch(r'[a-f0-9]{32}\.r2\.cloudflarestorage\.com', host) or
            not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', bucket)):
        raise ValueError('worker_private_r2_unconfigured')


class Broker:
    def __init__(self, token):
        self.origin = configured_broker_origin(BROKER)
        if not isinstance(token, str) or len(token) != 48 or not token.isascii() or not token.isalnum():
            raise ValueError('worker_credential_invalid')
        self.token = token
        self.http = urllib.request.build_opener(NoRedirect())

    def call(self, action, body):
        try:
            encoded = json.dumps(body, allow_nan=False, separators=(',', ':')).encode()
            if len(encoded) > MAX_RESULT:
                raise ValueError('local_processing_failed')
        except (ValueError, TypeError, OverflowError):
            # No HTTP request exists yet, so rejection cannot hide a commit.
            error_type = CompletionRejected if action == 'Complete' else ValueError
            raise error_type('local_processing_failed') from None
        request = urllib.request.Request(self.origin + 'videoTranscriptWorker' + action,
            data=encoded, headers={'Authorization': 'Bearer ' + self.token,
                'Content-Type': 'application/json', 'User-Agent': USER_AGENT})
        try:
            with network(), self.http.open(request, timeout=60 if action == 'Complete' else 20) as response:
                data = response.read(MAX_RESULT + 1)
        except urllib.error.HTTPError as error:
            if error.code in (401, 403, 409):
                raise LeaseLost() from None
            if action == 'Complete' and error.code in (400, 413):
                record_completion_rejection(error, len(encoded))
                raise CompletionRejected('local_processing_failed') from None
            raise RuntimeError('broker_unavailable') from None
        if len(data) > MAX_RESULT:
            raise ValueError('broker_response_too_large')
        try:
            return json.loads(data)
        except ValueError:
            # The connection ended inside the answer.
            raise ConnectionBroken('connection_broken') from None


class Lease:
    def __init__(self, broker, job, deadline=None):
        self.broker = broker
        self.identity = {'jobId': job['id'], 'leaseToken': job['leaseToken']}
        if job.get('kind') in ('alignment', 'names'):
            self.identity['kind'] = job['kind']
        self.stage = 'downloading'
        self.valid_until = time.monotonic() + LEASE_SECONDS
        # A hung model must not renew the lease forever.
        self.deadline = resume_attempt(job)[1] if deadline is None else deadline
        self.lost = threading.Event()
        self.done = threading.Event()
        self.thread = threading.Thread(target=self.heartbeat, daemon=True)

    def check(self):
        if STOP.is_set() or self.lost.is_set():
            raise LeaseLost()
        if time.monotonic() >= self.deadline:
            raise JobTimedOut("local_processing_failed")

    def keep_trying(self, operation):
        """Do the operation again after a broken connection, until the lease is over."""
        while True:
            try:
                return operation()
            except ConnectionBroken:
                over = time.monotonic() + RETRY_SECONDS >= self.valid_until
                if over or STOP.is_set() or self.lost.is_set() or self.done.wait(RETRY_SECONDS):
                    raise

    def call(self, action, **body):
        def send():
            sent = time.monotonic()
            response = self.broker.call(action, {**self.identity, **body})
            if action == 'Heartbeat':
                self.valid_until = sent + LEASE_SECONDS
            return response
        return self.keep_trying(send)

    def checkpoint(self, stage):
        self.check()
        self.stage = stage
        self.call('Heartbeat', stage=stage)

    def heartbeat(self):
        while not self.done.wait(30):
            try:
                self.check()
                self.call('Heartbeat', stage=self.stage)
            except JobTimedOut:
                # The main thread can still retire this owned attempt safely.
                return
            except Exception:
                self.lost.set()
                return

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.done.set()
        self.thread.join(timeout=21)


def download(job, destination, lease):
    lease.check()
    item = job['input']
    opener = urllib.request.build_opener(NoRedirect())
    count = 0
    digest = hashlib.sha256()
    with network():
        response = opener.open(item['url'], timeout=30)
    with response, open(destination, 'wb') as output:
        if item.get('storage') == 'private-r2':
            if (response.headers.get('x-amz-meta-binding') != item['bindingId']
                    or response.headers.get('x-amz-meta-generation') != item['generation']):
                raise ValueError('local_input_failed')
        elif response.headers.get('x-amz-version-id') != item['versionId']:
            raise ValueError('local_input_failed')
        while True:
            lease.check()
            with network():
                block = response.read(1024 * 1024)
            if not block:
                break
            count += len(block)
            digest.update(block)
            if count > item['sizeBytes']:
                raise ValueError('local_input_failed')
            output.write(block)
    if count < int(response.headers.get('content-length') or 0):
        raise ConnectionBroken('connection_broken')
    if count != item['sizeBytes'] or (item.get('sha256') and digest.hexdigest() != item['sha256']):
        raise ValueError('local_input_failed')


class Sounds:
    """The sound of each finished transcript that waits for its name check, so that nobody prepares it twice.

    A file stays only while Boardwalk says that a check needs it. No clock decides that: each Claim call names the files,
    and the answer says for the first ones whether they are still needed. Files that nobody asked about yet move up."""

    def __init__(self, work_dir):
        self.directory = Path(work_dir) / 'sounds'
        self.directory.mkdir(mode=0o700, exist_ok=True)
        # A worker that was killed during a job could not delete its copy.
        for left in Path(work_dir).glob('job-*'):
            shutil.rmtree(left, ignore_errors=True)
        self.ids = [path.stem for path in self.files()]
        self.limit()

    def files(self):
        """The oldest first."""
        return sorted(self.directory.glob('*.m4a'), key=lambda path: path.stat().st_mtime_ns)

    def path(self, job):
        if not re.fullmatch(r'[a-f0-9]{64}', job['id']):
            raise ValueError('names_input_failed')
        return self.directory / (job['id'] + '.m4a')

    def keep(self, job, source):
        """Take the sound of a finished transcript. The transcript is saved, so a problem here only costs the sound."""
        try:
            path = self.path(job)
            source.chmod(0o600)
            source.replace(path)
            self.ids = [path.stem, *(name for name in self.ids if name != path.stem)]
            self.limit()
        except (OSError, ValueError) as error:
            print(f'Worker did not keep a sound ({type(error).__name__})', flush=True)

    def limit(self):
        """Delete the oldest files over the limit: Boardwalk checks the newest transcript first.

        Also at the start: a worker can stop between a new file and this step, and Boardwalk refuses a longer list."""
        files = [(file, file.stat().st_size) for file in self.files()]
        while len(files) > MAX_SOUNDS or sum(size for _, size in files) > MAX_SOUND_BYTES:
            self.delete(files.pop(0)[0].stem)

    def take(self, job):
        """The sound for this name check, if it is the one that Boardwalk means."""
        path = self.path(job)
        try:
            with path.open('rb') as file:
                same = hashlib.file_digest(file, 'sha256').hexdigest() == job['input']['sha256']
        except OSError:
            same = False
        if not same:
            # The next Claim call does not name it, so Boardwalk prepares the sound again.
            self.delete(path.stem)
            raise ValueError('names_input_failed')
        return path

    def delete(self, name):
        (self.directory / (name + '.m4a')).unlink(missing_ok=True)
        self.ids = [other for other in self.ids if other != name]

    def settle(self, needed):
        """Follow the answer of Boardwalk: a map from the id of a sound to whether a check needs it."""
        for name in [name for name in self.ids if name in needed]:
            if needed[name]:
                self.ids.remove(name)
                self.ids.append(name)
            else:
                self.delete(name)


def overlapping_windows(turns):
    """Find intervals where the regular diarizer reports distinct voices together."""
    events = []
    for start, end, label in turns:
        events.extend([(start, 1, label), (end, -1, label)])
    active = {}
    windows = []
    previous = None
    for at, change, label in sorted(events):
        if previous is not None and at > previous and len(active) > 1:
            windows.append((previous, at))
        active[label] = active.get(label, 0) + change
        if active[label] <= 0:
            del active[label]
        previous = at
    return windows


def word_interval(word, duration_seconds):
    """Repair the model's centisecond zero-length words before delivery."""
    start, end = float(word['start']), float(word['end'])
    if not math.isfinite(start) or not math.isfinite(end):
        raise ValueError('local_processing_failed')
    if end == start and 0 <= start < duration_seconds:
        end = min(duration_seconds, start + MIN_WORD_DURATION_SECONDS)
    if end <= start:
        raise ValueError('local_processing_failed')
    return start, end


def heard_speakers(words, turns, max_speakers):
    """The speaker whose turn covers most of each word."""
    labels = {}
    speakers = []
    turn_index = 0
    for word in words:
        start, end = word['startSeconds'], word['endSeconds']
        while turn_index + 1 < len(turns) and turns[turn_index][1] < start:
            turn_index += 1
        last = turn_index
        while last + 1 < len(turns) and turns[last + 1][0] <= end:
            last += 1
        candidates = turns[max(0, turn_index - 1):min(len(turns), last + 2)]
        matched = [turn for turn in candidates if min(end, turn[1]) > max(start, turn[0])]
        speaker = 'unknown'
        if matched:
            turn = max(matched, key=lambda t: min(end, t[1]) - max(start, t[0]))
            label = turn[2]
            if label not in labels:
                if len(labels) >= max_speakers:
                    raise ValueError('local_processing_failed')
                labels[label] = 'spk_' + str(len(labels))
            speaker = labels[label]
        speakers.append(speaker)
    return speakers


def pause_between(previous, word):
    return word['startSeconds'] - previous['endSeconds'] >= PAUSE_SECONDS


def first_letter(word):
    return next((letter for letter in word['text'] if letter.isalnum()), '')


def ends_sentence(previous, word):
    """Whether a new sentence starts between two words. "Mr. Sample" and "a.m. on" are one sentence."""
    return bool(SENTENCE_END.search(previous['text'])) and not ABBREVIATION.search(previous['text']) \
        and not first_letter(word).islower()


def runs_on(previous, word):
    """Whether a sentence clearly goes on: no sign ends it, and the next word has no capital letter.

    A short answer such as "Yes." starts with a capital letter, so it stays with its speaker."""
    first = first_letter(word)
    return not SENTENCE_END.search(previous['text']) and (first.islower() or first.isdigit())


def join_sentences(words, speakers):
    """The speakers, where a few words of another speaker, or without one, go to the speaker of most of their sentence.

    A change of speaker also ends the sentence, unless it clearly goes on there with no pause. So an answer such as "Yes."
    or "yeah" after a pause keeps its speaker. Silence of any length does not keep words without a speaker apart, because the
    text shows that the sentence goes on. In 141 drafts, 25 of the 212 places with such words had a silence of 2 seconds or
    more. In all 25 the first word of one sentence had a wrong time."""
    speakers = list(speakers)
    first = 0
    for last in range(1, len(words) + 1):
        if last < len(words) and not ends_sentence(words[last - 1], words[last]):
            before, after = speakers[last - 1], speakers[last]
            if before == after or runs_on(words[last - 1], words[last]) and (
                    'unknown' in (before, after) or not pause_between(words[last - 1], words[last])):
                continue
        known = [speaker for speaker in speakers[first:last] if speaker != 'unknown']
        speaker = max(dict.fromkeys(known), key=known.count, default='unknown')
        most = known.count(speaker)
        if 2 * most > len(known) and last - first - most <= MAX_JOINED_WORDS \
                and (most == len(known) or last - first <= MAX_SENTENCE_WORDS):
            speakers[first:last] = [speaker] * (last - first)
        first = last
    return speakers


def part_length(words, speakers, index, step):
    """How many words in a row, from the word at `index` in the direction of `step`, have one speaker in one sentence."""
    end = index + step
    while 0 <= end < len(words) and speakers[end] == speakers[index] \
            and not ends_sentence(words[min(end, end - step)], words[max(end, end - step)]):
        end += step
    return abs(end - index)


def settle_borders(words, speakers):
    """The speakers, with each change inside a sentence moved to the end of a sentence or a pause beside it.

    The model for speakers misses the border between two words by some 100 ms, and then the first or last words of a
    sentence get the other speaker, or none. At most MAX_MOVED_WORDS move, to the speaker of the rest of the sentence. Then
    join_sentences looks at each whole sentence. Both need only the words and their speakers, so they also work on a saved
    transcript."""
    speakers = list(speakers)
    settled = 0  # A change that this pass moved to a later place stays there.
    for index in range(1, len(words)):
        before, after = speakers[index - 1], speakers[index]
        if before == after or index == settled or not runs_on(words[index - 1], words[index]):
            continue
        pause = pause_between(words[index - 1], words[index])
        places = []
        for step, mover, taker, longest in ((-1, before, after, part_length(words, speakers, index, 1)),
                                            (1, after, before, part_length(words, speakers, index - 1, -1))):
            # The first words of a speaker after a pause can be an answer in small letters.
            if taker == 'unknown' or step > 0 and pause:
                continue
            for count in range(1, MAX_MOVED_WORDS + 1):
                place = index + step * count
                moved, stays = (place, place - 1) if step < 0 else (place - 1, place)
                if not 0 < place < len(words) or speakers[moved] != mover:
                    break
                # All words of a speaker, or words before a pause, move only to a longer part of the sentence.
                some_stay = speakers[stays] == mover
                if ends_sentence(words[place - 1], words[place]):
                    fits = some_stay and not pause or longest > count
                else:
                    fits = some_stay and not pause and pause_between(words[place - 1], words[place])
                if fits:
                    places.append((count, abs(words[place]['startSeconds'] - words[index]['startSeconds']), place))
                    break
        if places:
            place = settled = min(places)[2]
            speakers[min(place, index):max(place, index)] = [after if place < index else before] * abs(place - index)
    return join_sentences(words, speakers)


def station_words(word, latest):
    """The word, or two words with half of its time each when it has the name of the station: "NJPBS's" is "NJ PBS's".

    The second one starts at `latest` or before, because Boardwalk refuses a word that starts after the next one."""
    if not STATION.search(word['text']):
        return [word]
    first, second = STATION.sub('NJ PBS', word['text']).split(' ', 1)
    start = word['startSeconds']
    middle = max(start, min(latest, (start + word['endSeconds']) / 2))
    return [{**word, 'text': first, 'endSeconds': middle}, {**word, 'text': second, 'startSeconds': middle}]


def assign_speakers(words, turns, max_speakers, regular_turns=None,
                    duration_seconds=float('inf')):
    """Keep word timing and short passages. Only the text of one sentence carries a voice across silence: see settle_borders."""
    timed_words = []
    for word in words:
        text = str(word['text']).strip()
        if not text:
            continue
        # Keep native model scalars out of the result pipe and JSON payload.
        start, end = word_interval(word, duration_seconds)
        timed_word = {'startSeconds': start, 'endSeconds': end, 'text': text}
        if isinstance(word.get('confidence'), Real) and 0 <= word['confidence'] <= 1:
            timed_word['confidence'] = float(word['confidence'])
        timed_words.append(timed_word)
    segments = []
    overlapping = []  # How many words of each segment overlap.
    overlap_index = 0
    overlaps = overlapping_windows(regular_turns or [])
    speakers = settle_borders(timed_words, heard_speakers(timed_words, turns, max_speakers))
    for timed_word, speaker in zip(timed_words, speakers):
        start, end, text = timed_word['startSeconds'], timed_word['endSeconds'], timed_word['text']
        while overlap_index < len(overlaps) and overlaps[overlap_index][1] <= start:
            overlap_index += 1
        overlap = bool(overlap_index < len(overlaps) and overlaps[overlap_index][0] < end)
        previous = segments[-1] if segments else None
        sentence_break = previous and previous['text'].endswith(('.', '!', '?')) and start - previous['startSeconds'] >= 15
        merge = (previous and previous['speaker'] == speaker
                 and start - previous['endSeconds'] < 2
                 and end - previous['startSeconds'] <= 30 and not sentence_break
                 and len(previous['text']) + len(text) < 4000)
        if merge:
            previous['text'] += ' ' + text
            previous['endSeconds'] = max(previous['endSeconds'], end)
            previous['words'].append(timed_word)
            overlapping[-1] += overlap
        else:
            segments.append({'startSeconds': start, 'endSeconds': end, 'speaker': speaker,
                             'text': text, 'words': [timed_word],
                             'speakerUncertain': speaker == 'unknown'})
            overlapping.append(int(overlap))
    for segment, count in zip(segments, overlapping):
        segment['overlappingSpeech'] = count >= OVERLAPPING_WORD_SHARE * len(segment['words'])
        # After the speakers, so a change of speaker never comes inside the name.
        starts = [*(word['startSeconds'] for word in segment['words'][1:]), duration_seconds]
        segment['words'] = [part for word, latest in zip(segment['words'], starts) for part in station_words(word, latest)]
        segment['text'] = ' '.join(word['text'] for word in segment['words'])
    return segments


def without_parts(speech, parts):
    """The speech, as (start, end), outside the given parts."""
    for first, last in parts:
        speech = [(start, end) for before, after in speech
                  for start, end in ((before, min(after, first)), (max(before, last), after)) if end > start]
    return speech


def missed_speech_seconds(words, speech, left_out=()):
    """The most speech, in seconds, between two words that follow each other. The model can skip a part of the sound.

    `left_out` has the parts where the model heard no speech: see decode_words."""
    speech = without_parts(speech, left_out)
    # The model can stretch a word over the part that it skipped.
    times = [(0, 0), *((word['start'], min(word['end'], word['start'] + MAX_WORD_SECONDS)) for word in words),
             (math.inf, math.inf)]
    # Native model numbers do not fit in the JSON result.
    return float(max(sum(max(0, min(after, end) - max(before, start)) for start, end in speech)
                     for (_, before), (after, _) in zip(times, times[1:])))


def word_keys(words):
    """The words without capitals and signs. A word of only signs, such as "!!!", stays as it is."""
    return [re.sub(r'[\W_]', '', text) or text for text in (word['text'].strip().lower() for word in words)]


def looped_passages(words):
    """The passages, as (first, after last), where one phrase comes again and again."""
    keys = word_keys(words)
    passages = []
    first = 0
    while first < len(keys):
        last = whole = first
        for size in range(1, MAX_PHRASE_WORDS + 1):
            end = first + size
            while end < len(keys) and keys[end] == keys[end - size]:
                end += 1
            length = (end - first) // size * size
            if length >= max(MIN_LOOPED_WORDS, MIN_PHRASE_TIMES * size):
                last, whole = max((last, whole), (end, first + length))
        if last > first:
            if passages and passages[-1][1] > first:
                passages[-1] = (passages[-1][0], first)
            passages.append((first, last))
        # The start of one more repeat belongs to the passage, but it can also start the next one.
        first = max(whole, first + 1)
    return passages


def repair_loops(words, decode, duration, left_out):
    """Decode each looped passage again on its own. Return the words, and how many of them still loop.

    The list `left_out` also gets the parts without speech of each second try that is used: see decode_words."""
    repaired, done, looped, end = [], 0, 0, 0.0
    for first, last in looped_passages(words):
        # Speech can be lost around the loop, so take everything between the words beside it.
        # Two loops can touch, and no sound is decoded for both: that would put the words out of order.
        start = max(end, float(words[first - 1]['end'])) if first else 0.0
        end = float(words[last]['start']) if last < len(words) else duration
        # Less than a second cannot hold the phrase that many times.
        silent = []
        fresh = decode(start, end, left_out=silent) if end - start >= 1 else None
        if not fresh or looped_passages(fresh):
            # People do repeat themselves, and no words at all can be a miss. The text stays, and the mark sends staff to
            # the video.
            fresh = [{**word, 'confidence': 0.0} for word in words[first:last]]
            looped += len(fresh)
        else:
            left_out += silent
        repaired += words[done:first] + fresh
        done = last
    return repaired + words[done:], looped


def without(words, dropped):
    """The words without those at the dropped places. The word after a dropped start of a segment starts it."""
    kept, starts = [], False
    for index, word in enumerate(words):
        starts = starts or 'startsSegment' in word
        if index not in dropped:
            kept.append({**word, 'startsSegment': True} if starts else word)
            starts = False
    return kept


def lasts(word):
    # The times are in centiseconds, and 1.05 - 1.0 is more than 0.05.
    return round(word['end'] - word['start'], 3)


def timeless_groups(words):
    """The groups of words without time, as (first, after last). A word of a loop that stays has the confidence 0, and it
    does not count: see repair_loops."""
    groups, first = [], 0
    while first < len(words):
        last = first
        while last < len(words) and lasts(words[last]) <= TIMELESS_SECONDS and words[last]['confidence'] > 0:
            last += 1
        if last > first:
            groups.append((first, last))
        first = last + 1
    return groups


def is_invented(group):
    return group[1] - group[0] >= MIN_TIMELESS_WORDS


def agreement(words, fresh):
    """The first place in both texts, at almost the same time, from which they have the same words again, or None.

    A word of the second try before that place must not start after it, because Boardwalk refuses words out of order."""
    mine, other = word_keys(words), word_keys(fresh)
    for here in range(len(mine) - AGREEING_WORDS + 1):
        at = words[here]['start']
        places = [(abs(fresh[there]['start'] - at), there) for there in range(len(other) - AGREEING_WORDS + 1)
                  if mine[here:here + AGREEING_WORDS] == other[there:there + AGREEING_WORDS]
                  and (there == 0 or fresh[there - 1]['start'] <= at)]
        if places and min(places)[0] <= MAX_AGREEMENT_SECONDS:
            return here, min(places)[1]
    return None


def repair_timeless(words, decode, duration, left_out):
    """Decode the segments around each longer group without time again.

    The model wrote its text over a short sound, so the words beside the group can be wrong too. The second try counts only
    up to the place where it agrees with the first run again, because it can lose words where its sound ends. A segment
    with a loop that stays is not heard again, because staff must see the loop. For `left_out` see repair_loops."""
    repaired, done, tried = [], 0, 0
    groups = list(filter(is_invented, timeless_groups(words)))
    for first, last in groups:
        if first < tried:
            continue
        while first and 'startsSegment' not in words[first]:
            first -= 1
        while last < len(words) and 'startsSegment' not in words[last]:
            last += 1
        tried = last
        # The segment can have more than one group.
        after = max(group_end for group_start, group_end in groups if group_start < last)
        # Not from the end of the word before, where the model can hear the rest of that word.
        start = float(words[first]['start'])
        end = float(words[last]['start']) if last < len(words) else duration
        looped = any(word['confidence'] == 0 for word in words[first:last])
        silent = []
        pieces = decode(start, end, left_out=silent) if end - start >= 1 and not looped else []
        fresh = join_pieces(pieces)
        if not fresh or looped_passages(pieces) or looped_passages(fresh) or any(map(is_invented, timeless_groups(fresh))):
            continue
        # Without words after the last group, the whole second try counts.
        place = agreement(words[after:last], fresh) if after < last else (0, len(fresh))
        if place:
            repaired += words[done:first] + fresh[:place[1]]
            done = after + place[0]
            end = float(words[done]['start']) if after < last else end
            if not place[1]:
                # Both agree from the first word of the second try, so the segment now starts here.
                repaired.append({**words[done], 'startsSegment': True})
                done += 1
            left_out += [(quiet, min(until, end)) for quiet, until in silent if quiet < end]
    return repaired + words[done:]


def without_timeless(words):
    """The words without the groups that have no time and that nobody says there.

    One or two such words go only when they repeat a word beside them: "has cut [to cut] veteran"."""
    keys = word_keys(words)
    dropped = set()
    for first, last in timeless_groups(words):
        if is_invented((first, last)) or keys[last - 1] in keys[max(0, first - 1):first] or keys[first] in keys[last:last + 1]:
            dropped.update(range(first, last))
    return without(words, dropped)


def without_echoes(words):
    """The words without a doubtful or very short repeat of the word before, or of its ending: "tonight. night.".

    "husband. And" is real. So an ending counts only when it is very doubtful, and comes after the end of a sentence or is
    very short and starts a segment: "they knew new"."""
    keys = word_keys(words)
    dropped, heard = set(), 0
    for index in range(1, len(words)):
        word, key = words[index], keys[index]
        follows = round(word['start'] - words[index - 1]['end'], 3) <= MAX_ECHO_GAP_SECONDS
        short = lasts(word) <= MAX_ECHO_SECONDS
        doubtful = 0 < word['confidence'] < ECHO_CONFIDENCE or word['confidence'] > 0 and short
        ending = len(key) >= MIN_ECHO_ENDING and keys[heard].endswith(key) and word['confidence'] <= ENDING_CONFIDENCE \
            and (SENTENCE_END.search(words[heard]['text']) or short and 'startsSegment' in word)
        if (key == keys[heard] or ending) and follows and doubtful:
            dropped.add(index)
        else:
            heard = index
    return without(words, dropped)


def is_capitals(text):
    """Whether a word of two letters or more is in capitals."""
    return text == text.upper() and sum(letter.isalpha() for letter in text) >= 2


def capital_stretches(words):
    """The stretches, as (first, after last), where the model writes only capitals. "I", "A" and a number can be inside."""
    stretches, first = [], 0
    while first < len(words):
        last = first
        while last < len(words) and words[last]['text'] == words[last]['text'].upper():
            last += 1
        if sum(is_capitals(word['text']) for word in words[first:last]) >= MIN_CAPITAL_WORDS:
            stretches.append((first, last))
        first = last + 1
    return stretches


def is_plain(text):
    """Whether a text has no sign and no capital letter except "I"."""
    small = re.sub(r'\bI\b', '', text)
    return not re.search(r'[.!?,;:]', text) and small == small.lower()


def plain_stretches(words):
    """The stretches, as (first, after last), where the model writes no signs and no capitals.

    A short segment says too little, so it does not end a stretch."""
    starts = [index for index, word in enumerate(words) if index == 0 or word.get('startsSegment')]
    stretches, open_stretch = [], False
    for first, last in zip(starts, [*starts[1:], len(words)]):
        if last - first < MIN_PLAIN_SEGMENT_WORDS:
            continue
        plain = is_plain(''.join(word['text'] for word in words[first:last]))
        if plain and open_stretch:
            stretches[-1] = (stretches[-1][0], last)
        elif plain:
            stretches.append((first, last))
        open_stretch = plain
    return [(first, last) for first, last in stretches if last - first >= MIN_PLAIN_WORDS]


def bare_words(words):
    """The words without capitals and the signs of a sentence. "$100", "50%" and ".5" are other words than "100", "50", "5"."""
    return [word['text'].strip().lstrip('¿¡"“(').rstrip('.!?…,;:"”)').lower() for word in words]


def signs_from(words, fresh):
    """The words with the signs and capitals of a second try, or None when that try is not good enough."""
    matcher = SequenceMatcher(None, bare_words(words), bare_words(fresh), autojunk=False)
    pairs = [(block.a + step, block.b + step) for block in matcher.get_matching_blocks() for step in range(block.size)]
    sentences = sum(bool(SENTENCE_END.search(fresh[index]['text'])) for _, index in pairs)
    if len(pairs) < MATCHED_WORD_SHARE * len(words) or sentences * MAX_WORDS_PER_SENTENCE < len(words) \
            or capital_stretches(fresh):
        return None
    signed = list(words)
    for mine, other in pairs:
        # A short segment inside the stretch can have its own signs.
        text = words[mine]['text']
        if is_plain(text) or text == text.upper():
            signed[mine] = {**words[mine], 'text': ' ' + fresh[other]['text'].strip()}
    return signed


def names_in(words):
    """The words that have a capital letter inside a sentence, and small letters nowhere: "The" can open a quotation.

    In a stretch without capitals, small letters say nothing."""
    bare = bare_words(words)
    plain = {index for first, last in plain_stretches(words) for index in range(first, last)}
    small = {bare[index] for index, word in enumerate(words) if first_letter(word).islower() and index not in plain}
    return {key for previous, word, key in zip(words, words[1:], bare[1:])
            if first_letter(word).isupper() and not is_capitals(word['text']) and 'startsSegment' not in word
            and not SENTENCE_END.search(previous['text'])} - small


def restore_signs(words, decode, examples):
    """The words, with signs and capitals where the model wrote none, or wrote only capitals. Words, times and confidence
    never change.

    An example sentence makes the model write signs, but it can also lose words, so only the signs are taken."""
    words = list(words)
    # The second search runs after the first one is done. The places stay the same, because no word comes or goes.
    for first, last in (place for find in (plain_stretches, capital_stretches) for place in find(words)):
        start, end = float(words[first]['start']), float(words[last - 1]['end'])
        # Less than a second cannot hold the words.
        if end - start < 1:
            continue
        for example in examples:
            fresh = join_pieces(decode(start, end, [example]))
            signed = signs_from(words[first:last], fresh)
            if signed:
                break
        else:
            continue
        # The second try starts and ends as a text of its own, also in the middle of a sentence.
        text = signed[0]['text']
        if first and not ends_sentence(words[first - 1], signed[0]) and not is_capitals(text) \
                and not re.search(r'\bI\b', text) and bare_words(signed[:1])[0] not in names_in(words) | names_in(fresh):
            signed[0] = {**signed[0], 'text': text.lower()}
        if last < len(words) and first_letter(words[last]).islower() and not SENTENCE_END.search(words[last - 1]['text']):
            signed[-1] = {**signed[-1], 'text': re.sub(r'[.!?…]+(["\'’”)\]]*)$', r'\1', signed[-1]['text'])}
        words[first:last] = signed
    return words


def repeats_one_word(words):
    """Whether most words only repeat the word before them."""
    keys = word_keys(words)
    repeated = sum(word == previous for previous, word in zip(keys, keys[1:]))
    return repeated >= MIN_REPEATED_WORDS and repeated > REPEATED_WORD_SHARE * len(keys)


def heard_language(probabilities):
    """The Boardwalk language that the model hears."""
    language, probability = probabilities[0]
    if language not in LANGUAGES and probability > 0.5:
        raise ValueError('language_unsupported')
    # Noise can put another language first with a low probability.
    return LANGUAGES[max(LANGUAGES, key=dict(probabilities).get)]


def free_memory():
    """Free bytes as (system, GPU, whether both share one memory)."""
    # torch.cuda.mem_get_info() needs a GPU context, and on AMD it does not count what ordinary processes use.
    system = next(int(line.split()[1]) * 1024 for line in Path('/proc/meminfo').read_text().splitlines()
                  if line.startswith('MemAvailable:'))
    shared = [int((device / 'mem_info_gtt_total').read_text()) - int((device / 'mem_info_gtt_used').read_text())
              for device in Path('/sys/class/drm').glob('card[0-9]/device') if (device / 'mem_info_gtt_total').is_file()]
    if shared:
        return system, min(shared), True
    # Windows gives its Linux guest this path, which an SSH command does not have in PATH.
    command = shutil.which('nvidia-smi') or '/usr/lib/wsl/lib/nvidia-smi'
    try:
        output = subprocess.run([command, '--query-gpu=memory.free', '--format=csv,noheader,nounits'],
                                capture_output=True, text=True, timeout=20, check=True).stdout
        return system, min(int(line) for line in output.split()) * 1024 ** 2, False
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError('gpu_unavailable') from None


def job_fits():
    """Whether other work leaves enough memory for a job."""
    system, gpu, shared = free_memory()
    if shared:
        return min(system, gpu) >= JOB_MEMORY_BYTES
    return gpu >= NVIDIA_MEMORY_BYTES and system >= SYSTEM_MEMORY_BYTES


def desk_says(field):
    """Whether a new answer of the desktop has this field set. Without one the worker starts nothing."""
    try:
        answer = json.loads(Path(DESK_FILE).read_text())
        return answer[field] is True and abs(time.time() - answer['sampled_at']) <= DESK_FILE_SECONDS
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        return False


def may_start():
    """Whether the person at this computer, if there is one, and other work leave room for a job."""
    return (not DESK_FILE or desk_says('start')) and job_fits()


def open_gpu_lock():
    try:
        # Without O_CREAT: Linux refuses that flag for the file of another user in this directory.
        return os.open(GPU_LOCK, os.O_RDONLY)
    except FileNotFoundError:
        handle = os.open(GPU_LOCK, os.O_RDONLY | os.O_CREAT, 0o644)
        os.fchmod(handle, 0o644)  # Other users must be able to open it, whatever the umask is.
        return handle


def take_lock(handle, kind):
    try:
        fcntl.flock(handle, kind | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def gpu_is_free():
    handle = open_gpu_lock()
    try:
        # A shared lock, so two workers that look at the same time do not see each other.
        return take_lock(handle, fcntl.LOCK_SH)
    finally:
        os.close(handle)


@contextmanager
def gpu_turn(lease):
    """Hold the computer's GPU lock, or give the job back when another job has it."""
    # The child gets a copy of this handle, which only a Connection can carry. So the lock lasts until the process that
    # uses the GPU is gone, also when this process is killed first.
    lock = Connection(open_gpu_lock(), writable=False)
    try:
        # A second worker that only looks holds the lock for a moment, so try twice.
        if not take_lock(lock.fileno(), fcntl.LOCK_EX):
            lease.lost.wait(1)
            lease.check()
            if not take_lock(lock.fileno(), fcntl.LOCK_EX):
                raise ValueError('worker_busy')
        yield lock
    finally:
        lock.close()


def out_of_gpu_memory(error):
    # PyTorch and CTranslate2 raise different types with the same words.
    return isinstance(error, RuntimeError) and 'out of memory' in str(error).lower()


def limit_torch_memory(torch):
    # The service's memory limit does not count GPU memory.
    _, total = torch.cuda.mem_get_info()
    torch.cuda.set_per_process_memory_fraction(min(1.0, TORCH_MEMORY_BYTES / total))


def transcript(segments, job, missed=0, looped=0):
    """The result of a job, as the broker reads it."""
    return {'segments': segments, 'missedSpeechSeconds': missed, 'loopedWords': looped,
            **({'spokenLanguage': job['languageCode']} if job.get('detectLanguage') else {})}


def is_without_speech(segment):
    """Whether the model invented a short text such as "Thank you." for sound without speech."""
    text = ''.join(word.word for word in segment.words or [])
    return segment.no_speech_prob >= NO_SPEECH_PROBABILITY and len(text.split()) <= MAX_NO_SPEECH_WORDS \
        and segment.end - segment.start < MAX_NO_SPEECH_SECONDS


def decode_words(model, audio, language, lease, start=0.0, end=math.inf, hotwords=(), left_out=None):
    """The words that the model hears from `start` to `end`.

    With `hotwords` it can lose whole sentences, so the words of a transcript are made without them: see check_names and
    restore_signs. The list `left_out` gets the parts where the model hears no speech. It judges the sound around such a
    segment too, but nothing outside `start` and `end`."""
    # A word can end just after the recording, and Boardwalk accepts that. It must not reach into the next passage.
    end = end if end < len(audio) / 16000 else math.inf
    sound = audio[int(start * 16000):None if end == math.inf else int(end * 16000)]
    # The text of the window before it can put the model in a loop. Measured: see the README.
    result, _ = model.transcribe(sound, language=language, beam_size=5, word_timestamps=True, vad_filter=True,
                                 condition_on_previous_text=False, **({'hotwords': ', '.join(hotwords)} if hotwords else {}))
    words = []
    for segment in result:
        lease.check()
        if is_without_speech(segment):
            if left_out is not None:
                left_out.append((start + max(0, segment.start - WINDOW_SECONDS), min(end, start + segment.end + WINDOW_SECONDS)))
            continue
        # A piece without a space in front continues the word before it: see join_pieces. A segment starts a new word, also
        # when the model leaves out the space, as in a line of dialogue that opens with a dash.
        words.extend({'start': min(end, start + w.start), 'end': min(end, start + w.end),
                      'text': w.word if index else ' ' + w.word.lstrip(), 'confidence': w.probability,
                      **({} if index else {'startsSegment': True})}
                     for index, w in enumerate(segment.words or []))
        if len(words) > 200_000:
            raise ValueError('local_processing_failed')
    return words


def join_pieces(pieces):
    """Whole words from the pieces of the model, which splits "full-time" into " full" and "-time".

    The search for loops needs the pieces, because "ha-ha-ha" is one word."""
    words = []
    for piece in pieces:
        if words and not piece['text'].startswith(' '):
            word = words[-1]
            # A word is as doubtful as its most doubtful piece.
            words[-1] = {**word, 'text': word['text'] + piece['text'], 'end': piece['end'],
                         'confidence': min(word['confidence'], piece['confidence'])}
        else:
            words.append(piece)
    return words


def transcribe(path, job, lease, asr_path, diarization_path):
    # Imports are lazy so protocol tests do not need a GPU or model installation.
    # Import torch before faster_whisper: CTranslate2 uses the ROCm libraries that torch loads.
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['PYANNOTE_METRICS_ENABLED'] = '0'
    import torch
    import av
    # A source without an audio track has an empty transcript, not a paid retry.
    with av.open(str(path)) as container:
        if not container.streams.audio:
            return transcript([], job)
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps
    from pyannote.audio import Pipeline
    # ROCm uses PyTorch's and CTranslate2's 'cuda' device name.
    if not torch.cuda.is_available():
        raise ValueError('local_model_unavailable')
    limit_torch_memory(torch)
    torch.set_num_threads(4)
    lease.checkpoint('transcribing')
    audio = decode_audio(str(path), sampling_rate=16000)
    if len(audio) / 16000 > job['durationSeconds'] + 1:
        raise ValueError('local_input_failed')
    # The silence filter of the model. Without it, the model invents words for silence.
    speech = [(part['start'] / 16000, part['end'] / 16000) for part in get_speech_timestamps(audio)]
    if not speech:
        return transcript([], job)
    model = WhisperModel(str(asr_path), device='cuda', compute_type='int8_float16', cpu_threads=4,
                         num_workers=1, local_files_only=True)
    try:
        if job.get('detectLanguage'):
            _, _, probabilities = model.detect_language(audio, vad_filter=True, language_detection_segments=4)
            job = {**job, 'languageCode': heard_language(probabilities)}
        language = job['languageCode'].split('-')[0]
        def decode(start=0.0, end=math.inf, hotwords=(), left_out=None):
            return decode_words(model, audio, language, lease, start, end, hotwords, left_out)
        left_out = []
        pieces, looped = repair_loops(decode(left_out=left_out), decode, len(audio) / 16000, left_out)
        words = join_pieces(pieces)
        # Boardwalk counts whole words. One word can also repeat its own pieces without end.
        if repeats_one_word(words) or repeats_one_word(pieces):
            raise ValueError('repeated_words')
        words = repair_timeless(words, decode, len(audio) / 16000, left_out)
        words = without_echoes(without_timeless(words))
        missed = missed_speech_seconds(words, speech, left_out)
        words = restore_signs(words, decode, SIGN_EXAMPLES[language])
    finally:
        del model
        gc.collect()
        torch.cuda.empty_cache()
    if not words:
        return transcript([], job, missed)
    lease.checkpoint('diarizing')
    pipeline = Pipeline.from_pretrained(str(diarization_path))
    # MIOpen compiles LSTM dropout from a header that the PyTorch wheel lacks. Dropout does nothing at inference.
    for module in pipeline._segmentation.model.modules():
        if isinstance(module, torch.nn.LSTM):
            module.dropout = 0.0
    try:
        pipeline.to(torch.device('cuda'))
        output = pipeline({'waveform': torch.from_numpy(audio).unsqueeze(0), 'sample_rate': 16000},
                          min_speakers=1, max_speakers=job['maxSpeakers'])
        turns = [(turn.start, turn.end, speaker) for turn, speaker in output.exclusive_speaker_diarization]
        regular_turns = [(turn.start, turn.end, speaker) for turn, speaker in output.speaker_diarization]
    finally:
        del pipeline
        gc.collect()
        torch.cuda.empty_cache()
    lease.checkpoint('finalizing')
    return transcript(assign_speakers(words, turns, job['maxSpeakers'], regular_turns, job['durationSeconds']),
                      job, missed, looped)


def check_names(path, job, lease, asr_path):
    """Hear some passages of a finished transcript again, with the names that Boardwalk knows for them.

    Boardwalk takes only the names from this text, so words that the model loses here do no harm."""
    os.environ['HF_HUB_OFFLINE'] = '1'
    import torch  # Before faster_whisper: see transcribe.
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio
    if not torch.cuda.is_available():
        raise ValueError('names_model_unavailable')
    lease.checkpoint('transcribing')
    audio = decode_audio(str(path), sampling_rate=16000)
    if len(audio) / 16000 > job['durationSeconds'] + 1:
        raise ValueError('names_input_failed')
    model = WhisperModel(str(asr_path), device='cuda', compute_type='int8_float16', cpu_threads=4,
                         num_workers=1, local_files_only=True)
    passages = []
    for passage in job['passages']:
        words = decode_words(model, audio, job['languageCode'].split('-')[0], lease,
                             passage['startSeconds'], passage['endSeconds'], passage['names'])
        text = ''.join(word['text'] for word in words).strip()
        # A model that loops can write without end.
        passages.append({'index': passage['index'], 'text': text if len(text) <= 16000 else ''})
    lease.checkpoint('finalizing')
    return passages


def unavailable_words(passage):
    return [{'text': token, 'startSeconds': passage['startSeconds'],
             'endSeconds': passage['startSeconds'], 'aligned': False}
            for token in passage['text'].strip().split()]


# The aligner counts time in steps of 80 ms. A short word such as "the" often starts and ends in one step: it has a
# place but no length. More of them in a row mean that the aligner did not find the text in the audio.
MAX_WORDS_WITHOUT_LENGTH = 2


def normalized_alignment_items(passage, result, model_tokens):
    expected = passage['text'].strip().split()
    items = list(result)
    if len(expected) != len(model_tokens) or len(items) != len(model_tokens):
        return unavailable_words(passage)
    # The last step can end after the passage, and rounding can leave it at either side.
    def saved(seconds):
        return min(passage['endSeconds'], max(passage['startSeconds'], round(passage['startSeconds'] + seconds, 3)))

    words = []
    previous = 0.0
    without_length = 0
    for expected_text, model_text, item in zip(expected, model_tokens, items):
        start = float(item.start_time)
        end = float(item.end_time)
        if (str(item.text) != model_text or not math.isfinite(start) or not math.isfinite(end) or
                start < previous or end < start):
            return unavailable_words(passage)
        word = {'text': expected_text, 'startSeconds': saved(start), 'endSeconds': saved(end), 'aligned': True}
        without_length = 0 if word['endSeconds'] > word['startSeconds'] else without_length + 1
        if without_length > MAX_WORDS_WITHOUT_LENGTH:
            return unavailable_words(passage)
        words.append(word)
        previous = end
    if all(word['endSeconds'] == word['startSeconds'] for word in words):
        if len(words) != 1:
            return unavailable_words(passage)
        # The passage says when its only word is spoken.
        words[0].update(startSeconds=passage['startSeconds'], endSeconds=passage['endSeconds'])
    return words


def decode_alignment_audio(path):
    import torch  # noqa: F401 - loads the ROCm libraries that faster_whisper needs.
    from faster_whisper.audio import decode_audio
    audio = decode_audio(str(path), sampling_rate=16000)
    if getattr(audio, 'ndim', None) != 1 or str(getattr(audio, 'dtype', '')) != 'float32':
        raise ValueError('alignment_input_failed')
    return audio


def align_passages(path, job, lease, model_path):
    os.environ['HF_HUB_OFFLINE'] = '1'
    import torch
    from qwen_asr import Qwen3ForcedAligner
    if not torch.cuda.is_available():
        raise ValueError('alignment_model_unavailable')
    limit_torch_memory(torch)
    torch.set_num_threads(4)
    lease.checkpoint('aligning')
    audio = decode_alignment_audio(path)
    if len(audio) / 16000 > job['durationSeconds'] + 1:
        raise ValueError('alignment_input_failed')
    aligner = Qwen3ForcedAligner.from_pretrained(str(model_path), device_map='cuda:0',
                                                 dtype=torch.bfloat16, local_files_only=True)
    language = 'English' if job['languageCode'] == 'en-US' else 'Spanish'
    try:
        supported = aligner.get_supported_languages()
        if supported is not None and language.lower() not in supported:
            raise ValueError('alignment_model_unavailable')
        aligned = []
        for passage in job['passages']:
            lease.check()
            first = max(0, round(passage['startSeconds'] * 16000))
            last = min(len(audio), round(passage['endSeconds'] * 16000))
            if last <= first:
                raise ValueError('alignment_input_failed')
            model_tokens, _ = aligner.aligner_processor.encode_timestamp(passage['text'], language)
            result = aligner.align(audio=(audio[first:last], 16000), text=passage['text'], language=language)
            if type(result) is not list or len(result) != 1:
                raise ValueError('alignment_processing_failed')
            aligned.append({'index': passage['index'],
                            'words': normalized_alignment_items(passage, result[0], model_tokens)})
    finally:
        del aligner
        gc.collect()
        torch.cuda.empty_cache()
    lease.checkpoint('finalizing')
    return {'requestId': job['id'], 'status': 'complete', 'passages': aligned}



def inference_child(connection, path, settings, asr_path, diarization_path, _gpu_lock=None):
    class Progress:
        def check(self):
            pass
        def checkpoint(self, stage):
            connection.send(('stage', stage))
    try:
        result = transcribe(path, settings, Progress(), asr_path, diarization_path)
        connection.send(('result', result))
    except Exception as error:
        code = str(error) if str(error) in ('language_unsupported', 'repeated_words') else 'local_processing_failed'
        connection.send(('memory', None) if out_of_gpu_memory(error) else ('error', code))
    finally:
        connection.close()


def alignment_child(connection, path, settings, model_path, _gpu_lock=None):
    class Progress:
        def check(self):
            pass
        def checkpoint(self, stage):
            connection.send(('stage', stage))
    try:
        result = align_passages(path, settings, Progress(), model_path)
        connection.send(('result', result))
    except Exception as error:
        code = str(error) if isinstance(error, ValueError) else ''
        if code not in ('alignment_processing_failed', 'alignment_model_unavailable', 'alignment_input_failed'):
            code = 'alignment_processing_failed'
        connection.send(('memory', None) if out_of_gpu_memory(error) else ('error', code))
    finally:
        connection.close()


def names_child(connection, path, settings, asr_path, _gpu_lock=None):
    class Progress:
        def check(self):
            pass
        def checkpoint(self, stage):
            connection.send(('stage', stage))
    try:
        connection.send(('result', check_names(path, settings, Progress(), asr_path)))
    except Exception as error:
        code = str(error) if str(error) in NAMES_FAILURES else NAMES_FAILURES[0]
        connection.send(('memory', None) if out_of_gpu_memory(error) else ('error', code))
    finally:
        connection.close()


def supervise_child(target, arguments, lease, failure):
    """Run one inference child. Return its result, or None when the GPU memory ran out."""
    # The child receives no broker credential or lease token. Its GPU process can
    # be stopped if the lease expires, the model hangs, or the worker shuts down.
    context = multiprocessing.get_context('spawn')
    receive, send = context.Pipe(duplex=False)
    process = context.Process(target=target, args=(send, *arguments))
    try:
        process.start()
        send.close()
        while True:
            lease.check()
            if DESK_FILE and desk_says('step_aside'):
                raise ValueError('worker_busy')
            if receive.poll(1):
                try:
                    kind, value = receive.recv()
                except (EOFError, OSError):
                    raise ValueError(failure) from None
                if kind == 'stage':
                    lease.checkpoint(value)
                elif kind == 'result':
                    lease.check()
                    return value
                elif kind == 'memory':
                    return None
                else:
                    raise ValueError(value)
            # A synchronous stage heartbeat can outlast the child. Drain its
            # queued result before treating process exit as a failure.
            if not process.is_alive() and not receive.poll():
                raise ValueError(failure)
    finally:
        send.close()
        if process.pid is not None:
            if process.is_alive():
                process.terminate()
            process.join(timeout=10)
            if process.is_alive():
                process.kill()
                process.join(timeout=5)
        receive.close()


def run_inference(target, arguments, lease, failure):
    """Run the job, and again when it runs out of memory. The time budget ends the retries.

    No job waits here for the GPU or its memory: other work can hold them without end, and another computer can take
    the job. The error gives it back, and the next claim says whether this computer is still busy."""
    while True:
        with gpu_turn(lease) as lock:
            if not may_start():
                raise ValueError('worker_busy')
            result = supervise_child(target, (*arguments, lock), lease, failure)
        if result is not None:
            return result
        print('Worker ran out of GPU memory; starting the job again', flush=True)


def transcribe_in_process(path, job, lease, asr_path, diarization_path):
    settings = {key: job[key] for key in ('languageCode', 'maxSpeakers', 'durationSeconds')}
    settings['detectLanguage'] = job.get('detectLanguage') is True
    return run_inference(inference_child, (path, settings, asr_path, diarization_path), lease, 'local_processing_failed')


def align_in_process(path, job, lease, model_path):
    settings = {key: job[key] for key in ('id', 'kind', 'engine', 'languageCode',
                                          'durationSeconds', 'passages')}
    return run_inference(alignment_child, (path, settings, model_path), lease, 'alignment_processing_failed')


def check_names_in_process(path, job, lease, asr_path):
    settings = {key: job[key] for key in ('languageCode', 'durationSeconds', 'passages')}
    return run_inference(names_child, (path, settings, asr_path), lease, NAMES_FAILURES[0])


def log_job(outcome, job, started, detail=''):
    """One line for each finished job: fixed words, a duration and the start of the job id."""
    job_id = str(job.get('id'))
    job_id = job_id[:12] if re.fullmatch(r'[A-Za-z0-9_-]{1,128}', job_id) else 'unknown'
    kind = job['kind'] if job.get('kind') in ('alignment', 'names') else 'transcription'
    print(f'Worker job {outcome}: {job_id} {kind}{detail} after {time.monotonic() - started:.0f} s', flush=True)


def run_job(broker, job, args, deadline=None, attempt_state=None):
    started = time.monotonic()
    if attempt_state is None:
        attempt_state = {}
    with Lease(broker, job, deadline=deadline) as lease:
        completing = False
        checked = False
        try:
            alignment_job = job.get('kind') == 'alignment'
            names_job = job.get('kind') == 'names'
            if alignment_job:
                validate_alignment_job(job, args)
            elif names_job:
                validate_names_job(job)
            else:
                validate_job(job)
            if attempt_state.get("failure"):
                lease.check()
                raise ValueError(attempt_state["failure"])
            checked = True
            with tempfile.TemporaryDirectory(prefix='job-', dir=args.work_dir) as directory:
                source = Path(directory) / ('input.m4a' if job['input'].get('mimeType') == 'audio/x-m4a' else 'input.mp4')
                lease.checkpoint('downloading')
                if job['input'].get('storage') == 'worker':
                    source = args.sounds.take(job)
                else:
                    lease.keep_trying(lambda: download(job, source, lease))
                result = (align_in_process(source, job, lease, args.alignment_model) if alignment_job else
                          check_names_in_process(source, job, lease, args.asr_model) if names_job else
                          transcribe_in_process(source, job, lease, args.asr_model, args.diarization_model))
                lease.check()
                completing = True
                completion = ({'result': result} if alignment_job else {'passages': result} if names_job else
                              {'engineRevision': ENGINE, **result})
                response = lease.call('Complete', **completion)
                if names_job:
                    args.sounds.delete(job['id'])
                elif not alignment_job and response.get('keepSound') is True:
                    args.sounds.keep(job, source)
            log_job('completed', job, started)
        except LeaseLost:
            log_job('lease ended', job, started)
        except ConnectionBroken:
            # The lease is over, so Boardwalk already gives the job to a worker again. An unanswered Complete call can
            # still have saved the transcript.
            log_job('completion unconfirmed' if completing else 'lease ended', job, started,
                    f' connection_broken at {lease.stage}')
        except Exception as error:
            message = str(error) if isinstance(error, ValueError) else ''
            failures = (('alignment_processing_failed', 'alignment_model_unavailable', 'alignment_input_failed',
                         'worker_busy')
                        if job.get('kind') == 'alignment' else NAMES_FAILURES if job.get('kind') == 'names' else
                        ('local_processing_failed', 'local_model_unavailable', 'local_input_failed',
                         'language_unsupported', 'repeated_words', 'worker_busy'))
            # Take the code from the fixed list, never from the exception.
            code = next((failure for failure in failures if failure == message), failures[0])
            # Log first: the Fail call can raise too.
            stage = lease.stage if checked else 'checking'
            # An unanswered Complete call can still have saved the transcript.
            outcome = 'completion unconfirmed' if completing and not isinstance(error, CompletionRejected) else 'failed'
            if code == 'worker_busy':
                outcome = 'handed back'
            log_job(outcome, job, started, f' {code} at {stage} ({type(error).__name__})')
            if (not completing or isinstance(error, CompletionRejected)) and not lease.lost.is_set() and not STOP.is_set():
                # Persist rejection before Fail: its response can be lost while
                # Claim still returns this token. Never repeat inference then.
                attempt_state["failure"] = code
                lease.call('Fail', errorCode=code)


def read_request(request):
    try:
        return request.read_text()
    except OSError:
        return ''


def lock_worker(directory, take_over=False):
    """Hold the worker lock and return it with this worker's request id.

    The relay is the only supervisor, so a new relay connection means the
    holder's relay link is gone even when its SSH stdin never closed (#1463).
    A relay-started worker writes its id to the request file and waits for the
    lock. The holder stops through its normal STOP path when the file names
    another worker. The last writer is the newest relay connection, so a
    waiter whose id was replaced exits instead of taking the lock.
    """
    handle = open(directory / "worker.lock", "a+b")
    request = directory / TAKEOVER_REQUEST
    own = os.urandom(8).hex()
    requested = False
    while True:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            locked = True
        except OSError:
            if not take_over:
                handle.close()
                raise ValueError('worker_lock_held') from None
            if not requested:
                request.write_text(own)
                requested = True
                print('Worker lock held; takeover requested', flush=True)
            locked = False
        if requested and read_request(request) != own:
            handle.close()
            raise ValueError('worker_takeover_superseded')
        if locked:
            break
        time.sleep(1)
    request.write_text(own)
    return handle, own


def watch_takeover(directory, own, stop=STOP):
    request = directory / TAKEOVER_REQUEST
    while not stop.wait(1):
        if read_request(request) not in ('', own):
            print('Worker takeover requested; stopping', flush=True)
            stop.set()


def read_token():
    credential = sys.stdin.readline(8193)
    if len(credential) > 8192:
        raise ValueError("worker_credential_invalid")
    return json.loads(credential)["token"]


def poll_jobs(broker, args, once=False, stop=STOP):
    attempt = None
    idle_delay = 30
    while not stop.is_set():
        try:
            # A busy machine says that it is alive and takes no job. `names` says that this version can check names.
            question = {'names': True} if gpu_is_free() and may_start() else {'busy': True}
            if args.sounds.ids:
                question['sounds'] = args.sounds.ids
            response = broker.call('Claim', question)
            args.sounds.settle(response.get('sounds', {}))
            if response.get('job'):
                idle_delay = 30
                # A recovered lease retains its original watchdog budget, even
                # when the previous Fail response was lost.
                attempt = resume_attempt(response['job'], attempt)
                run_job(broker, response['job'], args, deadline=attempt[1], attempt_state=attempt[2])
            elif once:
                return
            else:
                stop.wait(idle_delay)
                idle_delay = min(idle_delay * 2, 60)
        except Exception:
            idle_delay = 30
            print('Worker broker unavailable', flush=True)
            stop.wait(30)
        if once:
            return


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--stop-on-stdin-close', action='store_true')
    parser.add_argument('--asr-model', type=Path)
    parser.add_argument('--diarization-model', type=Path)
    parser.add_argument('--alignment-model', type=Path)
    parser.add_argument('--alignment-model-repository')
    parser.add_argument('--alignment-model-revision')
    parser.add_argument('--alignment-cache-sha256')
    parser.add_argument('--work-dir', type=Path)
    parser.add_argument('--once', action='store_true')
    args = parser.parse_args()
    configured_broker_origin(BROKER)
    if args.work_dir is None:
        raise ValueError("worker_directory_required")
    for path in (args.asr_model, args.diarization_model):
        if path is None or not path.is_dir():
            raise ValueError('local_model_unavailable')
    alignment_values = (args.alignment_model, args.alignment_model_repository,
                        args.alignment_model_revision, args.alignment_cache_sha256)
    if any(value is not None for value in alignment_values):
        if (any(value is None for value in alignment_values) or not args.alignment_model.is_dir() or
                not isinstance(args.alignment_model_revision, str) or
                not all(character in '0123456789abcdef' for character in args.alignment_model_revision) or
                len(args.alignment_model_revision) != 40 or
                not isinstance(args.alignment_cache_sha256, str) or
                not all(character in '0123456789abcdef' for character in args.alignment_cache_sha256) or
                len(args.alignment_cache_sha256) != 64 or
                directory_sha256(args.alignment_model) != args.alignment_cache_sha256):
            raise ValueError('alignment_model_unavailable')
    configured_input_host(INPUT_HOST)
    configured_private_r2(PRIVATE_R2_INPUT_HOST, PRIVATE_R2_INPUT_BUCKET)
    free_memory()  # Refuse to start on a host without the GPU.
    gpu_is_free()  # Or on one where the lock file cannot be opened.
    args.work_dir.mkdir(parents=True, exist_ok=True)
    worker_lock, request_id = lock_worker(args.work_dir, take_over=args.stop_on_stdin_close)
    threading.Thread(target=watch_takeover, args=(args.work_dir, request_id), daemon=True).start()
    args.sounds = Sounds(args.work_dir)
    broker = Broker(read_token())
    if args.stop_on_stdin_close:
        def watch_relay():
            sys.stdin.read(1)
            STOP.set()
        threading.Thread(target=watch_relay, daemon=True).start()
    # Keep the OS lock open for this process lifetime.
    assert worker_lock.fileno() >= 0
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, lambda *_: STOP.set())
    poll_jobs(broker, args, once=args.once)


def startup_failure(error):
    """Name a startup failure without its message, which can hold secret data."""
    code = str(error) if type(error) is ValueError else ''
    if STARTUP_CODE.fullmatch(code):
        return code
    return 'worker_startup_error ' + type(error).__name__


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Worker startup failed: ' + startup_failure(error), flush=True)
        sys.exit(1)
