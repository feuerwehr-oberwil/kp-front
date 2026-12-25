#!/usr/bin/env python3
"""Refuse new code comments that tell history: a past date, a PR or round number, «used to».

A comment says what holds now and why. When and in which review it changed is in git. Only the
lines a branch adds are read, so older comments block nobody. A line that only moved passes too.

    python3 scripts/check_comments.py                 # this branch against origin/main
    python3 scripts/check_comments.py --base HEAD^1   # CI: what the pull request changes

Text in backticks or straight quotes is an example and passes, and so does a date that is still
to come (the end of an exception). Config files are not read: an exception there needs its date. Exit 0: nothing found. 1: one line per hit. 2: usage error.
Standard library only. Byte-identical in KP Front and KP Rück (shared/README.md).
"""

from __future__ import annotations

import argparse
import datetime
import io
import re
import subprocess
import sys
import tokenize

SLASH = (".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".swift", ".kt")
DATE = re.compile(r"\b(?:(\d{1,2})\.(\d{1,2})\.(20\d\d)|(20\d\d)-(\d\d)-(\d\d))\b")
HISTORY = {
    "a round number": re.compile(r"\b(?:rounds? \d|runde \d|owner picks?\b)", re.I),
    "a pull request number": re.compile(r"\bPRs? ?#?\d|(?:^|[\s(,–])#(?!(\d)\1\1\b)\d{3,4}\b(?!-)"),
    "«used to»": re.compile(
        r"\b(?:it|that|this|they|these|those|each|we|which|who|there|both) used to\b"
        r"|(?<!\bis )(?<!\bare )(?<!\bbe )(?<!\bwas )\bused to (?:be|have|only|sit|live|stand|say|mean)\b",
        re.I,
    ),
}
EXAMPLE = re.compile(r"`[^`]*`|\"[^\"]*\"|(?<!\w)'[^']*'(?!\w)")


def reason(text: str, today: datetime.date) -> str | None:
    """Why this line of a comment is history, or None."""
    text = EXAMPLE.sub(" ", text)
    for found in DATE.finditer(text):
        day, month, year, iso_year, iso_month, iso_day = found.groups()
        try:
            date = datetime.date(int(year or iso_year), int(month or iso_month), int(day or iso_day))
        except ValueError:
            continue
        if date <= today:
            return f"a past date ({found[0]})"
    return next((name for name, pattern in HISTORY.items() if pattern.search(text)), None)


def slash_comments(source: str, line_comments: bool) -> dict[int, str]:
    """Line number to comment text, for `//` and `/* */`."""
    out: dict[int, str] = {}
    token = re.compile(
        r"/\*.*?(?:\*/|\Z)"
        + (r"|(?<![:\\])//[^\n]*" if line_comments else "")
        # Strings, so that a `/*` or `//` inside one opens no comment.
        + r"|\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`",
        re.S,
    )
    for found in token.finditer(source):
        if found[0].startswith("/"):
            first = source.count("\n", 0, found.start()) + 1
            for offset, text in enumerate(found[0].split("\n")):
                out[first + offset] = text
    return out


def python_comments(source: str) -> dict[int, str]:
    """Line number to comment text: `#` comments, and strings that stand alone (docstrings)."""
    out: dict[int, str] = {}
    alone = True
    try:
        for token in tokenize.generate_tokens(io.StringIO(source).readline):
            if token.type == tokenize.COMMENT:
                out[token.start[0]] = token.string
            elif token.type == tokenize.STRING and alone:
                for offset, text in enumerate(token.string.strip("\"'rR").split("\n")):
                    out[token.start[0] + offset] = text
            if token.type not in (tokenize.COMMENT, tokenize.NL):
                alone = token.type in (tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT, tokenize.ENCODING)
    except (tokenize.TokenError, SyntaxError):
        pass  # the linters report a file that does not parse
    return out


def comments(path: str, source: str) -> dict[int, str]:
    if path.endswith(".py"):
        return python_comments(source)
    if path.endswith(SLASH):
        return slash_comments(source, line_comments=not path.endswith(".css"))
    if path.endswith(".sh"):
        return {n: line for n, line in enumerate(source.split("\n"), 1) if line.lstrip().startswith("#")}
    return {}


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True, errors="replace").stdout


def changes(base: str, head: str) -> tuple[dict[str, dict[int, str]], str]:
    """The lines `head` adds since `base`, per path and line number, and all the text it removes."""
    added: dict[str, dict[int, str]] = {}
    removed: list[str] = []
    path, number = "", 0
    diff = git("-c", "core.quotePath=false", "diff", "--unified=0", "--no-color", "--no-ext-diff",
               "--no-prefix", f"{base}...{head}")  # fmt: skip
    in_hunk = False
    for line in diff.split("\n"):
        if line.startswith("diff --git "):
            in_hunk = False
        elif line.startswith("@@"):
            in_hunk = True
            number = int(re.search(r"\+(\d+)", line)[1])
        elif not in_hunk:
            if line.startswith("+++ "):
                path = line[4:].rstrip("\t")
        elif line.startswith("-"):
            removed.append(line[1:])
        elif line.startswith("+"):
            added.setdefault(path, {})[number] = line[1:].strip()
            number += 1
    return added, "\n".join(removed)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="origin/main")
    parser.add_argument("--head", default="HEAD")
    args = parser.parse_args()
    today = datetime.date.today()
    hits = []
    try:
        added, removed = changes(args.base, args.head)
        for path, lines in sorted(added.items()):
            if not path.endswith((".py", ".sh", *SLASH)):
                continue
            found = comments(path, git("show", f"{args.head}:{path}"))
            for number in lines:
                comment = found.get(number, "").strip()
                why = reason(comment, today)
                # A comment that moved, or stands beside code that changed, is not new.
                if why and comment not in removed:
                    hits.append(f"{path}:{number}: {why}: {lines[number][:120]}")
    except subprocess.CalledProcessError as error:
        print(f"check_comments: {error.stderr.strip()}", file=sys.stderr)
        return 2
    if hits:
        print("\n".join(hits))
        print(f"\n{len(hits)} new comment line(s) tell history. Say what holds now and why; git keeps the rest.")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
