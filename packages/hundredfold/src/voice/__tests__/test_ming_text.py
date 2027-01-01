"""Unit tests for the repairs to Ming's text: `python3 -m unittest` from this directory."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from ming_text import keep_no, without_markers  # noqa: E402


class KeepNo(unittest.TestCase):
    def test_a_refusal_is_not_the_abbreviation(self):
        for text, kept in (
            ("No.", "no."), ("NO.", "no."), ("Is it broken? No. It works.", "Is it broken? no. It works."), ('"No."', '"no."'),
            ("No... wait.", "no... wait."), ("No.\n5 are left.", "no.\n5 are left."),
        ):
            with self.subTest(text=text):
                self.assertEqual(keep_no(text), kept)

    def test_leaves_numbers_and_other_words(self):
        for text in ("No. 5 is ready.", "See No.7.", "No, it is not.", "No!", "Casino. Then home.", "UNO. Again."):
            with self.subTest(text=text):
                self.assertEqual(keep_no(text), text)


class WithoutMarkers(unittest.TestCase):
    MARKERS = ("<|im_end|>", "<audio>", "</audio>", "<audioPatch>", "[item]")

    def test_markers_become_words(self):
        text = without_markers("The <audio> tag, <|im_end|>, <audioPatch> and [item].", self.MARKERS)
        self.assertEqual(text.split(), ["The", "audio", "tag,", "im_end", ",", "audioPatch", "and", "item", "."])

    def test_taking_one_out_cannot_make_another(self):
        for text in ("<<audio>audio>", "<au<audio>dio>", "<|im_<audio>end|>", "<<|im_end|>/audio>"):
            with self.subTest(text=text):
                self.assertFalse([marker for marker in self.MARKERS if marker in without_markers(text, self.MARKERS)])

    def test_leaves_everything_else(self):
        for text in ("if a < b and c > d", "[Laughter] Good.", "Use <div> here."):
            with self.subTest(text=text):
                self.assertEqual(without_markers(text, self.MARKERS), text)


if __name__ == "__main__":
    unittest.main()
