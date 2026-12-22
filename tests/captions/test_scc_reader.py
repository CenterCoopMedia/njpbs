"""Read SCC captions with pycaption, the caption library PBS maintains.

The Functions test tests/functions/caption-broadcast-formats.test.js proves that our
writer produces exactly tests/fixtures/captions/broadcast-captions.scc from the owned
cues. This test proves that an independent SCC reader decodes that file back to the
same text and timing, and that no approved word is lost when cues overlap.

    pip install -r tests/captions/requirements.txt --require-hashes
    python3 -m unittest discover -s tests/captions -p 'test_*.py'
"""

import json
import random
import subprocess
import unittest
from pathlib import Path

from pycaption import SCCReader

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tests" / "fixtures" / "captions"
FRAME = 1001 / 30000
# Pop-on captions load into hidden memory while the previous caption shows, one code
# word per frame, so a caption that follows a short one can show late. Two bottom rows
# load in under 1.5 s.
MAX_LOAD_DELAY = 1.5
WRITER = """
const { captionScc } = require("./functions/lib/caption-broadcast-formats.js");
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const results = JSON.parse(input).map((cues) => {
    try {
      return { scc: captionScc(cues) };
    } catch (error) {
      if (error.status !== 409) throw error;
      return { refused: error.message };
    }
  });
  process.stdout.write(JSON.stringify(results));
});
"""


def write_scc(cases):
    """Run the production SCC writer on each list of cues."""
    output = subprocess.run(
        ["node", "-e", WRITER], cwd=ROOT, input=json.dumps(cases), capture_output=True, text=True, check=True
    ).stdout
    return json.loads(output)


def words(text):
    plain = text.replace("…", "...").replace("–", "-")
    return [word for word in plain.split() if word != ">>"]


def spans(cues):
    """Times with the same cues on screen, and those cues' text in cue order."""
    times = sorted({time for cue in cues for time in (cue["startSeconds"], cue["endSeconds"])})
    shown = []
    for start, end in zip(times, times[1:]):
        active = [cue for cue in cues if cue["startSeconds"] <= start and cue["endSeconds"] >= end]
        if not active:
            continue
        text = " ".join(cue["text"] for cue in active)
        if shown and shown[-1]["text"] == text and shown[-1]["endSeconds"] == start:
            shown[-1]["endSeconds"] = end
        else:
            shown.append({"text": text, "startSeconds": start, "endSeconds": end})
    return shown


def is_subsequence(expected, decoded):
    remaining = iter(decoded)
    return all(word in remaining for word in expected)


def overlapping_cases(count):
    """Seeded cue lists with gaps, back-to-back, overlapping, coincident and nested cues."""
    vocabulary = "the vote in Trenton is on Tuesday ¿qué tal? señor Muñoz ♪ “quoted” © ½ — 5% $12".split()
    generator = random.Random(314)
    cases = []
    for _ in range(count):
        cues, time = [], 0.0
        for _ in range(generator.randint(2, 8)):
            pattern = generator.choice(["after", "after", "overlap", "coincident", "nested"])
            previous = cues[-1] if cues else None
            if previous is None or pattern == "after":
                start = time + generator.choice([0, 0, 0.5, 2])
                end = start + generator.uniform(1.5, 6)
            elif pattern == "coincident":
                start, end = previous["startSeconds"], previous["endSeconds"]
            elif pattern == "nested":
                start = previous["startSeconds"] + 0.5
                end = max(start + 0.5, previous["endSeconds"] - 0.5)
            else:
                start = (previous["startSeconds"] + previous["endSeconds"]) / 2
                end = previous["endSeconds"] + generator.uniform(1, 4)
            text = " ".join(generator.choice(vocabulary) for _ in range(generator.randint(1, 9)))
            speaker = f"spk_{generator.randint(0, 2)}"
            cues.append({"speaker": speaker, "startSeconds": round(start, 3), "endSeconds": round(end, 3), "text": text})
            time = max(time, end)
        cues.sort(key=lambda cue: cue["startSeconds"])
        cases.append(cues)
    return cases


class SccFixtureTest(unittest.TestCase):
    def test_pycaption_reads_every_caption_with_its_text_and_timing(self):
        cues = spans(json.loads((FIXTURES / "broadcast-captions.cues.json").read_text("utf-8")))
        scc = (FIXTURES / "broadcast-captions.scc").read_text("ascii")
        captions = SCCReader().read(scc).get_captions("en-US")

        self.assertEqual(len(captions), len(cues))
        on_time = 0
        for index, (caption, cue) in enumerate(zip(captions, cues)):
            start, end = caption.start / 1e6, caption.end / 1e6
            with self.subTest(caption=index + 1):
                # Rows break between words, or inside a word longer than a row.
                self.assertEqual("".join(words(caption.get_text())), "".join(words(cue["text"])))
                for row in caption.get_text().split("\n"):
                    self.assertLessEqual(len(row), 32)
                # Never early, and late only by the time loading takes.
                self.assertGreater(start, cue["startSeconds"] - FRAME - 0.001)
                self.assertLess(start, cue["startSeconds"] + MAX_LOAD_DELAY)
                on_time += abs(start - cue["startSeconds"]) <= FRAME + 0.001
                following = cues[index + 1] if index + 1 < len(cues) else None
                if following and following["startSeconds"] == cue["endSeconds"]:
                    # No gap: it shows until the next caption replaces it.
                    self.assertAlmostEqual(end, captions[index + 1].start / 1e6, delta=0.001)
                else:
                    self.assertAlmostEqual(end, cue["endSeconds"], delta=FRAME + 0.001)
        self.assertGreaterEqual(on_time, len(cues) - 4)


class SccEditedCaptionTest(unittest.TestCase):
    def test_pycaption_reads_moved_retimed_and_sound_captions(self):
        scc = (FIXTURES / "edited-captions.scc").read_text("ascii")
        shown = {}
        for caption in SCCReader().read(scc).get_captions("en-US"):
            origin = caption.layout_info.origin
            shown.setdefault(caption.get_text().split("\n")[0], (caption.start / 1e6, origin.x.value, origin.y.value))

        top = shown[">> Good evening, and welcome to"]
        self.assertLess(top[2], 20)
        middle = shown[">> Thank you. The governor's"]
        self.assertAlmostEqual(middle[0], 5.7, delta=FRAME + 0.001)
        self.assertEqual(middle[1], 10)  # the first column in the safe area
        self.assertTrue(35 < middle[2] < 60)
        # Both show at once: the sound has no speaker marker and stays at the bottom.
        self.assertGreater(shown["♪ Theme music ♪"][2], 75)
        self.assertGreater(shown["Yes."][1], 70)
        self.assertLess(shown["Yes."][2], 20)


class SccOverlapPropertyTest(unittest.TestCase):
    def test_every_approved_word_is_read_back_in_cue_order(self):
        cases = overlapping_cases(60)
        written = 0
        for number, (cues, result) in enumerate(zip(cases, write_scc(cases)), 1):
            with self.subTest(case=number):
                if "refused" in result:
                    # Refused only when overlapping cues cannot take turns; never shortened.
                    self.assertRegex(result["refused"], r"^Cues [\d, ]+ overlap from [\d:.]+ to [\d:.]+ ")
                    continue
                written += 1
                captions = SCCReader().read(result["scc"]).get_captions("en-US")
                decoded = [word for caption in captions for word in words(caption.get_text())]
                expected = [word for cue in cues for word in words(cue["text"])]
                self.assertTrue(is_subsequence(expected, decoded), f"{expected} not in {decoded}")
        self.assertGreaterEqual(written, 50)


    def test_brief_overlaps_export_and_only_impossible_turns_are_refused(self):
        long = lambda word: " ".join([word] * 14)  # three rows each; together they exceed four
        brief = [  # two long cues that overlap for 10 ms, as in a real transcript
            {"speaker": "spk_0", "startSeconds": 10, "endSeconds": 13.2, "text": long("alpha")},
            {"speaker": "spk_1", "startSeconds": 13.19, "endSeconds": 16, "text": long("bravo")},
        ]
        coincident = [{**cue, "startSeconds": 10, "endSeconds": 12} for cue in brief]
        impossible = [{**cue, "startSeconds": 10, "endSeconds": 10.2} for cue in brief]
        # Both start together; the second ends first, and the first shows alone after it.
        nested = [{**brief[0], "startSeconds": 10, "endSeconds": 22}, {**brief[1], "startSeconds": 10, "endSeconds": 16}]
        # The second cue waits alone, but its own time ends long before it could show.
        late = [{**brief[0], "startSeconds": 10, "endSeconds": 20}, {**brief[1], "startSeconds": 10.1, "endSeconds": 10.2}]
        written, turns, ordered, refused, late_refused = write_scc([brief, coincident, nested, impossible, late])
        for cues, result in ((brief, written), (coincident, turns), (nested, ordered)):
            captions = SCCReader().read(result["scc"]).get_captions("en-US")
            decoded = [word for caption in captions for word in words(caption.get_text())]
            self.assertTrue(is_subsequence([word for cue in cues for word in words(cue["text"])], decoded))
            # Each turn shows inside the approved time.
            last = max(cue["endSeconds"] for cue in cues)
            self.assertTrue(all(cues[0]["startSeconds"] - FRAME <= caption.start / 1e6 < last for caption in captions))
        self.assertRegex(refused["refused"], r"^Cues 1, 2 overlap from 00:00:10.000 to 00:00:10.200 ")
        self.assertRegex(late_refused["refused"], r"^Cues 1, 2 overlap from 00:00:10.100 to 00:00:10.200 ")

if __name__ == "__main__":
    unittest.main()
