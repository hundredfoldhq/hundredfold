"""Two repairs to the text Ming is given. Standard library only, so they are tested without the model."""

from __future__ import annotations

import re
from typing import Iterable

# The word, not the abbreviation: "No. 5" is number five.
_NO = re.compile(r"\bN[oO]\.(?![ \t]*\d)")


def keep_no(text: str) -> str:
    """Ming's normaliser reads every "No." as "number", so a reply of "No." loses its meaning. It leaves "no." alone."""
    return _NO.sub("no.", text)


def without_markers(text: str, markers: Iterable[str]) -> str:
    """`text` with the tokenizer's own markers as plain words. As markers, `<audio>` or `<|im_end|>` in a sentence break the
    prompt, and the model talks nonsense for half a minute. Run this last: the release's clean-up of Markdown can make a
    marker out of `<**audio**>`."""
    found = "|".join(re.escape(marker) for marker in sorted(markers, key=len, reverse=True))
    return re.sub(found, lambda marker: f" {marker[0].strip('<|/>[]')} ", text) if found else text
