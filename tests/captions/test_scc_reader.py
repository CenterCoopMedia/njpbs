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
# word per frame. Cue 1 needs more than its 1 s lead to load two rows, cue 8 follows a
# 0.22 s cue, and cue 10 needs 2.1 s to load three rows after a 0.4 s cue. Each shows
# on the first frame after loading ends.
LOADED_LATE = {0, 7, 9}


def broadcast_text(cue, previous):
    text = cue["text"].replace("…", "...").replace("–", "-")
    marker = ">> " if previous is None or previous["speaker"] != cue["speaker"] else ""
    return marker + text


class SccFixtureTest(unittest.TestCase):
    def test_pycaption_reads_every_cue_with_its_text_and_timing(self):
        cues = json.loads((FIXTURES / "broadcast-captions.cues.json").read_text("utf-8"))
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
                if index in LOADED_LATE:
                    self.assertGreater(start, cue["startSeconds"])
                    self.assertLess(start, cue["startSeconds"] + 1.2)
                else:
                    self.assertAlmostEqual(start, cue["startSeconds"], delta=FRAME + 0.001)
                self.assertAlmostEqual(end, cue["endSeconds"], delta=FRAME + 0.001)


if __name__ == "__main__":
    unittest.main()
