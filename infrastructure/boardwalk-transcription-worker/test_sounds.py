"""The worker keeps the sound of a transcript for its name check. A real local server plays Boardwalk and the storage."""
from contextlib import redirect_stdout
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from test_worker import alignment_args, fixture, names_fixture, worker

AUDIO = b'sound' * 1000
ONE, TWO = 'a' * 64, 'b' * 64


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, body, headers=()):
        self.send_response(200)
        for name, value in (('Content-Length', str(len(body))), *headers):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        action = self.path.removeprefix('/videoTranscriptWorker')
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if action != 'Heartbeat':
            self.server.seen.append((action, body))
        planned = self.server.answers.get(action)
        self.reply(json.dumps({'success': True, **(planned.pop(0) if planned else {})}).encode())

    def do_GET(self):
        self.server.seen.append(('download', None))
        self.reply(AUDIO, [('x-amz-version-id', 'v1')])


class SoundsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work_dir = Path(directory.name)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.seen = []
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.sounds = worker.Sounds(self.work_dir)

    def files(self):
        return sorted(path.stem for path in (self.work_dir / 'sounds').iterdir())

    def store(self, name, content=AUDIO, age=0):
        path = self.work_dir / 'sounds' / f'{name}.m4a'
        path.write_bytes(content)
        os.utime(path, (1000 - age, 1000 - age))

    def transcription(self, name=ONE):
        url = f'http://127.0.0.1:{self.server.server_port}/input'
        return {**fixture(), 'id': name, 'input': {'url': url, 'versionId': 'v1', 'sizeBytes': len(AUDIO),
                                                   'sha256': hashlib.sha256(AUDIO).hexdigest(), 'mimeType': 'audio/x-m4a'}}

    def names_job(self, name=ONE):
        return names_fixture(id=name, input={'storage': 'worker', 'sizeBytes': len(AUDIO),
                                             'sha256': hashlib.sha256(AUDIO).hexdigest()})

    def poll(self, *claims, complete=(), error=None):
        """Ask for a job once for each answer. Only the model is replaced, and the check of the local address."""
        self.server.answers = {'Claim': list(claims), 'Complete': list(complete)}
        self.server.seen.clear()
        with patch.object(worker, 'BROKER', 'https://api.test/'):
            broker = worker.Broker('a' * 48)
        broker.origin = f'http://127.0.0.1:{self.server.server_port}/'
        args = alignment_args()
        args.work_dir, args.sounds = self.work_dir, self.sounds
        heard = []

        def inference(target, arguments, _lease, _failure):
            heard.append(Path(arguments[0]).read_bytes())
            if error:
                raise ValueError(error)
            return [] if target is worker.names_child else {'segments': []}

        with patch.object(worker, 'validate_job'), patch.object(worker, 'run_inference', side_effect=inference), \
             patch.object(worker, 'gpu_is_free', return_value=True), patch.object(worker, 'job_fits', return_value=True), \
             redirect_stdout(io.StringIO()):
            for _ in claims:
                worker.poll_jobs(broker, args, once=True)
        self.assertEqual(list(self.work_dir.glob('job-*')), [])
        return [action for action, _ in self.server.seen], heard

    def claims(self):
        return [body for action, body in self.server.seen if action == 'Claim']

    def test_hears_the_names_in_the_sound_of_the_transcript(self):
        seen, heard = self.poll({'job': self.transcription()}, complete=[{'keepSound': True}])
        self.assertEqual((seen, heard), (['Claim', 'download', 'Complete'], [AUDIO]))
        self.assertEqual(self.files(), [ONE])
        self.assertEqual((self.work_dir / 'sounds' / f'{ONE}.m4a').stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.work_dir / 'sounds').stat().st_mode & 0o777, 0o700)
        # The worker can start again before the check.
        self.sounds = worker.Sounds(self.work_dir)
        seen, heard = self.poll({'job': self.names_job(), 'sounds': {ONE: True}}, {})
        self.assertEqual((seen, heard), (['Claim', 'Complete', 'Claim'], [AUDIO]))
        self.assertEqual(self.claims(), [{'names': True, 'sounds': [ONE]}, {'names': True}])
        self.assertEqual(self.files(), [])

    def test_keeps_no_sound_that_boardwalk_does_not_ask_for(self):
        # Functions from before this version answer without the word.
        for answer in ({}, {'keepSound': False}):
            self.poll({'job': self.transcription()}, complete=[answer])
            self.assertEqual(self.files(), [])

    def test_keeps_the_sound_when_a_check_has_to_wait(self):
        self.store(ONE)
        self.sounds = worker.Sounds(self.work_dir)
        for error in ('worker_busy', 'names_processing_failed'):
            seen, _ = self.poll({'job': self.names_job()}, error=error)
            self.assertEqual((seen, self.files()), (['Claim', 'Fail'], [ONE]))

    def test_refuses_and_deletes_another_sound(self):
        self.store(ONE, b'other')
        self.sounds = worker.Sounds(self.work_dir)
        seen, heard = self.poll({'job': self.names_job()}, {'job': self.names_job(TWO)}, {})
        self.assertEqual((seen, heard), (['Claim', 'Fail', 'Claim', 'Fail', 'Claim'], []))
        self.assertEqual({body['errorCode'] for action, body in self.server.seen if action == 'Fail'}, {'names_input_failed'})
        self.assertEqual(self.claims()[1:], [{'names': True}] * 2)
        self.assertEqual(self.files(), [])

    def test_deletes_what_nobody_needs_and_asks_about_each_one_in_turn(self):
        for age, name in enumerate('cba'):
            self.store(name * 64, age=age)
        self.sounds = worker.Sounds(self.work_dir)
        a, b, c = 'a' * 64, 'b' * 64, 'c' * 64
        self.poll({'sounds': {a: True, b: False}}, {'sounds': {c: True}}, {})
        self.assertEqual([body['sounds'] for body in self.claims()], [[a, b, c], [c, a], [a, c]])
        self.assertEqual(self.files(), [a, c])

    def test_the_folder_has_a_limit_and_the_oldest_sound_goes_first(self):
        for limit in ({'MAX_SOUNDS': 2}, {'MAX_SOUND_BYTES': 2 * len(AUDIO)}):
            with self.subTest(limit=limit), patch.multiple(worker, **limit):
                self.store('c' * 64, age=1)
                self.store('d' * 64, age=2)
                self.sounds = worker.Sounds(self.work_dir)
                self.poll({'job': self.transcription()}, complete=[{'keepSound': True}])
                self.assertEqual(self.files(), [ONE, 'c' * 64])
                self.assertEqual(sorted(self.sounds.ids), self.files())
                # A worker can stop before it deletes the oldest file.
                self.store('d' * 64, age=2)
                self.assertEqual(sorted(worker.Sounds(self.work_dir).ids), [ONE, 'c' * 64])
                self.assertEqual(self.files(), [ONE, 'c' * 64])

    def test_a_start_deletes_the_copy_of_a_killed_worker(self):
        (self.work_dir / 'job-left').mkdir()
        (self.work_dir / 'job-left' / 'input.m4a').write_bytes(AUDIO)
        self.store(ONE)
        self.assertEqual(worker.Sounds(self.work_dir).ids, [ONE])
        self.assertEqual([path.name for path in self.work_dir.iterdir()], ['sounds'])

    def test_a_full_disk_does_not_change_the_saved_transcript(self):
        with patch.object(Path, 'replace', side_effect=OSError(28, 'No space left on device')):
            seen, _ = self.poll({'job': self.transcription()}, complete=[{'keepSound': True}])
        self.assertEqual((seen, self.files(), self.sounds.ids), (['Claim', 'download', 'Complete'], [], []))

    def test_only_a_names_job_uses_a_kept_sound(self):
        job = self.names_job()
        self.assertEqual(worker.validate_names_job(job), job)
        for bad in ({**job['input'], 'sha256': 'x'}, {'storage': 'worker'}):
            with self.assertRaisesRegex(ValueError, 'names_input_failed'):
                worker.validate_names_job({**job, 'input': bad})
        with self.assertRaisesRegex(ValueError, 'local_input_failed'):
            worker.validate_job({**fixture(), 'input': job['input']})


if __name__ == '__main__':
    unittest.main()
