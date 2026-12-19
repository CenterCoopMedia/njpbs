"""Read the SCC caption fixture with pycaption, the caption library PBS maintains.

The Functions test tests/functions/caption-broadcast-formats.test.js proves that our
writer produces exactly tests/fixtures/captions/broadcast-captions.scc from the owned
cues. This test proves that an independent SCC reader decodes that file back to the
same text and timing.

    pip install -r tests/captions/requirements.txt --require-hashes
    python3 -m unittest discover -s tests/captions -p 'test_*.py'
"""

import json
import unittest
from pathlib import Path

from pycaption import SCCReader

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "captions"
FRAME = 1001 / 30000
# Pop-on captions load into hidden memory while the previous caption shows, one code
# word per frame, so a caption that follows a short one can show late. Two bottom rows
# load in under 1.5 s.
MAX_LOAD_DELAY = 1.5


def on_screen(cues):
    """SCC shows one caption at a time: the active cue that started last."""
    times = sorted({time for cue in cues for time in (cue["startSeconds"], cue["endSeconds"])})
    shown = []
    for start, end in zip(times, times[1:]):
        active = [index for index, cue in enumerate(cues) if cue["startSeconds"] <= start and cue["endSeconds"] >= end]
        if not active:
            continue
        if shown and shown[-1]["index"] == active[-1] and shown[-1]["endSeconds"] == start:
            shown[-1]["endSeconds"] = end
        else:
            shown.append({**cues[active[-1]], "index": active[-1], "startSeconds": start, "endSeconds": end})
    return shown


def broadcast_text(cue, previous):
    text = cue["text"].replace("…", "...").replace("–", "-")
    marker = ">> " if previous is None or previous["speaker"] != cue["speaker"] else ""
    return marker + text


class SccFixtureTest(unittest.TestCase):
    def test_pycaption_reads_every_cue_with_its_text_and_timing(self):
        cues = on_screen(json.loads((FIXTURES / "broadcast-captions.cues.json").read_text("utf-8")))
        self.assertEqual([cue["index"] for cue in cues[5:8]], [5, 6, 5])
        scc = (FIXTURES / "broadcast-captions.scc").read_text("ascii")
        captions = SCCReader().read(scc).get_captions("en-US")

        self.assertEqual(len(captions), len(cues))
        for index, (caption, cue) in enumerate(zip(captions, cues)):
            previous = cues[index - 1] if index else None
            start, end = caption.start / 1e6, caption.end / 1e6
            with self.subTest(cue=index + 1):
                # Rows break between words, or inside a word longer than a row.
                shown = "".join(caption.get_text().split())
                self.assertEqual(shown, "".join(broadcast_text(cue, previous).split()))
                for row in caption.get_text().split("\n"):
                    self.assertLessEqual(len(row), 32)
                # Never early, and late only by the time loading takes.
                self.assertGreater(start, cue["startSeconds"] - FRAME - 0.001)
                self.assertLess(start, cue["startSeconds"] + MAX_LOAD_DELAY)
                following = cues[index + 1] if index + 1 < len(cues) else None
                if following and following["startSeconds"] == cue["endSeconds"]:
                    # No gap: it shows until the next caption replaces it.
                    self.assertAlmostEqual(end, captions[index + 1].start / 1e6, delta=0.001)
                else:
                    self.assertAlmostEqual(end, cue["endSeconds"], delta=FRAME + 0.001)
        on_time = [index for index, (caption, cue) in enumerate(zip(captions, cues))
                   if abs(caption.start / 1e6 - cue["startSeconds"]) <= FRAME + 0.001]
        self.assertEqual(len(on_time), len(cues) - 4)
        self.assertIn(6, on_time)  # the interjection inside the theme music cue


if __name__ == "__main__":
    unittest.main()
