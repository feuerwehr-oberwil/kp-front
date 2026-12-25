"""One part of the suite, for a job that shares it with other runners: ``pytest --part 1/2``.

Every n-th test, not every n-th file. A slow file (the PDFs, the media) is then spread over all
parts like a fast one, so they take the same time without a table of measured seconds that goes
stale: 248 / 233 s of test time in two parts, 125 / 122 / 123 / 111 s in four (25.12.2026). Every test
is in exactly one part, whatever is added (tests/test_parts.py).
"""

from collections.abc import Iterable


def parse_part(value: str) -> tuple[int, int]:
    """``2/3`` → (2, 3). ValueError unless it names a part that exists – pytest then stops."""
    index, total = (int(number) for number in value.split("/"))
    if not 1 <= index <= total:
        raise ValueError(f"no part {index} of {total}")
    return index, total


def take(node_ids: Iterable[str], part: tuple[int, int]) -> set[str]:
    """The tests of that part. By name, not by place: every runner and every pytest-xdist worker
    collects for itself, and a test must be in the same part whatever order they come in."""
    index, total = part
    return set(sorted(node_ids)[index - 1 :: total])
