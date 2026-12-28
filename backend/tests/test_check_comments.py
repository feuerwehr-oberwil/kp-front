"""scripts/check_comments.py refuses new comments that tell history, and nothing else.

Byte-identical in KP Front and KP Rück, like the script.
"""

import datetime
import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "check_comments.py"
TODAY = datetime.date(2026, 6, 1)

pytestmark = pytest.mark.skipif(not SCRIPT.exists(), reason="repo root not available (running from the image)")


@pytest.fixture(scope="module")
def check():
    spec = importlib.util.spec_from_file_location("check_comments", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    "text",
    [
        "// the band across the head (owner, 23.05.2026)",
        "# measured 2026-05-24",
        "// the page that leaves says so (#928, #1026)",
        "# see PR 12",
        "// Sol review round 2: the lock comes first",
        "// owner picks 2B",
        "/* each used to clear its own part of the list */",
    ],
)
def test_refuses_history(check, text):
    assert check.reason(text, TODAY)


@pytest.mark.parametrize(
    "text",
    [
        "// `2026-03-29T02:30` does not exist in Zurich",
        "# a CSV row: '24.12.2025'",
        "// drop this exception after 2027-01-07",
        "/* the ink on #1026ff and #333 */",
        "// the key is used to sign the link",
        "# the token used to read the roster",
        "// maplibre-gl-js#4567 keeps the old camera",
        "// Runde and Trupp share one counter",
    ],
)
def test_passes_what_holds_now(check, text):
    assert check.reason(text, TODAY) is None


def test_reads_comments_only(check):
    code = 'const a = "// 01.01.2020" // one\nconst b = `/* two */`\n/* three\n   four */\n'
    assert check.comments("a.ts", code) == {1: "// one", 3: "/* three", 4: "   four */"}
    python = '"""Doc\nmore"""\nx = "# no"  # yes\ny = """not\na doc"""\n'
    assert check.comments("a.py", python) == {1: "Doc", 2: "more", 3: "# yes"}


def test_judges_only_the_lines_a_branch_adds(tmp_path):
    def run(*argv):
        return subprocess.run(argv, cwd=tmp_path, capture_output=True, text=True, check=False)  # noqa: S603

    def commit(message):
        run("git", "add", ".")
        identity = ("-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "core.hooksPath=/dev/null")
        assert run("git", *identity, "commit", "-m", message).returncode == 0

    run("git", "init", "-b", "main")
    (tmp_path / "old.ts").write_text("// since 01.01.2020\nexport const a = 1 // 02.02.2020\n")
    commit("base")
    run("git", "switch", "-c", "work")
    (tmp_path / "old.ts").rename(tmp_path / "moved.ts")
    (tmp_path / "moved.ts").write_text("export const a = 2 // 02.02.2020\n  // since 01.01.2020\n")
    commit("move, and change the code beside a comment")
    assert run(sys.executable, str(SCRIPT), "--base", "main").returncode == 0

    (tmp_path / "new.css").write_text(".a { color: red; }\n/* red\n   since 02.01.2020 */\n")
    commit("history")
    result = run(sys.executable, str(SCRIPT), "--base", "main")
    assert result.returncode == 1
    assert "new.css:3: a past date (02.01.2020)" in result.stdout
