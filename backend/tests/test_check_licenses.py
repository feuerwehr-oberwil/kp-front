"""The dependency license gate (`scripts/check_licenses.py`) reads pip-licenses 6 rows right.

The rows are shaped like `pip-licenses --from=all --format=json` output. The gate must pass
the free-text License fields 6.x now returns (a whole license file) by taking the classifier,
and it must still fail on a hostile or missing license.
"""

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check_licenses.py"

pytestmark = pytest.mark.skipif(not SCRIPT.exists(), reason="repo root not available (running from the image)")


@pytest.fixture(scope="module")
def gate():
    spec = importlib.util.spec_from_file_location("check_licenses", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _row(name: str, expression: str = "UNKNOWN", classifier: str = "UNKNOWN", metadata: str = "UNKNOWN"):
    return {
        "Name": name,
        "License-Expression": expression,
        "License-Classifier": classifier,
        "License-Metadata": metadata,
    }


def _verdict(gate, row) -> int:
    return gate.check([(row["Name"], gate.pick_license(row))])


@pytest.mark.parametrize(
    "row",
    [
        _row("vulture", classifier="MIT License", metadata="The MIT License (MIT)\n\nCopyright (c) 2012-2020 …"),
        _row(
            "reportlab", classifier="BSD License", metadata="BSD license (see license.txt for details), Copyright (c) …"
        ),
        _row("aiosignal", classifier="Apache Software License", metadata="Apache 2.0"),
        _row("execnet", expression="MIT", classifier="MIT License"),
        _row("multidict", metadata="Apache License 2.0"),
    ],
    ids=lambda row: row["Name"],
)
def test_allowed_licenses_pass(gate, row):
    assert _verdict(gate, row) == 0


@pytest.mark.parametrize(
    "row",
    [
        _row("sspl", expression="SSPL-1.0"),
        _row("busl", metadata="BUSL-1.1"),
        _row("noncommercial", classifier="MIT License", expression="CC-BY-NC-4.0"),
        _row("mixed", expression="MIT AND SSPL-1.0"),
        _row("missing"),
    ],
    ids=lambda row: row["Name"],
)
def test_hostile_or_missing_licenses_fail(gate, row):
    assert _verdict(gate, row) == 1
