"""Worker lock takeover and startup reason codes (#1463)."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import worker


class FakeStop:
    """Stands in for the STOP event so the watcher runs without real waits."""
    def __init__(self):
        self.stopped = False
        self.waits = 0

    def wait(self, _):
        self.waits += 1
        return self.stopped

    def set(self):
        self.stopped = True


class LockTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.request = self.directory / worker.TAKEOVER_REQUEST

    def hold(self):
        # A second open file description conflicts like another worker process.
        holder, own = worker.lock_worker(self.directory)
        self.addCleanup(holder.close)
        return holder, own

    def test_held_lock_without_relay_names_the_reason(self):
        _, own = self.hold()
        with self.assertRaises(ValueError) as raised:
            worker.lock_worker(self.directory)
        self.assertEqual(str(raised.exception), 'worker_lock_held')
        self.assertEqual(self.request.read_text(), own)

    def test_relay_worker_waits_for_holder_to_honor_takeover(self):
        holder, holder_id = self.hold()
        requests = []

        def holder_stops(_):
            # The orphaned holder sees another id and exits, releasing the lock.
            requests.append(self.request.read_text())
            if len(requests) == 2:
                holder.close()

        with patch.object(worker.time, 'sleep', side_effect=holder_stops):
            handle, own = worker.lock_worker(self.directory, take_over=True)
        handle.close()
        self.assertEqual(requests, [own, own])
        self.assertNotEqual(own, holder_id)
        self.assertEqual(self.request.read_text(), own)

    def test_newer_request_supersedes_an_older_waiter(self):
        # Two relay connections overlap: the older waiter must not take the
        # lock after the holder stops, or the newer request would be lost.
        holder, _ = self.hold()

        def newer_relay_and_holder_stop(_):
            self.request.write_text('newer')
            holder.close()

        with patch.object(worker.time, 'sleep', side_effect=newer_relay_and_holder_stop):
            with self.assertRaisesRegex(ValueError, '^worker_takeover_superseded$'):
                worker.lock_worker(self.directory, take_over=True)
        self.assertEqual(self.request.read_text(), 'newer')
        handle, _ = worker.lock_worker(self.directory)
        handle.close()

    def test_free_lock_replaces_a_stale_request(self):
        self.request.write_text('stale')
        handle, own = worker.lock_worker(self.directory, take_over=True)
        handle.close()
        self.assertEqual(self.request.read_text(), own)

    def watch(self, own, requested):
        stop = FakeStop()
        original = stop.wait

        def wait(seconds):
            if stop.waits == 2:
                self.request.write_text(requested)
            if stop.waits == 5:
                stop.set()
            return original(seconds)

        stop.wait = wait
        worker.watch_takeover(self.directory, own, stop=stop)
        return stop.waits

    def test_holder_stops_on_another_workers_request(self):
        self.assertEqual(self.watch('own', 'newer'), 4)

    def test_holder_ignores_its_own_request(self):
        self.assertEqual(self.watch('own', 'own'), 6)


class StartupFailureTest(unittest.TestCase):
    def test_named_codes_pass_through(self):
        for code in ('worker_lock_held', 'alignment_model_unavailable', 'stdin_relay_required'):
            self.assertEqual(worker.startup_failure(ValueError(code)), code)

    def test_other_messages_are_withheld(self):
        token = 'a' * 48
        failures = [ValueError('Expecting value near ' + token), KeyError(token),
                    OSError(13, 'denied', '/private/' + token)]
        try:
            json.loads(token + '{')
        except json.JSONDecodeError as error:
            failures.append(error)
        for error in failures:
            text = worker.startup_failure(error)
            self.assertTrue(text.startswith('worker_startup_error '), text)
            self.assertNotIn(token, text)
        self.assertEqual(worker.startup_failure(failures[-1]), 'worker_startup_error JSONDecodeError')

    def test_relay_mode_without_stdin_token_fails_before_locking(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(worker, 'configured_broker_origin'), \
             patch.object(worker, 'lock_worker') as lock, \
             patch.object(worker.sys, 'argv', ['worker.py', '--stop-on-stdin-close', '--work-dir', directory,
                                               '--asr-model', directory, '--diarization-model', directory]):
            with self.assertRaisesRegex(ValueError, '^stdin_relay_required$'):
                worker.main()
        lock.assert_not_called()


if __name__ == '__main__':
    unittest.main()
