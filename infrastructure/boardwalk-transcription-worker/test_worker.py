from contextlib import redirect_stdout
import importlib.util
import io
import json
import multiprocessing
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import os
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch
import worker

BROKER_TEMPLATE = worker.BROKER
REAL_JOB_FITS = worker.job_fits



INPUT_HOST = "input.example.org"
_broker_patch = patch.object(worker, "BROKER", "https://broker.fixture.test/")
_host_patch = patch.object(worker, "INPUT_HOST", INPUT_HOST)
_environment_patch = patch.dict(os.environ, {"BOARDWALK_INPUT_HOST": INPUT_HOST})
_memory_patch = patch.object(worker, "job_fits", return_value=True)
# Never the real lock file: a live worker on this computer would wait for a test.
_lock_directory = tempfile.TemporaryDirectory()
_lock_patch = patch.object(worker, "GPU_LOCK", Path(_lock_directory.name) / "gpu.lock")


def setUpModule():
    _environment_patch.start()
    _host_patch.start()
    _broker_patch.start()
    _memory_patch.start()
    _lock_patch.start()


def tearDownModule():
    _lock_patch.stop()
    _lock_directory.cleanup()
    _memory_patch.stop()
    _broker_patch.stop()
    _host_patch.stop()
    _environment_patch.stop()


def fixture():
    return {'id': 'job', 'leaseToken': 'lease', 'engineRevision': worker.ENGINE,
            'languageCode': 'en-US', 'maxSpeakers': 10, 'durationSeconds': 20,
            'input': {'url': 'https://' + worker.INPUT_HOST + '/outputs/job/preview.mp4?versionId=v1',
                      'versionId': 'v1', 'sizeBytes': 100}}


def alignment_fixture():
    return {'kind': 'alignment', 'id': 'a' * 64, 'leaseToken': '12345678-1234-1234-1234-123456789abc',
            'engine': {'adapterRevision': worker.ALIGNMENT_ADAPTER,
                       'modelRepository': worker.ALIGNMENT_REPOSITORY,
                       'modelRevision': worker.ALIGNMENT_REVISION, 'cacheSha256': 'c' * 64},
            'languageCode': 'es-US', 'durationSeconds': 20,
            'passages': [{'index': 3, 'text': 'Hola María 2026', 'startSeconds': 1,
                          'endSeconds': 8, 'overlappingSpeech': False}],
            'input': fixture()['input']}


def alignment_args(model='model'):
    return SimpleNamespace(alignment_model=Path(model) if model else None,
                           alignment_model_repository=worker.ALIGNMENT_REPOSITORY,
                           alignment_model_revision=worker.ALIGNMENT_REVISION,
                           alignment_cache_sha256='c' * 64,
                           work_dir=None, sounds=Mock(ids=[]), asr_model=None, diarization_model=None)


def final_stage_child(connection, *_):
    connection.send(('stage', 'finalizing'))
    connection.send(('result', [{'text': 'queued result'}]))
    connection.close()


def empty_child(connection, *_):
    connection.close()


def hung_child(connection, *_):
    connection.send(('stage', 'transcribing'))
    while True:
        time.sleep(1)


class RealChildContext:
    def __init__(self, target):
        self.context = multiprocessing.get_context('spawn')
        self.target = target
        self.child = None

    def Pipe(self, **kwargs):
        return self.context.Pipe(**kwargs)

    def Process(self, **kwargs):
        self.child = self.context.Process(target=self.target, args=kwargs['args'])
        return self.child


class ProtocolTest(unittest.TestCase):
    def test_exact_private_version(self):
        self.assertEqual(worker.validate_job(fixture()), fixture())

    def test_rejects_other_hosts_protocols_versions_and_unbounded_inputs(self):
        urls = ['http://' + worker.INPUT_HOST + '/outputs/x?versionId=v1',
                'https://evil.test/outputs/x?versionId=v1',
                'https://' + worker.INPUT_HOST + '.evil.test/outputs/x?versionId=v1',
                'https://user@' + worker.INPUT_HOST + '/outputs/x?versionId=v1',
                'https://' + worker.INPUT_HOST + '/outputs/x?versionId=v2',
                'https://' + worker.INPUT_HOST + '/outputs/x?versionId=v1&versionId=v2']
        for url in urls:
            with self.subTest(url=url):
                job = fixture()
                job['input']['url'] = url
                with self.assertRaises(ValueError):
                    worker.validate_job(job)
        for key, value in [('durationSeconds', float('nan')), ('durationSeconds', 7201),
                           ('maxSpeakers', 101), ('engineRevision', 'paid'), ('languageCode', 'xx')]:
            job = fixture()
            job[key] = value
            with self.assertRaises(ValueError):
                worker.validate_job(job)

    def test_alignment_job_pins_model_media_language_and_bounded_passages(self):
        job = alignment_fixture()
        self.assertEqual(worker.validate_alignment_job(job, alignment_args()), job)
        mutations = [
            lambda value: value['engine'].__setitem__('modelRevision', 'd' * 40),
            lambda value: value.__setitem__('languageCode', 'fr-FR'),
            lambda value: value['passages'][0].__setitem__('endSeconds', 19_000),
            lambda value: value['passages'][0].__setitem__('overlappingSpeech', True),
            lambda value: value['passages'][0].__setitem__('text', ''),
        ]
        for mutate in mutations:
            changed = alignment_fixture()
            mutate(changed)
            with self.assertRaises(ValueError):
                worker.validate_alignment_job(changed, alignment_args())

    def test_alignment_adapter_preserves_staff_tokens_and_rejects_uncertain_timing(self):
        passage = alignment_fixture()['passages'][0]
        item = lambda text, start, end: SimpleNamespace(text=text, start_time=start, end_time=end)
        result = worker.normalized_alignment_items(passage,
            [item('Hola', 0.1, 0.8), item('María', 1, 2), item('2026', 2.2, 3)],
            ['Hola', 'María', '2026'])
        self.assertEqual([word['text'] for word in result], ['Hola', 'María', '2026'])
        self.assertEqual(result[1]['startSeconds'], 2)
        self.assertTrue(all(word['aligned'] for word in result))
        for items, tokens in [
            ([item('Hola', 0.1, 0.1), item('María', 0.1, 0.1), item('2026', 0.1, 0.1)], ['Hola', 'María', '2026']),
            ([item('Hola', 0.8, 0.1), item('María', 1, 2), item('2026', 2.2, 3)], ['Hola', 'María', '2026']),
            ([item('Hola', 0.1, 0.8), item('María', 0.5, 2), item('2026', 2.2, 3)], ['Hola', 'María', '2026']),
            ([item('Hola', 0.1, 0.8), item('María', 1, float('nan')), item('2026', 2.2, 3)], ['Hola', 'María', '2026']),
            ([item('Hola', 0.1, 0.8)], ['Hola']),
            ([item('Changed', 0.1, 0.8), item('María', 1, 2), item('2026', 2.2, 3)], ['Hola', 'María', '2026']),
        ]:
            unavailable = worker.normalized_alignment_items(passage, items, tokens)
            self.assertEqual([word['text'] for word in unavailable], ['Hola', 'María', '2026'])
            self.assertTrue(all(word['aligned'] is False for word in unavailable))

    def test_alignment_keeps_the_place_of_a_short_word_and_the_times_of_its_passage(self):
        item = lambda text, start, end: SimpleNamespace(text=text, start_time=start, end_time=end)
        def times(text, spans, start=10, end=14):
            tokens = text.split()
            return [(word['startSeconds'], word['endSeconds'], word['aligned']) for word in worker.normalized_alignment_items(
                {'text': text, 'startSeconds': start, 'endSeconds': end},
                [item(token, *span) for token, span in zip(tokens, spans)], tokens)]
        # Real output for "years, the United": the short word starts and ends in one 80 ms step.
        self.assertEqual(times('years the United', [(0.88, 1.44), (1.44, 1.44), (1.44, 1.84)]),
                         [(10.88, 11.44, True), (11.44, 11.44, True), (11.44, 11.84, True)])
        # The last step can end after the passage.
        self.assertEqual(times('thank you', [(3.2, 3.6), (3.68, 4.24)]), [(13.2, 13.6, True), (13.68, 14, True)])
        # Rounding never leaves the passage.
        self.assertEqual(times('so', [(0, 4)], 10.0004, 13.9996), [(10.0004, 13.9996, True)])
        # A passage with one word is the time of that word, also when the aligner puts it after the end.
        self.assertEqual(times('Yes,', [(0.4, 0.56)], 10, 10.36), [(10, 10.36, True)])
        # Three words on one spot, or no word with a length: the aligner did not find the text.
        for spans in ([(1, 1)] * 3 + [(1, 2)], [(1, 1), (2, 2)]):
            self.assertFalse(any(aligned for _, _, aligned in times(' '.join(['no'] * len(spans)), spans)))

    @unittest.skipUnless(importlib.util.find_spec('faster_whisper'),
                         'Viewing-copy decode requires the worker runtime')
    def test_alignment_decoder_accepts_wav_and_h264_aac_viewing_copy(self):
        fixture_dir = Path(__file__).with_name('fixtures')
        script = """
import av, json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import worker
fixtures = Path(sys.argv[2])
with av.open(str(fixtures / 'alignment-english-h264-aac.mp4')) as container:
    codecs = [container.streams.audio[0].codec_context.name,
              container.streams.video[0].codec_context.name]
    source_audio = [container.streams.audio[0].codec_context.sample_rate,
                    container.streams.audio[0].codec_context.layout.name]
audio = [worker.decode_alignment_audio(fixtures / name) for name in
         ('alignment-english.wav', 'alignment-english-h264-aac.mp4')]
print(json.dumps({'codecs': codecs, 'sourceAudio': source_audio,
                  'dimensions': [item.ndim for item in audio],
                  'dtypes': [str(item.dtype) for item in audio],
                  'lengths': [len(item) for item in audio]}))
"""
        decoded = json.loads(subprocess.run(
            [sys.executable, '-c', script, str(Path(__file__).parent), str(fixture_dir)],
            check=True, capture_output=True, text=True).stdout)
        self.assertEqual(decoded['codecs'], ['aac', 'h264'])
        self.assertEqual(decoded['sourceAudio'], [48000, 'stereo'])
        self.assertEqual(decoded['dimensions'], [1, 1])
        self.assertEqual(decoded['dtypes'], ['float32', 'float32'])
        self.assertTrue(all(7.1 * 16000 < length < 7.3 * 16000 for length in decoded['lengths']))
        self.assertLess(abs(decoded['lengths'][0] - decoded['lengths'][1]), 1600)

    def test_alignment_adapter_handles_punctuation_repeats_and_numbers_without_rewriting(self):
        item = lambda text, start, end: SimpleNamespace(text=text, start_time=start, end_time=end)
        for text, model_tokens in [('José habló español.', ['José', 'habló', 'español']),
                                   ('go go go', ['go', 'go', 'go']),
                                   ('one 2 3.5', ['one', '2', '35'])]:
            passage = {'text': text, 'startSeconds': 2, 'endSeconds': 8}
            items = [item(token, index, index + .5) for index, token in enumerate(model_tokens)]
            words = worker.normalized_alignment_items(passage, items, model_tokens)
            self.assertEqual([word['text'] for word in words], text.split())
            self.assertTrue(all(word['aligned'] for word in words))

    def test_offline_cache_hash_binds_names_and_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'config.json').write_text('{}', encoding='utf-8')
            first = worker.directory_sha256(root)
            (root / 'config.json').write_text('{"changed":true}', encoding='utf-8')
            self.assertNotEqual(worker.directory_sha256(root), first)
            (root / 'config.json').rename(root / 'renamed.json')
            self.assertNotEqual(worker.directory_sha256(root), first)

    def test_redirects_are_never_followed(self):
        with self.assertRaises(ValueError):
            worker.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://evil.test')

    def test_diarization_preserves_voice_changes_and_order(self):
        words = [{'start': 0, 'end': 1, 'text': 'Hello', 'confidence': 0.87}, {'start': 1, 'end': 2, 'text': 'there'},
                 {'start': 3, 'end': 4, 'text': 'Reply'}]
        segments = worker.assign_speakers(words, [(0, 2, 'A'), (3, 4, 'B')], 2)
        self.assertEqual([x['speaker'] for x in segments], ['spk_0', 'spk_1'])
        self.assertEqual(segments[0]['text'], 'Hello there')
        self.assertEqual(segments[0]['words'][0]['confidence'], 0.87)
        self.assertEqual(segments[1]['startSeconds'], 3)

    def test_zero_length_model_word_gets_bounded_interval(self):
        words = [{'start': 668.85, 'end': 668.85, 'text': 'Retained'}]
        result = worker.assign_speakers(
            words, [(668, 669, 'A')], 2, duration_seconds=3180.650666666667)
        self.assertEqual(result[0]['text'], 'Retained')
        self.assertEqual(result[0]['startSeconds'], 668.85)
        self.assertAlmostEqual(result[0]['endSeconds'], 668.86)
        self.assertAlmostEqual(result[0]['words'][0]['endSeconds'], 668.86)
        self.assertEqual(result[0]['speaker'], 'spk_0')

    def test_invalid_reversed_or_terminal_word_is_not_repaired(self):
        for word, duration in [
            ({'start': 2, 'end': 1, 'text': 'Reversed'}, 20),
            ({'start': 20, 'end': 20, 'text': 'Terminal'}, 20),
        ]:
            with self.subTest(word=word):
                with self.assertRaisesRegex(ValueError, '^local_processing_failed$'):
                    worker.assign_speakers([word], [], 2, duration_seconds=duration)

    def test_no_invented_speaker_when_diarization_missing(self):
        result = worker.assign_speakers([{'start': 0, 'end': 1, 'text': 'Hello'}], [], 2)
        self.assertEqual(result[0]['speaker'], 'unknown')
        self.assertTrue(result[0]['speakerUncertain'])
        self.assertEqual(worker.assign_speakers([], [], 2), [])

    def test_short_passages_retain_every_word_and_boundaries(self):
        words = [{'start': i, 'end': i + 0.8, 'text': 'word'} for i in range(90)]
        segments = worker.assign_speakers(words, [(0, 90, 'A')], 2)
        self.assertEqual(len(segments), 3)
        self.assertEqual(sum(len(segment['words']) for segment in segments), 90)
        self.assertTrue(all(s['endSeconds'] - s['startSeconds'] <= 30 for s in segments))

    def test_unknown_voice_is_not_inferred_from_distant_speech(self):
        result = worker.assign_speakers([{'start': 10, 'end': 11, 'text': 'unclear'}], [(0, 2, 'A')], 2)
        self.assertEqual(result[0]['speaker'], 'unknown')

    def test_overlap_marks_a_passage_and_does_not_cut_it(self):
        def marks(count, *overlaps):
            words = [{'start': i, 'end': i + 1, 'text': 'word'} for i in range(count)]
            result = worker.assign_speakers(words, [(0, 9, 'A')], 2, [(0, 9, 'A'), *((*times, 'B') for times in overlaps)])
            return [(segment['speaker'], len(segment['words']), segment['overlappingSpeech']) for segment in result]
        self.assertEqual(marks(8, (1, 2), (4, 6)), [('spk_0', 8, False)])
        self.assertEqual(marks(8, (1, 2), (4, 7)), [('spk_0', 8, True)])
        self.assertEqual(marks(1, (0, 1)), [('spk_0', 1, True)])
        self.assertEqual(marks(3, (1, 2)), [('spk_0', 3, False)])
        self.assertEqual(worker.overlapping_windows([(0, 2, 'A'), (1, 3, 'A')]), [])

    def test_the_station_is_two_words(self):
        for text, expected in (
                ('NJPBS', 'NJ PBS'), ('NJPBS.', 'NJ PBS.'), ("NJPBS's", "NJ PBS's"), ('njpbs', 'NJ PBS'), ('("NJPBS")', '("NJ PBS")'),
                ('NJPBS-produced', 'NJ PBS-produced'), ('NJPBS/WNET', 'NJ PBS/WNET'), ('PBS', 'PBS'), ('NJPBSX', 'NJPBSX'),
                *((address, address) for address in ('njpbs.org', 'njpbs.org.', 'www.njpbs.org', 'NJPBS.org/news',
                                                     'desk@njpbs.example', 'njpbs@example.org', '@njpbs', '#NJPBS', 'example.org/njpbs'))):
            with self.subTest(text):
                segment, = worker.assign_speakers([{'start': 1, 'end': 2, 'text': ' ' + text, 'confidence': 0.5}], [(0, 3, 'A')], 2)
                self.assertEqual((segment['text'], [word['text'] for word in segment['words']]), (expected, expected.split()))

    def test_the_two_words_of_the_station_stay_in_the_order_of_time(self):
        def times(*words):
            segment, = worker.assign_speakers(
                [{'start': start, 'end': end, 'text': text} for start, end, text in words], [(0, 60, 'A')], 2, None, 60)
            return [(word['startSeconds'], word['endSeconds'], word['text']) for word in segment['words']]
        self.assertEqual(times((1, 2, 'NJPBS,')), [(1, 1.5, 'NJ'), (1.5, 2, 'PBS,')])
        # The model gives some words no length, and a last word can end just after the recording.
        self.assertEqual(times((5, 5, 'NJPBS'), (5, 6, 'news')), [(5, 5, 'NJ'), (5, 5.01, 'PBS'), (5, 6, 'news')])
        self.assertEqual(times((59.95, 60.09, 'NJPBS')), [(59.95, 60, 'NJ'), (60, 60.09, 'PBS')])

    def test_lost_lease_stops_before_checkpoint_request(self):
        class Broker:
            def call(self, *_):
                raise AssertionError('must not make request')
        lease = worker.Lease(Broker(), fixture())
        lease.lost.set()
        with self.assertRaises(worker.LeaseLost):
            lease.checkpoint('finalizing')

    def test_hung_model_lease_has_a_deadline(self):
        lease = worker.Lease(None, fixture())
        lease.deadline = 0
        with self.assertRaises(worker.JobTimedOut):
            lease.check()

    def test_lease_loss_terminates_only_owned_model_child_without_credentials(self):
        context = Mock()
        receive, send = Mock(), Mock()
        context.Pipe.return_value = (receive, send)
        child = context.Process.return_value
        child.is_alive.return_value = True
        lease = Mock()
        lease.check.side_effect = worker.LeaseLost()
        with patch.object(worker.multiprocessing, 'get_context', return_value=context):
            with self.assertRaises(worker.LeaseLost):
                worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer')
        child.terminate.assert_called_once()
        child.kill.assert_called_once()
        settings = context.Process.call_args.kwargs['args'][2]
        self.assertEqual(set(settings), {'languageCode', 'maxSpeakers', 'durationSeconds', 'detectLanguage'})
        receive.close.assert_called_once()

    def test_gives_the_job_back_when_other_work_fills_the_memory(self):
        lease = worker.Lease(Mock(), fixture())
        def fits():
            self.assertFalse(worker.gpu_is_free())
            return False
        with patch.object(worker, 'job_fits', side_effect=fits), patch.object(worker, 'supervise_child') as child, \
             self.assertRaisesRegex(ValueError, 'worker_busy'):
            worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer')
        child.assert_not_called()
        self.assertTrue(worker.gpu_is_free())

    def test_gives_the_job_back_when_other_work_takes_the_memory_of_a_run(self):
        lease = worker.Lease(Mock(), fixture())
        with patch.object(worker, 'job_fits', side_effect=[True, True, False]), \
             patch.object(worker, 'supervise_child', return_value=None) as child, redirect_stdout(io.StringIO()), \
             self.assertRaisesRegex(ValueError, 'worker_busy'):
            worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer')
        self.assertEqual(child.call_count, 2)

    def test_names_a_job_that_went_back_and_does_not_run_it_again(self):
        for job in (fixture(), {**fixture(), 'kind': 'alignment'}):
            broker, state = Mock(), {}
            args = Mock(work_dir=None, asr_model=None, diarization_model=None, alignment_model=None)
            output = io.StringIO()
            with patch.object(worker, 'download'), patch.object(worker, 'validate_alignment_job'), \
                 patch.object(worker, 'run_inference', side_effect=ValueError('worker_busy')) as run, \
                 patch.object(worker, 'align_in_process', side_effect=ValueError('worker_busy')), redirect_stdout(output):
                worker.run_job(broker, job, args, attempt_state=state)
                # The answer to Fail can get lost, and the next claim returns the same job.
                worker.run_job(broker, job, args, attempt_state=state)
            self.assertLessEqual(run.call_count, 1)
            fails = [call.args[1]['errorCode'] for call in broker.call.call_args_list if call.args[0] == 'Fail']
            self.assertEqual(fails, ['worker_busy'] * 2)
            self.assertIn('Worker job handed back: job ', output.getvalue())

    def test_claims_as_busy_when_other_work_fills_the_memory(self):
        for fits, body in ((True, {'names': True}), (False, {'busy': True})):
            broker = Mock()
            broker.call.return_value = {'job': None}
            with patch.object(worker, 'job_fits', return_value=fits):
                worker.poll_jobs(broker, Mock(sounds=Mock(ids=[])), once=True)
            broker.call.assert_called_once_with('Claim', body)

    def desk(self, **answer):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / 'desk.json'
        path.write_text(json.dumps({'sampled_at': int(time.time()), 'start': True, 'step_aside': False, **answer}))
        return patch.object(worker, 'DESK_FILE', str(path))

    def test_claims_as_busy_when_the_desktop_does_not_say_yes(self):
        for desk, body in ((self.desk(), {'names': True}), (self.desk(start=False), {'busy': True}),
                           (self.desk(sampled_at=int(time.time()) - 60), {'busy': True}), (self.desk(sampled_at=None), {'busy': True}), (self.desk(sampled_at=10 ** 400), {'busy': True}),
                           (patch.object(worker, 'DESK_FILE', '/missing/desk.json'), {'busy': True})):
            broker = Mock()
            broker.call.return_value = {'job': None}
            with self.subTest(body=body), desk:
                worker.poll_jobs(broker, Mock(sounds=Mock(ids=[])), once=True)
            broker.call.assert_called_once_with('Claim', body)

    def test_gives_the_job_back_when_the_desktop_needs_the_computer(self):
        for answer, outcome in (({'step_aside': True}, 'worker_busy'), ({'step_aside': True, 'sampled_at': 1}, None)):
            child, receive = Mock(pid=5), Mock()
            child.is_alive.side_effect = [True, False]
            receive.poll.return_value, receive.recv.return_value = True, ('result', 'words')
            context = Mock()
            context.Pipe.return_value = (receive, Mock())
            context.Process.return_value = child
            with self.subTest(answer=answer), self.desk(**answer), patch.object(worker.multiprocessing, 'get_context', return_value=context):
                if outcome:
                    with self.assertRaisesRegex(ValueError, outcome):
                        worker.supervise_child(None, (), Mock(), 'local_processing_failed')
                    child.terminate.assert_called_once()
                else:
                    self.assertEqual(worker.supervise_child(None, (), Mock(), 'local_processing_failed'), 'words')

    def test_memory_limits_for_shared_and_separate_gpu_memory(self):
        gib = 1024 ** 3
        for system, gpu, shared, fits in (
                (20 * gib, 20 * gib, True, True), (60 * gib, 19 * gib, True, False), (19 * gib, 60 * gib, True, False),
                (10 * gib, 10 * gib, False, True), (40 * gib, 9 * gib, False, False), (9 * gib, 16 * gib, False, False)):
            with self.subTest(system=system, gpu=gpu, shared=shared), \
                 patch.object(worker, 'free_memory', return_value=(system, gpu, shared)):
                self.assertEqual(REAL_JOB_FITS(), fits)

    def test_reads_nvidia_memory_and_refuses_a_host_without_a_gpu(self):
        with patch.object(worker.Path, 'glob', return_value=[]):
            with patch.object(worker.subprocess, 'run', return_value=Mock(stdout='14565\n')):
                self.assertEqual(worker.free_memory()[1:], (14565 * 1024 ** 2, False))
            for failure in ({'side_effect': FileNotFoundError()}, {'return_value': Mock(stdout='')}):
                with patch.object(worker.subprocess, 'run', **failure), self.assertRaisesRegex(ValueError, 'gpu_unavailable'):
                    worker.free_memory()

    def test_child_out_of_gpu_memory_starts_again_and_other_errors_fail(self):
        for text in ('HIP out of memory. Tried to allocate 2 GiB', 'CUDA failed with error out of memory'):
            for child, function in ((worker.inference_child, 'transcribe'), (worker.alignment_child, 'align_passages')):
                connection = Mock()
                arguments = (connection, 'input', {}, None, None)[:5 if function == 'transcribe' else 4]
                with self.subTest(text=text, function=function), patch.object(worker, function, side_effect=RuntimeError(text)):
                    child(*arguments)
                connection.send.assert_called_once_with(('memory', None))
        connection = Mock()
        with patch.object(worker, 'transcribe', side_effect=RuntimeError('HIP error: invalid device')):
            worker.inference_child(connection, 'input', {}, None, None)
        connection.send.assert_called_once_with(('error', 'local_processing_failed'))
        with patch.object(worker, 'supervise_child', side_effect=[None, []]) as child, redirect_stdout(io.StringIO()):
            self.assertEqual(worker.transcribe_in_process('input', fixture(), Mock(), 'asr', 'diarizer'), [])
        self.assertEqual(child.call_count, 2)

    def test_cache_hash_does_not_depend_on_file_name_case_order(self):
        with tempfile.TemporaryDirectory() as directory:
            for name in ('config.json', 'README.md', 'vocab.json'):
                Path(directory, name).write_text(name)
            # The value that Windows, which orders names without regard to case, gives for these files.
            self.assertEqual(worker.directory_sha256(directory), '4d70f61781758e25f67d4f40cf18999704428f61c26d93f9d0181380b07e9213')

    def test_real_child_result_survives_finalizing_heartbeat_after_exit(self):
        context = RealChildContext(final_stage_child)
        lease = Mock()
        def heartbeat(_stage):
            context.child.join(timeout=5)
            self.assertEqual(context.child.exitcode, 0)
        lease.checkpoint.side_effect = heartbeat
        with patch.object(worker.multiprocessing, 'get_context', return_value=context):
            result = worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer')
        self.assertEqual(result, [{'text': 'queued result'}])
        self.assertFalse(context.child.is_alive())

    def test_real_child_exit_without_result_is_a_controlled_failure(self):
        context = RealChildContext(empty_child)
        with patch.object(worker.multiprocessing, 'get_context', return_value=context):
            with self.assertRaisesRegex(ValueError, '^local_processing_failed$'):
                worker.transcribe_in_process('input', fixture(), Mock(), 'asr', 'diarizer')
        self.assertFalse(context.child.is_alive())

    def test_real_hung_child_is_reaped_and_owned_attempt_failed(self):
        context = RealChildContext(hung_child)
        broker = Mock()
        args = Mock(work_dir=None, asr_model=None, diarization_model=None)
        with patch.object(worker.multiprocessing, 'get_context', return_value=context), patch.object(worker, 'download'):
            worker.run_job(broker, fixture(), args, deadline=time.monotonic() + 0.5)
        self.assertFalse(context.child.is_alive())
        failures = [call for call in broker.call.call_args_list if call.args[0] == 'Fail']
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0].args[1], {'jobId': 'job', 'leaseToken': 'lease', 'errorCode': 'local_processing_failed'})
        self.assertNotIn('Complete', [call.args[0] for call in broker.call.call_args_list])

    def test_heartbeat_timeout_stops_renewal_without_claiming_revocation(self):
        broker = Mock()
        lease = worker.Lease(broker, fixture(), deadline=0)
        lease.done.wait = Mock(return_value=False)
        lease.heartbeat()
        self.assertFalse(lease.lost.is_set())
        broker.call.assert_not_called()

    def test_recovered_timed_out_lease_does_not_restart_after_lost_fail_response(self):
        with patch.object(worker.time, 'monotonic', return_value=10):
            attempt = worker.resume_attempt(fixture())
        with patch.object(worker.time, 'monotonic', return_value=1000):
            self.assertEqual(worker.resume_attempt(fixture(), attempt), attempt)
            other = {**fixture(), 'leaseToken': 'new-lease'}
            self.assertGreater(worker.resume_attempt(other, attempt)[1], 1000)
        broker = Mock()
        broker.call.side_effect = [TimeoutError(), {}]
        args = Mock(work_dir=None, asr_model=None, diarization_model=None)
        with patch.object(worker, 'transcribe_in_process') as inference:
            with self.assertRaises(TimeoutError):
                worker.run_job(broker, fixture(), args, deadline=0)
            worker.run_job(broker, fixture(), args, deadline=0)
            inference.assert_not_called()
        self.assertEqual([call.args[0] for call in broker.call.call_args_list], ['Fail', 'Fail'])

    def test_actual_revocation_does_not_send_fail(self):
        broker = Mock()
        broker.call.side_effect = worker.LeaseLost()
        worker.run_job(broker, fixture(), Mock(work_dir=None, asr_model=None, diarization_model=None))
        self.assertEqual([call.args[0] for call in broker.call.call_args_list], ['Heartbeat'])

    def test_completion_http_rejection_is_distinct_from_ambiguous_or_revoked(self):
        broker = worker.Broker('a' * 48)
        broker.http = Mock()
        for status, expected in [(400, worker.CompletionRejected), (413, worker.CompletionRejected),
                                 (500, RuntimeError), (503, RuntimeError), (408, RuntimeError),
                                 (401, worker.LeaseLost), (403, worker.LeaseLost), (409, worker.LeaseLost)]:
            with self.subTest(status=status):
                broker.http.open.side_effect = worker.urllib.error.HTTPError('https://example.invalid', status, 'private', {}, None)
                with self.assertRaises(expected):
                    broker.call('Complete', {})

    def test_broker_uses_rate_limited_cms_edge(self):
        self.assertEqual(BROKER_TEMPLATE, 'https://api.example.org/')

    def test_broker_identifies_worker_at_cms_edge(self):
        broker = worker.Broker('a' * 48)
        response = MagicMock()
        response.read.return_value = b'{}'
        broker.http = Mock()
        broker.http.open.return_value = response
        response.__enter__.return_value = response
        broker.call('Claim', {})
        request = broker.http.open.call_args.args[0]
        self.assertEqual(request.get_header('User-agent'), worker.USER_AGENT)

    def test_empty_claims_back_off_and_work_resets_the_delay(self):
        class StopAfterWaits:
            def __init__(self):
                self.delays = []

            def is_set(self):
                return len(self.delays) == 7

            def wait(self, delay):
                self.delays.append(delay)

        stop = StopAfterWaits()
        broker = Mock()
        broker.call.side_effect = [{}] * 6 + [{'job': fixture()}, {}]
        with patch.object(worker, 'run_job') as run_job:
            worker.poll_jobs(broker, Mock(sounds=Mock(ids=[])), stop=stop)
        self.assertEqual(stop.delays, [30, 60, 60, 60, 60, 60, 30])
        run_job.assert_called_once()

    def test_invalid_completion_serialization_is_rejected_before_http(self):
        broker = worker.Broker('a' * 48)
        broker.http = Mock()
        for body in [{'value': float('nan')}, {'value': object()}, {'value': 'x' * 100}]:
            with patch.object(worker, 'MAX_RESULT', 50):
                with self.assertRaises(worker.CompletionRejected):
                    broker.call('Complete', body)
        broker.http.open.assert_not_called()

    def test_rejected_completion_retries_only_fail_after_lost_response(self):
        broker = Mock()
        calls = []
        def call(action, _body):
            calls.append(action)
            if action == 'Complete':
                raise worker.CompletionRejected('local_processing_failed')
            if action == 'Fail' and calls.count('Fail') == 1:
                raise TimeoutError()
            return {}
        broker.call.side_effect = call
        job = fixture()
        attempt = worker.resume_attempt(job)
        args = Mock(work_dir=None, asr_model=None, diarization_model=None)
        with patch.object(worker, 'download'), patch.object(worker, 'transcribe_in_process', return_value={'segments': []}) as inference:
            with self.assertRaises(TimeoutError):
                worker.run_job(broker, job, args, deadline=attempt[1], attempt_state=attempt[2])
            recovered = worker.resume_attempt(job, attempt)
            worker.run_job(broker, job, args, deadline=recovered[1], attempt_state=recovered[2])
            inference.assert_called_once()
        self.assertEqual(calls, ['Heartbeat', 'Complete', 'Fail', 'Fail'])
        self.assertEqual(worker.resume_attempt({**job, 'leaseToken': 'other'}, attempt)[2], {})

    def test_uncertain_or_revoked_completion_never_marks_job_failed(self):
        for error in (TimeoutError(), RuntimeError('broker_unavailable'), worker.LeaseLost()):
            with self.subTest(error=type(error).__name__):
                calls = []
                def call(action, _body):
                    calls.append(action)
                    if action == 'Complete':
                        raise error
                    return {}
                broker = Mock()
                broker.call.side_effect = call
                state = {}
                args = Mock(work_dir=None, asr_model=None, diarization_model=None)
                with patch.object(worker, 'download'), patch.object(worker, 'transcribe_in_process', return_value={'segments': []}):
                    worker.run_job(broker, fixture(), args, attempt_state=state)
                self.assertIn('Complete', calls)
                self.assertNotIn('Fail', calls)
                self.assertNotIn('failure', state)


def lock_holding_child(connection, *_):
    connection.send(('result', os.getpid()))
    time.sleep(60)


class GpuLockTests(unittest.TestCase):
    def hold(self):
        handle = worker.open_gpu_lock()
        self.addCleanup(lambda: os.close(handle))
        worker.fcntl.flock(handle, worker.fcntl.LOCK_EX)
        return handle

    def test_gives_the_job_back_when_another_gpu_job_runs(self):
        other = self.hold()
        lease = worker.Lease(Mock(), fixture())
        with patch.object(lease.lost, 'wait') as wait, patch.object(worker, 'supervise_child', return_value=[]) as child:
            with self.assertRaisesRegex(ValueError, 'worker_busy'):
                worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer')
            child.assert_not_called()
            # A worker that only looks at the lock is gone at the second try.
            wait.side_effect = lambda _: worker.fcntl.flock(other, worker.fcntl.LOCK_UN)
            self.assertEqual(worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer'), [])

    def test_a_lost_lease_ends_the_wait(self):
        self.hold()
        lease = worker.Lease(Mock(), fixture())
        with patch.object(lease.lost, 'wait', side_effect=lambda _: lease.lost.set()), \
             patch.object(worker, 'supervise_child') as child, redirect_stdout(io.StringIO()), \
             self.assertRaises(worker.LeaseLost):
            worker.transcribe_in_process('input', fixture(), lease, 'asr', 'diarizer')
        child.assert_not_called()

    def test_claims_as_busy_while_another_job_has_the_gpu(self):
        other = self.hold()
        for body in ({'busy': True}, {'names': True}):
            broker = Mock()
            broker.call.return_value = {'job': None}
            worker.poll_jobs(broker, Mock(sounds=Mock(ids=[])), once=True)
            broker.call.assert_called_once_with('Claim', body)
            worker.fcntl.flock(other, worker.fcntl.LOCK_UN)

    def test_the_process_on_the_gpu_keeps_the_lock_when_the_worker_dies(self):
        receive, send = multiprocessing.Pipe(duplex=False)
        with worker.gpu_turn(Mock()) as lock:
            child = multiprocessing.get_context('spawn').Process(target=lock_holding_child, args=(send, lock))
            child.start()
            self.addCleanup(child.kill)
            self.assertTrue(receive.poll(30))
        self.assertFalse(worker.gpu_is_free())
        child.kill()
        child.join()
        self.assertTrue(worker.gpu_is_free())

    def test_every_user_can_open_the_lock_file(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(worker, 'GPU_LOCK', Path(directory) / 'gpu.lock'):
            before = os.umask(0o077)
            try:
                self.assertTrue(worker.gpu_is_free())
            finally:
                os.umask(before)
            self.assertEqual(worker.GPU_LOCK.stat().st_mode & 0o777, 0o644)


def names_fixture(**fields):
    job = {**alignment_fixture(), 'kind': 'names',
           'passages': [{'index': 3, 'startSeconds': 1, 'endSeconds': 8, 'names': ['Ada Example', 'Ben Sample']}]}
    del job['engine']
    return {**job, **fields}


class NamesJobTests(unittest.TestCase):
    def test_refuses_passages_that_boardwalk_never_sends(self):
        self.assertEqual(worker.validate_names_job(names_fixture()), names_fixture())
        good = names_fixture()['passages'][0]
        for passages in ([], None, [good] * 101, [{**good, 'endSeconds': 1}], [{**good, 'endSeconds': 22}],
                         [{**good, 'startSeconds': None}], [{**good, 'names': []}], [{**good, 'names': ['a'] * 16}],
                         [{**good, 'names': ['a' * 201]}], [{'index': 3}]):
            with self.subTest(passages=passages), self.assertRaisesRegex(ValueError, 'names_input_failed'):
                worker.validate_names_job(names_fixture(passages=passages))
        with self.assertRaisesRegex(ValueError, 'names_input_failed'):
            worker.validate_names_job(names_fixture(languageCode='fr-FR'))

    def test_only_a_names_job_gives_names_to_the_model(self):
        model, lease = Mock(), Mock()
        model.transcribe.return_value = ([], None)
        worker.decode_words(model, [0] * 160000, 'en', lease)
        self.assertNotIn('hotwords', model.transcribe.call_args.kwargs)
        worker.decode_words(model, [0] * 160000, 'en', lease, 1, 8, ['Ada Example', 'Ben Sample'])
        self.assertEqual(model.transcribe.call_args.kwargs['hotwords'], 'Ada Example, Ben Sample')
        self.assertEqual(len(model.transcribe.call_args.args[0]), 7 * 16000)

    def test_sends_the_text_of_the_passages_and_no_transcript(self):
        broker, output = Mock(), io.StringIO()
        broker.call.return_value = {}
        heard = [{'index': 3, 'text': 'Ada Example'}]
        with patch.object(worker, 'download'), patch.object(worker, 'run_inference', return_value=heard), \
             redirect_stdout(output):
            worker.run_job(broker, names_fixture(), alignment_args())
        self.assertEqual(broker.call.call_args.args, ('Complete', {
            'jobId': names_fixture()['id'], 'leaseToken': names_fixture()['leaseToken'], 'kind': 'names', 'passages': heard}))
        self.assertRegex(output.getvalue(), r'Worker job completed: \S+ names after')

    def test_reports_a_fixed_code(self):
        for error, code in ((RuntimeError('secret'), 'names_processing_failed'), (ValueError('worker_busy'), 'worker_busy')):
            broker = Mock()
            with patch.object(worker, 'download'), patch.object(worker, 'run_inference', side_effect=error), \
                 redirect_stdout(io.StringIO()):
                worker.run_job(broker, names_fixture(), alignment_args())
            self.assertEqual(broker.call.call_args.args[0], 'Fail')
            self.assertEqual(broker.call.call_args.args[1]['errorCode'], code)


class RepeatedWordsTests(unittest.TestCase):
    def test_refuses_a_repeated_word_and_keeps_real_speech(self):
        for case in json.loads(Path(__file__).with_name('fixtures').joinpath('repeated-words.json').read_text()):
            words = (case['text'].split() + case['word'].split() * case['times']) * case['repeat']
            with self.subTest(case['name']):
                self.assertEqual(worker.repeats_one_word([{'text': ' ' + word} for word in words]), case['ruined'])
        self.assertFalse(worker.repeats_one_word([]))

    def test_a_ruined_transcript_is_a_failed_attempt(self):
        connection = Mock()
        with patch.object(worker, 'transcribe', side_effect=ValueError('repeated_words')):
            worker.inference_child(connection, 'input', {}, None, None)
        connection.send.assert_called_once_with(('error', 'repeated_words'))
        broker = Mock()
        args = Mock(work_dir=None, asr_model=None, diarization_model=None)
        with patch.object(worker, 'download'), redirect_stdout(io.StringIO()), \
             patch.object(worker, 'transcribe_in_process', side_effect=ValueError('repeated_words')):
            worker.run_job(broker, fixture(), args)
        self.assertEqual(broker.call.call_args.args,
                         ('Fail', {'jobId': 'job', 'leaseToken': 'lease', 'errorCode': 'repeated_words'}))
        self.assertNotIn('Complete', [call.args[0] for call in broker.call.call_args_list])


def spoken(text, start=0.0):
    return [{'text': ' ' + word, 'start': start + index, 'end': start + index + 0.5, 'confidence': 0.9}
            for index, word in enumerate(text.split())]


class LoopedPhraseTests(unittest.TestCase):
    def test_finds_a_phrase_that_loops_and_its_place(self):
        for case in json.loads(Path(__file__).with_name('fixtures').joinpath('looped-phrases.json').read_text()):
            before, phrase = len(case['before'].split()), len(case['phrase'].split()) * case['times']
            words = spoken(' '.join([case['before'], *[case['phrase']] * case['times'], case['after']]))
            with self.subTest(case['name']):
                self.assertEqual(worker.looped_passages(words), [(before, before + phrase)] if case['looped'] else [])
        self.assertEqual(worker.looped_passages([]), [])
        # A repeat that stops halfway belongs to the passage, unless its words start the next loop.
        self.assertEqual(worker.looped_passages(spoken('we are here ' * 4 + 'we are gone')), [(0, 14)])
        self.assertEqual(worker.looped_passages(spoken('we are here ' * 4 + 'we need help ' * 4)), [(0, 12), (12, 24)])

    def test_decodes_only_the_looped_passages_again(self):
        loop = 'we are here ' * 4
        words = spoken('good evening ' + loop + 'and now ' + loop)
        heard = []

        def decode(start, end, left_out):
            heard.append((start, end))
            return spoken('the real words', start)

        fixed, looped = worker.repair_loops(words, decode, 30.0, [])
        self.assertEqual(''.join(word['text'] for word in fixed), ' good evening the real words and now the real words')
        # From the end of the word before the loop to the start of the word after it, or to the end of the recording.
        self.assertEqual(heard, [(1.5, 14.0), (15.5, 30.0)])
        self.assertEqual(looped, 0)
        heard.clear()
        worker.repair_loops(spoken('we are here ' * 4 + 'they need help ' * 4), decode, 30.0, [])
        self.assertEqual(heard, [(0.0, 12.0), (12.0, 30.0)])

    def test_keeps_and_marks_a_passage_that_still_loops(self):
        words = spoken('good evening ' + 'we are here ' * 4 + 'and now')
        crowded = [{**word, 'start': 1.6, 'end': 1.6} if index >= 2 else word for index, word in enumerate(words)]
        # The second try can hear nothing. The last passage has no time for its words, so there is no second try.
        for words, again in ((words, spoken('we are here ' * 5)), (words, []), (crowded, AssertionError())):
            fixed, looped = worker.repair_loops(words, Mock(side_effect=[again]), 30.0, [])
            self.assertEqual([word['text'] for word in fixed], [word['text'] for word in words])
            self.assertEqual([word['confidence'] for word in fixed], [0.9] * 2 + [0.0] * 12 + [0.9] * 2)
            self.assertEqual(looped, 12)
        self.assertEqual(worker.transcript([], fixture(), looped=12)['loopedWords'], 12)

    def test_a_passage_is_decoded_alone_with_its_own_times(self):
        part = SimpleNamespace(start=0.5, end=2.4, no_speech_prob=0.0, words=[
            SimpleNamespace(start=0.5, end=1.0, word=' one', probability=0.8), SimpleNamespace(start=1.5, end=2.4, word=' two', probability=0.7)])
        model = Mock()
        model.transcribe.return_value = ([part], None)
        audio = list(range(16000 * 10))
        words = worker.decode_words(model, audio, 'en', Mock(), 4.0, 6.0)
        self.assertEqual([(word['start'], word['end'], word['text']) for word in words], [(4.5, 5.0, ' one'), (5.5, 6.0, ' two')])
        self.assertEqual(model.transcribe.call_args.args[0], audio[64000:96000])
        self.assertIs(model.transcribe.call_args.kwargs['condition_on_previous_text'], False)
        # A recording of less than a second still has its words.
        self.assertEqual(len(worker.decode_words(model, audio[:12000], 'en', Mock())), 2)
        # A last word that starts or ends just after the recording keeps its length, or the whole attempt fails.
        for start in (0.0, 8.0):
            part.words[1].start, part.words[1].end = 10.0 - start, 10.05 - start
            last = worker.decode_words(model, audio, 'en', Mock(), start, 10.0)[-1]
            self.assertAlmostEqual(last['start'], 10.0)
            self.assertAlmostEqual(last['end'], 10.05)
            self.assertEqual(model.transcribe.call_args.args[0], audio[int(start * 16000):])


def heard_segment(*pieces, start=0.0, no_speech=0.0, seconds=None):
    return SimpleNamespace(start=start, end=start + (seconds or len(pieces)), no_speech_prob=no_speech, words=[SimpleNamespace(start=start + index, end=start + index + 0.5, word=piece, probability=0.9)
                                  for index, piece in enumerate(pieces)])


class WordPieceTests(unittest.TestCase):
    # The pieces come from the word splitter of faster-whisper 1.2.1 with the vocabulary of large-v3.
    def decode(self, *segments):
        model = Mock()
        model.transcribe.return_value = (segments, None)
        return worker.decode_words(model, [0] * 16000 * 60, 'en', Mock())

    def test_pieces_become_the_words_that_the_model_wrote(self):
        for pieces, expected in (
                ((' The', ' full', '-time,', ' state', '-of', '-the', '-art', ' plan'), 'The full-time, state-of-the-art plan'),
                ((' cost', ' $4', ',000', ' or', ' 90', '%', ' of', ' 3', '.4', ' in', ' the', ' U', '.S.', ' at', ' 9', ':30.'),
                 'cost $4,000 or 90% of 3.4 in the U.S. at 9:30.'),
                ((' centro', '-norte.', ' ¿Cuánto?', ' ¡Un', ' 3', ',5', '%!', ' Sí.'), 'centro-norte. ¿Cuánto? ¡Un 3,5%! Sí.'),
                ((' news', '@example', '.org', ' and', '/or', ' (well', '-known)'), 'news@example.org and/or (well-known)'),
                ((' said', ' --', ' yes.'), 'said -- yes.')):
            with self.subTest(expected):
                segment, = worker.assign_speakers(worker.join_pieces(self.decode(heard_segment(*pieces))), [], 2)
                self.assertEqual([word['text'] for word in segment['words']], expected.split())
                self.assertEqual(segment['text'], expected)

    def test_a_joined_word_has_the_time_of_all_pieces_and_the_lowest_confidence(self):
        pieces = self.decode(heard_segment(' the', ' state', '-of', '-art', ' plan'))
        pieces[2]['confidence'] = 0.4
        self.assertEqual(worker.join_pieces(pieces)[1],
                         {'text': ' state-of-art', 'start': 1.0, 'end': 3.5, 'confidence': 0.4})
        self.assertEqual(worker.join_pieces([]), [])

    def test_a_segment_starts_a_new_word(self):
        # Without its space, a line of dialogue looks like the rest of a word.
        words = worker.join_pieces(self.decode(heard_segment('-Yes,', ' sir.'), heard_segment('-No,', ' sir.', start=5.0)))
        self.assertEqual([word['text'] for word in words], [' -Yes,', ' sir.', ' -No,', ' sir.'])

    def test_a_word_stays_whole_where_the_speaker_changes(self):
        words = worker.join_pieces(self.decode(heard_segment(' full', '-time', ' yes')))
        result = worker.assign_speakers(words, [(0, 1.1, 'A'), (1.1, 3, 'B')], 2)
        self.assertEqual([(segment['speaker'], segment['text']) for segment in result],
                         [('spk_0', 'full-time'), ('spk_1', 'yes')])

    def test_a_loop_inside_one_word_is_still_found(self):
        pieces = self.decode(heard_segment(' ha', *['-ha'] * 14))
        self.assertEqual(worker.looped_passages(pieces), [(0, 15)])
        fixed, looped = worker.repair_loops(pieces, Mock(return_value=[]), 60.0, [])
        self.assertEqual(looped, 15)
        word, = worker.join_pieces(fixed)
        self.assertEqual((word['text'], word['confidence']), (' ha' + '-ha' * 14, 0.0))
        # Boardwalk counts whole words, so the worker has to see this too.
        pieces = self.decode(heard_segment(*[' uh', '-huh'] * 40))
        self.assertFalse(worker.repeats_one_word(pieces))
        self.assertTrue(worker.repeats_one_word(worker.join_pieces(pieces)))


class NoSpeechTests(unittest.TestCase):
    def decode(self, *segments, start=0.0, end=100.0):
        model, left_out = Mock(), []
        model.transcribe.return_value = (segments, None)
        return worker.decode_words(model, [0] * 16000 * 100, 'en', Mock(), start, end, left_out=left_out), left_out

    def test_leaves_out_a_segment_where_nobody_speaks(self):
        invented = heard_segment(' Thank', ' you.', start=2.0, no_speech=0.7, seconds=1.4)
        real = heard_segment(' Hello.', no_speech=0.69)
        words, left_out = self.decode(real, invented, start=10.0)
        self.assertEqual([word['text'] for word in words], [' Hello.'])
        # The model also judged the sound around the segment, but only what it heard in this try.
        self.assertEqual(left_out, [(10.0, 43.4)])
        self.assertEqual(self.decode(invented, start=60.0, end=70.0)[1], [(60.0, 70.0)])

    def test_a_longer_segment_has_speech(self):
        for pieces, seconds, stays in (
                ((' Thank', ' you.'), 0.5, False), ((' Climate', ' change', ' is', ' making', ' more', ' storms.'), 6.4, True),
                ((' We', ' go', ' to', ' the', ' old', ' town.'), 1.0, True), ((' It', ' is', ' done.'), 1.5, True),
                ((' a', ' full', '-time', ' job', ' for', ' us'), 1.0, False)):
            with self.subTest(pieces=pieces, seconds=seconds):
                words, left_out = self.decode(heard_segment(*pieces, no_speech=0.85, seconds=seconds))
                self.assertEqual((len(words), len(left_out)), (len(pieces), 0) if stays else (0, 1))

    def test_sound_without_speech_is_not_missed_speech(self):
        words, left_out = self.decode(heard_segment(' Thank', ' you.', no_speech=0.9, seconds=1.4))
        self.assertEqual(worker.missed_speech_seconds(words, [(0, 28)], left_out), 0)
        # The segment says nothing about speech that the model skipped much later.
        self.assertEqual(worker.missed_speech_seconds(words, [(0, 28), (40, 90)], left_out), 50)
        # Music from 0 to 25, then talk. The model skips the talk from 60 to 80, far from the music.
        words = spoken('we talk here', 25.0) + spoken('and here', 58.0) + spoken('and there', 80.0)
        speech = [(0, 28), (58, 82)]
        self.assertEqual(worker.missed_speech_seconds(words, speech), 25)
        self.assertEqual(worker.missed_speech_seconds(words, speech, [(0.0, 42.0)]), 20.5)


def segments_of(*texts, start=0.0):
    words = []
    for text in texts:
        words += spoken(text, start + len(words))
        words[-len(text.split())]['startsSegment'] = True
    return words


def timed(text):
    """Words from a line such as "our night:0.14:0.11". The numbers are the seconds and the confidence. ~ is a pause."""
    words, at = [], 0.0
    for part in text.split():
        if part == '~':
            at += 1.7
            continue
        spoken_word, seconds, confidence = (part.split(':') + ['0.5', '1.0'])[:3] if ':' in part else (part, 0.5, 1.0)
        words.append({'text': ' ' + spoken_word, 'start': at, 'end': round(at + float(seconds), 2), 'confidence': float(confidence)})
        at = words[-1]['end']
    return words


class InventedWordsTests(unittest.TestCase):
    def left(self, clean, text):
        return ''.join(word['text'] for word in clean(timed(text))).strip()

    def test_drops_a_repeat_that_the_model_adds(self):
        for text, expected in (
                ('new facilities. facilities.:0.14:0.11 They', 'new facilities. They'), ('the Northeast. East.:0.2:0.05', 'the Northeast.'),
                ('a bill. bill.:0.3:0.12', 'a bill.'), ('late tonight. night.:0.2:0.01 We', 'late tonight. We'),
                ('ran ran:0.08:0.25 off', 'ran off'), ('our our:0.01:0.98 plan', 'our plan'),
                ('bill bill:0.1:0.1 bill:0.1:0.1 is', 'bill is')):
            with self.subTest(text):
                self.assertEqual(self.left(worker.without_echoes, text), expected)

    def test_a_short_doubtful_ending_goes_when_it_starts_a_segment(self):
        for ending, stays in (('new:0.04:0.03', False), ('new:0.2:0.03', True), ('new:0.04:0.3', True)):
            words = timed(f'everybody they knew {ending} it')
            words[3]['startsSegment'] = True
            with self.subTest(ending):
                self.assertEqual(len(worker.without_echoes(words)), 5 if stays else 4)

    def test_keeps_a_real_repeat(self):
        for text in ('the:0.52:1.0 the:0.3:0.99 plan', 'they they:0.4:1.0 go', 'with with:0.38:0.96 us', 'Absolutely. ~ Absolutely.:0.5:0.4',
                     'this is:0.1:0.2 it', 'her husband and:0.12:0.4 son', 'her husband. And:0.2:0.5 then', 'they knew new:0.04:0.03 it', 'we stand and:0.05:0.9 wait', 'so:0.5:0.9 many:0.1:0.2',
                     # The words of a loop that stays.
                     'no:0.5:0 no:0.5:0 no:0.02:0'):
            with self.subTest(text):
                self.assertEqual(self.left(worker.without_echoes, text), ''.join(word['text'] for word in timed(text)).strip())

    def test_drops_words_without_time(self):
        for text, expected in (
                ('since the storm. Khan,:0 University:0.01 Coastal:0.03 change is', 'since the storm. change is'),
                ('and I want I:0 want:0 to:0 thank', 'and I want thank'), ('which has cut to:0 cut:0.02 veteran', 'which has cut veteran'),
                ('towns did They:0 did:0 also', 'towns did also'), ('we the:0 the people', 'we the people'),
                ('Oh, did:0 you?', 'Oh, did you?'), ('a full-time:0 state-of-the-art:0 job', 'a full-time state-of-the-art job'),
                ('no:0:0 no:0:0 no:0:0', 'no no no'), ('', '')):
            with self.subTest(text):
                self.assertEqual(self.left(worker.without_timeless, text), expected)

    def test_hears_the_segment_around_invented_words_again(self):
        def segments(*texts):
            words = timed(' '.join(texts))
            for index in range(len(texts)):
                words[len(' '.join(texts[:index]).replace('~', '').split())]['startsSegment'] = True
            return words

        before, invented, after = 'We met in town.', 'Ada Sample,:0 Example:0 Coastal:0 Climate:0 change is making', 'It is late.'
        words, right = segments(before + ' ~', invented, after), timed('~ ~ Climate change is making')
        decode = Mock(return_value=right)
        self.assertEqual(worker.repair_timeless(words, decode, 60.0, []), words[:4] + right[:1] + words[9:])
        decode.assert_called_once_with(3.7, 5.7, left_out=[])
        # A second try that has the same fault, a loop or no words is not used.
        inside_a_word = [{**piece, 'text': '-ha'} if index else piece for index, piece in enumerate(timed('ha ' * 15))]
        # Each of the 7 words has two pieces, so only the whole words show this loop.
        split_words = [{**piece, 'text': '-in'} if index % 2 else piece
                       for index, piece in enumerate(timed('a in b in c in d in e in f in g in ' * 4))]
        for bad in (segments(invented), timed('we are here ' * 4), inside_a_word, split_words, []):
            self.assertEqual(worker.repair_timeless(words, Mock(return_value=bad), 60.0, []), words)
        # The segment goes to the end of the recording. Two groups in it are heard one time.
        words = segments(invented + ' and' + ' then:0' * 3)
        decode = Mock(return_value=[])
        worker.repair_timeless(words, decode, 60.0, [])
        decode.assert_called_once_with(0.0, 60.0, left_out=[])
        # One or two words without time, a segment of less than a second, and one with a loop that stays are not heard again.
        for words in (segments('Oh, did:0 you?'), segments(invented + ' no:0.5:0' * 12), segments(before, 'a:0 b:0 c:0', after)):
            self.assertEqual(worker.repair_timeless(words, Mock(side_effect=AssertionError()), 60.0, []), words)

    def test_the_second_try_counts_only_until_both_agree_again(self):
        def repaired(first, second):
            return ''.join(word['text'] for word in worker.repair_timeless(timed(first), Mock(return_value=timed(second)), 60.0, []))

        real = 'change is making more severe storms more frequently. That we are experiencing more wave energy'
        self.assertEqual(repaired('Shah Khan,:0 University:0 Coastal:0 Climate:0 ' + real,
                                  'Climate change is making more severe storms more frequently, that we are experiencing wave energy'),
                         ' Climate ' + real)
        # Without words after the group, the whole second try counts. When the texts never agree, the first run stays.
        self.assertEqual(repaired('and we go Khan,:0 University:0 Coastal:0', 'And we go home.'), ' And we go home.')
        self.assertEqual(repaired('Shah a:0 b:0 c:0 change is making', 'Climate change was made'), ' Shah a b c change is making')
        # The same words can also stand before the group, at another time.
        self.assertEqual(repaired('we want to help all of them. a:0 b:0 c:0 we want to go', 'We want to help all of them. We want to go'),
                         ' We want to help all of them. we want to go')
        self.assertEqual(repaired('we want to help all of them. a:0 b:0 c:0 we want to go', 'We want to help all of them.'),
                         ' we want to help all of them. a b c we want to go')
        self.assertEqual(repaired('we want to a:0 b:0 c:0 we want to go', 'we want to we really want to go'), ' we want to we really want to go')
        # The second try counts until both agree after the last group of the segment.
        self.assertEqual(repaired('a:0 b:0 c:0 we came home d:0 e:0 f:0 rain was falling down',
                                  'today:0.1 we came home:0.2 because:0.2 rain was falling'), ' today we came home because rain was falling down')
        # "so" starts after the first "change", so the first run follows from "is".
        self.assertEqual(repaired('Shah a:0 b:0 c:0 change is making it', 'well:0.6 so:0.2 change is making it'),
                         ' well so change is making it')
        words = worker.repair_timeless(timed('Shah a:0 b:0 c:0 change is making it'),
                                       Mock(return_value=timed('well:0.6 so:0.2 change is making it')), 60.0, [])
        self.assertEqual([word['start'] for word in words], sorted(word['start'] for word in words))
        # When both agree from the first word of the second try, the segment starts at that word.
        words = timed('It is late. a:0 b:0 c:0 change is making it')
        words[0]['startsSegment'] = words[3]['startsSegment'] = True
        fresh = timed('~ change is making it')
        fresh[0]['startsSegment'] = True
        words = worker.repair_timeless(words, Mock(return_value=fresh), 60.0, [])
        self.assertEqual([word['text'] for word in words if 'startsSegment' in word], [' It', ' change'])

    def test_a_used_second_try_also_says_where_nobody_speaks(self):
        def decoder(text):
            def decode(start, end, left_out):
                left_out.append((start, end))
                return timed(text)
            return decode

        for repair, text in ((worker.repair_loops, 'we are here ' * 4), (worker.repair_timeless, 'plan for us a:0 b:0 c:0')):
            for heard, expected in (('a new text', [(0.0, 60.0)]), ('', []), (text, [])):
                with self.subTest(repair=repair.__name__, heard=heard):
                    left_out = []
                    repair(timed(text), decoder(heard), 60.0, left_out)
                    self.assertEqual(left_out, expected)

    def test_the_next_word_starts_the_segment_of_a_dropped_word(self):
        words = timed('a bill. bill.:0.1:0.1 It is')
        words[2]['startsSegment'] = True
        self.assertEqual([word.get('startsSegment') for word in worker.without_echoes(words)], [None, None, True, None])


class SignsTests(unittest.TestCase):
    PLAIN = ('the mayor came to the meeting and', 'then I said we need more time')
    SIGNED = 'The mayor came to the meeting. And then I said, we need more time.'

    def restored(self, words, *tries):
        """The text after the tries, and the calls of the decoder."""
        decode = Mock(side_effect=[segments_of(text) for text in tries])
        result = worker.restore_signs(words, decode, ('First.', 'Second.', 'Third.'))
        bare = [[{key: value for key, value in word.items() if key != 'text'} for word in part] for part in (words, result)]
        self.assertEqual(*bare)
        return ''.join(word['text'] for word in result).strip(), decode.call_args_list

    def test_a_stretch_without_signs_gets_them_from_a_second_try(self):
        text, calls = self.restored(segments_of('Good evening.', *self.PLAIN, 'It is late.'), self.SIGNED)
        self.assertEqual(text, f'Good evening. {self.SIGNED} It is late.')
        self.assertEqual([call.args for call in calls], [(2.0, 15.5, ['First.'])])

    def test_only_signs_and_capitals_come_from_the_second_try(self):
        text, _ = self.restored(segments_of(*self.PLAIN), 'Well, the mayor went to the meeting. Then I said, we need more time.')
        self.assertEqual(text, 'the mayor came to the meeting. and Then I said, we need more time.')

    def test_an_amount_keeps_its_own_signs(self):
        text, _ = self.restored(segments_of('it costs 100 dollars for each of the', '4000 people that live in the town'),
                                'It costs $100 for each of the 4,000 people that live in the town.')
        self.assertEqual(text, 'It costs 100 dollars for each of the 4000 people that live in the town.')
        text, _ = self.restored(segments_of('prices went up 5 percent in the', 'last year and people pay more now'),
                                'Prices went up .5 percent in the last year. And people pay more now.')
        self.assertEqual(text, 'Prices went up 5 percent in the last year. And people pay more now.')

    def test_takes_the_first_good_try_or_none(self):
        few_words, no_sentence = 'The mayor came.', 'the mayor came to the meeting, and then I said we need more time'
        text, calls = self.restored(segments_of(*self.PLAIN), few_words, no_sentence, self.SIGNED)
        self.assertEqual((text, [call.args[2] for call in calls]), (self.SIGNED, [['First.'], ['Second.'], ['Third.']]))
        text, _ = self.restored(segments_of(*self.PLAIN), few_words, no_sentence, few_words)
        self.assertEqual(text, ' '.join(self.PLAIN))

    def test_the_edges_fit_the_words_beside_the_stretch(self):
        text, _ = self.restored(segments_of('Now, this is how it goes: when', *self.PLAIN, 'and we left, all of us, at Nine.'), self.SIGNED)
        self.assertEqual(text, 'Now, this is how it goes: when the mayor came to the meeting. And then I said, we need more time '
                               'and we left, all of us, at Nine.')

    def test_a_name_keeps_its_capital_inside_a_sentence(self):
        plain, signed = ('newark is a town that has many', 'people and newark is growing fast'), 'Newark is a town that has many people. '
        # The name stands inside a sentence of the second try, or of the first run.
        text, _ = self.restored(segments_of('We say:', *plain), signed + 'And Newark is growing fast.')
        self.assertEqual(text, f'We say: {signed}And Newark is growing fast.')
        text, _ = self.restored(segments_of('We saw Newark. We say:', *plain), signed + 'And newark is growing fast.')
        self.assertEqual(text, f'We saw Newark. We say: {signed}And newark is growing fast.')
        text, _ = self.restored(segments_of('We say:', "I'm here in a town that has many people and some shops"),
                                "I'm here in a town that has many people and some shops.")
        self.assertEqual(text, "We say: I'm here in a town that has many people and some shops.")
        # "The" opens a quotation here, and it also has small letters.
        text, _ = self.restored(segments_of('He said, "The plan is for the town." We say:', *self.PLAIN), self.SIGNED)
        self.assertEqual(text, f'He said, "The plan is for the town." We say: t{self.SIGNED[1:]}')
        # A capital at the start of a sentence or in a text of capitals says nothing.
        text, _ = self.restored(segments_of('Newark. NEWARK, we say:', *plain), signed + 'And newark is growing fast.')
        self.assertEqual(text, f'Newark. NEWARK, we say: n{signed[1:]}And newark is growing fast.')

    def test_finds_the_stretches(self):
        six = 'we go to the old town'
        for texts, expected in (
                ((six, six), [(0, 12)]), ((six,), []), ((six, 'Yes.', six), [(0, 13)]), (('oh yes', six, six, 'right'), [(2, 14)]),
                ((six, 'We go to the old town.', six), []), ((six, 'we go, to the old town', six), []),
                (('and I think I\'m in 2024 now', six), [(0, 13)]), ((), [])):
            with self.subTest(texts):
                self.assertEqual(worker.plain_stretches(segments_of(*texts)), expected)

    def test_a_stretch_in_capitals_is_heard_again(self):
        capitals = "SO THIS HAPPENED ABOUT EIGHT O'CLOCK LAST NIGHT. I SPOKE TO A MAN FROM ICE."
        small = "So this happened about eight o'clock last night. I spoke to a man from ICE."
        # The first try is also in capitals.
        text, calls = self.restored(segments_of('Good evening.', capitals, 'We left.'), capitals, small)
        self.assertEqual((text, len(calls)), (f'Good evening. {small} We left.', 2))
        text, _ = self.restored(segments_of('they say', capitals, 'and then'), small)
        self.assertEqual(text, f'they say so{small[2:]} and then')
        text, _ = self.restored(segments_of('WE LEFT THE TOWN LAST NIGHT', 'and then'), 'We left the town last night.')
        self.assertEqual(text, 'We left the town last night and then')

    def test_a_few_names_in_capitals_are_no_stretch(self):
        for text in ('NJ PBS and the FBI, ICE and CIA', 'I A 5 10 I A 7', 'NJ PBS FBI ICE'):
            with self.subTest(text):
                self.assertEqual(worker.capital_stretches(segments_of(text)), [])

    def test_a_short_answer_in_the_stretch_keeps_its_signs(self):
        text, _ = self.restored(segments_of(self.PLAIN[0], 'Yes!', self.PLAIN[1]),
                                'The mayor came to the meeting. And yes, then I said, we need more time.')
        self.assertEqual(text, 'The mayor came to the meeting. And Yes! then I said, we need more time.')

    def test_words_without_time_are_not_heard_again(self):
        words = [{**word, 'start': 1.0, 'end': 1.0} for word in segments_of(*self.PLAIN)]
        self.assertEqual(self.restored(words), (' '.join(self.PLAIN), []))

    def test_each_language_has_examples(self):
        self.assertEqual(set(worker.SIGN_EXAMPLES), set(worker.LANGUAGES))


def turns_of(text):
    """Words and speakers from a line such as "A: So we take | B: care. | B: ~ Thanks". A ~ is a pause before a word."""
    words, speakers, at, pause = [], [], 0.0, 0.0
    for run in text.split(' | '):
        speaker, spoken_words = run.split(': ', 1)
        for word in spoken_words.split():
            if word == '~':
                pause = 0.5
                continue
            words.append({'startSeconds': at + pause, 'endSeconds': at + pause + 0.25, 'text': word})
            speakers.append(speaker)
            at, pause = at + pause + 0.25, 0.0
    return words, speakers


class SpeakerBorderTests(unittest.TestCase):
    def settled(self, text, passes=1):
        words, speakers = turns_of(text)
        for _ in range(passes):
            speakers = worker.settle_borders(words, speakers)
        runs = []
        for word, speaker in zip(words, speakers):
            if runs and runs[-1][0] == speaker:
                runs[-1][1].append(word['text'])
            else:
                runs.append((speaker, [word['text']]))
        return ' | '.join(f'{speaker}: {" ".join(texts)}' for speaker, texts in runs)

    def test_a_change_inside_a_sentence_moves_to_its_end_or_a_pause(self):
        for text, expected in (
                ('A: It is done. She | B: can do things now.', 'A: It is done. | B: She can do things now.'),
                ('A: So we take | B: care. Thanks for that.', 'A: So we take care. | B: Thanks for that.'),
                ('A: It cost | B: 4,000 dollars. Really? | A: Yes.', 'A: It cost 4,000 dollars. | B: Really? | A: Yes.'),
                ('A: we go there ~ and | B: then we stop', 'A: we go there | B: and then we stop'),
                ('A: we go | B: there ~ and then', 'A: we go there | B: and then'),
                ('A: He said that he | B: didn\'t. We went home.', 'A: He said that he didn\'t. | B: We went home.'),
                ('A: Vive en el | B: norte. ¿Cuánto cuesta?', 'A: Vive en el norte. | B: ¿Cuánto cuesta?'),
                ('A: I said "stop | B: it." Then he left.', 'A: I said "stop it." | B: Then he left.'),
                ('A: It is done. She and he | B: can do all the things.', 'A: It is done. | B: She and he can do all the things.'),
                ('unknown: It is done. She | B: can do things now.', 'unknown: It is done. | B: She can do things now.'),
                # A pause after the first word of a sentence.
                ('A: It is done. She | B: ~ can do things.', 'A: It is done. | B: She can do things.')):
            with self.subTest(text):
                self.assertEqual(self.settled(text), expected)
                # A second pass finds nothing to move.
                self.assertEqual(self.settled(text, passes=2), expected)

    def test_a_change_that_moved_to_a_pause_stays_there(self):
        self.assertEqual(self.settled('A: It is done. She went | B: there ~ and then he left.'),
                         'A: It is done. She went there | B: and then he left.')

    def test_a_few_words_alone_go_to_the_rest_of_their_sentence(self):
        for text, expected in (
                ('A: Is that all? | unknown: Any | B: questions about it?', 'A: Is that all? | B: Any questions about it?'),
                ('A: Is that all? | unknown: ~ Any | B: ~ questions?', 'A: Is that all? | B: Any questions?'),
                ('A: we go | unknown: ~ there. | B: Thanks for that.', 'A: we go there. | B: Thanks for that.'),
                ('A: It is done. | B: She | C: can do things.', 'A: It is done. | C: She can do things.'),
                ('A: so we take | B: care. | A: Next one.', 'A: so we take care. Next one.')):
            with self.subTest(text):
                self.assertEqual(self.settled(text), expected)
                self.assertEqual(self.settled(text, passes=2), expected)

    def test_words_without_a_speaker_get_the_speaker_of_their_sentence(self):
        long = ' '.join(['word'] * 30)
        for text, expected in (
                ('A: this is | unknown: the | A: slightly staged part', 'A: this is the slightly staged part'),
                ('A: this is | unknown: ~ the | A: ~ slightly staged part', 'A: this is the slightly staged part'),
                ('A: this is | unknown: the | B: slightly staged part', 'B: this is the slightly staged part'),
                ('unknown: this | A: is the part', 'A: this is the part'),
                ('A: It is done. She | unknown: ~ can do things now.', 'A: It is done. She can do things now.'),
                # With one speaker, the sentence can have any length.
                (f'A: {long} | unknown: the | A: part', f'A: {long} the part')):
            with self.subTest(text):
                self.assertEqual(self.settled(text), expected)
        for text in ('A: Do you agree? | unknown: ~ Yes. | A: ~ Good.', 'A: Do you agree? | unknown: ~ Yes. | B: ~ Good.',
                     'A: this is | unknown: a b c d e f g h i | A: part'):
            with self.subTest(text):
                self.assertEqual(self.settled(text), text.replace('~ ', ''))

    def test_a_sentence_goes_to_the_speaker_of_most_of_its_words(self):
        for text, expected in (
                ('A: Next one. We have to go to the | B: old town and see the | A: people who live there now.',
                 'A: Next one. We have to go to the old town and see the people who live there now.'),
                ('A: Next one. | B: We have to go to the | A: old town and see the people who live there now.',
                 'A: Next one. We have to go to the old town and see the people who live there now.'),
                ('A: We have to go to the old town and see | B: the people who live there now. Next one.',
                 'A: We have to go to the old town and see the people who live there now. | B: Next one.')):
            with self.subTest(text):
                self.assertEqual(self.settled(text), expected)

    def test_a_sentence_of_two_speakers_stays(self):
        many = ' '.join(['word'] * 13)
        for text in (
                # An answer without a sign, before a capital letter or after a pause.
                'A: Do you agree? | B: yeah | A: And then we go to the old town.',
                'A: And then we go to the old town | B: ~ yeah | A: ~ and see the people.',
                # Half of the words, nine words of the other speaker, and 31 words.
                'A: We have to go to the | B: old town and see the people.',
                f'A: {many} | B: a b c d e f g h i | A: and then we stop.',
                f'A: {many} | B: a b c d e f | A: {many[:-5]}.'):
            with self.subTest(text):
                self.assertEqual(self.settled(text), text.replace('~ ', ''))
        # One word less is a sentence of 30 words.
        self.assertEqual(self.settled(f'A: {many} | B: a b c d e | A: {many[:-5]}.'), f'A: {many} a b c d e {many[:-5]}.')

    def test_other_changes_stay(self):
        for text in (
                'A: Do you agree? | B: Yes. | A: Good.', 'A: you were there | B: Right. | A: and then you left.',
                'A: so we went | B: Right. I agree.', 'A: Do you agree? Yes | B: I think so.',
                # No part of the sentence is longer.
                'A: It is done. | B: Thank | C: you.',
                # An answer after a pause, or more than four words to the end of the sentence.
                'A: so we take | B: ~ care. Thanks.', 'A: It is done. You really think so | B: ~ yeah.',
                'A: It is done. She and he and I | B: can do all the things.',
                # The sign belongs to a name or a time.
                'A: We met Mr. Sample | B: said the mayor today.', 'A: It starts at 5 a.m. on | B: every day of the week too',
                'A: Hello'):
            with self.subTest(text):
                self.assertEqual(self.settled(text), text.replace('~ ', ''))
        self.assertEqual(worker.settle_borders([], []), [])

    def test_the_passages_follow_the_moved_border(self):
        words = spoken('It is done. She can do things.')
        # The turn of the second speaker starts 0.6 seconds too late.
        words = [{**word, 'start': index / 2, 'end': (index + 1) / 2} for index, word in enumerate(words)]
        result = worker.assign_speakers(words, [(0, 2.1, 'A'), (2.1, 4, 'B')], 2)
        self.assertEqual([(segment['speaker'], segment['text'], segment['startSeconds']) for segment in result],
                         [('spk_0', 'It is done.', 0.0), ('spk_1', 'She can do things.', 1.5)])


class JobLogTests(unittest.TestCase):
    def outcome(self, broker=None, job=None, result=(), **transcribe):
        args = Mock(work_dir=None, asr_model=None, diarization_model=None)
        output = io.StringIO()
        with patch.object(worker, 'download'), redirect_stdout(output), \
             patch.object(worker, 'transcribe_in_process', return_value={'segments': list(result)}, **transcribe):
            worker.run_job(broker or Mock(), job or fixture(), args)
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 1, lines)
        return lines[0]

    def test_names_each_outcome_once(self):
        self.assertEqual(self.outcome(), 'Worker job completed: job transcription after 0 s')
        revoked = Mock()
        revoked.call.side_effect = worker.LeaseLost()
        self.assertEqual(self.outcome(revoked), 'Worker job lease ended: job transcription after 0 s')
        self.assertEqual(self.outcome(side_effect=ValueError('local_model_unavailable')),
                         'Worker job failed: job transcription local_model_unavailable at downloading (ValueError) after 0 s')

    def test_names_a_refused_input_and_an_unconfirmed_completion(self):
        with patch.object(worker, 'INPUT_HOST', ''):
            job = fixture()
            job['input']['url'] = 'https://input.example.org/outputs/job/preview.mp4?versionId=v1'
            self.assertEqual(self.outcome(job=job),
                             'Worker job failed: job transcription local_input_failed at checking (ValueError) after 0 s')
        broker = Mock()
        broker.call.side_effect = lambda action, body: (_ for _ in ()).throw(RuntimeError()) if action == 'Complete' else {}
        self.assertIn('Worker job completion unconfirmed: job', self.outcome(broker))
        self.assertNotIn('Fail', [call.args[0] for call in broker.call.call_args_list])

    def test_withholds_messages_and_malformed_ids(self):
        address = 'https://input.example.org/preview.mp4?X-Amz-Signature=' + 'a' * 64
        line = self.outcome(job={**fixture(), 'id': address}, side_effect=OSError(address))
        self.assertEqual(line, 'Worker job failed: unknown transcription local_processing_failed at downloading (OSError) after 0 s')
        self.assertEqual(self.outcome(job={**fixture(), 'id': 'b' * 64}), f'Worker job completed: {"b" * 12} transcription after 0 s')

    def test_refuses_to_start_without_an_input_host(self):
        for value in ('', ' ', 'input', 'https://input.example.org', 'input.example.org '):
            with self.subTest(host=value), self.assertRaisesRegex(ValueError, '^worker_input_host_unconfigured$'):
                worker.configured_input_host(value)
        self.assertEqual(worker.configured_input_host('input.example.org'), 'input.example.org')
        with tempfile.TemporaryDirectory() as directory, patch.object(worker, 'INPUT_HOST', ''), \
             patch.object(worker, 'lock_worker') as lock, patch.object(worker, 'read_token') as token, \
             patch.object(worker.sys, 'argv', ['worker.py', '--work-dir', directory,
                                               '--asr-model', directory, '--diarization-model', directory]):
            with self.assertRaisesRegex(ValueError, '^worker_input_host_unconfigured$'):
                worker.main()
            lock.assert_not_called()
            token.assert_not_called()

    def test_refuses_to_start_without_the_private_r2_host_and_bucket(self):
        host, bucket = 'a' * 32 + '.r2.cloudflarestorage.com', 'private-video'
        worker.configured_private_r2(host, bucket)
        for values in (('', bucket), ('input.example.org', bucket), ('https://' + host, bucket), (host + ' ', bucket),
                       (host, ''), (host, 'Private_Video')):
            with self.subTest(values=values), tempfile.TemporaryDirectory() as directory, \
                 patch.object(worker, 'PRIVATE_R2_INPUT_HOST', values[0]), \
                 patch.object(worker, 'PRIVATE_R2_INPUT_BUCKET', values[1]), \
                 patch.object(worker, 'lock_worker') as lock, patch.object(worker, 'read_token') as token, \
                 patch.object(worker.sys, 'argv', ['worker.py', '--work-dir', directory,
                                                   '--asr-model', directory, '--diarization-model', directory]):
                with self.assertRaisesRegex(ValueError, '^worker_private_r2_unconfigured$'):
                    worker.main()
                lock.assert_not_called()
                token.assert_not_called()


class BrokerConfigurationTests(unittest.TestCase):
    def test_requires_a_resolved_origin_before_constructing_http_or_reading_a_token(self):
        for value in ['https://api.example.org/', 'http://broker.fixture.test/',
                      'https://user:canary@broker.fixture.test/', 'https://broker.fixture.test/path',
                      'https://broker.fixture.test/?query=1', 'https://broker.fixture.test:443/']:
            with self.subTest(origin=value), patch.object(worker, 'BROKER', value), patch.object(worker.urllib.request, 'build_opener') as opener:
                with self.assertRaises(ValueError):
                    worker.Broker('a' * 48)
                opener.assert_not_called()


if __name__ == '__main__':
    unittest.main()
