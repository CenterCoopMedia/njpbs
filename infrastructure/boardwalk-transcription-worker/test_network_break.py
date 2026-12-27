"""A broken connection must not cost a finished transcript. A real local server breaks the connections."""
from contextlib import redirect_stdout
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from test_worker import alignment_args, fixture, names_fixture, worker

AUDIO = b'audio' * 1000
RESULT = {'segments': [], 'missedSpeechSeconds': 0, 'loopedWords': 0}


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, breaks):
        # For each action, what happens to its first requests. All others work.
        self.breaks = {action: list(kinds) for action, kinds in breaks.items()}
        self.seen = []
        super().__init__(('127.0.0.1', 0), Handler)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def answer(self, action, body, headers=()):
        self.server.seen.append(action)
        planned = self.server.breaks.get(action)
        kind = (planned.pop(0) if len(planned) > 1 or planned[0] != 'always 503' else '503') if planned else None
        if kind == 'reset':
            self.close_connection = True
            return self.connection.close()
        self.send_response(int(kind) if kind and kind.isdigit() else 200)
        self.send_header('Content-Length', str(len(body)))
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body[:len(body) // 2] if kind == 'half' else body)
        self.close_connection = True

    def do_POST(self):
        self.rfile.read(int(self.headers['Content-Length']))
        self.answer(self.path.removeprefix('/videoTranscriptWorker'), b'{"success": true}')

    def do_GET(self):
        self.answer('download', AUDIO, [('x-amz-version-id', 'v1')])


class NetworkBreakTest(unittest.TestCase):
    def serve(self, breaks):
        server = Server(breaks)
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with patch.object(worker, 'BROKER', 'https://api.test/'):
            broker = worker.Broker('a' * 48)
        broker.origin = f'http://127.0.0.1:{server.server_port}/'
        return server, broker

    def run_job(self, breaks, job=None, infer=None, lease_seconds=worker.LEASE_SECONDS):
        """Run a job against the server. Only the model and the address of the input are replaced."""
        server, broker = self.serve(breaks)
        job = job or fixture()
        job['input'] = {**job['input'], 'url': broker.origin + 'input', 'versionId': 'v1', 'sizeBytes': len(AUDIO),
                        'sha256': hashlib.sha256(AUDIO).hexdigest()}
        runs, state, output = [], {}, io.StringIO()

        def inference(_target, arguments, lease, _failure):
            runs.append(Path(arguments[0]).read_bytes())
            lease.checkpoint('finalizing')
            return infer(lease) if infer else RESULT if job.get('kind') is None else []

        with tempfile.TemporaryDirectory() as directory, redirect_stdout(output), \
             patch.object(worker, 'validate_job'), patch.object(worker, 'validate_names_job'), \
             patch.object(worker, 'RETRY_SECONDS', 0.02), patch.object(worker, 'LEASE_SECONDS', lease_seconds), \
             patch.object(worker, 'run_inference', side_effect=inference):
            args = alignment_args()
            args.work_dir = directory
            worker.run_job(broker, job, args, attempt_state=state)
        return server.seen, runs, state, output.getvalue()

    def test_each_call_survives_each_kind_of_break_and_the_model_runs_once(self):
        for kind in ('reset', 'half', '500', '503', '408', '429'):
            for action in ('Heartbeat', 'download', 'Complete'):
                with self.subTest(kind=kind, action=action):
                    seen, runs, state, output = self.run_job({action: [kind, kind]})
                    self.assertEqual(runs, [AUDIO])
                    self.assertEqual(seen.count(action), {'Heartbeat': 4, 'download': 3, 'Complete': 3}[action])
                    self.assertNotIn('Fail', seen)
                    self.assertEqual(state, {})
                    self.assertIn('Worker job completed', output)

    def test_a_names_job_survives_too(self):
        seen, runs, _, output = self.run_job({'Heartbeat': ['reset'], 'Complete': ['503']}, job=names_fixture())
        self.assertEqual((len(runs), seen.count('Complete')), (1, 2))
        self.assertIn(' names after', output)

    def test_the_report_of_a_real_failure_survives(self):
        def broken_model(_lease):
            raise ValueError('local_model_unavailable')
        seen, _, state, output = self.run_job({'Fail': ['reset', '503']}, infer=broken_model)
        self.assertEqual(seen.count('Fail'), 3)
        self.assertEqual(state, {'failure': 'local_model_unavailable'})
        self.assertIn('failed', output)

    def test_ends_without_a_failure_when_the_lease_is_over(self):
        for action, line in (('Heartbeat', 'lease ended'), ('Complete', 'completion unconfirmed')):
            with self.subTest(action=action):
                seen, _, state, output = self.run_job({action: ['always 503']}, lease_seconds=0.2)
                self.assertGreater(seen.count(action), 2)
                self.assertNotIn('Fail', seen)
                self.assertEqual(state, {})
                self.assertIn(f'Worker job {line}: job transcription connection_broken', output)

    def test_stops_at_once_when_boardwalk_says_no(self):
        seen, runs, state, output = self.run_job({'Heartbeat': ['409']})
        self.assertEqual((seen, runs, state), (['Heartbeat'], [], {}))
        self.assertIn('lease ended', output)
        # A refused download is no broken connection.
        seen, runs, state, _ = self.run_job({'download': ['403']})
        self.assertEqual((seen, runs), (['Heartbeat', 'download', 'Fail'], []))
        self.assertEqual(state, {'failure': 'local_processing_failed'})

    def test_the_heartbeat_thread_survives_a_break(self):
        server, broker = self.serve({'Heartbeat': ['reset', '503']})
        lease = worker.Lease(broker, fixture())
        waits = iter([False, False, False, True])
        # The first wait starts a heartbeat, the next two follow its broken connections, and the last one ends it.
        with patch.object(lease.done, 'wait', side_effect=lambda _: next(waits)):
            before = lease.valid_until
            lease.heartbeat()
        self.assertEqual(server.seen, ['Heartbeat'] * 3)
        self.assertFalse(lease.lost.is_set())
        self.assertGreater(lease.valid_until, before)

    def test_a_full_disk_is_no_broken_connection(self):
        with patch.object(worker, 'open', side_effect=OSError(28, 'No space left on device'), create=True):
            seen, runs, state, _ = self.run_job({})
        self.assertEqual((seen, runs), (['Heartbeat', 'download', 'Fail'], []))
        self.assertEqual(state, {'failure': 'local_processing_failed'})


if __name__ == '__main__':
    unittest.main()
